import fs from 'node:fs';
import { stat, readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parse, stringify } from 'yaml';

const expected = [
  { directory: 'windows', channel: 'latest.yml', extensions: ['.exe'], blockmap: '.exe' },
  { directory: 'macos-x64', channel: 'latest-mac.yml', extensions: ['.zip', '.dmg'], arch: 'x64', blockmap: '.zip' },
  { directory: 'macos-arm64', channel: 'latest-mac.yml', extensions: ['.zip', '.dmg'], arch: 'arm64', blockmap: '.zip' },
  { directory: 'linux', channel: 'latest-linux.yml', extensions: ['.appimage', '.deb'] }
];

export async function hashFile(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

/** Verify each job's files in isolation before creating the public channel files. */
export async function prepareReleaseUpdateFeed(root, version) {
  const channels = new Map();
  const artifacts = [];
  const names = new Set();
  for (const { directory, channel, extensions, arch, blockmap } of expected) {
    const dir = path.join(root, directory);
    const source = await readFile(path.join(dir, channel), 'utf8');
    const info = parse(source);
    const label = `${directory}/${channel}`;
    if (info?.version !== version || !Array.isArray(info.files) || !info.files.length) {
      throw new Error(`${label} must describe version ${version} and list its files.`);
    }
    const listed = new Set();
    for (const asset of info.files) {
      const name = asset?.url;
      const ext = typeof name === 'string' ? path.extname(name).toLowerCase() : '';
      if (typeof name !== 'string' || !/^[a-zA-Z0-9_.-]+$/.test(name) || !extensions.includes(ext) ||
          listed.has(ext) || names.has(name) || (arch && !name.endsWith(`-${arch}${ext}`))) {
        throw new Error(`${label} has an unexpected or duplicate asset: ${name}`);
      }
      const file = path.join(dir, name);
      const details = await stat(file);
      if (!details.isFile() || !details.size || (asset.size != null && asset.size !== details.size) ||
          asset.sha512 !== await hashFile(file, 'sha512', 'base64')) {
        throw new Error(`${label} does not match the size or SHA-512 of ${name}.`);
      }
      listed.add(ext);
      names.add(name);
      artifacts.push(file);
      const map = `${file}.blockmap`;
      if (ext === blockmap) {
        const mapDetails = await stat(map);
        if (!mapDetails.isFile() || !mapDetails.size) throw new Error(`${name} has an invalid blockmap.`);
        artifacts.push(map);
      }
    }
    // Some builder versions omit DMG from the update manifest. It is still a release installer.
    if (arch && !listed.has('.dmg')) {
      const dmg = (await readdir(dir)).filter(name => name.endsWith(`-${arch}.dmg`));
      if (dmg.length === 1) {
        listed.add('.dmg');
        artifacts.push(path.join(dir, dmg[0]));
      }
    }
    if (extensions.some(ext => !listed.has(ext))) {
      throw new Error(`${label} is missing expected release assets (${extensions.join(', ')}).`);
    }
    const existing = channels.get(channel);
    if (existing) existing.files.push(...info.files);
    else channels.set(channel, info);
  }
  for (const [filename, info] of channels) {
    const first = info.files.find(file => file.url.endsWith('.zip')) ?? info.files[0];
    const file = path.join(root, filename);
    await writeFile(file, stringify({ ...info, path: first.url, sha512: first.sha512 }));
    artifacts.push(file);
  }
  return artifacts.sort();
}
