import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { codexPath } from '../../pipeline/src/paint-codex.ts';

type Window = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null };
export type CodexSeat = { checkedAt: string; limits: { name: string; windows: Window[] }[] };

export function parseSeatLimits(value: unknown): CodexSeat['limits'] {
  const window = (value: unknown): Window[] => {
    if (!value || typeof value !== 'object') return [];
    const v = value as Record<string, unknown>;
    if (typeof v.usedPercent !== 'number' || !Number.isFinite(v.usedPercent) || v.usedPercent < 0) return [];
    return [{ usedPercent: Math.min(100, v.usedPercent), windowDurationMins: typeof v.windowDurationMins === 'number' && Number.isSafeInteger(v.windowDurationMins) && v.windowDurationMins > 0 ? v.windowDurationMins : null,
      resetsAt: typeof v.resetsAt === 'number' && Number.isSafeInteger(v.resetsAt) && v.resetsAt > 0 && v.resetsAt < 8640000000000 ? v.resetsAt : null }];
  };
  if (!value || typeof value !== 'object') return [];
  const v = value as Record<string, unknown>;
  const rows = v.rateLimitsByLimitId && typeof v.rateLimitsByLimitId === 'object' ? Object.values(v.rateLimitsByLimitId) : [v.rateLimits];
  return rows.flatMap(row => {
    if (!row || typeof row !== 'object') return [];
    const r = row as Record<string, unknown>, windows = [...window(r.primary), ...window(r.secondary)];
    const name = [r.limitName, r.normalModelSlug, r.limitId].find(n => typeof n === 'string' && n.length > 0 && n.length <= 100);
    return windows.length ? [{ name: typeof name === 'string' ? name : 'Codex', windows }] : [];
  });
}

/** Read-only account request through Codex; credentials never enter the editor response. */
export function readCodexSeat(executable = codexPath()): Promise<CodexSeat> {
  return new Promise(resolve => {
    const child = spawn(executable, ['app-server', '--listen', 'stdio://'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout });
    let finished = false;
    const finish = (limits: CodexSeat['limits'] = []) => {
      if (finished) return;
      finished = true; clearTimeout(timer); lines.close(); child.stdin.end(); child.kill();
      resolve({ checkedAt: new Date().toISOString(), limits });
    };
    const timer = setTimeout(() => finish(), 10000);
    const send = (value: unknown) => child.stdin.write(JSON.stringify(value) + '\n');
    child.on('error', () => finish()); child.on('close', () => finish()); child.stdin.on('error', () => finish());
    lines.on('line', line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.id === 0) {
        if (event.error) { finish(); return; }
        send({ method: 'initialized' }); send({ id: 1, method: 'account/rateLimits/read' });
      } else if (event.id === 1) finish(parseSeatLimits(event.result));
    });
    send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'isometricworld', version: '1.0.0' } } });
  });
}
