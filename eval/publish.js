// Write-then-rename: a reader never sees a half-written result file, and a crash leaves the previous file intact.
import { rename, writeFile } from 'node:fs/promises';

export async function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, file);
}
