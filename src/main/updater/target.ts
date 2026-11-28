import path from 'node:path';

export type UpdateTarget = 'nsis' | 'mac' | 'appimage' | 'deb';

export function selectUpdateTarget({ platform, packaged, dev, appImage, packageType }: {
  platform: NodeJS.Platform;
  packaged: boolean;
  dev: boolean;
  appImage?: string;
  packageType?: string;
}): UpdateTarget | null {
  if (!packaged && !dev) return null;
  if (platform === 'win32') return 'nsis';
  if (platform === 'darwin') return 'mac';
  if (platform !== 'linux') return null;
  if (appImage && path.posix.isAbsolute(appImage)) return 'appimage';
  return packageType?.trim() === 'deb' ? 'deb' : null;
}
