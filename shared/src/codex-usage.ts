export type CodexUsage = { inputTokens: number; cachedInputTokens: number; outputTokens: number };

export function parseCodexUsage(value: unknown): CodexUsage | undefined {
  if (!value || typeof value !== 'object') return;
  const { inputTokens, cachedInputTokens, outputTokens } = value as CodexUsage;
  if (![inputTokens, cachedInputTokens, outputTokens].every(n => Number.isSafeInteger(n) && n >= 0) || cachedInputTokens > inputTokens) return;
  return { inputTokens, cachedInputTokens, outputTokens };
}
