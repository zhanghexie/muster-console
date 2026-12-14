// Compare the encoded film against the native desktop window and Android screenshot.
// Measurements are independent of the OS running the website build.
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { duration, timeline } from './film/timeline.mjs';

const lights = [
  [19, 'red',    (r, g, b) => r > 160 && r - g > 70 && r - b > 60],
  [42, 'yellow', (r, g, b) => r > 160 && g > 135 && g - b > 60 && r > g],
  [65, 'green',  (r, g, b) => g > 125 && g - r > 55 && g - b > 50],
];

export async function checkMacFrame(input, label = input, page = 0, overlay = false) {
  const image = sharp(input, { page });
  const { width, height, format } = await image.metadata();
  // Both 1440×900 and 1620×900 recordings can be exported 1080px wide.
  // FFmpeg rounds GIF heights to even pixels. Native stills and title strips stay 1:1.
  const scale = format === 'gif' ? height / 900 : 1;
  const pixels = await image.extract({ left: 0, top: 0, width, height: Math.round(36 * scale) })
    .ensureAlpha().raw().toBuffer();
  function patch(x) {
    const colors = [0, 0, 0, 0];
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const index = ((Math.round(18 * scale) + dy) * width + Math.round(x * scale) + dx) * 4;
        for (let c = 0; c < 4; c++) colors[c] += pixels[index + c] / 25;
      }
    }
    return colors;
  }
  const fail = reason => {
    throw new Error(`${label}: ${reason}. Check the active Mac window in a display-region recording.`);
  };
  // The browser layer alone can be translucent. A window-only capture can also
  // keep the controls but flatten Vibrancy. Sample two empty areas of the title bar.
  const left = patch(500);
  const right = patch(1240);
  if (Math.min(left[3], right[3]) < 250) fail('translucent title bar');
  for (const [x, name, matches] of lights) {
    if (!matches(...patch(x))) fail('missing or discolored ' + name + ' window control');
  }
  // The full-width overview dims the title bar and the board status strip covers it.
  if (!overlay && Math.max(...left.slice(0, 3).map((v, i) => Math.abs(v - right[i]))) < 5) {
    fail('flat title bar');
  }
}

// This shoot uses a 1620 x 900 canvas with three separate project groups.
// The original, unarranged view painted a single hull across both gutters.
export async function checkCanvasLayout(input, page = 0) {
  const {data,info} = await sharp(input,{page}).greyscale().raw().toBuffer({resolveWithObject:true});
  function brightness(x,y) {
    const cx=Math.round(x*info.width/1620), cy=Math.round(y*info.height/900);
    let total=0;
    for(let row=cy-2;row<=cy+2;row++) {
      for(let col=cx-2;col<=cx+2;col++) total+=data[row*info.width+col];
    }
    return total/25;
  }
  for (const y of [420,509]) {
    const background = brightness(610,320);
    const clear = [610,1010].every(x=>brightness(x,y) < background+5);
    const occupied = [480,880,1280].every(x=>brightness(x,y) > background+6);
    if (!clear || !occupied) throw Error('Canvas groups overlap or are missing. Run Auto layout before recording the board and handoff.');
  }
}

// Coordinates at the settled part of each shot are intentionally independent
// of the renderer. A portrait-style crop of any side panel must fail this test.
const takes = {
  parallel: [1620, 900, true], stage: [1620, 900, true], switch: [1440,900,false],
  delegate: [1440,900,true], harness: [1440,900,true], manual: [1440,900,true],
  split: [1440,900,true], mail: [1440,900,false], board: [1620,900,true],
  canvas: [1620,900,true], flow: [1620,900,true], flowrun: [1620,900,true], friends: [1620,900,true],
  remember: [1440,900,false], lookup: [1440,900,false], memory: [1510,832,false],
  terminal: [1440,900,false], composer: [1440,900,false],
  virtual: [1440,900,false], browser: [1440,900,false], result: [1440,900,false],
  reminder: [1440,900,false], queue: [1440,900,false], diagram: [1440,900,false],
  bookmark: [1440,900,false], details: [1440,900,false], todo: [1440,900,true],
};

async function videoFrame(file,second) {
  let png;
  try {
    png = execFileSync('ffmpeg', [
      '-nostdin','-v','error','-ss',String(second),'-i',file,
      '-frames:v','1','-c:v','png','-f','image2pipe','-',
    ], {maxBuffer: 10*1024*1024});
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Install FFmpeg and put ffmpeg on PATH to check the MP4 files.');
    throw error;
  }
  return sharp(png).removeAlpha().raw().toBuffer({resolveWithObject:true});
}

// The source wallpaper used to poke out beyond the stroke. Compare a 2x2
// patch in each corner to the nearby film background, allowing for H.264.
function checkCorners({data,info}, label, rect) {
  function sample(x,y) {
    const i = (y*info.width+x)*3, row=info.width*3;
    return [0,1,2].map(c=>(data[i+c]+data[i+c+3]+data[i+c+row]+data[i+c+row+3])/4);
  }
  const {x,y,width,height} = rect ?? {x:0,y:0,...info};
  for (const left of [true,false]) for (const top of [true,false]) {
    const u = left ? x : x+width-2;
    const v = top ? y : y+height-2;
    const color = sample(u,v);
    const background = rect ? sample(u+(left?-5:5), v+(top?-5:5)) : [16,17,21];
    if (color.some((value,i)=>Math.abs(value-background[i])>16)) {
      throw Error(label+' has wallpaper outside the rounded window at '+u+', '+v);
    }
  }
}

export async function checkClipCorners(file) {
  checkCorners(await videoFrame(file,0),file);
}

// Compare the settled answer with a direct Android screenshot. A second transfer
// conversion of the screenrecord PNGs darkens both the background and chat cards.
export async function checkPhoneFilm(file, screenshot) {
  const phone = timeline.find(shot => shot.id === 'phone');
  const frame = await videoFrame(file, phone.start + phone.duration - .6);
  const samples = image => image.resize(162,360).greyscale().removeAlpha().raw().toBuffer();
  const actual = await samples(sharp(frame.data,{raw:frame.info})
    .extract({left:308,top:51,width:414,height:920}));
  const expected = await samples(sharp(screenshot));
  const difference = actual.reduce((sum,v,i)=>sum+Math.abs(v-expected[i]),0)/actual.length;
  if (difference > 5) throw Error(file+' Android answer differs from the screenshot. Check timing, framing and transfer function ('+difference.toFixed(2)+').');
}

export async function checkMacFilm(file) {
  let count = 0;
  // Both interactions share one heading and one caption. Check the table and timeline separately.
  const samples = Object.keys(takes).map(name => [name, .7]);
  // The final letters are embedded in both conversations once the envelope has landed.
  samples.push(['details', 5.2], ['mail', 7.8], ['flowrun', 3.8],
    ['friends', 11.5], ['browser', 3.9], ['result', 6.2]);
  for (const [name, offset] of samples) {
    const [width,height,overlay] = takes[name];
    const shot = timeline.find(item => item.id === name);
    const second = shot.start + offset;
    const side = shot.layout === 'side' || shot.layout === 'reverse';
    const displayWidth = side ? 1320 : Math.round(width * 830 / height);
    const x = side ? (shot.layout === 'side' ? 538 : 62) : Math.round((1920 - displayWidth) / 2);
    const y = side ? Math.round((1080 - displayWidth * height / width) / 2) : 133;
    const label = file+' @ '+second+'s';
    const frame = await videoFrame(file,second);
    checkCorners(frame,label,{x,y,width:displayWidth,height:side?Math.round(displayWidth*height/width):830});
    const header = await sharp(frame.data,{raw:frame.info})
      .extract({left:x,top:y,width:displayWidth,height:42})
      .resize(width).png().toBuffer();
    await checkMacFrame(header,label,0,overlay);
    count++;
  }
  const probe = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_entries','stream=codec_type,width,height,duration,nb_frames','-of','json',file]));
  const video = probe.streams.find(s => s.codec_type === 'video');
  const audio = probe.streams.find(s => s.codec_type === 'audio');
  if (video?.width !== 1920 || video?.height !== 1080 || Number(video.nb_frames) !== duration * 30
    || !audio || !(Math.abs(Number(audio.duration) - duration) < 0.1)) {
    throw new Error(file + ': check frame count and audio length against the edit.');
  }
  return count;
}
