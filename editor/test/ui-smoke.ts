/** Browser integration against a running editor; all saves go to a temporary store. */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright-core";
import { WORLD } from "../../shared/src/index.ts";
import { WorldStore } from "../server/store.ts";
import sharp from "sharp";
import type { BuildJob } from "../server/builds.ts";
import type { PublicationSnapshot } from '../server/publications.ts';
import type { PaintStyle } from '../../pipeline/src/paint-style.ts';

const root = await mkdtemp(join(tmpdir(), "world-editor-ui-"));
await mkdir(join(root, "shared/src"), { recursive: true });
await writeFile(join(root, "shared/src/world.json"), JSON.stringify(WORLD));
const store = new WorldStore({ root, tilesOrigin: "https://tiles.example", fetch: (async () => new Response(null, { status: 404 })) as typeof fetch });
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/chromium"),
  headless: true,
});
let eventServer: ReturnType<typeof createServer> | undefined;
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  let activeBuild: BuildJob | null = null;
  const latestBuilds = new Map<string, BuildJob>();
  const styles = new Map<string, PaintStyle>();
  let buildStarts = 0;
  let paintStarts = 0;
  let previewRequests = 0;
  let previewTileRequests = 0;
  let buildStatusGets = 0;
  const detailRequests: URL[] = [];
  let detailMode: 'building' | 'street' | 'null' | 'stale' | 'held' = 'building';
  let releaseDetail: (() => void) | undefined;

  let eventStreamsOpened = 0;
  let eventRequests = 0;
  let failedEventRequests = 1;
  let holdBuildEvents = false;
  let rejectLegacySelection = true;
  let failPreviewReplacement = false;
  const eventClients = new Map<ServerResponse, string | null>();
  const buildEvent = (area: string | null) => `event: build-state\ndata: ${JSON.stringify({ active: activeBuild, job: latestBuilds.get(area ?? "") ?? null, style: styles.get(area ?? '') ?? null })}\n\n`;
  const pushBuildUpdates = () => { for (const [response, area] of eventClients) response.write(buildEvent(area)); };
  eventServer = createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-cache" });
    response.write("retry: 100\n\n");
    const area = new URL(request.url!, "http://localhost").searchParams.get("area");
    eventClients.set(response, area);
    eventStreamsOpened++;
    response.on("close", () => eventClients.delete(response));
    if (!holdBuildEvents) response.write(buildEvent(area));
  });
  await new Promise<void>((resolve, reject) => { eventServer!.once("error", reject); eventServer!.listen(0, "127.0.0.1", resolve); });
  const eventOrigin = `http://127.0.0.1:${(eventServer.address() as AddressInfo).port}`;
  const previewImage = await sharp({ create: { width: 2048, height: 1024, channels: 3, background: "#8b9b7e" } }).webp().toBuffer();
  const copernicus = "© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved";
  let publications: PublicationSnapshot = { active: null, job: null }, publishStarts = 0;
  await page.route('**/api/editor/codex-seat', async route => {
    await route.fulfill({ json: { checkedAt: '2026-11-14T12:00:00Z', limits: [{ name: 'codex', windows: [{ usedPercent: 25, windowDurationMins: 10080, resetsAt: 1794985429 }] }] } });
  });
  await page.route('**/api/editor/publications**', async route => {
    const action = new URL(route.request().url()).pathname.split('/').at(-1);
    if (route.request().method() === 'GET') { await route.fulfill({ json: publications }); return; }
    const value = route.request().postDataJSON();
    if (action === 'preview') { await route.fulfill({ json: { url: 'http://127.0.0.1:4322/publication-preview-fixture' } }); return; }
    assert.equal(value.revision, (await store.snapshot()).revision);
    if (action === 'prepare') {
      const job = { id: '66666666-6666-4666-8666-666666666666', region: value.region, revision: value.revision, action: 'prepare' as const, status: 'running' as const, startedAt: new Date().toISOString(), log: 'Preparing R2 region release' };
      publications = { active: job, job }; await route.fulfill({ status: 202, json: job }); return;
    }
    assert.equal(action, 'publish'); publishStarts++;
    assert.equal(value.id, publications.job!.publication!.id);
    const job = { ...publications.job!, action: 'publish' as const, status: publishStarts === 1 ? 'failed' as const : 'succeeded' as const,
      message: publishStarts === 1 ? 'Fixture deployment failure' : undefined,
      publication: { ...publications.job!.publication!, ...(publishStarts > 1 ? { url: 'https://fixture.workers.dev/israel-center' } : {}) } };
    publications = { active: null, job }; await route.fulfill({ status: 202, json: job });
  });
  await page.context().route('**/publication-preview-fixture', route => route.fulfill({ contentType: 'text/html', body: '<p>Prepared map fixture</p>' }));
  await page.route("**/api/editor/builds**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/details')) {
      detailRequests.push(url);
      const mode = detailMode;
      if (mode === 'held') await new Promise<void>(resolve => { releaseDetail = resolve; });
      try {
        await route.fulfill({ status: mode === 'stale' ? 409 : 200, json: mode === 'null' ? null : mode === 'stale' ? { error: 'Stale render' } : mode === 'street' ? {
          kind: 'street', osmType: 'way', osmId: 43, nearby: true, tags: { name: 'Nearby Road', highway: 'residential' },
        } : { kind: 'building', osmType: 'way', osmId: 42, tags: { name: '<img src=x onerror=alert(1)>', building: 'detached', 'addr:street': 'Example Street', 'addr:housenumber': '7', 'building:levels': '2', height: '8 m' },
          businesses: ['Aroma', 'Super-Pharm', "<b>McDonald's</b>", 'Bank Leumi', 'Warehouse', 'Books', 'Butcher', 'Aroma'].map((name, i) => ({ osmType: 'node', osmId: 100 + i, name })) } });
      } catch { /* An aborted hover request may already have closed its route. */ }
      return;
    }
    if (url.pathname.endsWith('/selection')) {
      if (url.pathname.includes('/88888888-8888-4888-8888-888888888888/') && rejectLegacySelection) {
        rejectLegacySelection = false;
        await route.fulfill({ status: 409, json: { error: 'Legacy render no longer matches current source' } }); return;
      }
      await route.fulfill({ json: { grid: { tiles: [{x:-1,y:2},{x:0,y:2}], minX:-1,minY:2,tilePixels:2560,sourceKey:'a'.repeat(64) }, tileSource:'/api/editor/builds/11111111-1111-4111-8111-111111111111/preview.dzi' } }); return;
    }
    if (url.pathname.endsWith("/preview.webp")) { previewRequests++; await route.fulfill({ contentType: "image/webp", body: previewImage }); return; }
    if (/\/preview(?:-v\d+)?\.dzi$/.test(url.pathname)) {
      previewRequests++;
      if (failPreviewReplacement) { await route.fulfill({ status: 503, body: 'Fixture preview failure' }); return; }
      const pixels = /\/preview-v[23]\.dzi$/.test(url.pathname) ? 1024 : 2560;
      await route.fulfill({ contentType: 'application/xml', body: `<Image xmlns="http://schemas.microsoft.com/deepzoom/2008" TileSize="512" Overlap="0" Format="webp"><Size Width="${pixels * 2}" Height="${pixels}"/></Image>` }); return;
    }
    const tile = /\/preview(?:-v\d+)?_files\/(\d+)\/(\d+)_(\d+)\.webp$/.exec(url.pathname);
    if (tile) {
      previewTileRequests++;
      const pixels = /\/preview-v[23]_files\//.test(url.pathname) ? 1024 : 2560;
      const scale = 2 ** (Math.ceil(Math.log2(pixels * 2)) - Number(tile[1]));
      const width = Math.min(512, Math.ceil(pixels * 2 / scale) - Number(tile[2]) * 512), height = Math.min(512, Math.ceil(pixels / scale) - Number(tile[3]) * 512);
      await route.fulfill({ contentType: 'image/webp', body: await sharp({ create: { width, height, channels: 3, background: '#8b9b7e' } }).webp().toBuffer() }); return;
    }
    if (url.pathname.endsWith("/events")) {
      eventRequests++;
      if (failedEventRequests > 0) { failedEventRequests--; await route.fulfill({ status: 500, json: { error: "Temporary stream setup failure" } }); return; }
      await route.fulfill({ status: 302, headers: { location: `${eventOrigin}/events${url.search}` } }); return;
    }
    if (route.request().method() === "GET") {
      buildStatusGets++;
      const response = structuredClone({ active: activeBuild, job: latestBuilds.get(url.searchParams.get("area") ?? "") ?? null });
      await route.fulfill({ json: response }); return;
    }
    const body = route.request().postDataJSON();
    const current = await store.snapshot();
    assert.equal(body.revision, current.revision);
    assert.ok(current.world.areas[body.area]);
    assert.equal(activeBuild, null);
    const action = url.pathname.split('/').at(-1);
    if (action === 'classify') {
      const previous = latestBuilds.get(body.area)!;
      activeBuild = { ...previous, id: '33333333-3333-4333-8333-333333333333', kind: 'classify', status: 'running', stage: 'classify', completedStages: [] };
      latestBuilds.set(body.area, activeBuild);
      await route.fulfill({ status: 202, json: activeBuild }); return;
    }
    if (action === 'paint' || action === 'draft' || action === 'tiles') {
      paintStarts++;
      const previous = latestBuilds.get(body.area)!;
      activeBuild = { ...previous, codexUsage: undefined, previewDziUrl: undefined, previewGrid: undefined, id: action === 'paint' ? '22222222-2222-4222-8222-222222222222' : action === 'draft' ? '44444444-4444-4444-8444-444444444444' : '55555555-5555-4555-8555-555555555555', kind: 'paint', mode: action === 'paint' ? 'final' : action, style: styles.get(body.area), status: 'running', stage: 'paint', completedStages: ['classify'], progress: { completed: 0, total: action === 'paint' ? 4 : 1 }, previewVersion: 1, previewUrl: '/api/editor/builds/22222222-2222-4222-8222-222222222222/preview.webp', credits: [...previous.credits, 'Painted with AI'] };
      if (action === 'tiles') {
        assert.deepEqual(body.tiles, [{x:-1,y:2}]);
        activeBuild.mode = 'tiles'; activeBuild.tiles = body.tiles;
        activeBuild.previewGrid = { tiles: [{x:-1,y:2},{x:0,y:2}], minX:-1,minY:2,tilePixels:2560,sourceKey:'a'.repeat(64) };
        activeBuild.previewDziUrl = `/api/editor/builds/${activeBuild.id}/preview-v1.dzi`;
      }
      latestBuilds.set(body.area, activeBuild);
      await route.fulfill({ status: 202, json: activeBuild }); return;
    }
    buildStarts++;
    activeBuild = { id: "11111111-1111-4111-8111-111111111111", area: body.area, region: current.world.areas[body.area].region, title: current.world.areas[body.area].title, status: "running", stage: "fetch", completedStages: [], startedAt: new Date().toISOString(), log: "Fetching open data…", credits: ["© OpenStreetMap contributors", copernicus] };
    latestBuilds.set(body.area, activeBuild);
    await route.fulfill({ status: 202, json: activeBuild });
  });
  await page.route('**/api/editor/paint-style', async route => {
    const body = route.request().postDataJSON();
    assert.equal(body.revision, (await store.snapshot()).revision);
    const style = { ...styles.get(body.area)!, instructions: body.instructions, suggestedCharacter: body.suggestedCharacter };
    styles.set(body.area, style);
    await route.fulfill({ json: style });
    pushBuildUpdates();
  });
  let tileRequests = 0;
  await page.route("https://tile.openstreetmap.org/**", async route => {
    tileRequests++;
    await route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1sAAAAASUVORK5CYII=", "base64") });
  });
  let searchRequests = 0;
  let searchMode: "found" | "empty" | "error" = "found";
  await page.route("**/api/editor/search", async route => {
    searchRequests++;
    if (searchMode === "error") { await route.fulfill({ status: 502, json: { error: "Place search service is unavailable. Try again later." } }); return; }
    await route.fulfill({ json: searchMode === "empty" ? [] : [{ label: "Haifa, Israel", lat: 32.794, lon: 34.9896 }] });
  });
  await page.route("**/api/editor/world", async route => {
    try {
      const request = route.request();
      const result = request.method() === "PUT" ? await store.save(request.postDataJSON().world, request.postDataJSON().revision) : await store.snapshot();
      await route.fulfill({ json: result });
    } catch (error) {
      await route.fulfill({ status: 409, json: { error: error instanceof Error ? error.message : String(error) } });
    }
  });
  let failOsm = false;
  let holdOsm = false;
  let releaseOsm: (() => void) | undefined;
  let osmRequests = 0;
  await page.route("**/api/editor/osm", async route => {
    osmRequests++;
    const body = route.request().postDataJSON(), current = await store.snapshot();
    assert.deepEqual(Object.keys(body).sort(), ['area', 'revision']);
    assert.equal(body.revision, current.revision);
    assert.ok(current.world.areas[body.area]);
    if (holdOsm) await new Promise<void>(resolve => { releaseOsm = resolve; });
    if (failOsm) { await route.fulfill({ status: 502, json: { error: "Test upstream unavailable. Retry later." } }); return; }
    await route.fulfill({ json: { type: "FeatureCollection", features: [
      { type: "Feature", geometry: { type: "Point", coordinates: [34.775, 32.064] }, properties: { osmType: "node", osmId: 1, category: "trees", tags: { natural: "tree", name: "Test tree" } } },
      { type: "Feature", geometry: { type: "Polygon", coordinates: [[[34.7745, 32.0635], [34.7755, 32.0635], [34.7755, 32.0645], [34.7745, 32.0645], [34.7745, 32.0635]]] }, properties: { osmType: "way", osmId: 2, category: "buildings", tags: { building: "yes", name: "Test building", "building:levels": "3" } } },
    ] } });
  });
  await page.goto(process.env.EDITOR_URL ?? "http://127.0.0.1:4322");
  await page.getByText("All changes saved", { exact: true }).waitFor();
  await page.getByText("Live build updates disconnected. Reconnecting…", { exact: true }).waitFor();
  await page.getByText("Select an area to build its raw isometric map.", { exact: true }).waitFor();
  assert.ok(eventRequests >= 2, "an initial HTTP500 must recover even when EventSource closes permanently");
  assert.equal(await page.locator('#properties').isHidden(), true, 'details start collapsed');
  assert.equal(await page.locator('#build-area').isVisible(), true, 'build actions stay outside collapsed details');
  await page.locator('#place-details summary').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#properties').isVisible(), true, 'details chip expands with the keyboard');
  for (const value of ['invalid JSON', JSON.stringify({ kind: 'area', id: 'missing-draft' }), JSON.stringify({ kind: '__proto__', id: 'constructor' })]) {
    await page.evaluate(value => localStorage.setItem('isometric-world-editor-selection', value), value);
    await page.reload();
    await page.locator('#place-details summary').click();
    await page.getByText('All changes saved', { exact: true }).waitFor();
    assert.equal(await page.locator('#properties input[name="id"]').inputValue(), WORLD.cities[WORLD.defaultCity].region, 'invalid or missing selections fall back to the default region');
  }
  await page.locator(".leaflet-tile-loaded").first().waitFor();
  await page.locator('#prepare-publication').click();
  await page.getByText(/Preparing israel-center/).waitFor();
  assert.equal(await page.locator('#publish-publication').isDisabled(), true);
  assert.equal(await page.locator('#new-region').isDisabled(), true, 'publication shares mutation locks');
  const publicationJob = publications.job!;
  publicationJob.status = 'succeeded';
  publicationJob.publication = { id: '77777777-7777-4777-8777-777777777777', region: 'israel-center', directory: '/fixture', revision: publicationJob.revision,
    areas: ['rothschild'], excluded: ['tlv-core'], coverage: { painted: 1, draft: 2, raw: 3 }, files: 100, bytes: 1048576, path: '/israel-center' };
  publications.active = null;
  await page.waitForFunction(() => !(document.querySelector('#publish-publication') as HTMLButtonElement).disabled);
  assert.equal(publishStarts, 0, 'preparation must never deploy automatically');
  assert.match(await page.locator('#publication-summary').textContent() ?? '', /Painted 1 · draft 2 · raw 3/);
  assert.match(await page.locator('#publication-summary').textContent() ?? '', /R2 region: israel-center · 100 files/);
  assert.doesNotMatch(await page.locator('#publication-summary').textContent() ?? '', /20,000|25 MiB/);
  await page.reload();
  await page.locator('#place-details summary').click();
  await page.waitForFunction(() => !(document.querySelector('#preview-publication') as HTMLButtonElement).disabled);
  const popupReady = page.waitForEvent('popup');
  await page.locator('#preview-publication').click();
  const popup = await popupReady;
  await popup.getByText('Prepared map fixture').waitFor(); await popup.close();
  await page.locator('#publish-publication').click();
  await page.getByText('failed: Fixture deployment failure', { exact: true }).waitFor();
  assert.equal(await page.locator('#publish-publication').isDisabled(), false, 'failed deploy retains prepared retry');
  await page.locator('#publish-publication').click();
  await page.locator('#publication-link').waitFor();
  assert.equal(await page.locator('#publication-link').getAttribute('href'), 'https://fixture.workers.dev/israel-center');
  assert.equal(await page.locator('#copy-publication-link').isVisible(), true);
  assert.equal(publishStarts, 2);
  publications = { active: null, job: null }; await page.reload();
  await page.locator('#place-details summary').click();
  await page.getByText('All changes saved', { exact: true }).waitFor();
  assert.ok(tileRequests > 0, "the geographic workspace must load its background map");
  assert.equal(await page.getByRole("link", { name: "© OpenStreetMap contributors", exact: true }).isVisible(), true);
  await page.getByRole("searchbox", { name: "Place or address", exact: true }).fill("Haifa");
  assert.equal(searchRequests, 0, "typing must not trigger geocoding");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const result = page.getByRole("button", { name: "Haifa, Israel", exact: true });
  await result.focus();
  await page.keyboard.press("Enter");
  const foundMarker = page.getByRole("button", { name: "Search result: Haifa, Israel", exact: true });
  await foundMarker.waitFor();
  await page.waitForTimeout(350);
  const foundBox = await foundMarker.boundingBox();
  const searchMapBox = await page.locator("#map").boundingBox();
  assert.ok(foundBox && searchMapBox);
  assert.ok(Math.abs(foundBox.x + foundBox.width / 2 - searchMapBox.x - searchMapBox.width / 2) < 3, JSON.stringify({ marker: foundBox, map: searchMapBox }));
  assert.ok(Math.abs(foundBox.y + foundBox.height / 2 - searchMapBox.y - searchMapBox.height / 2) < 3, JSON.stringify({ marker: foundBox, map: searchMapBox }));
  assert.equal(await page.getByText("All changes saved", { exact: true }).isVisible(), true, "searching must not change the region configuration");
  searchMode = "empty";
  await page.getByRole("searchbox", { name: "Place or address", exact: true }).fill("Unknown place");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByText("No places found. Try a city, street or a more specific address.", { exact: true }).waitFor();
  searchMode = "error";
  await page.getByRole("searchbox", { name: "Place or address", exact: true }).fill("Unavailable place");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByText("Place search service is unavailable. Try again later.", { exact: true }).waitFor();
  await page.getByRole("searchbox", { name: "Place or address", exact: true }).fill("");
  await page.getByRole("button", { name: "Fit region", exact: true }).click();
  assert.equal(await page.getByRole("spinbutton", { name: "Origin latitude", exact: true }).isDisabled(), true);
  await page.getByRole("button", { name: "⊙ Tel Aviv-Yafo tel-aviv-yafo", exact: true }).click();
  await page.reload();
  await page.locator('#place-details summary').click();
  await page.getByText("All changes saved", { exact: true }).waitFor();
  assert.equal(await page.locator('#properties input[name="id"]').inputValue(), 'tel-aviv-yafo', 'city selection survives refresh');
  assert.equal(await page.locator('#item-kind').textContent(), 'CITY');
  const cityBox = await page.getByRole("button", { name: "Tel Aviv-Yafo city view", exact: true }).boundingBox();
  const cityMapBox = await page.locator("#map").boundingBox();
  assert.ok(cityBox && cityMapBox);
  assert.ok(Math.abs(cityBox.x + cityBox.width / 2 - cityMapBox.x - cityMapBox.width / 2) < 3, "selecting a city centers its saved view");
  assert.ok(Math.abs(cityBox.y + cityBox.height / 2 - cityMapBox.y - cityMapBox.height / 2) < 3);
  await page.locator("#region-item button").click();
  assert.equal(await page.locator("#map").evaluate(element => {
    const map = element.getBoundingClientRect();
    const paths = [...element.querySelectorAll(".leaflet-areas-pane path")];
    return paths.length > 0 && paths.every(path => { const bounds = path.getBoundingClientRect(); return bounds.left >= map.left && bounds.right <= map.right && bounds.top >= map.top && bounds.bottom <= map.bottom; });
  }), true, "selecting the current region fits all its areas");
  await page.getByRole("button", { name: "▱ Rothschild Blvd rothschild", exact: true }).click();
  const ghostPath = () => page.locator('.area-ghost-selected').getAttribute('d');
  const originalGhost = await ghostPath();
  assert.ok(originalGhost && originalGhost !== 'M0 0', 'selected area has a generation ghost');
  assert.equal(await page.locator('.area-ghost-selected.leaflet-interactive').count(), 0, 'ghost cannot intercept edits or OSM clicks');
  const selectedBeforeGhost = await store.snapshot();
  assert.deepEqual(selectedBeforeGhost.world.areas.rothschild.bbox, WORLD.areas.rothschild.bbox, 'showing the ghost does not enlarge saved selection');
  assert.equal(await page.locator(".marker-icon").count(), 4);
  assert.equal(await page.locator("#map").evaluate(element => {
    const map = element.getBoundingClientRect();
    const corners = [...element.querySelectorAll(".marker-icon")].map(marker => marker.getBoundingClientRect());
    const x = corners.reduce((sum, b) => sum + b.x + b.width / 2, 0) / corners.length;
    const y = corners.reduce((sum, b) => sum + b.y + b.height / 2, 0) / corners.length;
    return Math.abs(x - map.x - map.width / 2) < 3 && Math.abs(y - map.y - map.height / 2) < 3;
  }), true, "selecting an area centers its bounds without pressing a separate zoom button");
  const east = await page.locator('#properties input[name="east"]').inputValue();
  const handle = await page.locator(".marker-icon").first().boundingBox();
  assert.ok(handle);
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 14, handle.y + handle.height / 2 + 14, { steps: 5 });
  await page.mouse.up();
  const changedGeometry = await page.getByText("Unsaved changes", { exact: true }).isVisible();
  assert.ok(changedGeometry, `dragging a rectangle must update the draft (original east ${east})`);
  // Cross a tile boundary so the tile-aligned ghost changes along with the selection.
  await page.locator('#properties input[name="east"]').fill(String(Number(east) + 0.02));
  assert.notEqual(await ghostPath(), originalGhost, 'ghost updates when selection bounds change');

  // Restore the fixture area through its numeric fields before loading known test geometry.
  for (const [name, value] of Object.entries({ south: "32.0605", west: "34.7705", north: "32.0675", east: "34.7795" })) await page.locator(`#properties input[name="${name}"]`).fill(value);
  if (await page.locator('#save').isEnabled()) {
    assert.equal(await page.locator('#load-osm').isDisabled(), true, 'save the area before loading shared sources');
    await page.locator('#save').click();
    await page.getByText('All changes saved', { exact: true }).waitFor();
  }
  await page.locator("#load-osm").click();
  await page.getByText("2 features loaded", { exact: false }).waitFor();
  // The fixture building and tree sit at the centre of these known bounds.
  await page.locator('#place-details summary').click();
  assert.equal(await page.locator('#properties').isHidden(), true);
  assert.equal(await page.locator('#zoom-area').isVisible(), true, 'zoom stays next to the area name when details are collapsed');
  assert.equal(await page.locator('.place-heading #item-title + #zoom-area').count(), 1);
  await page.getByRole("button", { name: "Zoom to this area" }).click();
  await page.locator('#place-details summary').click();
  await page.waitForTimeout(300);
  const mapBox = await page.locator("#map").boundingBox();
  assert.ok(mapBox);
  await page.mouse.click(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
  await page.getByRole("heading", { name: "Test building", exact: true }).waitFor();
  await page.getByText("No measured height tag. Building levels: 3.", { exact: true }).waitFor();
  await page.getByRole("checkbox", { name: "Buildings", exact: true }).uncheck();
  await page.mouse.click(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
  await page.getByRole("heading", { name: "Test tree", exact: true }).waitFor();
  await page.getByRole("combobox", { name: "Inspect a feature", exact: true }).selectOption("1");
  await page.getByRole("heading", { name: "Test building", exact: true }).waitFor();
  await page.getByRole("checkbox", { name: "Trees", exact: true }).uncheck();
  failOsm = true;
  await page.locator("#load-osm").click();
  await page.getByText("Test upstream unavailable. Retry later.", { exact: true }).waitFor();

  async function create(kind: string, title: string) {
    await page.getByRole("button", { name: `New ${kind}`, exact: true }).click();
    await page.locator('#create-form input[name="title"]').fill(title);
    await page.getByRole("button", { name: "Create draft" }).click();
  }
  await create("region", "Editor Test Region");
  await page.locator('#properties input[name="country"]').fill("Israel");
  await page.locator('#properties input[name="heading"]').fill("35");
  await page.locator("#draw-area").click();
  const draftMap = await page.locator("#map").boundingBox();
  assert.ok(draftMap);
  await page.mouse.click(draftMap.x + draftMap.width / 2 - 60, draftMap.y + draftMap.height / 2 - 40);
  await page.mouse.move(draftMap.x + draftMap.width / 2 + 60, draftMap.y + draftMap.height / 2 + 40);
  await page.mouse.click(draftMap.x + draftMap.width / 2 + 60, draftMap.y + draftMap.height / 2 + 40);
  await page.locator('#create-form input[name="title"]').fill("Editor Test Patch");
  await page.getByRole("button", { name: "Create draft" }).click();
  assert.ok(Number(await page.locator('#properties input[name="north"]').inputValue()) > Number(await page.locator('#properties input[name="south"]').inputValue()));
  assert.ok(await ghostPath(), 'unsaved areas in new regions have a ghost');
  await page.locator('#region-item button').click();
  const beforeHeading = await page.locator('.area-ghost').getAttribute('d');
  await page.locator('#properties input[name="heading"]').fill('70');
  assert.notEqual(await page.locator('.area-ghost').getAttribute('d'), beforeHeading, 'ghost uses the draft camera heading');
  await page.locator('#properties input[name="heading"]').fill('35');
  await page.locator("#place-city").click();
  await page.mouse.click(draftMap.x + draftMap.width / 2 + 120, draftMap.y + draftMap.height / 2 + 50);
  await page.locator('#create-form input[name="title"]').fill("Editor Test City");
  await page.getByRole("button", { name: "Create draft" }).click();
  await page.locator('#properties input[name="width"]').fill("4200");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await page.getByText("All changes saved", { exact: true }).waitFor();
  const saved = await store.snapshot();
  assert.equal(saved.world.regions["editor-test-region"].headingDeg, 35);
  assert.equal(saved.world.areas["editor-test-patch"].region, "editor-test-region");
  assert.equal(saved.world.cities["editor-test-city"].widthM, 4200);
  await page.reload();
  await page.locator('#place-details summary').click();
  await page.getByText("All changes saved", { exact: true }).waitFor();
  assert.equal(await page.getByRole('combobox', { name: 'Current region' }).inputValue(), 'editor-test-region');
  assert.equal(await page.locator('#properties input[name="id"]').inputValue(), 'editor-test-city');
  await page.locator('#region-item button').click();
  await page.reload();
  await page.locator('#place-details summary').click();
  await page.getByText('All changes saved', { exact: true }).waitFor();
  assert.equal(await page.locator('#properties input[name="id"]').inputValue(), 'editor-test-region', 'region selection survives refresh');
  assert.equal(await page.locator('#properties input[name="heading"]').inputValue(), "35");
  await page.getByRole("button", { name: "▱ Editor Test Patch editor-test-patch", exact: true }).click();
  await page.waitForFunction(() => !(document.querySelector("#build-area") as HTMLButtonElement).disabled);
  await page.locator('#paint-style-panel').waitFor({ state: 'visible' });
  await page.locator('#paint-style-panel').click();
  await page.getByRole('dialog', { name: 'Local painting style', exact: true }).waitFor();
  assert.equal(await page.locator('#classify-area').isDisabled(), true, 'analysis still needs a rendered preview');
  assert.equal(await page.locator('#painting-instructions').isEnabled(), true, 'area instructions can be edited before the first build');
  await page.keyboard.press('Escape');

  await page.locator('#properties input[name="title"]').fill("Unsaved build title");
  assert.equal(await page.locator("#build-area").isDisabled(), true, "builds require saved inputs");
  assert.equal(await page.locator('#load-osm').isDisabled(), true, 'loading requires a saved area');
  assert.equal(await page.locator('#refresh-osm').count(), 0, 'there is only one OSM load action');
  await page.locator('#properties input[name="title"]').fill("Editor Test Patch");
  await page.getByRole("button", { name: "Build isometric preview", exact: true }).click();
  await page.getByText("Building Editor Test Patch · fetch… You can reload this page; the build continues.", { exact: true }).waitFor();
  assert.equal(buildStarts, 1);
  assert.equal(await page.locator("#save").isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "New region", exact: true }).isDisabled(), true);
  assert.equal(await page.locator("#properties").evaluate(e => (e as HTMLElement).inert), true);
  const firstBuild = latestBuilds.get("editor-test-patch")!;
  firstBuild.stage = "render";
  firstBuild.completedStages = ["fetch", "ground", "scene"];
  firstBuild.log = "Rendering tile 1/1";
  pushBuildUpdates();
  await page.getByText("Building Editor Test Patch · render… You can reload this page; the build continues.", { exact: true }).waitFor();
  await page.reload();
  await page.locator('#place-details summary').click();
  await page.getByText("Building Editor Test Patch · render… You can reload this page; the build continues.", { exact: true }).waitFor();
  assert.equal(buildStarts, 1, "reloading must attach to the job without launching another");
  assert.equal(await page.locator('#properties input[name="id"]').inputValue(), 'editor-test-patch', 'area selection survives refresh');
  const connectionsBeforeDrop = eventStreamsOpened;
  holdBuildEvents = true;
  for (const response of eventClients.keys()) response.end();
  await page.getByText("Live build updates disconnected. Reconnecting…", { exact: true }).waitFor();
  assert.equal(await page.locator("#properties").evaluate(e => (e as HTMLElement).inert), true, "disconnecting must preserve the active-build input lock");
  holdBuildEvents = false;
  pushBuildUpdates();
  await page.getByText("Building Editor Test Patch · render… You can reload this page; the build continues.", { exact: true }).waitFor();
  assert.ok(eventStreamsOpened > connectionsBeforeDrop, "native EventSource must reconnect without a refresh");
  firstBuild.status = "failed";
  firstBuild.message = "Fixture renderer failed";
  activeBuild = null;
  pushBuildUpdates();
  await page.getByRole("button", { name: "Retry build", exact: true }).waitFor();
  await page.getByRole("button", { name: "Retry build", exact: true }).click();
  await page.getByText("Building Editor Test Patch · fetch… You can reload this page; the build continues.", { exact: true }).waitFor();
  assert.equal(buildStarts, 2);
  const secondBuild = latestBuilds.get("editor-test-patch")!;
  secondBuild.status = "succeeded";
  secondBuild.stage = "preview";
  secondBuild.completedStages = ["fetch", "ground", "scene", "render", "preview"];
  secondBuild.previewUrl = "/api/editor/builds/11111111-1111-4111-8111-111111111111/preview.webp";
  secondBuild.previewDziUrl = '/api/editor/builds/11111111-1111-4111-8111-111111111111/preview.dzi';
  secondBuild.paintEstimate = { tiles: 2, windows: 8 };
  secondBuild.previewGrid = { tiles: [{x:-1,y:2},{x:0,y:2}], minX:-1,minY:2,tilePixels:2560,sourceKey:'a'.repeat(64) };
  activeBuild = null;
  pushBuildUpdates();
  assert.equal(await page.locator('#paint-style-dialog').isHidden(), true);
  assert.equal(await page.locator('#place-details #paint-style-panel').count(), 1, 'local painting style belongs to Details');
  await page.locator('#place-details summary').click();
  assert.equal(await page.locator('#paint-style-panel').isVisible(), false, 'collapsing Details hides the style button');
  await page.locator('#place-details summary').click();
  await page.locator('#paint-style-panel').click();
  await page.getByRole('dialog', { name: 'Local painting style', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#paint-style-dialog').isHidden(), true, 'style dialog supports Escape');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'paint-style-panel', 'closing restores focus to the style button');
  await page.locator('#paint-style-panel').click();
  await page.locator('#classify-area').click();
  await page.getByText('Analyzing local architecture and vegetation for Editor Test Patch…', { exact: true }).waitFor();
  const classified = latestBuilds.get('editor-test-patch')!;
  const localStyle: PaintStyle = { instructions: 'Low-rise detached houses; retain the rendered geometry.', evidence: ['OSM building=detached'], uncertainties: ['Roof material is not tagged'], suggestedCharacter: 'Unverified local palette: cream plaster.', geometryConstraints: ['Keep roof silhouettes and heights fixed.'] };
  styles.set('editor-test-patch', localStyle);
  classified.style = localStyle;
  classified.status = 'succeeded';
  classified.completedStages = ['classify'];
  activeBuild = null;
  pushBuildUpdates();
  await page.waitForFunction(() => (document.querySelector('#painting-instructions') as HTMLTextAreaElement).value.includes('Low-rise detached'));
  assert.match(await page.locator('#paint-style-evidence').textContent() ?? '', /building=detached/);
  assert.match(await page.locator('#paint-style-unknowns').textContent() ?? '', /not tagged/);
  assert.match(await page.locator('#painting-suggestions').inputValue(), /Unverified local palette/);
  assert.match(await page.locator('#paint-style-constraints').textContent() ?? '', /roof silhouettes/);
  await page.locator('#painting-instructions').fill('Detached homes with light stone facades; keep the exact geometry.');
  await page.locator('#painting-suggestions').fill('Plausible warm red roof surfaces and cream plaster; unverified.');
  assert.equal(await page.locator('#paint-preview').isDisabled(), true, 'unsaved style edits must not be ignored by painting');
  assert.equal(await page.locator('#build-area').isDisabled(), true, '3D builds also require the edited instructions to be saved');
  await page.locator('#save-paint-style').click();
  await page.waitForFunction(() => (document.querySelector('#save-paint-style') as HTMLButtonElement).disabled && !(document.querySelector('#paint-preview') as HTMLButtonElement).disabled);
  assert.match(styles.get('editor-test-patch')!.instructions, /light stone/);
  assert.match(styles.get('editor-test-patch')!.suggestedCharacter!, /warm red/);
  await page.getByRole('button', { name: 'Close painting style', exact: true }).click();
  assert.equal(await page.locator('#paint-style-dialog').isHidden(), true);
  assert.equal(await page.locator('#paint-mode').count(), 0, 'painting mode is only offered in the preview');
  assert.equal(await page.locator('#paint-area').count(), 0, 'painting actions are only offered in the preview');
  const previewResponse = page.waitForResponse("**/api/editor/builds/*/preview.dzi");
  await page.getByRole("button", { name: "View preview", exact: true }).click();
  await previewResponse;
  await page.getByRole("dialog", { name: "Editor Test Patch", exact: true }).waitFor();
  assert.equal(await page.locator('#codex-seat-status').count(), 0, 'seat status stays in the preview');
  assert.equal(await page.locator('#render-preview-dialog #refresh-codex-seat').isVisible(), true);
  await page.locator('#refresh-codex-seat').click();
  await page.locator('#preview-paint-mode').selectOption('final');
  await page.locator("#render-preview canvas").first().waitFor();
  assert.equal(await page.locator("#render-preview-error").isHidden(), true);
  assert.ok(previewRequests > 0);
  assert.match(await page.locator("#render-preview-credits").textContent() ?? "", /provided under COPERNICUS by the European Union and ESA; all rights reserved/);
  const tooltip = page.getByRole('tooltip');
  async function hoverArtwork(fraction = .25, vertical = .5) {
    const box = (await page.locator('#render-preview').boundingBox())!;
    const point = await page.evaluate(async ({ fraction, vertical }) => {
      const source = performance.getEntriesByType('resource').map(entry => entry.name).find(name => /\/openseadragon[^/]*\.js/.test(name))!;
      const osd = (await import(source)).default;
      const viewer = osd.getViewer(document.getElementById('render-preview'));
      const item = viewer.world.getItemAt(0), size = item.getContentSize();
      const point = viewer.viewport.pixelFromPoint(item.imageToViewportCoordinates(size.x * fraction, size.y * vertical), true);
      return { x: point.x, y: point.y };
    }, { fraction, vertical });
    await page.mouse.move(box.x + point.x, box.y + point.y);
    return box;
  }
  await page.waitForTimeout(400);
  const requestsBeforeHover = detailRequests.length;
  const detailBox = await hoverArtwork();
  await page.waitForTimeout(80);
  assert.equal(detailRequests.length, requestsBeforeHover, 'hover waits 200ms before a local lookup');
  await tooltip.waitFor();
  assert.match(await tooltip.textContent() ?? '', /Address: 7 Example Street/);
  assert.match(await tooltip.textContent() ?? '', /Levels: 2\nHeight: 8 m\nOSM way 42/);
  assert.match(await tooltip.textContent() ?? '', /<img src=x onerror=alert\(1\)>/);
  assert.match(await tooltip.textContent() ?? '', /Mapped businesses:\n• Aroma\n• Super-Pharm\n• <b>McDonald's<\/b>/);
  assert.equal((await tooltip.textContent() ?? '').match(/^• Aroma$/gm)?.length, 1, 'duplicate business names appear once');
  assert.match(await tooltip.textContent() ?? '', /\+ 1 more/);
  assert.equal(await tooltip.locator('b').count(), 0, 'business names are also plain text');
  assert.equal(await tooltip.locator('img').count(), 0, 'OSM text must not be interpreted as HTML');
  assert.doesNotMatch(await tooltip.textContent() ?? '', /latitude|longitude|coordinates|32\.064|34\.775/i);
  assert.equal(await page.locator('#render-preview').getAttribute('aria-describedby'), 'render-preview-help render-preview-tooltip');
  const requestPoint = detailRequests.at(-1)!;
  assert.equal(requestPoint.searchParams.get('source'), 'a'.repeat(64));
  assert.ok(Math.abs(Number(requestPoint.searchParams.get('x')) + 512) < 6, `2560px detail preview converts to negative global art x: ${requestPoint.search}`);
  assert.ok(Math.abs(Number(requestPoint.searchParams.get('y')) - 2560) < 6);
  assert.deepEqual([...requestPoint.searchParams.keys()].sort(), ['source', 'x', 'y']);
  const shownBox = (await tooltip.boundingBox())!;
  assert.ok(shownBox.x >= detailBox.x && shownBox.x + shownBox.width <= detailBox.x + detailBox.width);
  const beforeAnimation = detailRequests.length;
  await page.evaluate(async () => {
    const source = performance.getEntriesByType('resource').map(entry => entry.name).find(name => /\/openseadragon[^/]*\.js/.test(name))!;
    const osd = (await import(source)).default;
    const viewer = osd.getViewer(document.getElementById('render-preview'));
    (window as any).__previewAnimationDone = false;
    viewer.addOnceHandler('animation-finish', () => { (window as any).__previewAnimationDone = true; });
    viewer.viewport.zoomSpring.animationTime = 1;
    viewer.viewport.centerSpringX.animationTime = 1;
    viewer.viewport.centerSpringY.animationTime = 1;
    viewer.viewport.zoomBy(1.5);
    viewer.viewport.panBy(new osd.Point(.03, .02));
  });
  await page.waitForTimeout(70); await hoverArtwork(.3);
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => (window as any).__previewAnimationDone), false, 'fixture must still animate after the hover debounce');
  assert.equal(detailRequests.length, beforeAnimation, 'ongoing zoom/pan frames cancel hover requests');
  assert.equal(await tooltip.isHidden(), true, 'details stay hidden while the image moves');
  await page.waitForFunction(() => (window as any).__previewAnimationDone === true);
  await hoverArtwork(.31); await tooltip.waitFor();
  assert.ok(detailRequests.length > beforeAnimation, 'inspection resumes after the viewport settles');
  await page.getByRole('button', { name: 'Fit preview', exact: true }).click();
  await page.waitForTimeout(1200);
  detailMode = 'street'; await hoverArtwork(.26); await page.getByText('Nearby street', { exact: false }).waitFor();
  assert.match(await tooltip.textContent() ?? '', /Nearby street\nNearby Road/);
  detailMode = 'null'; await hoverArtwork(.27); await page.waitForTimeout(350); assert.equal(await tooltip.isHidden(), true);
  detailMode = 'stale'; await hoverArtwork(.28); await page.waitForTimeout(350); assert.equal(await tooltip.isHidden(), true);
  detailMode = 'held'; await hoverArtwork(.29);
  for (let n = 0; n < 40 && !releaseDetail; n++) await page.waitForTimeout(25);
  assert.ok(releaseDetail, 'stale response fixture must be in flight');
  await page.mouse.move(0, 0); releaseDetail!(); releaseDetail = undefined;
  await page.waitForTimeout(150); assert.equal(await tooltip.isHidden(), true, 'leaving discards an in-flight response');
  detailMode = 'building'; await hoverArtwork(.3); await tooltip.waitFor();
  await page.mouse.down(); assert.equal(await tooltip.isHidden(), true, 'pointer down hides details before dragging');
  const requestsBeforeDrag = detailRequests.length;
  await page.mouse.move(detailBox.x + detailBox.width * .35, detailBox.y + detailBox.height / 2, { steps: 8 });
  await page.waitForTimeout(300); assert.equal(detailRequests.length, requestsBeforeDrag, 'drag does not inspect buildings');
  await page.mouse.up();
  await page.getByRole("button", { name: "Fit preview", exact: true }).click();
  await page.locator('#paint-preview').click();
  await page.getByText('Painting Editor Test Patch · 0/4 windows… You can reload this page; painting continues.').first().waitFor();
  assert.equal(paintStarts, 1);
  assert.equal(await page.locator('#paint-preview').isDisabled(), true);
  assert.equal(await page.locator('#save').isDisabled(), true);
  await page.waitForFunction(() => (document.querySelector('#render-paint-progress') as HTMLProgressElement).value === 0);
  const viewport = () => page.evaluate(async () => {
    const source = performance.getEntriesByType('resource').map(entry => entry.name).find(name => /\/openseadragon[^/]*\.js/.test(name));
    if (!source) throw new Error('OpenSeadragon module was not loaded');
    const osd = (await import(source)).default;
    const viewer = osd.getViewer(document.getElementById('render-preview'));
    const center = viewer.viewport.getCenter();
    return { zoom: viewer.viewport.getZoom(), x: center.x, y: center.y };
  });
  const home = await viewport();
  await page.waitForFunction(() => document.querySelector('#render-preview canvas') !== null);
  assert.ok(previewTileRequests > 0, 'raw preview loads progressive image tiles');
  await page.locator('#render-zoom-in').click();
  await page.waitForTimeout(800);
  const frame = (await page.locator('#render-preview').boundingBox())!;
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);
  await page.mouse.down();
  await page.mouse.move(frame.x + frame.width / 2 + 80, frame.y + frame.height / 2 + 20, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  const zoomed = await viewport();
  assert.ok(zoomed.zoom > home.zoom, 'test must zoom away from the opening view');
  assert.notEqual(zoomed.x, home.x, 'test must pan away from the opening center');
  const painting = latestBuilds.get('editor-test-patch')!;
  const previewsBeforeUpdate = previewRequests;
  painting.codexUsage = { inputTokens: 2000, cachedInputTokens: 1600, outputTokens: 200 };
  painting.progress = { completed: 2, total: 4 };
  painting.previewVersion = 2;
  painting.log = 'Painting window 2/4';
  pushBuildUpdates();
  await page.waitForFunction(() => (document.querySelector('#render-paint-progress') as HTMLProgressElement).value === 2);
  assert.match(await page.locator('#preview-codex-usage').textContent() ?? '', /2,200 reported Codex tokens.*2,000 input \(1,600 cached\).*200 output/);
  assert.match(await page.locator('#preview-codex-seat-status').textContent() ?? '', /7d: 75.0% remaining/);
  for (let n = 0; n < 100 && previewRequests === previewsBeforeUpdate; n++) await page.waitForTimeout(50);
  assert.ok(previewRequests > previewsBeforeUpdate, 'an assembled tile refreshes the open preview');
  await page.waitForTimeout(400);
  assert.deepEqual(await viewport(), zoomed, 'replacing a preview preserves the zoomed viewport');
  assert.match(await page.locator('#render-paint-log').textContent() ?? '', /Painting window 2\/4/);
  assert.match(await page.locator('#render-preview-credits').textContent() ?? '', /Painted with AI/);
  // Closing/reloading must attach to painting rather than launch another run.
  await page.getByRole('button', { name: 'Close isometric preview', exact: true }).click();
  await page.reload();
  await page.locator('#place-details summary').click();
  await page.getByText('Painting Editor Test Patch · 2/4 windows… You can reload this page; painting continues.').first().waitFor();
  assert.equal(paintStarts, 1);
  assert.equal(await page.locator('#codex-usage').count(), 0, 'job usage stays in the preview');
  assert.match(await page.locator('#preview-codex-usage').textContent() ?? '', /2,200 reported Codex tokens/);
  await page.getByRole('button', { name: 'View preview', exact: true }).click();
  await page.locator('#render-preview canvas').first().waitFor();
  painting.status = 'failed';
  painting.message = 'Fixture image limit';
  activeBuild = null;
  pushBuildUpdates();
  await page.waitForFunction(() => !(document.querySelector('#paint-preview') as HTMLButtonElement).disabled);
  assert.equal(await page.locator('#paint-preview').textContent(), 'Resume painting');
  await page.getByRole("button", { name: "Close isometric preview", exact: true }).click();
  assert.match(await page.locator('#painting-instructions').inputValue(), /light stone/, 'reviewed instructions survive refresh');
  assert.match(await page.locator('#painting-suggestions').inputValue(), /warm red/, 'local-character edits survive refresh');
  assert.equal(await page.locator('#paint-image-price, #preview-paint-image-price').count(), 0, 'no manual price input');
  assert.equal(await page.locator('#paint-price, #raw-price').count(), 0, 'cost estimates stay in the preview');
  assert.match(await page.locator('#preview-paint-price').textContent() ?? '', /8 windows across 2 tiles.*~360,000 Codex tokens.*\$1.688/);
  assert.match(await page.locator('#preview-raw-price').textContent() ?? '', /2 tiles.*no image generation.*\$0.00/);
  for (const mode of ['draft'] as const) {
    await page.locator('#view-render').click();
    await page.locator('#preview-paint-mode').selectOption(mode);
    assert.match(await page.locator('#preview-paint-price').textContent() ?? '', /1 draft image.*~45,000 Codex tokens.*\$0.211/);
    const started = page.waitForResponse(response => new URL(response.url()).pathname === `/api/editor/builds/${mode}` && response.request().method() === 'POST');
    await page.locator('#paint-preview').click();
    await started;
    await page.getByRole('button', { name: 'Close isometric preview', exact: true }).click();
    const quick = latestBuilds.get('editor-test-patch')!;
    assert.equal(quick.mode, mode);
    assert.deepEqual(quick.progress, { completed: 0, total: 1 });
    quick.status = 'succeeded'; quick.completedStages = ['classify', 'paint', 'preview'];
    quick.progress = { completed: 1, total: 1 }; quick.previewVersion = 2;
    activeBuild = null; pushBuildUpdates();
    await page.getByRole('button', { name: 'View preview', exact: true }).click();
    await page.locator('#render-preview canvas').first().waitFor();
    assert.match(await page.locator('#render-preview-label').textContent() ?? '', /DRAFT AREA OVERVIEW/);
    assert.equal(await page.locator('#render-paint-progress').getAttribute('max'), '1');
    await page.getByRole('button', { name: 'Close isometric preview', exact: true }).click();
    await page.waitForFunction(() => !(document.querySelector('#paint-preview') as HTMLButtonElement).disabled);
  }
  const legacy = { ...latestBuilds.get('editor-test-patch')!, id: '88888888-8888-4888-8888-888888888888', mode: 'test' as const };
  latestBuilds.set('editor-test-patch', legacy); pushBuildUpdates();
  await page.waitForFunction(() => (document.querySelector('#preview-paint-mode') as HTMLSelectElement).value === 'tiles');
  assert.deepEqual(await page.locator('#preview-paint-mode option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)), ['draft', 'tiles', 'final']);
  await page.getByRole('button', { name: 'View preview', exact: true }).click();
  await page.locator('#render-preview canvas').first().waitFor();
  await page.getByRole('button', { name: 'Close isometric preview', exact: true }).click();
  assert.equal(await page.locator('#paint-area').count(), 0, 'selected-tile painting stays in the preview');
  await page.locator('#view-render').click();
  await page.waitForFunction(() => document.querySelectorAll('.paint-tile').length === 2);
  assert.equal(await page.locator('#paint-preview').isVisible(), true);
  assert.equal(await page.locator('#paint-preview').isDisabled(), true);
  await page.waitForTimeout(400);
  await hoverArtwork(.25); await tooltip.waitFor();
  assert.ok(Math.abs(Number(detailRequests.at(-1)!.searchParams.get('x')) + 512) < 6, 'selected mixed preview uses the same global art coordinates');
  const firstTile = page.locator('.paint-tile').first();
  const tileBox = (await firstTile.boundingBox())!;
  await page.mouse.click(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2);
  await page.getByText('1 tile selected', {exact:true}).waitFor();
  assert.match(await page.locator('#preview-paint-price').textContent() ?? '', /1 selected tile.*~45,000 Codex tokens.*\$0.211/);
  await page.mouse.move(tileBox.x + 50, tileBox.y + 50); await page.mouse.down();
  await page.mouse.move(tileBox.x + 100, tileBox.y + 70, {steps:8}); await page.mouse.up();
  assert.equal(await page.locator('#tile-selection-count').textContent(), '1 tile selected', 'dragging pans without changing selection');
  await page.locator('.paint-tile').nth(1).focus(); await page.keyboard.press('Enter');
  assert.equal(await page.locator('#tile-selection-count').textContent(), '2 tiles selected');
  assert.match(await page.locator('#preview-paint-price').textContent() ?? '', /2 selected tiles.*~90,000 Codex tokens.*\$0.422/);
  await page.locator('#clear-paint-tiles').click();
  assert.match(await page.locator('#preview-paint-price').textContent() ?? '', /0 selected tiles.*~0 Codex tokens.*\$0.00/);
  assert.equal(await page.locator('#paint-preview').isDisabled(), true);
  await firstTile.focus(); await page.keyboard.press('Enter');
  if (process.env.EDITOR_SELECTION_SCREENSHOT) await page.locator('#render-preview-dialog').screenshot({path:process.env.EDITOR_SELECTION_SCREENSHOT});
  const selectedStart = page.waitForResponse(response => new URL(response.url()).pathname === '/api/editor/builds/tiles' && response.request().method() === 'POST');
  await page.locator('#paint-preview').click(); await selectedStart;
  const selectedJob = latestBuilds.get('editor-test-patch')!;
  assert.equal(selectedJob.mode, 'tiles');
  assert.equal(await page.locator('#paint-preview').isDisabled(), true);
  await page.waitForTimeout(500);
  const selectedViewport = await viewport();
  selectedJob.status = 'succeeded'; selectedJob.progress = {completed:1,total:1}; selectedJob.previewVersion = 2;
  selectedJob.previewGrid = { ...selectedJob.previewGrid!, tilePixels: 1024 };
  failPreviewReplacement = true;
  selectedJob.previewDziUrl = `/api/editor/builds/${selectedJob.id}/preview-v2.dzi`; activeBuild = null; pushBuildUpdates();
  await page.locator('#render-preview-error').waitFor();
  const requestsAfterFailedReplacement = detailRequests.length, previewsAfterFailure = previewRequests;
  await hoverArtwork(.15, .25); await page.waitForTimeout(350);
  assert.equal(await tooltip.isHidden(), true, 'old image must not use a new grid after replacement fails');
  assert.equal(detailRequests.length, requestsAfterFailedReplacement, 'failed replacement disables inspection');
  assert.equal(previewRequests, previewsAfterFailure, 'failed replacement must not start a retry loop');
  const retainedWidth = await page.evaluate(async () => {
    const source = performance.getEntriesByType('resource').map(entry => entry.name).find(name => /\/openseadragon[^/]*\.js/.test(name))!;
    const osd = (await import(source)).default;
    return osd.getViewer(document.getElementById('render-preview')).world.getItemAt(0).getContentSize().x;
  });
  assert.equal(retainedWidth, 5120, 'failure preserves the previously displayed image');
  failPreviewReplacement = false; selectedJob.previewVersion = 3;
  selectedJob.previewDziUrl = `/api/editor/builds/${selectedJob.id}/preview-v3.dzi`; pushBuildUpdates();
  await page.locator('#render-preview-error').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !(document.querySelector('#paint-preview') as HTMLButtonElement).disabled);
  await page.waitForTimeout(500);
  const updatedViewport = await viewport();
  assert.equal(await page.locator('#build-status').isHidden(), true, 'painting completion stays off the main screen');
  assert.match(await page.locator('#render-preview-status').textContent() ?? '', /Selected tile painting is ready · 1\/1 tiles/);
  for (const key of ['zoom', 'x', 'y'] as const) assert.ok(Math.abs(updatedViewport[key] - selectedViewport[key]) < 1e-12, 'versioned mixed tile updates preserve pan and zoom');
  assert.match(await page.locator('#render-preview-label').textContent() ?? '', /SELECTED TILES/);
  await hoverArtwork(.25); await tooltip.waitFor();
  assert.ok(Math.abs(Number(detailRequests.at(-1)!.searchParams.get('x')) + 512) < 6, '1024px mixed preview uses the same global art coordinates');
  if (process.env.EDITOR_DETAILS_SCREENSHOT) await page.locator('#render-preview-dialog').screenshot({ path: process.env.EDITOR_DETAILS_SCREENSHOT });
  await page.locator('#preview-paint-mode').selectOption('draft');
  await page.getByRole('button', {name:'Close isometric preview',exact:true}).click();
  const buildsBeforeLoad = buildStarts, loadsBefore = osmRequests;
  failOsm = false; holdOsm = true;
  await page.locator('#load-osm').click();
  await page.getByText('Downloading fresh OSM data for Editor Test Patch…', { exact: true }).waitFor();
  assert.equal(await page.locator('#load-osm').isDisabled(), true, 'prevent duplicate loads');
  assert.equal(await page.locator('#build-area').isDisabled(), true, 'loading and building cannot overlap');
  assert.equal(await page.locator('#properties').evaluate(e => (e as HTMLElement).inert), true);
  await page.waitForFunction(() => (document.querySelector('#load-osm') as HTMLButtonElement).disabled);
  while (!releaseOsm) await page.waitForTimeout(10);
  holdOsm = false; releaseOsm();
  await page.getByText('2 features loaded', { exact: false }).waitFor();
  assert.equal(osmRequests, loadsBefore + 1);
  assert.equal(buildStarts, buildsBeforeLoad, 'loading data does not automatically render');
  assert.equal(await page.locator('#build-area').isDisabled(), false);
  await page.locator("#region-item button").click();
  await page.locator('#properties input[name="title"]').fill("Unsaved conflicting title");
  const external = await store.snapshot();
  external.world.regions["editor-test-region"].title = "External edit";
  await store.save(external.world, external.revision);
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await page.getByText("Configuration changed on disk. Reload before saving.", { exact: true }).waitFor();
  assert.equal((await store.snapshot()).world.regions["editor-test-region"].title, "External edit");
  assert.equal(await page.getByText("Unsaved changes", { exact: true }).isVisible(), true);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1440, height: 1000 });
  if (process.env.EDITOR_SCREENSHOT) await page.screenshot({ path: process.env.EDITOR_SCREENSHOT });
  assert.deepEqual(errors, []);
  assert.equal(buildStatusGets, 0, "build updates must use SSE, not status polling");
  const original = JSON.parse(await readFile(new URL("../../shared/src/world.json", import.meta.url), "utf8"));
  assert.deepEqual(original, WORLD, "Browser tests must not modify real configuration");
  console.log("PASS: SSE updates/reconnection/no polling, build controls/reload/retry/preview/credits, search, selection, drawing, OSM inspection and save conflicts; real configuration unchanged.");
} finally {
  await browser.close();
  if (eventServer) { eventServer.closeAllConnections(); await new Promise<void>(resolve => eventServer!.close(() => resolve())); }
  await rm(root, { recursive: true, force: true });
}
