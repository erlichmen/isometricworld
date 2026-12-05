import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderSettings } from '../src/render-settings.ts';
const machine = { cpus: 10, memory: 64 * 1024 ** 3 };

test('Skia defaults bound process count by CPU and memory, with explicit overrides', () => {
  assert.deepEqual(renderSettings({}, {}, machine), { backend: 'skia', workers: 8, threads: 4 });
  assert.equal(renderSettings({ backend: 'chrome' }, {}, machine).workers, 4);
  assert.equal(renderSettings({}, {}, { cpus: 2, memory: 8 * 1024 ** 3 }).workers, 1);
  assert.deepEqual(renderSettings({ j: '6', 'cpu-threads': '2' }, { RENDER_WORKERS: '4', RENDER_CPU_THREADS: '1' }, machine), { backend: 'skia', workers: 6, threads: 2 });
  assert.equal(renderSettings({}, { RENDER_BACKEND: 'chrome', RENDER_WORKERS: '2' }, machine).workers, 2);
});

test('invalid renderer and CPU settings fail instead of spawning excessive workers', () => {
  for (const j of ['0', '17', '1.5', 'NaN']) assert.throws(() => renderSettings({ j }, {}, machine), /integer/);
  for (const threads of ['0', '17', '2.1', 'NaN']) assert.throws(() => renderSettings({ 'cpu-threads': threads }, {}, machine), /integer/);
  assert.throws(() => renderSettings({ backend: 'other' }, {}, machine), /backend/);
  assert.throws(() => renderSettings({}, { SKIA_CANVAS_THREADS: '0' }, machine), /SKIA_CANVAS_THREADS/);
  assert.throws(() => renderSettings({}, { UV_THREADPOOL_SIZE: '999' }, machine), /UV_THREADPOOL_SIZE/);
});
