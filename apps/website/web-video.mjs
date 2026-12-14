// Keep the masters intact. Encode only the deployment copies for Cloudflare.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.',import.meta.url));
const limit = 25 * 1024 * 1024;
const staging = mkdtempSync(join(tmpdir(),'muster-film-'));
try {
  for (const lang of ['zh','en']) {
    const source = join(root,'media',lang,'demo.mp4');
    const target = join(root,'dist',lang === 'zh' ? '' : 'en','media','demo.mp4');
    const movie = join(staging, lang+'.mp4');
    if (statSync(source).size <= limit) {
      copyFileSync(source,target);
      continue;
    }
    const seconds = Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',source]));
    const rate = Math.floor(limit * 0.955 * 8 / seconds / 1000 - 112);
    if (!Number.isFinite(rate) || rate < 750) throw Error('Review the film length and web bitrate.');
    for (const pass of [1,2]) {
      execFileSync('ffmpeg', ['-y','-v','error','-i',source,'-c:v','libx264','-preset','medium','-threads','4',
        '-b:v',rate+'k','-pix_fmt','yuv420p','-pass',String(pass),'-passlogfile',join(staging,lang),
        ...(pass === 1 ? ['-an','-f','null','-'] : ['-c:a','aac','-b:a','112k','-movflags','+faststart',movie])], {stdio:'inherit'});
    }
    if (statSync(movie).size > limit) throw Error('Web film exceeds 25 MiB for '+lang);
    copyFileSync(movie,target);
    console.log(lang, rate+' kb/s', statSync(movie).size+' bytes');
  }
  const dist = join(root,'dist');
  for (const path of readdirSync(dist,{recursive:true})) {
    if (statSync(join(dist,path)).size > limit) throw Error(path+' exceeds 25 MiB');
  }
} finally {
  rmSync(staging,{recursive:true,force:true});
}
