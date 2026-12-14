// Render the bilingual Afterglow edit from the offline recording archive.
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import sharp from 'sharp';
import { timeline, duration } from './timeline.mjs';
import { takeNames } from './assets.mjs';
import { windowRadius } from './window.mjs';

const [root, lang, mode] = process.argv.slice(2);
if (!root || !['zh','en'].includes(lang)) throw Error('render.mjs <source directory> zh|en [stills]');
const zh = lang === 'zh', select = (a,b) => zh ? a : b;
const dest = path.join(root, 'output', lang);
fs.mkdirSync(dest, { recursive:true });
const W=1920, H=1080, fps=30;
const canvas=createCanvas(W,H), g=canvas.getContext('2d');
const logo = await loadImage('build/icon.png');
const mint='#94f0ce', white='#f7f9fd';
const fonts = { zh:'Hiragino Sans GB', en:'Avenir Next' };
const clamp = value=> Math.max(0, Math.min(1,value));
const ease = u=>1-Math.pow(1-clamp(u),4);
const smooth = u=>0.5-Math.cos(clamp(u)*Math.PI)/2;
const mix = (a,b,u)=>a+(b-a)*u;
const frame = (image,x,y,w,h,r,stroke='#ffffff38',weight=1.4)=>{
  g.save();g.beginPath();g.roundRect(x,y,w,h,r);g.clip();
  g.drawImage(image,x,y,w,h);
  g.restore();
  // Canvas keeps the current path across restore. Stroke that exact clip.
  g.strokeStyle=stroke;g.lineWidth=weight;g.stroke();
};
function type(str,x,y,px,limit,options={}) {
  const {color=white,weight=600,align='left',face=fonts[lang]}=options;
  g.fillStyle=color;g.textAlign=align;
  g.font=weight+' '+px+'px "'+face+'"';
  const width=g.measureText(str).width;
  if(width>limit)g.font=weight+' '+Math.floor(px*limit/width)+'px "'+face+'"';
  g.fillText(str,x,y);
}
function backdrop(variant) {
  const mat=createCanvas(W,H),p=mat.getContext('2d');
  p.fillStyle='#090a0e';p.fillRect(0,0,W,H);
  const left=variant?1450:200;
  for(const [x,y,tint,r] of [[left,855,'#0d5046',950],[1890-left,240,'#323664',1000],[950,1000,'#171b30',870]]){
    const glow=p.createRadialGradient(x,y,0,x,y,r);
    glow.addColorStop(0,tint+'99');glow.addColorStop(1,tint+'00');
    p.fillStyle=glow;p.fillRect(0,0,W,H);
  }
  for(let x=15;x<W;x+=38)for(let y=15;y<H;y+=38){
    p.fillStyle='#cad9fa10';p.fillRect(x,y,1.6,1.6);
  }
  return mat;
}
const mats=[backdrop(false),backdrop(true)];
function orbit(seconds,scale=1,alpha=1) {
  g.save(); g.translate(960,540);g.scale(scale,scale);g.rotate(-0.23);g.globalAlpha=alpha;
  for (let n=0;n<3;n++) {
    const rx=1090+n*50,ry=425+n*36;
    g.beginPath();g.ellipse(0,0,rx,ry,0,0,Math.PI*2);
    g.lineWidth=1.4;g.strokeStyle=['#94f0ce52','#bcd4ff26','#c6c5ff16'][n];g.stroke();
    const t=seconds*.35+n*2.3;
    g.beginPath();g.arc(rx*Math.cos(t),ry*Math.sin(t),7-n*1.5,0,Math.PI*2);
    g.fillStyle=n===0?mint:'#abb9fc';g.fill();
  }
  g.restore();
}
function brand(shot,t) {
  const end=shot.id==='end',pop=ease(t/.7);
  orbit(t+1,mix(1.5,.83,pop)-t*.027,.9);
  g.save();g.translate(W/2,420+34*(1-pop));g.globalAlpha=pop;
  const label=shot[lang],sz=zh?126:111;
  g.font='bold '+sz+'px "'+fonts[lang]+'"';
  const total=g.measureText(label).width+183;
  g.save();g.translate(-total/2+75,0);g.rotate(-.6*(1-pop));g.drawImage(logo,-74,-74,148,148);g.restore();
  type(label,-total/2+183,44,sz,1340,{weight:700});
  g.restore();
  const sub=ease((t-.4)/.74);
  g.save();g.globalAlpha=sub;
  type(zh?shot.subZh:shot.subEn,960,622+(1-sub)*38,zh?55:59,1500,{align:'center',weight:500});
  if(end){
    g.globalAlpha=ease((t-.75)/.67);
    type('github.com/zhanghexie/muster-console',960,780,36,1260,{align:'center',face:fonts.en,color:mint});
    type('Windows     /     macOS     /     Linux',960,895,28,1000,{align:'center',face:fonts.en,color:'#a6afc3'});
  }else{
    const points=select(['音乐节排期','场地导览','票务服务'],['Festival schedule','Venue guide','Ticketing API']);
    points.forEach((s,i)=>{
      const a=ease((t-.88-i*.22)/.5);
      g.globalAlpha=a;const x=615+345*i;
      g.fillStyle=[mint,'#90b5ff','#c3a7ff'][i];g.beginPath();g.arc(x,743+45*(1-a),7,0,Math.PI*2);g.fill();
      type(s,x,810+45*(1-a),32,285,{align:'center',weight:500,color:'#d8deee'});
    });
  }
  g.restore();
}
const tracks=new Map();
function track(folder) {
  if(!tracks.has(folder)) {
    const files=fs.readdirSync(folder).filter(n=>/^\d+\.png$/.test(n)).sort();
    if(!files.length) throw Error('No recording at '+folder);
    tracks.set(folder,files.map(f=>({at:parseInt(f),file:path.join(folder,f)})));
  }
  return tracks.get(folder);
}
const cache=new Map();
async function imageAt(file, phoneFrame = false) {
  if(!cache.has(file)){
    if(cache.size>7)cache.delete(cache.keys().next().value);
    // Android screenrecord tags the decoded UI pixels as video (BT.709).
    // Preserve the UI's sRGB values when Skia reads the extracted PNG.
    const input=phoneFrame ? await sharp(file).png().toBuffer() : file;
    cache.set(file,await loadImage(input));
  }
  return cache.get(file);
}
// Only timestamped ScreenCaptureKit recordings are accepted for desktop shots.
// A missing take fails the cut instead of silently pulling in an older edit.
const offsets = { board: .6, manual: -.05 };
async function source(id,t) {
  if(id==='delegate' && t>=4.55) return imageAt(path.join(root,lang+'-workers.png'));
  const take=track(path.join(root,lang+'-'+(takeNames[id] ?? id)));
  // Shorten the empty-pane picker so the viewer can read both conversations.
  const advance = id === 'split' ? .65 * smooth((t - 1.28) / .85) : 0;
  const ms=Math.max(0,t+advance-(offsets[id] ?? 0))*1000;
  return imageAt((take.findLast(f=>f.at<=ms+12) ?? take[0]).file,id==='phone');
}
function header(shot,t,idx) {
  const a=ease(t/.48);
  g.save();g.globalAlpha=a;
  type(shot[lang],119,88+35*(1-a),zh?49:55,1370);
  type(String(idx).padStart(2,'0')+'    /    MUSTER',1802,77,24,310,{color:mint,align:'right',face:fonts.en});
  g.restore();
}
// All product screenshots use the full native window. No source rect, cover
// scaling or zoom inside the image, even during a transition.
function desktopWindow(im,x,y,width,height,alpha) {
  const scale=Math.min(width/im.width,height/im.height);
  const w=im.width*scale,h=im.height*scale;
  const left=x+(width-w)/2, top=y+(height-h)/2;
  g.save();
  g.globalAlpha*=alpha;
  frame(im,left,top,w,h,windowRadius*scale,'#edf6ff28',1.3);
  g.restore();
}
function caption(shot,t){
  g.save();g.globalAlpha*=ease((t-.32)/.5);
  type(zh?shot.subZh:shot.subEn,960,1030,zh?34:36,1690,{align:'center',weight:500,color:'#d1d8e6'});
  g.restore();
}
async function wide(shot,t,idx){
  header(shot,t,idx);
  const a=ease(t/.52);
  const scale=.962+.038*a;
  const draw=(im,opacity)=>desktopWindow(im,960-840*scale,133+28*(1-a),1680*scale,830*scale,a*opacity);
  if(shot.id==='details'){
    // Match the position of the chat across both real inline UI interactions.
    const reveal=smooth((t-3.15)/.35);
    if(reveal<1)draw(await source('report',t),1);
    if(reveal>0)draw(await source('interactive',t-3.42),reveal);
  }else{
    draw(await source(shot.id,t),1);
  }
  caption(shot,t);
}
async function side(shot,t,idx){
  const reverse=shot.layout==='reverse';
  const a=ease(t/.56), im=await source(shot.id,t);
  const line=shot[lang].split('|').map(part=>part.trim());
  const x=reverse?1442:79;
  // Leave room for the full window and its native traffic lights at both edges.
  const panelX=reverse?62:538;
  desktopWindow(im,panelX+(reverse?-1:1)*44*(1-a),123,1320,834,a);
  g.save();g.globalAlpha=a;
  const top=line.length>2?392:474;
  const size=Math.min(zh?62:66,...line.map(label=>{
    g.font='600 64px "'+fonts[lang]+'"';
    return Math.floor(414*64/g.measureText(label).width);
  }));
  type(String(idx).padStart(2,'0')+'   /   MUSTER',x,top-109,23,400,{face:fonts.en,color:mint});
  line.forEach((label,i)=>{
    const v=ease((t-.08-i*.11)/.55);g.globalAlpha=v;
    type(label,x+(1-v)*24,top+i*78,size,414);
  });
  g.globalAlpha=ease((t-.38)/.55);
  const lines=[];let l='';
  g.font='500 31px "'+fonts[lang]+'"';
  for(const word of (zh?shot.subZh.match(/[A-Za-z0-9]+(?: [A-Za-z]+)*|./gu):shot.subEn.split(' '))){
    const combined=l+(l&&!zh?' ':'')+word;
    if(g.measureText(combined).width>400 && !/^[。，；、]/.test(word)){lines.push(l.trim());l=word.trimStart()}else l=combined;
  }
  lines.concat(l).forEach((line,i)=>type(line,x,653+i*47,31,410,{weight:500,color:'#bcc5d8'}));
  g.restore();
}
function bridge(shot,t){
  const a=ease(t/.78), b=ease((t-.38)/.92);
  orbit(t+3,mix(1.34,.87,a)-t*.019,.86);
  g.save();
  g.globalAlpha=a;
  type(shot[lang],960,454+42*(1-a),zh?67:73,1550,{align:'center',weight:500});
  g.globalAlpha=b;
  type(zh?shot.subZh:shot.subEn,960,618+55*(1-b),zh?123:126,1630,{align:'center',color:mint,weight:700});
  g.restore();
}

async function phone(shot,t,idx){
  // One continuous Android screen recording with its original frame timestamps.
  const a=ease(t/.7), im=await source('phone',t);
  const h=920, w=h*im.width/im.height, x=308, y=51+63*(1-a);
  g.save();
  g.globalAlpha*=a;
  frame(im,x,y,w,h,32,'#b4cef362',2);
  type(String(idx).padStart(2,'0')+'   /   MUSTER MOBILE',861,208,25,650,{face:fonts.en,color:mint});
  shot[lang].split('|').forEach((line,i)=>{
    const alpha=ease((t-.1-i*.12)/.55);
    g.globalAlpha=alpha;
    type(line,860,341+101*i+(1-alpha)*26,zh?86:82,930);
  });
  const steps=select(['查看最近对话','从全局看板找到待答复的会话','打开提问，选择答案'],
    ['Check recent chats','Find open questions on the board','Open a question and choose an answer']);
  const step=smooth((t-select(1.35,1.51))/.54)+smooth((t-select(3.76,3.41))/.65);
  g.globalAlpha=a;
  g.fillStyle='#bacfe743';g.fillRect(875,580,2,177);
  for(const [i,line] of steps.entries()){
    const active=1-clamp(Math.abs(step-i));
    const top=580+i*88;
    g.globalAlpha=a*(.55+.45*active);
    g.beginPath();g.arc(876,top,6+4*active,0,Math.PI*2);
    g.fillStyle=step>=i?mint:'#8493a8';g.fill();
    type(line,919+9*active,top+13,zh?38:42,854,{weight:500,color:active>.45?mint:white});
  }
  g.restore();
  caption(shot,t);
}

async function extensions(shot,t,idx){
  header(shot,t,idx);
  for(const [i,id] of ['daily','cube','animation','media'].entries()){
    const im=await source(id,Math.max(0,t-i*1.27-.55)),a=ease((t-i*.09)/.63);
    desktopWindow(im,262+710*(i%2),127+425*Math.floor(i/2)+32*(1-a),684,408,a);
  }
  caption(shot,t);
}
// Only demonstrations carry an on-screen number. Chapter cards do not consume one.
const demonstrations=timeline.filter(s=>!['title','bridge','end'].includes(s.layout));
const cuts=new Set(['parallel','switch','mail','flow','workbench','phone','end']);
async function paint(shot,t,idx){
  g.reset();g.drawImage(mats[Number(shot.layout==='reverse'||shot.id==='end')],0,0);
  const rest=shot.duration-t, title=shot.layout==='title'||shot.layout==='end';
  if(!title&&shot.layout!=='bridge')orbit(idx*2+t*.17,1.02,.5);
  g.save();
  const out=smooth(1-rest/.37);
  g.globalAlpha=1-out;
  g.translate(W/2,H/2);g.scale(1-out*.04,1-out*.04);g.translate(-W/2,-H/2);
  const number=demonstrations.indexOf(shot)+1;
  if(title)brand(shot,t);
  else if(shot.layout==='wide')await wide(shot,t,number);
  else if(shot.layout==='bridge')bridge(shot,t);
  else if(shot.layout==='phone')await phone(shot,t,number);
  else if(shot.layout==='quad')await extensions(shot,t,number);
  else await side(shot,t,number);
  g.restore();
  // A continuous orbital wipe straddles chapter cuts. Short cuts use a quieter dip.
  const edge=timeline[idx+1]?.id;
  const wipe=(cuts.has(edge)&&rest<.38)||(cuts.has(shot.id)&&t<.38);
  if(wipe){
    const u=smooth(rest<.38?(.38-rest)/.76:(.38+t)/.76);
    const x=-1560+5040*u;
    for(const [dx,c] of [[112,'#85dfc4'],[54,'#586dae'],[0,'#121722']]){
      g.beginPath();g.ellipse(x+dx,540,1330,1660,-.24,0,Math.PI*2);g.fillStyle=c;g.fill();
    }
  }else if(out>0){g.fillStyle='rgba(8,10,14,'+out+')';g.fillRect(0,0,W,H)}
}
const stills=mode==='stills';
const target=path.join(dest,'demo.mp4');
const ff=stills?null:spawn('ffmpeg',['-loglevel','error','-y','-f','rawvideo','-pix_fmt','rgba','-s','1920x1080','-r','30','-i','pipe:0','-i',path.join(root,'mix.wav'),'-c:v','libx264','-threads','4','-preset','veryfast','-crf','16','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k','-movflags','+faststart',target],{stdio:['pipe','inherit','inherit']});
const done=ff&&once(ff,'close');
for(const [idx,shot] of timeline.entries()){
  const frames=shot.duration*fps;
  for(let k=0;k<(stills?1:frames);k++){
    await paint(shot,stills?shot.duration*.61:k/fps,idx);
    if(stills)fs.writeFileSync(path.join(dest,idx.toString().padStart(2,'0')+'.jpg'),canvas.toBuffer('image/jpeg',92));
    else if(!ff.stdin.write(canvas.data()))await once(ff.stdin,'drain');
  }
  console.log(shot.id);
}
if(ff){ff.stdin.end();const [code]=await done;if(code)throw Error('Encoder failed');}
const stamp = sec => new Date(sec*1000).toISOString().slice(11,23);
const captions = timeline.map(s=>stamp(s.start+.3)+' --> '+stamp(s.start+s.duration-.2)+'\n'+s[lang].replaceAll('|',zh?'':' ')+'\n'+(zh?s.subZh:s.subEn)).join('\n\n');
fs.writeFileSync(path.join(dest,'demo.vtt'),'WEBVTT\n\n'+captions+'\n');
console.log(duration+' seconds');
