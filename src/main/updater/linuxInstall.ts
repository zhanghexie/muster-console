import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PRODUCT_PACKAGE_NAME } from '../../shared/productIdentity';

/** Stage next to the running image so replacement is one filesystem operation. */
export function replaceAppImage(running: string, downloaded: string): string {
  const destination = fs.realpathSync(running);
  const existing = fs.statSync(destination);
  if (!existing.isFile() || !(existing.mode & 0o111)) {
    throw new Error('The running AppImage must be an executable file.');
  }
  const staging = fs.mkdtempSync(path.join(path.dirname(destination), '.muster-update-'));
  try {
    const nextImage = path.join(staging, 'AppImage');
    fs.copyFileSync(downloaded, nextImage, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(nextImage, existing.mode & 0o777);
    fs.renameSync(nextImage, destination);
    return destination;
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); }
    catch (error) { console.warn('[updater] could not clean AppImage staging directory:', error); }
  }
}

type ReadPackage = (command: string, args: string[]) => string;

function readPackage(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8', timeout: 10_000 });
}

export function readDebUpdateVersion(installer: string, releaseVersion: string, read = readPackage): string {
  const fields = read('/usr/bin/dpkg-deb', ['--field', installer, 'Package', 'Version']);
  const name = /^Package: (\S+)$/m.exec(fields)?.[1];
  const version = /^Version: (\S+)$/m.exec(fields)?.[1];
  if (name !== PRODUCT_PACKAGE_NAME || !version) throw new Error('The downloaded deb does not identify a Muster Console update.');
  const upstreamVersion = releaseVersion.replaceAll('-', '~');
  if (version !== upstreamVersion && !version.startsWith(`${upstreamVersion}-`)) {
    throw new Error('The downloaded deb version does not match the release.');
  }
  return version;
}

export function verifyDebInstalled(version: string, read: ReadPackage = readPackage): void {
  const result = read('/usr/bin/dpkg-query', ['--show', '--showformat=${db:Status-Status}\n${Version}', PRODUCT_PACKAGE_NAME]);
  if (result.trim() !== `installed\n${version}`) {
    throw new Error('The package manager did not install the downloaded Muster Console version.');
  }
}
