import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

/** Lossless, in-place optimization of staged publication files. */
export async function optimizePng(file: string) {
  try {
    await execute(process.env.OXIPNG_PATH || 'oxipng', ['-o', '4', '--threads', '1', '--quiet', file]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Oxipng is required for lossless publications. Install it with brew install oxipng, or set OXIPNG_PATH.');
    throw error;
  }
}
