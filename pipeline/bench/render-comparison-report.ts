/** Summarize already measured output; does not render or contact any service. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { renderSettings } from '../src/render-settings.ts';

const root = resolve(import.meta.dirname, '../..');
const out = join(root, 'data/editor/render-comparison');
const read = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const measured = await read(join(out, 'results.json'));
const labels: Record<string, string> = { chrome: 'Chrome (browser baseline)', 'node-canvas': 'Node + Cairo (OpenGL)', 'skia-canvas': 'Node + Skia (OpenGL)', 'chrome-no-msaa': 'Chrome (MSAA off control)', 'node-canvas-metal': 'Node + Cairo (Metal)', 'skia-canvas-metal': 'Node + Skia (Metal)' };
const groups = [
  { id: 'opengl', suffix: '', variants: ['chrome', 'node-canvas', 'skia-canvas'] },
  { id: 'metal', suffix: '-metal', variants: ['chrome', 'node-canvas-metal', 'skia-canvas-metal'] },
].filter(group => group.variants.every(variant => measured.results.some((row: any) => row.variant === variant)));
const nativeVariants = Object.keys(labels).filter(variant => variant.startsWith('node-') || variant.startsWith('skia-')).filter(variant => measured.results.some((row: any) => row.variant === variant));
const defaultGroup = groups.find(group => group.id === 'metal') ?? groups[0];
const crops: Record<string, { left: number; top: number; width: number; height: number }> = {
  commercial: { left: 250, top: 500, width: 650, height: 650 },
  residential: { left: 850, top: 650, width: 1000, height: 1000 },
  vegetation: { left: 1800, top: 0, width: 760, height: 760 },
};
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
for (const result of measured.results) {
  assert.ok(!result.failed, `backend failed: ${result.variant}`);
  const warm = result.timings.filter((row: any) => row.round > 0);
  assert.equal(warm.length, 15);
  result.sampledPeakProcessTreeRssMiB ??= result.peakProcessTreeRssMiB;
  result.peakProcessTreeRssMiB = Math.max(result.sampledPeakProcessTreeRssMiB, result.nodeMaxRssKiB / 1024);
  result.summary = { meanTileMs: mean(warm.map((row: any) => row.ms)), firstTileEstimateMs: result.startupFromSpawnMs + result.timings[0].ms, perSceneMs: Object.fromEntries(measured.cases.map((scene: any) => [scene.id, mean(warm.filter((row: any) => row.scene === scene.id).map((row: any) => row.ms))])) };
}
const packages = await Promise.all(['gl', 'canvas', 'skia-canvas'].map(async name => {
  const pkg = await read(join(out, 'deps/node_modules', name, 'package.json'));
  return { name, version: pkg.version, license: pkg.license };
}));
measured.packages = packages;
measured.method = { workers: 1, rounds: 6, warmupRounds: 1, supersampling: 2, sharpCache: false, rssSampleIntervalMs: 100, rssNote: 'Sum RSS of worker and descendants, floored by Node worker resourceUsage high-water mark. Shared pages may be counted more than once; GPU memory is not fully measured.', chromeVersion: '158.0.8127.37', skiaCanvasDefaultEngine: 'GPU / Metal / Apple M1 Max', date: '2026-11-21' };
await writeFile(join(out, 'results.json'), JSON.stringify(measured, null, 2));

const metrics = [];
for (const size of [1024, 2560]) for (const variant of nativeVariants) for (const scene of measured.cases) {
  const image = (backend: string, pass: string) => join(out, `${backend}-${size}`, `${scene.id}-${pass}.png`);
  const browser = await sharp(image('chrome', 'color')).removeAlpha().raw().toBuffer();
  const node = await sharp(image(variant, 'color')).removeAlpha().raw().toBuffer();
  assert.equal(browser.length, node.length);
  let absolute = 0, squared = 0;
  for (let i = 0; i < browser.length; i++) { const delta = Math.abs(browser[i] - node[i]); absolute += delta; squared += delta * delta; }
  const heightA = await sharp(image('chrome', 'height')).ensureAlpha().raw().toBuffer();
  const heightB = await sharp(image(variant, 'height')).ensureAlpha().raw().toBuffer();
  let exact = 0, within1cm = 0, maxCm = 0, masks = 0;
  for (let i = 0; i < heightA.length; i += 4) {
    if (!!heightA[i + 3] !== !!heightB[i + 3]) masks++;
    const delta = Math.abs(heightA[i] * 256 + heightA[i + 1] - heightB[i] * 256 - heightB[i + 1]);
    if (delta === 0) exact++;
    if (delta <= 1) within1cm++;
    maxCm = Math.max(maxCm, delta);
  }
  const signsA = await sharp(image('chrome', 'signs')).ensureAlpha().raw().toBuffer();
  const signsB = await sharp(image(variant, 'signs')).ensureAlpha().raw().toBuffer();
  let intersection = 0, union = 0;
  for (let i = 3; i < signsA.length; i += 4) { const a = signsA[i] > 10, b = signsB[i] > 10; if (a || b) union++; if (a && b) intersection++; }
  metrics.push({ size, variant, scene: scene.id, colorMAE: absolute / browser.length, colorRMSE: Math.sqrt(squared / browser.length), heightExactPct: exact / (heightA.length / 4) * 100, heightWithin1cmPct: within1cm / (heightA.length / 4) * 100, heightMaxCm: maxCm, heightMaskMismatch: masks, signMaskIoU: union ? intersection / union : null });
}
await writeFile(join(out, 'image-metrics.json'), JSON.stringify(metrics, null, 2));

for (const group of groups) for (const scene of measured.cases) for (const view of ['overview', 'detail']) {
  const layers = [];
  const size = view === 'overview' ? 1024 : 2560;
  const names = [];
  for (const [index, variant] of group.variants.entries()) {
    const input = join(out, `${variant}-${size}`, `${scene.id}-color.png`);
    let pipeline = sharp(input);
    if (view === 'detail') pipeline = pipeline.extract(crops[scene.id]);
    const png = await pipeline.resize(480, 480).png().toBuffer();
    layers.push({ input: png, left: 20 + index * 500, top: 75 });
    const timing = measured.results.find((row: any) => row.variant === variant && row.size === size).summary.perSceneMs[scene.id];
    names.push(`<text x="${20 + index * 500}" y="58" font-size="17">${escape(labels[variant])} · ${(timing / 1000).toFixed(2)} s/tile</text>`);
  }
  const caption = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1520" height="665"><g font-family="Arial,sans-serif" fill="#293d34"><text x="20" y="28" font-size="23">${escape(scene.title)} · Node ${group.id === 'metal' ? 'Metal' : 'OpenGL'} · ${size} px ${view === 'detail' ? 'detail crop' : 'full tile'}</text>${names.join('')}<text x="20" y="585" font-size="12">Identical source scene, camera and 2× supersampling. Time is warm end-to-end rendering, all passes and PNG encoding.</text><text x="20" y="607" font-size="13">Map data © OpenStreetMap contributors · Terrain: Copernicus DEM</text><text x="20" y="629" font-size="12">© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS</text><text x="20" y="647" font-size="12">by the European Union and ESA; all rights reserved.</text></g></svg>`);
  await sharp({ create: { width: 1520, height: 665, channels: 3, background: '#f8f6ef' } }).composite([...layers, { input: caption, left: 0, top: 0 }]).png().toFile(join(out, `${scene.id}${group.suffix}-${view}.png`));
}

const table = measured.results.toSorted((a: any, b: any) => a.size - b.size || Object.keys(labels).indexOf(a.variant) - Object.keys(labels).indexOf(b.variant)).map((row: any) => [labels[row.variant], row.size, (row.summary.meanTileMs / 1000).toFixed(3), (row.startupFromSpawnMs / 1000).toFixed(2), (row.summary.firstTileEstimateMs / 1000).toFixed(2), Math.round(row.peakProcessTreeRssMiB)]);
const quality = metrics.map(row => [labels[row.variant], row.size, row.scene, row.colorMAE.toFixed(3), row.colorRMSE.toFixed(3), row.heightExactPct.toFixed(4) + '%', row.heightMaxCm]);
const limitations = [
  'One worker, three cached Kohav Yair scenes, one ordered run per backend/resolution, five measured rounds after warming each scene once. Timings are indicative, not a statistically powered full-city benchmark. The editor, viewer and user applications stayed running.',
  'Startup is from process spawn until the graphics runtime and terrain data are ready; it excludes the first tile and shader compilation. First-tile latency is estimated as runtime-ready time plus the first tile (including shader warmup). Package installation and bundling are excluded. Driver/disk caches were not purged.',
  'Tile time includes geometry creation, Canvas ground painting, texture upload, colour/height/lettering passes, GPU readback/data transfer and PNG resize/encoding. It excludes reading scene JSON and writing final files. Detail builds also encode standard 1024 px painter inputs.',
  'RSS includes the Node worker and Chrome descendants, sampled every 100 ms and floored by the Node worker high-water mark. Shared memory can be counted more than once; this is not total GPU VRAM or unique physical memory. Short process-tree peaks can be missed.',
  'The gl RC forces multisample antialiasing off, while production Chrome enables it. Both use 2× supersampling. The additional Chrome control disables multisample antialiasing. The RC reports a WebGL 1.0 version string even with its WebGL2 context enabled; the current three.js r187 shaders and required methods worked in these tests.',
  'The original Node runs used ANGLE on Apple M1 Max/OpenGL 4.1. The added runs set ANGLE_DEFAULT_PLATFORM=metal, with the underlying driver checked and required to report Metal. Chrome used ANGLE/Metal throughout. Original OpenGL results and images are retained; Metal is a later run, not an interleaved paired experiment. Skia Canvas used its default GPU/Metal engine. Node adapters copy canvas pixels into WebGL and use sharp for PNG capture; further optimization is possible but was not measured. Fonts and edge rasterization can differ. Sign-mask overlap measures board geometry, not lettering correctness.',
  'node-canvas emitted a macOS duplicate GNotificationCenterDelegate warning from its GLib/GIO library and sharp/libvips. No crash occurred, but this is a compatibility concern. gl is a release candidate; this experiment does not establish production reliability.',
  'The original comparison runs performed no network map downloads, AI painting, source-image replacement, publishing, production dependency edits or dev-server stops. The later Skia integration adds pinned native dependencies; all validation renders remain isolated and no artwork or publication state was replaced.',
];
const maintenance = [
  ['node-canvas', '3.2.3', 'Project since 2010; upstream activity checked 21 Nov 2026', 'https://github.com/Automattic/node-canvas'],
  ['Skia Canvas', '4.0.1', 'Project since 2020; stable release and upstream activity 14 Nov 2026', 'https://github.com/samizdatco/skia-canvas'],
  ['headless-gl', '9.0.0-rc.10', 'Project since 2013; stable 8.x does not supply the required WebGL2 path; RC published 10 Apr 2026, upstream active 5 Nov 2026', 'https://github.com/stackgl/headless-gl'],
];
const metalChangeRows = measured.results.filter((row: any) => row.variant.endsWith('-metal')).map((row: any) => {
  const old = measured.results.find((candidate: any) => candidate.variant === row.variant.replace('-metal', '') && candidate.size === row.size);
  const percent = (row.summary.meanTileMs / old.summary.meanTileMs - 1) * 100;
  return [row.variant.startsWith('node-canvas') ? 'Cairo' : 'Skia Canvas', row.size, (old.summary.meanTileMs / 1000).toFixed(3), (row.summary.meanTileMs / 1000).toFixed(3), `${Math.abs(percent).toFixed(1)}% ${percent < 0 ? 'faster' : 'slower'}`, Math.round(old.peakProcessTreeRssMiB), Math.round(row.peakProcessTreeRssMiB)];
});
const heightMax = Math.max(...metrics.map(row => row.heightMaxCm));
const heightMaskPixels = metrics.reduce((sum, row) => sum + row.heightMaskMismatch, 0);
let introduction = `Updated with explicit Node Metal measurements. Both Canvas implementations rendered all examples successfully with Metal, but Metal was slower than OpenGL in this run at both resolutions. The earlier OpenGL runs are retained for comparison. Maximum height difference against Chrome: ${heightMax} cm; height-mask differences: ${heightMaskPixels} pixels across the comparisons. See the measured Metal-versus-OpenGL changes below.`;
const mdTable = (header: string[], rows: unknown[][]) => `| ${header.join(' | ')} |\n| ${header.map(() => '---').join(' | ')} |\n${rows.map(row => `| ${row.join(' | ')} |`).join('\n')}`;
const capacity = existsSync(join(out, 'concurrency.json')) ? await read(join(out, 'concurrency.json')) : undefined;
const capacityHeader = ['Backend', 'Workers', 'Tiles/s', 'Speedup', 'Mean tile (s)', 'Peak RSS (GiB)', 'Min memory headroom', 'System swap-out (MiB)'];
const swapOutMiB = (row: any) => { const count = (text: string) => Number(text.match(/Swapouts:\s+(\d+)/)?.[1]); return (count(row.after.vm) - count(row.before.vm)) * 16384 / 1024 ** 2; };
const capacityRows = (capacity?.results ?? []).toSorted((a: any, b: any) => a.variant.localeCompare(b.variant) || a.workers - b.workers).map((row: any) => {
  const single = capacity.results.find((base: any) => base.variant === row.variant && base.workers === 1);
  return [labels[row.variant], row.workers, row.tilesPerSecond?.toFixed(2) ?? 'stopped', row.tilesPerSecond ? (row.tilesPerSecond / single.tilesPerSecond).toFixed(2) + '×' : row.stopReason, row.meanTileSeconds?.toFixed(2), (row.peakRssMiB / 1024).toFixed(2), row.minFreePct + '%', Math.round(swapOutMiB(row))];
});
const capacityNote = 'M1 Max has one 24-core GPU and 64 GiB unified memory. Independent processes share that GPU. At 2560 px and 2× supersampling, every worker warms all three cached scenes, waits at a shared barrier, then renders 15 measured tiles. Throughput is total tiles divided by elapsed wall time from release to the last tile, including final output writes. Each worker retains an independent graphics context. Sampled process-tree RSS is summed every second, so short peaks can be missed and shared pages can be counted twice. Headroom is macOS memory_pressure free percentage, not literal unused RAM. Runs stop above 24 GiB renderer RSS or below 15% headroom. Tests are sequential and short; thermal behavior over hours and full-city diversity remain unmeasured. Swap-out is the system-wide VM counter delta at 16 KiB per page; background applications can contribute. Existing swap use is not counted as new swap-out. Full snapshots, swap usage and VM counters are in concurrency.json.';
const capacityWinners = [...new Set<string>((capacity?.results ?? []).map((row: any) => row.variant))].map(variant => {
  const rows = capacity.results.filter((row: any) => row.variant === variant && row.tilesPerSecond);
  const best = Math.max(...rows.map((row: any) => row.tilesPerSecond));
  const recommended = rows.find((row: any) => row.tilesPerSecond >= best * 0.95);
  return `${labels[variant]}: ${recommended.workers} workers reach ${(recommended.tilesPerSecond).toFixed(2)} tiles/s, within 5% of the best measured throughput.`;
});
const pages = existsSync(join(out, 'page-capacity.json')) ? await read(join(out, 'page-capacity.json')) : undefined;
const pageHeader = ['Browser pages (-j)', 'Tiles/s', 'Speedup', '96 tiles (s)', 'Peak RSS (GiB)', 'Min memory headroom', 'System swap-out (MiB)'];
const pageRows = (pages?.results ?? []).map((row: any) => [row.workers, row.tilesPerSecond?.toFixed(2) ?? 'stopped', row.tilesPerSecond ? (row.tilesPerSecond / pages.results[0].tilesPerSecond).toFixed(2) + '×' : row.failure, row.seconds.toFixed(1), (row.peakRssMiB / 1024).toFixed(2), row.minFreePct + '%', Math.round(row.swapOutMiB)]);
const pageNote = 'Exercises a copy of the original Chrome render.ts scheduler: one Chrome browser, separate page contexts, one Node coordinator and the production PNG/write path. The prepared bundle path, tile list and output directories are substituted; each page writes to its own directory to avoid collisions from repeated tile names. The same three cached scenes repeat for 96 tiles at each page count, at 2560 px and 2× supersampling. Wall time includes browser/page startup, compilation, PNG encoding, writes and shutdown; there is no excluded warmup. Outputs and manifest remain in the isolated benchmark directory. These measurements map to the existing -j setting more closely than the independent-process experiment below. Input repetition, background load, sequential ordering and short runs limit generalization.';
const pageBest = pages?.results.filter((row: any) => row.tilesPerSecond).reduce((best: any, row: any) => row.tilesPerSecond > best.tilesPerSecond ? row : best);
const pageEfficient = pages?.results.find((row: any) => row.tilesPerSecond >= pageBest.tilesPerSecond * 0.95);
const pageRecommendation = pageBest ? `The historical Chrome scheduler peaked at -j ${pageBest.workers}: ${pageBest.tilesPerSecond.toFixed(2)} tiles/s, ${(pageBest.tilesPerSecond / pages.results[0].tilesPerSecond).toFixed(2)}× one page, at ${(pageBest.peakRssMiB / 1024).toFixed(2)} GiB sampled process RSS. Recommended Chrome balance: -j ${pageEfficient.workers} delivers ${pageEfficient.tilesPerSecond.toFixed(2)} tiles/s (within 5% of the measured peak) at ${(pageEfficient.peakRssMiB / 1024).toFixed(2)} GiB RSS.` : '';
if (pages) introduction = 'Updated with parallel rendering capacity measurements. ' + pageRecommendation + ' Original browser/Node, Metal/OpenGL and image comparisons are retained below.';
const pageMarkdown = pages ? `\n\n## Historical Chrome parallel pages\n\n${pageRecommendation}\n\n${mdTable(pageHeader, pageRows)}\n\n${pageNote}\n\n[Raw page capacity measurements](${join(out, 'page-capacity.json')})\n\nReproduce: \`node --import tsx pipeline/bench/render-page-capacity.ts\`.` : '';
const capacityMarkdown = capacity ? `\n\n## Parallel render capacity\n\n${capacityWinners.join(' ')}\n\n${mdTable(capacityHeader, capacityRows)}\n\n${capacityNote}\n\n[Raw capacity measurements](${join(out, 'concurrency.json')})\n\nReproduce: \`node --import tsx pipeline/bench/render-concurrency.ts\`, then append \`--extend\` for the 16-worker native trials. These historical trials did not change production settings; the integrated defaults are described above.` : '';
const cpu = existsSync(join(out, 'cpu-tuning.json')) ? await read(join(out, 'cpu-tuning.json')) : undefined;
const production = existsSync(join(out, 'skia-production.json')) ? await read(join(out, 'skia-production.json')) : undefined;
const defaults = renderSettings({}, {});
const cpuHeader = ['Profile', 'PNG threads / worker', 'Skia threads', 'libuv threads', 'Warm tiles/s', 'Peak RSS GiB'];
const cpuRows = (cpu?.results ?? []).map((row: any) => [row.profile.id, row.effective.sharpThreads, row.effective.skiaThreads, row.effective.uvThreads, row.tilesPerSecond.toFixed(2), (row.peakRssMiB / 1024).toFixed(2)]);
const productionHeader = ['Production run', 'PNG threads / worker', '96 tiles (s)', 'Tiles/s', 'Peak RSS GiB'];
const productionRows = (production?.results ?? []).filter((row: any) => row.id.startsWith('clean-')).map((row: any) => [row.id, row.threads, row.seconds.toFixed(2), row.tilesPerSecond.toFixed(2), (row.peakRssMiB / 1024).toFixed(2)]);
const cpuDescription = `Skia is now the CLI/editor default. On this machine the bounded default is ${defaults.workers} persistent workers with ${defaults.threads} libvips PNG threads per worker. Skia and libuv pools default to one thread each; standard environment overrides remain available. The operating system places threads on CPU cores. Workers initialize once per job, reuse their graphics context and write the same colour, height and lettering outputs. Explicit fallback: --backend chrome. Override process count with -j or RENDER_WORKERS and PNG threads with --cpu-threads or RENDER_CPU_THREADS. Existing renders are not automatically rebuilt.`;
const cpuMethod = 'First table: eight Skia/OpenGL processes, the same three cached scenes as the original warm benchmark, one warmup plus five measured rounds per scene. Profiles are sequential, with background applications left running; default uses the library thread counts observed in the runtime. Second table: the actual production worker and file-writing path on 96 unique cached Kohav Yair tiles, including startup, all five PNG writes per tile and shutdown. Only final clean-* runs are used for timing conclusions; earlier follow-up runs overlapped regression tests and remain in the raw data for transparency. No regression tests ran concurrently with clean-* runs. These short samples do not establish a universal optimum or sustained thermal behavior. PNG output equality is checked across CPU settings for every tile and pass.';
const cpuVerification = production?.verification?.byteIdentical ? `Verified ${production.verification.filesCompared} PNG comparisons: all five output passes were byte-identical across CPU settings. Integrated output also matches the original Skia comparison pixels in all three example scenes.` : '';
const cpuMarkdown = cpu ? `\n\n## Enabled Skia and CPU tuning\n\n${cpuDescription}\n\n${mdTable(cpuHeader,cpuRows)}\n\n${productionRows.length ? mdTable(productionHeader,productionRows) : ''}\n\n${cpuMethod}\n\n${cpuVerification}\n\n[CPU measurements](${join(out,'cpu-tuning.json')}) · [Production path measurements](${join(out,'skia-production.json')})\n\nThread-pool documentation: [Skia Canvas](https://skia-canvas.org/getting-started#multithreading), [sharp](https://sharp.pixelplumbing.com/performance/#parallelism-and-concurrency).\n\nReproduce: \`node --import tsx pipeline/bench/render-cpu-tuning.ts\`; \`node --import tsx pipeline/bench/render-skia-production.ts\`, then \`--followup\` and \`--clean\`. All output is isolated under the report directory.` : '';
if (cpu) introduction = cpuDescription + ' Original browser/Node and capacity comparisons are retained below as historical measurements, before this integration and CPU tuning.';
const markdown = `# Browser versus Node rendering — 21 November 2026\n\n${introduction}\n\nHardware: Apple M1 Max, 64 GiB RAM, 10 logical CPUs, macOS arm64; Node ${measured.hardware.node}; Chrome 158.0.8127.37; three.js 0.187.0.\n\n${cpuMarkdown}\n\n## Original single-worker speed and memory\n\n${mdTable(['Backend', 'Output px', 'Mean warm tile (s)', 'Runtime ready (s)', 'First tile estimate (s)', 'Peak RSS (MiB)'], table)}\n\nTimes cover all three passes and encoding. Peak RSS is an estimate of process memory, not total GPU memory. See limitations below.\n\n## Metal versus OpenGL\n\n${mdTable(['Canvas', 'px', 'OpenGL tile (s)', 'Metal tile (s)', 'Metal change', 'OpenGL RSS MiB', 'Metal RSS MiB'], metalChangeRows)}${pageMarkdown}${capacityMarkdown}\n\n## Examples · ${defaultGroup.id}\n\n${measured.cases.map((scene: any) => `### ${scene.title}\n\n![${scene.title}](${join(out, `${scene.id}${defaultGroup.suffix}-detail.png`)})\n\n[Full-tile comparison](${join(out, `${scene.id}${defaultGroup.suffix}-overview.png`)})`).join('\n\n')}\n\n## Image agreement against production Chrome\n\nColour errors are in 8-bit RGB channel units (0–255). Height agreement is measured separately, before any painting.\n\n${mdTable(['Backend', 'px', 'Scene', 'RGB mean error', 'RGB RMSE', 'Exact height pixels', 'Max height error (cm)'], quality)}\n\n## Package choice and maintenance\n\n${maintenance.map(([name, version, note, url]) => `- [${name}](${url}) ${version}: ${note}.`).join('\n')}\n\nInstalled licences: ${packages.map(pkg => `${pkg.name}: ${pkg.license}`).join('; ')}. Dependencies are isolated under data/editor/render-comparison/deps.\n\n## Method and limits\n\n${limitations.map(note => `- ${note}`).join('\n')}\n\n## Reproduce\n\nRun from the repository root:\n\n\`\`\`sh\nnpm install --prefix data/editor/render-comparison/deps --no-audit --no-fund gl@9.0.0-rc.10 canvas@3.2.3 skia-canvas@4.0.1\nnode --import tsx pipeline/bench/render-comparison.ts\n# To add only Metal rows to an existing report: append --metal above.\nnode --import tsx pipeline/bench/render-comparison-report.ts\n\`\`\`\n\n[Raw measurements](${join(out, 'results.json')}) · [Image metrics](${join(out, 'image-metrics.json')})\n`;
await writeFile(join(out, 'report.md'), markdown);
const htmlTable = (header: string[], rows: unknown[][]) => `<div class="scroll"><table><thead><tr>${header.map(cell => `<th>${escape(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${escape(String(cell))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
await writeFile(join(out, 'report.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Browser vs Node rendering</title><style>body{font:16px/1.6 system-ui;background:#f8f6ef;color:#293d34;max-width:1500px;margin:36px auto;padding:0 20px}h1,h2{line-height:1.2}a{color:#37694c}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;background:#fffdf7}th,td{text-align:left;padding:10px;border-bottom:1px solid #d6ddcf;white-space:nowrap}th{background:#e4ebdf}img{width:100%;height:auto;border:1px solid #d6ddcf}select{font:inherit;padding:7px}li{margin:9px 0}details{margin:24px 0}summary{cursor:pointer;font-weight:600}.note{color:#617060}</style><h1>Browser versus Node rendering</h1><p>Measured on your Apple M1 Max · 64 GiB · 21 November 2026. ${escape(introduction)}</p>${cpu ? `<h2>Enabled Skia and CPU tuning</h2>${htmlTable(cpuHeader,cpuRows)}${productionRows.length ? `<h3>Production path · final clean runs</h3>${htmlTable(productionHeader,productionRows)}` : ''}<p>${escape(cpuMethod)}</p><p>${escape(cpuVerification)}</p><p><a href="cpu-tuning.json">Raw CPU measurements</a> · <a href="skia-production.json">Raw production measurements</a> · <a href="https://skia-canvas.org/getting-started#multithreading">Skia thread pools</a> · <a href="https://sharp.pixelplumbing.com/performance/#parallelism-and-concurrency">sharp thread pools</a></p>` : ''}<h2>Original single-worker speed and memory</h2>${htmlTable(['Backend','Output px','Mean warm tile (s)','Runtime ready (s)','First tile estimate (s)','Peak RSS (MiB)'],table)}<p class="note">One worker; 2× supersampling; three scenes; five measured rounds after warmup. RSS is process memory, not total GPU memory.</p><h2>Metal versus OpenGL</h2>${htmlTable(['Canvas','px','OpenGL tile (s)','Metal tile (s)','Metal change','OpenGL RSS MiB','Metal RSS MiB'],metalChangeRows)}${pages ? `<h2>Historical Chrome parallel pages</h2><p>${escape(pageRecommendation)}</p>${htmlTable(pageHeader, pageRows)}<p>${escape(pageNote)}</p><p><a href="page-capacity.json">Raw page capacity measurements</a></p>` : ''}${capacity ? `<h2>Parallel render capacity</h2><p>${escape(capacityWinners.join(' '))}</p>${htmlTable(capacityHeader, capacityRows)}<p>${escape(capacityNote)}</p><p><a href="concurrency.json">Raw capacity measurements</a> · Historical capacity trial; integrated Skia defaults are described above.</p>` : ''}<h2>Compare identical scenes</h2><label for="backend">Node backend </label><select id="backend">${groups.map(group=>`<option value="${group.id}" ${group.id === defaultGroup.id ? 'selected' : ''}>${group.id === 'metal' ? 'Metal' : 'OpenGL (earlier run)'}</option>`).join('')}</select> <label for="view">View </label><select id="view"><option value="detail">2560 px detail crops</option><option value="overview">1024 px full tiles</option></select>${measured.cases.map((scene: any) => `<section><h3>${escape(scene.title)}</h3><a class="example" data-scene="${scene.id}" href="${scene.id}${defaultGroup.suffix}-detail.png"><img alt="${escape(scene.title)}: Chrome, Node Cairo and Node Skia side by side" src="${scene.id}${defaultGroup.suffix}-detail.png" loading="lazy"></a></section>`).join('')}<details><summary>Pixel and height agreement</summary>${htmlTable(['Backend','px','Scene','RGB mean error','RGB RMSE','Exact height pixels','Max height error (cm)'],quality)}</details><details><summary>Package choice and maintenance</summary><ul>${maintenance.map(([name,version,note,url])=>`<li><a href="${url}">${name}</a> ${version}: ${escape(note)}</li>`).join('')}</ul></details><details open><summary>Method and limits</summary><ul>${limitations.map(note=>`<li>${escape(note)}</li>`).join('')}</ul></details><p><a href="results.json">Raw measurements</a> · <a href="image-metrics.json">Image metrics</a> · <a href="report.md">Markdown report and reproduction steps</a></p><script>function updateImages(){for(const link of document.querySelectorAll('.example')){const suffix=document.getElementById('backend').value==='metal'?'-metal':'';const file=link.dataset.scene+suffix+'-'+document.getElementById('view').value+'.png';link.href=file;link.querySelector('img').src=file}}document.getElementById('view').addEventListener('change',updateImages);document.getElementById('backend').addEventListener('change',updateImages)</script></html>`);
console.log(`Report: ${join(out, 'report.html')}`);
console.log(mdTable(['Backend', 'px', 'Mean warm seconds', 'Runtime ready seconds', 'First tile estimate seconds', 'Peak RSS MiB'], table));
