import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { scheduler } from "node:timers/promises";
import { fetchOsm } from "../src/osm-fetch.ts";

function fixture(t: TestContext) {
  t.mock.method(scheduler, "wait", async () => {});
  const previousKey = process.env.OVERPASS_CH_API_KEY;
  delete process.env.OVERPASS_CH_API_KEY;
  t.after(() => {
    if (previousKey === undefined) delete process.env.OVERPASS_CH_API_KEY;
    else process.env.OVERPASS_CH_API_KEY = previousKey;
  });
  const directory = mkdtempSync(join(tmpdir(), "osm-fetch-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, file: join(directory, "ground.json") };
}

test('configured overpass.ch is first for each uncached query and uses header authentication', async t => {
  const { file } = fixture(t);
  process.env.OVERPASS_CH_API_KEY = '  test-overpass-key  ';
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    urls.push(String(url));
    assert.equal(url, 'https://api.overpass.ch/v1/interpreter');
    assert.equal(new Headers(init.headers).get('X-API-Key'), 'test-overpass-key');
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'POST');
    assert.match((init.body as URLSearchParams).get('data')!, /out body geom;/);
    return Response.json({ elements: [] });
  });
  const selector = (box: string) => `way["building"]${box};`;
  await fetchOsm([0, 0, 0.02, 0.04], selector, file, 'osm');
  assert.equal(urls.length, 2);
  delete process.env.OVERPASS_CH_API_KEY;
  await fetchOsm([0, 0, 0.02, 0.04], selector, file, 'osm');
  assert.equal(urls.length, 2, 'provider changes preserve cached queries');
});

test('overpass.ch authentication, quota and server failures fall back without forwarding credentials', async t => {
  for (const status of [401, 429, 503]) await t.test(`HTTP ${status}`, async t => {
    const { file } = fixture(t);
    process.env.OVERPASS_CH_API_KEY = 'test-overpass-key';
    const hosts: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
      const host = new URL(String(url)).hostname;
      hosts.push(host);
      const key = new Headers(init.headers).get('X-API-Key');
      assert.equal(key, host === 'api.overpass.ch' ? 'test-overpass-key' : null);
      return host === 'api.overpass.ch' ? new Response('unavailable', { status }) : Response.json({ elements: [] });
    });
    await fetchOsm([0, 0, 0.02, 0.04], box => `way["building"]${box};`, file, 'osm');
    assert.deepEqual(hosts, ['api.overpass.ch', 'overpass-api.de', 'api.overpass.ch', 'overpass-api.de']);
  });
});

test('provider errors redact the key from warnings and final errors', async t => {
  const { file } = fixture(t);
  process.env.OVERPASS_CH_API_KEY = 'test-overpass-key';
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (message: string) => { warnings.push(message); });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Rejected credential test-overpass-key'); });
  await assert.rejects(fetchOsm([0, 0, 0.01, 0.01], box => `way["building"]${box};`, file, 'osm'), error => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /test-overpass-key/);
    assert.match(error.message, /\[redacted\]/);
    return true;
  });
  assert.ok(warnings.length > 0);
  assert.doesNotMatch(warnings.join('\n'), /test-overpass-key/);
});

test('blank API key leaves the existing public provider order unchanged', async t => {
  const { file } = fixture(t);
  process.env.OVERPASS_CH_API_KEY = '   ';
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    assert.equal(url, 'https://overpass-api.de/api/interpreter');
    assert.equal(new Headers(init.headers).get('X-API-Key'), null);
    return Response.json({ elements: [] });
  });
  await fetchOsm([0, 0, 0.01, 0.01], box => `way["building"]${box};`, file, 'osm');
});

test('overpass.ch stays below 30 starts per minute across chunks, downloads and failures', async t => {
  const { directory } = fixture(t);
  process.env.OVERPASS_CH_API_KEY = 'test-overpass-key';
  let now = Math.ceil(performance.now()), active = 0, peak = 0;
  const starts: number[] = [];
  t.mock.method(performance, 'now', () => now);
  t.mock.method(scheduler, 'wait', async (delay: number) => { now += delay; });
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    if (new URL(String(url)).hostname !== 'api.overpass.ch') return Response.json({ elements: [] });
    peak = Math.max(peak, ++active);
    starts.push(now);
    await Promise.resolve();
    active--;
    return starts.length % 5 === 0 ? new Response('busy', { status: 503 }) : Response.json({ elements: [] });
  });
  const selector = (box: string) => `way["building"]${box};`;
  await Promise.all([
    fetchOsm([0, 0, 0.02, 0.7], selector, join(directory, 'first', 'osm.json'), 'first'),
    fetchOsm([0, 0, 0.02, 0.7], selector, join(directory, 'second', 'osm.json'), 'second'),
  ]);
  assert.equal(starts.length, 70);
  assert.equal(peak, 1, 'free-plan requests must not overlap');
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 2000);
  for (const start of starts) assert.ok(starts.filter(time => time >= start && time < start + 60_000).length <= 30);
  await fetchOsm([0, 0, 0.02, 0.7], selector, join(directory, 'first', 'osm.json'), 'cached');
  assert.equal(starts.length, 70, 'cached chunks consume no request slots');
});

test('overpass.ch pacing counts long requests and all retry attempts without delaying public requests', async t => {
  const { file } = fixture(t);
  process.env.OVERPASS_CH_API_KEY = 'test-overpass-key';
  let now = Math.ceil(performance.now()), calls = 0;
  const starts: number[] = [], waits: number[] = [];
  t.mock.method(performance, 'now', () => now);
  t.mock.method(scheduler, 'wait', async (delay: number) => { waits.push(delay); now += delay; });
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    if (new URL(String(url)).hostname !== 'api.overpass.ch') return new Response('busy', { status: 503 });
    starts.push(now);
    if (++calls === 1) { now += 3000; throw new Error('connection lost'); }
    return Response.json({ elements: [] });
  });
  await fetchOsm([0, 0, 0.01, 0.01], box => `way["building"]${box};`, file, 'osm');
  assert.equal(starts.length, 2);
  assert.ok(starts[1] - starts[0] >= 8000, 'three-second failed request plus existing five-second retry pause');
  const before = waits.length;
  delete process.env.OVERPASS_CH_API_KEY;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ elements: [] }));
  await fetchOsm([0, 0, 0.01, 0.01], box => `node["natural"="tree"]${box};`, file, 'public');
  assert.equal(waits.length, before, 'public providers do not use the keyed-provider limiter');
});

test("small sequential queries retain full geometry, deduplicate by type/id and reuse cached parts", async t => {
  const { file } = fixture(t);
  let calls = 0, active = 0, peak = 0;
  const bounds: number[][] = [];
  const building = { type: "way", id: 1, geometry: [{lat: 0, lon: 0}, {lat: 0, lon: 1}], tags: { building: "yes" } };
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    peak = Math.max(peak, ++active);
    const query = (init.body as URLSearchParams).get("data")!;
    assert.match(query, /\[timeout:25\]\[maxsize:67108864\]/);
    assert.match(query, /out body geom;/);
    assert.doesNotMatch(query, /geom\(/, "do not clip geometry at chunk edges");
    const box = /way\["building"\]\(([^)]+)\)/.exec(query)![1].split(",").map(Number);
    bounds.push(box);
    assert.ok(box[2] - box[0] <= 0.020000001 && box[3] - box[1] <= 0.020000001);
    calls++;
    active--;
    return Response.json({ version: 0.6, elements: [building, { type: "node", id: calls, lat: 0, lon: 0 }] });
  });
  const result = await fetchOsm([0, 0, 0.04, 0.04], box => `way["building"]${box};`, file, "ground");
  assert.equal(calls, 4);
  assert.equal(peak, 1);
  assert.equal(result.elements.length, 5, "same numeric node/way id must remain separate");
  assert.deepEqual(result.elements.find(e => e.type === "way"), building);
  assert.deepEqual(bounds, [[0, 0, 0.02, 0.02], [0, 0.02, 0.02, 0.04], [0.02, 0, 0.04, 0.02], [0.02, 0.02, 0.04, 0.04]]);
  const saved = readFileSync(file, "utf8");
  await fetchOsm([0, 0, 0.04, 0.04], box => `way["building"]${box};`, file, "ground");
  assert.equal(calls, 4);
  assert.equal(readFileSync(file, "utf8"), saved);
});

test("gateway failures switch public servers and successful fallback stays preferred", async t => {
  const { file } = fixture(t);
  const servers: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown, init: RequestInit) => {
    const host = new URL(String(url)).hostname;
    servers.push(host);
    assert.equal(init.method, "POST");
    assert.match((init.headers as Record<string, string>)["User-Agent"], /github.com\/erlichmen\/isometricworld/);
    assert.ok(init.signal);
    return host === "overpass-api.de" ? new Response("gateway timeout", {status: 504}) : Response.json({ elements: [] });
  });
  await fetchOsm([0, 0, 0.02, 0.04], box => `way["highway"]${box};`, file, "roads");
  assert.deepEqual(servers, ["overpass-api.de", "overpass.private.coffee", "overpass.private.coffee"]);
  assert.ok(existsSync(file));
});

test('explicit refresh bypasses complete cached parts and atomically replaces the dataset', async t => {
  const { file } = fixture(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ elements: [{ type: 'node', id: ++calls }] }));
  const selector = (box: string) => `node["natural"="tree"]${box};`;
  await fetchOsm([0, 0, 0.02, 0.04], selector, file, 'trees');
  const before = readFileSync(file, 'utf8');
  const fresh = await fetchOsm([0, 0, 0.02, 0.04], selector, file, 'trees', true);
  assert.equal(calls, 4, 'both patches must be requested again');
  assert.deepEqual(fresh.elements.map(e => e.id), [3, 4]);
  assert.notEqual(readFileSync(file, 'utf8'), before);
  await fetchOsm([0, 0, 0.02, 0.04], selector, file, 'trees');
  assert.equal(calls, 4, 'ordinary builds reuse the refreshed cache');
});

test('a failed refresh preserves the last complete dataset', async t => {
  const { file } = fixture(t);
  let calls = 0;
  const selector = (box: string) => `node["natural"="tree"]${box};`;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ elements: [{ type: 'node', id: ++calls }] }));
  await fetchOsm([0, 0, 0.02, 0.04], selector, file, 'trees');
  const before = readFileSync(file, 'utf8');
  calls = 0;
  t.mock.method(globalThis, 'fetch', async () => ++calls === 1 ? Response.json({ elements: [{ type: 'node', id: 99 }] }) : new Response('unavailable', { status: 502 }));
  await assert.rejects(fetchOsm([0, 0, 0.02, 0.04], selector, file, 'trees', true), /download failed/);
  assert.equal(calls, 7);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test("VK Maps handles failures from both other servers and stays preferred for missing chunks", async t => {
  const { file } = fixture(t);
  const servers: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    const endpoint = String(url);
    servers.push(endpoint);
    return endpoint === "https://maps.mail.ru/osm/tools/overpass/api/interpreter"
      ? Response.json({ elements: [] }) : new Response("unavailable", { status: 502 });
  });
  const selector = (box: string) => `way["highway"]${box};`;
  await fetchOsm([0, 0, 0.02, 0.04], selector, file, "roads");
  assert.deepEqual(servers, [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  ]);
  await fetchOsm([0, 0, 0.02, 0.04], selector, file, "roads");
  assert.equal(servers.length, 4, "cached VK results need no further requests");
});

test("failed chunks never produce a complete cache and retry resumes completed parts", async t => {
  const { file, directory } = fixture(t);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return calls === 1 ? Response.json({ elements: [{type: "node", id: 1, lat: 0, lon: 0}] }) : new Response("unavailable", {status: 502});
  });
  const selector = (box: string) => `node["natural"="tree"]${box};`;
  await assert.rejects(fetchOsm([0, 0, 0.02, 0.04], selector, file, "trees"), /Completed parts are cached/);
  assert.equal(calls, 7, "one successful chunk followed by two rounds across three servers");
  assert.equal(existsSync(file), false);
  assert.equal(readdirSync(join(directory, "overpass")).length, 1);
  calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return Response.json({ elements: [{type: "node", id: 2, lat: 0, lon: 0}] }); });
  const result = await fetchOsm([0, 0, 0.02, 0.04], selector, file, "trees");
  assert.equal(calls, 1, "the completed first part must not be fetched again");
  assert.deepEqual(result.elements.map(e => e.id), [1, 2]);
});

test("a brief outage gets a bounded second round before failing the chunk", async t => {
  const { file } = fixture(t);
  const servers: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    servers.push(new URL(String(url)).hostname);
    return servers.length < 4 ? new Response("busy", { status: 503 }) : Response.json({ elements: [] });
  });
  await fetchOsm([0, 0, 0.01, 0.01], box => `way["building"]${box};`, file, "osm");
  assert.deepEqual(servers, ["overpass-api.de", "overpass.private.coffee", "maps.mail.ru", "overpass-api.de"]);
  assert.ok(existsSync(file));
});

test("HTTP200 runtime remarks, truncated JSON and malformed/oversized responses are never cached", async t => {
  const { directory } = fixture(t);
  const responses = [
    () => Response.json({ elements: [], remark: "runtime error: Query timed out" }),
    () => new Response('{"elements":['),
    () => Response.json({ elements: null }),
    () => Response.json({ elements: [{type: "way", id: "wrong"}] }),
    () => new Response("x".repeat(32 * 1024 * 1024 + 1)),
  ];
  for (let i = 0; i < responses.length; i++) {
    const file = join(directory, String(i), "osm.json");
    t.mock.method(globalThis, "fetch", async () => responses[i]());
    await assert.rejects(fetchOsm([0, 0, 0.01, 0.01], box => `way["building"]${box};`, file, "osm"));
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(join(directory, String(i), "overpass")), false);
  }
});

test("invalid and excessive bounds fail before contacting Overpass", async t => {
  const { file } = fixture(t);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("must not request"); });
  await assert.rejects(fetchOsm([1, 1, 0, 0], () => "", file, "osm"), /bbox/);
  await assert.rejects(fetchOsm([0, 0, 5, 5], () => "", file, "osm"), /too large/);
});
