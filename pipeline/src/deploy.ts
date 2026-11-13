/**
 * Build/deploy the shared viewer Worker; region publication is a separate operation.
 */
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { BuildManager } from "../../editor/server/builds.ts";
import { ROOT } from "./paths.ts";

export async function deployWorker(options: {
  yes: boolean; domain?: string; confirm: () => Promise<boolean>;
  run: (command: string, args: string[], env?: NodeJS.ProcessEnv) => number;
}, root = ROOT): Promise<number> {
  if (!options.yes && !await options.confirm()) return 0;
  const builds = new BuildManager(root), lock = await builds.acquirePublicationLock();
  try {
    const built = options.run('npm', ['run', 'build'], { ...process.env, SHARED_WORKER_BUILD: '1', STATIC_PUBLICATION_DIR: undefined });
    if (built !== 0) return built;
    return options.run('npx', ['wrangler', 'deploy', ...(options.domain ? ['--domain', options.domain] : [])]);
  } finally { await builds.release(lock.token); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--yes')) throw new Error('Usage: npm run deploy -- [--yes] (publishing a region uses npm run publish)');
  process.exitCode = await deployWorker({
    yes: args.includes('--yes'), domain: process.env.SITE_DOMAIN,
    confirm: async () => {
      const input = createInterface({ input: process.stdin, output: process.stdout });
      try { return /^y(?:es)?$/i.test((await input.question('Deploy the shared viewer Worker to Cloudflare? [y/N] ')).trim()); }
      finally { input.close(); }
    },
    run: (command, commandArgs, env = process.env) => {
      const result = spawnSync(command, commandArgs, { cwd: ROOT, stdio: 'inherit', env });
      if (result.error) throw result.error;
      return result.status ?? 1;
    },
  });
}
