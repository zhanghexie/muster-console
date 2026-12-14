import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { languages, mobile } from './scenes.mjs';
import { fail, copy, repo } from './media.mjs';
import sharp from 'sharp';

async function record(folder) {
  const {
    MUSTER_PROMO_AVD: avd,
    MUSTER_PROMO_DEVICE: serial,
    MUSTER_PROMO_PORT: port = '5037',
  } = process.env;
  if (!/^emulator-\d+$/.test(serial ?? '') || !avd || !/^\d+$/.test(port))
    fail('Set MUSTER_PROMO_AVD and MUSTER_PROMO_DEVICE to an isolated demo AVD (emulator-N).');
  const base = ['-P', port, '-s', serial];
  const adb = (...params) => execFileSync('adb', [...base, ...params], { maxBuffer: 16 * 1024 * 1024 });
  if (adb('emu', 'avd', 'name').toString().split(/\r?\n/)[0] !== avd)
    fail('Unexpected AVD. Check the emulator and port.');
  if (!adb('shell', 'wm', 'size').toString().trim().endsWith('1080x2400'))
    fail('Use a 1080×2400 portrait demo AVD.');
  for (const lang of languages) {
    const result = adb(
      'shell',
      'am',
      'start',
      '-S',
      '-W',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      'muster-mobile://preview/' + lang,
      '-n',
      'com.muster.mobile/.MainActivity'
    );
    if (!/Status: ok/.test(result.toString())) fail('Start the demo APK on the isolated AVD first.');
    const frame = (name) =>
      fs.writeFileSync(path.join(folder, lang + '-' + name + '.png'), adb('exec-out', 'screencap', '-p'));
    const tap = (x, y) => adb('shell', 'input', 'tap', String(x), String(y));
    await wait(2500);
    frame('recent');
    const movie = '/data/local/tmp/muster-promo-' + Date.now() + '.mp4';
    const recording = promisify(execFile)('adb', [
      ...base,
      'shell',
      'screenrecord',
      '--time-limit',
      '9',
      '--bit-rate',
      '12000000',
      '--size',
      '1080x2400',
      movie,
    ]).then(
      () => null,
      (e) => e
    );
    await wait(1650);
    tap(867, 2239);
    await wait(1350);
    frame('board');
    await wait(400);
    tap(541, 779);
    await wait(2100);
    tap(540, 1764);
    await wait(3400);
    const error = await recording;
    if (error) throw error;
    frame('answer');
    adb('pull', movie, path.join(folder, lang + '.mp4'));
    adb('shell', 'rm', movie);
  }
}

export async function phone(job, input) {
  const work = fs.mkdtempSync(path.join(job, 'phone-'));
  const folder = input === '--record' ? work : path.resolve(input);
  if (input === '--record') await record(folder);
  const ready = path.join(work, 'ready');
  for (const lang of languages) {
    const movie = path.join(folder, lang + '.mp4');
    const { frames, streams } = JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height:frame=best_effort_timestamp_time',
        '-of',
        'json',
        movie,
      ])
    );
    if (streams[0]?.width !== 1080 || streams[0]?.height !== 2400 || frames.length < 2)
      fail('Expected a 1080×2400 recording: ' + movie);
    const out = path.join(ready, lang + '-phone');
    fs.mkdirSync(out, { recursive: true });
    execFileSync('ffmpeg', [
      '-nostdin',
      '-loglevel',
      'error',
      '-i',
      movie,
      '-vf',
      'scale=540:-2:flags=bicubic',
      '-enc_time_base',
      '1:1000',
      '-fps_mode',
      'passthrough',
      '-start_number',
      '0',
      path.join(work, lang + '-%06d.png'),
    ]);
    const timestamps = frames.map((f) => Number(f.best_effort_timestamp_time));
    for (const [i, time] of timestamps.entries()) {
      const ms = Math.round(1000 * (time - timestamps[0]));
      const name = path.join(out, String(ms).padStart(5, '0') + '.png');
      if (!Number.isFinite(ms) || ms < 0 || fs.existsSync(name)) fail('Check frame timestamps for ' + movie);
      fs.renameSync(path.join(work, lang + '-' + String(i).padStart(6, '0') + '.png'), name);
    }
    for (const key of mobile) {
      const file = path.join(folder, lang + '-' + key.slice(7) + '.png');
      const { width, height } = await sharp(file).metadata();
      if (width !== 1080 || height !== 2400) fail('Expected a 1080×2400 screenshot: ' + file);
      copy(file, path.join(ready, 'readme', lang, key + '.png'));
    }
  }
  return ready;
}

// Keep the release application and its installed packages untouched.
export function preparePhone(job) {
  const base = path.join(job, 'android-demo');
  if (fs.existsSync(base)) fail('This job already has a demo project: ' + base);
  const files = [
    'build/icon.png',
    'packages/mobile-protocol',
    'src/shared',
    'src/renderer/src/assets/workspaces',
    ...[
      'assets',
      'src',
      'plugins',
      'modules',
      'scripts',
      'app.config.ts',
      'metro.config.js',
      'tsconfig.json',
      'package.json',
      'package-lock.json',
    ].map((p) => 'apps/mobile/' + p),
  ];
  for (const file of files) {
    fs.cpSync(path.join(repo, file), path.join(base, file), {
      recursive: true,
      filter: (file) => !['node_modules', 'dist', '.git', '.DS_Store'].includes(path.basename(file)),
    });
  }
  const app = path.join(base, 'apps/mobile');
  copy(path.resolve(import.meta.dirname, '../assets/mobile/App.tsx'), path.join(app, 'App.tsx'));
  console.log('Isolated Expo project:', app);
}
