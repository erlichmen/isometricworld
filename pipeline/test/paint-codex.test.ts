import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codex, codexPath } from "../src/paint-codex.ts";

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }, script: string) {
  const directory = await mkdtemp(join(tmpdir(), "paint-codex-"));
  const executable = join(directory, "fake-codex");
  await writeFile(executable, `#!${process.execPath}\n${script}`, { mode: 0o755 });
  for (const image of ['input.png', 'height.png', 'style.png', 'trees.png']) await writeFile(join(directory, image), `fixture ${image}`);
  const previous = process.env.CODEX_PATH;
  process.env.CODEX_PATH = executable;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEX_PATH;
    else process.env.CODEX_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, executable };
}

test("painting uses the selected CLI and preserves the four images, sandbox and stdin prompt", async t => {
  const f = await fixture(t, `
let prompt='';process.stdin.on('data',chunk=>prompt+=chunk);
process.stdin.on('end',()=>{const fs=require('node:fs');const args=process.argv.slice(2);for(let i=0;i<args.length;i++)if(args[i]==='-i')fs.readFileSync(args[++i]);console.log(JSON.stringify({args,prompt,cwd:process.cwd()}));});
`);
  assert.equal(codexPath(), f.executable);
  const log = await codex(f.directory, "Paint this exact geometry");
  assert.deepEqual(JSON.parse(log), {
    args: ["exec", "--skip-git-repo-check", "-s", "workspace-write", "-C", f.directory, "-i", join(f.directory, "input.png"), "-i", join(f.directory, "height.png"), "-i", join(f.directory, "style.png"), "-i", join(f.directory, "trees.png"), "-"],
    prompt: "Paint this exact geometry",
    cwd: await realpath(f.directory),
  });
  assert.equal((await readFile(join(f.directory, "codex.log"), "utf8")).trim(), log);
});

test("unsupported models fail immediately with the underlying error instead of retrying blindly", async t => {
  const f = await fixture(t, `process.stdin.resume();console.error('ERROR: {"code":"model_not_found","message":"The model is not supported when using Codex with a ChatGPT account."}');process.exitCode=1;`);
  await assert.rejects(codex(f.directory, "paint"), /Codex cannot start painting[\s\S]*model_not_found/);
});

test("classification selects only raw images and requests structured output without changing model settings", async t => {
  const f = await fixture(t, `process.stdin.resume();console.log(JSON.stringify(process.argv.slice(2)));`);
  const args = JSON.parse(await codex(f.directory, "classify", { images: ["input.png", "height.png"], outputSchema: "schema.json", output: "result.json" }));
  assert.deepEqual(args, ["exec", "--skip-git-repo-check", "-s", "workspace-write", "-C", f.directory,
    "-i", join(f.directory, "input.png"), "-i", join(f.directory, "height.png"), "--output-schema", join(f.directory, "schema.json"), "-o", join(f.directory, "result.json"), "-"]);
});

test("usage limits remain available to the painter's existing pause and retry handling", async t => {
  const f = await fixture(t, `process.stdin.resume();console.error('Usage limit reached. Try again in 5 minutes.');process.exitCode=1;`);
  assert.match(await codex(f.directory, "paint"), /Usage limit reached/);
});

test("a missing CLI reports its executable path without an unhandled child-process error", async t => {
  const f = await fixture(t, "");
  process.env.CODEX_PATH = join(f.directory, "missing-codex");
  await assert.rejects(codex(f.directory, "paint"), /Could not start Codex.*missing-codex/);
});

test('missing image inputs fail before launching Codex', async t => {
  const f = await fixture(t, `process.stdin.resume();console.log('should not run');`);
  await rm(join(f.directory, 'height.png'));
  await assert.rejects(codex(f.directory, 'paint'), /height.png/);
  await assert.rejects(readFile(join(f.directory, 'codex.log')));
});
