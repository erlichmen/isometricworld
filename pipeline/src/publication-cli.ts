import { createInterface } from 'node:readline/promises';
import { BuildManager } from '../../editor/server/builds.ts';
import { ROOT } from './paths.ts';
import { deployPublication, preparePublication, readPublication } from './publication.ts';

export async function publishStatic(args: string[], root = ROOT) {
  const deploying = args.includes('--deploy');
  const values = args.filter(argument => !argument.startsWith('--'));
  if (values.length > 1) throw new Error('Pass exactly one region or publication identifier');
  const value = values[0];
  if (!value) throw new Error(deploying ? 'Pass a prepared publication id: npm run deploy -- <id>' : 'Pass a saved region: npm run publish -- <region> [--prepare-only]');
  const allowed = ['--deploy', '--prepare-only', '--yes'];
  if (args.some(argument => argument.startsWith('--') && !allowed.includes(argument))) throw new Error('Unknown publication option');
  if (deploying && args.includes('--prepare-only')) throw new Error('--deploy and --prepare-only cannot be combined');
  const manager = new BuildManager(root);
  await manager.withSaveLock(async () => {
    const publication = deploying ? await readPublication(root, value) : await preparePublication(root, value, console.log);
    console.log(`Prepared ${publication.id}: ${publication.path}, ${publication.files}/20000 files`);
    console.log(`Preview: npx wrangler dev --assets ${publication.directory}/site`);
    if (args.includes('--prepare-only')) return;
    if (!args.includes('--yes')) {
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try { if (!/^y(es)?$/i.test((await terminal.question('Deploy this publication? [y/N] ')).trim())) return; }
      finally { terminal.close(); }
    }
    const deployed = await deployPublication(root, publication.id, console.log);
    console.log(`Published ${deployed.url}`);
  });
}
