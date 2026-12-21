import { lstat, mkdtemp, readdir, rm, rmdir } from 'node:fs/promises';
import { isAbsolute, join, parse, resolve } from 'node:path';

const active = new Set<string>();
const prefix = 'timeverse-evidence-';

// Each worker needs a dedicated, persistent, private root owned by the service.
async function checkRoot(root: string) {
  if (!isAbsolute(root) || resolve(root) === parse(root).root) throw new Error('Unsafe evidence root');
  const info = await lstat(root);
  if (!info.isDirectory() || (process.getuid &&
      (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) {
    throw new Error('Expected a private evidence directory');
  }
}

export async function createTempUpload(root: string) {
  await checkRoot(root);
  const directory = await mkdtemp(join(root, prefix));
  active.add(directory);
  return directory;
}

export async function cleanup(directory: string) {
  if (!active.has(directory)) return;
  try {
    await rm(join(directory, 'upload'), { force: true });
    await rmdir(directory);
  } catch {
    console.error('Evidence temporary file cleanup failed');
  } finally {
    active.delete(directory);
  }
}

// Run at startup and periodically. Never recursively remove a stale directory.
export async function sweepStaleUploads(root: string, ageMs = 24 * 60 * 60 * 1000) {
  if (!Number.isSafeInteger(ageMs) || ageMs < 60_000) throw new Error('Unsafe cleanup age');
  await checkRoot(root);
  const cutoff = Date.now() - ageMs;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^timeverse-evidence-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    const directory = join(root, entry.name);
    if (active.has(directory)) continue;
    try {
      const info = await lstat(directory);
      if (!info.isDirectory() || info.mtimeMs >= cutoff) continue;
      const files = await readdir(directory);
      if (files.length === 1 && files[0] === 'upload') {
        const path = join(directory, 'upload');
        const file = await lstat(path);
        if (!file.isFile() || file.mtimeMs >= cutoff) continue;
        await rm(path);
      } else if (files.length) continue;
      await rmdir(directory);
    } catch {
      console.error('Stale evidence cleanup failed');
    }
  }
}
