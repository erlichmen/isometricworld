import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../pipeline/src/paths.ts';

export function terraformEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  if (!account || !/^[a-f0-9]{32}$/.test(account)) throw new Error('Set CLOUDFLARE_ACCOUNT_ID in the root .env first.');
  const token = env.CLOUDFLARE_API_TOKEN || env.TF_VAR_api_token;
  if (!token?.trim()) throw new Error('Terraform requires CLOUDFLARE_API_TOKEN in the root .env (Workers: Admin; R2 Storage and Notifications: Edit). Workers Scripts (Legacy): Edit also works. Wrangler login tokens are not accepted by the Terraform provider.');
  return { ...env, TF_VAR_account_id: account, TF_VAR_api_token: token.trim(), TF_LOG: '', TF_LOG_PROVIDER: '', TF_LOG_CORE: '' };
}

export function runInfra(args: string[]) {
  const command = args[0];
  if (!['init', 'fmt', 'validate', 'plan', 'apply', 'import', 'output'].includes(command)) throw new Error('Usage: npm run infra -- <init|fmt|validate|plan|apply|import|output> [Terraform options]');
  const env = ['init', 'fmt', 'validate'].includes(command) ? process.env : terraformEnvironment(process.env);
  const result = spawnSync('terraform', [`-chdir=${join(ROOT, 'infra')}`, ...args], { cwd: ROOT, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = runInfra(process.argv.slice(2)); }
  catch (error) { console.error((error as Error).message); process.exitCode = 1; }
}
