import { createHash } from 'node:crypto';
import { constants, closeSync, lstatSync, openSync, readSync, renameSync } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const manifestLimit = 16_384;
const portableName = /^(?!(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$))[\w-]+(?:\.[\w-]+)*$/i;
const posixModes = process.platform !== 'win32';

async function directory(path) {
  const created = await mkdir(path).then(() => true, error => {
    if (error.code !== 'EEXIST') throw error;
    return false;
  });
  if (!(await lstat(path)).isDirectory()) throw new Error('The Android origin must use real directories.');
  if (created && posixModes) {
    const folder = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const mode = (await folder.stat()).mode & 0o7777;
      const servedMode = mode | 0o055;
      if (servedMode !== mode) await folder.chmod(servedMode);
    } finally { await folder.close(); }
  }
  return path;
}

async function originPath(origin, pathname) {
  const names = pathname.slice(1).split('/');
  if (!pathname.startsWith('/') || names.some(name => !portableName.test(name))) {
    throw new Error('The Android origin requires a portable file path without percent-encoded characters.');
  }
  const root = await realpath(await directory(resolve(origin)));
  let folder = root;
  for (const part of names.slice(0, -1)) folder = await directory(join(folder, part));
  return { root, destination: join(folder, names.at(-1)) };
}

async function verifiedStoredAsset(file, verify) {
  if (!(await lstat(file)).isFile()) throw new Error('The staged APK must be a regular file.');
  await verify(file);
}

export async function stageAndroidOriginAsset({ origin, pathname, source, verify }) {
  const { destination } = await originPath(origin, pathname);
  const scratch = await mkdtemp(join(dirname(destination), '.muster-upload-'));
  try {
    const temporary = join(scratch, 'asset.apk');
    await copyFile(source, temporary, constants.COPYFILE_EXCL);
    await chmod(temporary, 0o644);
    await verifiedStoredAsset(temporary, verify);
    const output = await open(temporary, 'r+');
    try { await output.sync(); }
    finally { await output.close(); }
    // Publish the complete file without ever replacing an occupied URL.
    try { await link(temporary, destination); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await verifiedStoredAsset(destination, verify);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return destination;
}

function currentManifest(file) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile() || info.size > manifestLimit) throw new Error('The current Android manifest must be a bounded regular file.');
  const descriptor = openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(manifestLimit + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(descriptor, bytes, length, bytes.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length > manifestLimit) throw new Error('The current Android manifest exceeds its size limit.');
    return bytes.subarray(0, length);
  } finally { closeSync(descriptor); }
}

async function writeSyncedManifest(file, manifest, mode) {
  const output = await open(file, 'wx', mode);
  try {
    await output.writeFile(manifest);
    if (posixModes) await output.chmod(mode);
    await output.sync();
  } finally { await output.close(); }
}

const reservationPath = (destination, pathname) =>
  join(dirname(destination), `.muster-version-${createHash('sha256').update(pathname).digest('hex')}.jws`);

function matchesPrevious(current, previous) {
  return previous === null ? current === null : current?.equals(previous);
}

export async function activateAndroidOrigin({ origin, pathname, apkPath, manifest, previous, versionCode, readVersionCode, verify, sibling }) {
  const { root, destination } = await originPath(origin, pathname);
  const { destination: asset } = await originPath(root, apkPath);
  const siblingFile = sibling && (await originPath(root, sibling.pathname)).destination;
  if (siblingFile === destination) throw new Error('Android channel paths must use different manifests.');
  await verifiedStoredAsset(asset, verify);
  const reservation = reservationPath(destination, pathname);
  const scratch = await mkdtemp(join(dirname(destination), '.muster-activation-'));
  try {
    const temporary = join(scratch, 'latest.jws');
    const temporaryReservation = join(scratch, 'version.jws');
    await writeSyncedManifest(temporary, manifest, 0o644);
    await writeSyncedManifest(temporaryReservation, manifest, 0o600);

    // The OS releases the SQLite write lock if the command is interrupted.
    // Only bounded, synchronous manifest operations run while holding it.
    const { DatabaseSync } = await import('node:sqlite');
    const lockFile = join(root, '.muster-activation.sqlite');
    const lockInfo = lstatSync(lockFile, { throwIfNoEntry: false });
    if (lockInfo && !lockInfo.isFile()) throw new Error('The Android origin lock must be a regular file.');
    const lock = new DatabaseSync(lockFile, { timeout: 5_000 });
    try {
      lock.exec('BEGIN IMMEDIATE');
      const current = currentManifest(destination);
      const reserved = currentManifest(reservation);
      const reservedVersion = reserved ? readVersionCode(reserved) : 0;
      const alreadyLive = current?.equals(manifest);
      const sameReservation = reserved?.equals(manifest);
      const restoring = sameReservation && (!current || readVersionCode(current) < versionCode);
      if (!alreadyLive && !restoring && !matchesPrevious(current, previous)) {
        throw new Error('The current channel has changed. Plan again before activating this release.');
      }
      if (versionCode < reservedVersion || (versionCode === reservedVersion && !sameReservation)) {
        throw new Error(`Android version code has already been reserved through ${reservedVersion}. Restore the original approved release before planning again.`);
      }
      if (siblingFile && !alreadyLive && !restoring) {
        const siblingHead = currentManifest(siblingFile);
        if (!matchesPrevious(siblingHead, sibling.previous)) {
          throw new Error('The sibling Android channel has changed. Plan again before activating this release.');
        }
        const siblingReserved = currentManifest(reservationPath(siblingFile, sibling.pathname));
        if (siblingReserved && versionCode <= readVersionCode(siblingReserved)) {
          throw new Error('The sibling Android channel already reserved this version code. Restore its approved release before planning again.');
        }
      }
      // Reserve the exact signed bytes first. If the process stops before the
      // public rename, the same reviewed release can safely finish activation.
      if (!sameReservation) renameSync(temporaryReservation, reservation);
      const repairPublicMode = alreadyLive && posixModes && (lstatSync(destination).mode & 0o444) !== 0o444;
      if (!alreadyLive || repairPublicMode) renameSync(temporary, destination);
    } finally { lock.close(); }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return destination;
}
