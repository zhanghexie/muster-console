// Rebuild the website clips, screenshots and GitHub animations directly from
// the current take archive. Work in a staging directory until the review is complete.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { createCanvas } from '@napi-rs/canvas';
import { clips, stills, photos } from './assets.mjs';
import { windowRadius } from './window.mjs';

const [input, lang, ...only] = process.argv.slice(2);
if (!input || !['zh','en'].includes(lang)) throw Error('export.mjs <source directory> zh|en [asset names]');
const root=path.resolve(input);
const media=path.join(root,'output',lang);
const docs=path.join(root,'readme',lang);
for (const dir of [media,docs]) fs.mkdirSync(dir,{recursive:true});
const wanted = name => !only.length || only.includes(name);
const source = name => path.join(root,lang+'-'+name+'.png');

// Standalone H.264 clips are opaque. Cover only the outside of the window
// with the inline player's backing color. The full film clips to its live scene.
const masks = new Map();
async function cornerMask(file) {
  const {width,height} = await sharp(file).metadata();
  const key = width+'x'+height;
  if (!masks.has(key)) {
    const mask = createCanvas(width,height);
    const ctx = mask.getContext('2d');
    ctx.fillStyle = '#101115';
    ctx.rect(0,0,width,height);
    ctx.roundRect(0,0,width,height,windowRadius);
    ctx.fill('evenodd');
    masks.set(key,mask.toBuffer('image/png'));
  }
  return masks.get(key);
}
for(const [name,take] of Object.entries(stills)){
  if(wanted(name)) fs.copyFileSync(source(take),path.join(name==='preview'?media:docs,name+'.png'));
}
for(const name of photos){
  if(wanted(name)) await sharp(source(name)).jpeg({quality:95,chromaSubsampling:'4:4:4'}).toFile(path.join(docs,name+'.jpg'));
}
if(wanted('extensions')){
  const panels=await Promise.all(['daily','cube','animation','media'].map(async(name,index)=>({
    input:await sharp(source(name)).resize(960,600,{fit:'contain'}).png().toBuffer(),
    left:index%2*978,top:Math.floor(index/2)*618
  })));
  await sharp({create:{width:1938,height:1218,channels:3,background:'#10141e'}})
    .composite(panels).jpeg({quality:94,chromaSubsampling:'4:4:4'}).toFile(path.join(docs,'extensions.jpg'));
}

// Capture timestamps are in milliseconds. The compositor omits duplicate
// frames on a stationary screen, so preserve those holds when resampling.
for(const [name,parts] of Object.entries(clips)){
  if(!wanted(name)) continue;
  const frames=[];
  for(const [take,ms] of parts){
    const folder=path.join(root,lang+'-'+take);
    const files=fs.existsSync(folder)
      ? fs.readdirSync(folder).filter(f=>/^\d+\.png$/.test(f)).sort().map(f=>({at:parseInt(f),file:path.join(folder,f)}))
      : [{at:0,file:source(take)}];
    if(!files.length || !fs.existsSync(files[0].file)) throw Error('Missing '+folder);
    for(let t=0;t<ms;t+=10){
      const {file}=files.findLast(f=>f.at<=t) ?? files[0];
      if(file===frames.at(-1)?.file) frames.at(-1).ticks++;
      else frames.push({file,ticks:1});
    }
  }
  const fileEntry=f=>"file '"+f.file.replaceAll("'","'\\\\''")+"'\noption framerate 100\n";
  const list=path.join(root,lang+'-'+name+'.ffconcat');
  fs.writeFileSync(list,frames.map(f=>fileEntry(f)+'duration '+f.ticks/100+'\n').join('')+fileEntry(frames.at(-1)));
  const mask = await cornerMask(frames[0].file);
  const encode=(filters,...args)=>execFileSync('ffmpeg',['-nostdin','-loglevel','error','-y','-threads','2',
    '-f','concat','-safe','0','-i',list,'-f','image2pipe','-c:v','png','-i','pipe:0','-an',
    '-filter_complex','[0:v][1:v]overlay=format=rgb,'+filters,...args],{input:mask,stdio:['pipe','inherit','inherit']});
  encode('fps=30','-c:v','libx264','-threads','3','-preset','veryfast','-crf','16',
    '-pix_fmt','yuv420p','-movflags','+faststart',path.join(media,name+'.mp4'));
  if(name!=='terminal'){
    const width=['workspaces','board','workflow','canvas-handoff','expert','browser-home','agent-browser'].includes(name)?1080:960;
    const filter='fps=20,scale='+width+':-2:flags=lanczos,split[s][t];[s]palettegen=stats_mode=full[p];[t][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle';
    encode(filter,'-loop','0',path.join(docs,name+'.gif'));
  }
  fs.unlinkSync(list);
  console.log(lang,name,frames.length,'source frames');
}
