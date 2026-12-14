// Render manually alongside the film, using the same fonts and graphics dependencies.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
import { PRODUCT_NAME, PRODUCT_NAME_ZH } from '../../src/shared/productIdentity.ts';

for (const lang of ['en','zh']) {
  const zh = lang==='zh';
  const c = createCanvas(1280,640), g = c.getContext('2d');
  const icon = await loadImage('build/icon.png');
  const screen = await loadImage('docs/media/readme/'+lang+'/workspaces.png');
  g.fillStyle='#080c12';
  g.fillRect(0,0,1280,640);
  for (const [x,y,tint] of [[1000,100,'#363c75'],[240,730,'#05403e']]) {
    const glow=g.createRadialGradient(x,y,0,x,y,690);
    glow.addColorStop(0,tint);
    glow.addColorStop(1,tint+'00');
    g.fillStyle=glow;
    g.fillRect(0,0,1280,640);
  }
  for(let i=0;i<5;i++) {
    g.beginPath();
    g.ellipse(710,320,755+i*36,233+i*23,-.24,0,2*Math.PI);
    g.strokeStyle='#a4e3ff25';
    g.stroke();
  }
  g.drawImage(icon,54,124,106,106);
  const text=(str,x,y,size,color,weight='bold')=>{
    g.fillStyle=color;
    g.font=weight+' '+size+'px "'+(zh?'Hiragino Sans GB':'Avenir Next')+'", sans-serif';
    g.fillText(str,x,y,498);
  };
  text(zh?PRODUCT_NAME_ZH:PRODUCT_NAME,65,307,zh?66:58,'#f6faff');
  text(zh?'开源的多 Agent':'Open-source multi-agent',67,388,zh?38:32,'#a6f5de','500');
  text(zh?'协作与调度平台':'orchestration for coding',67,438,zh?38:32,'#a6f5de','500');
  const w=656,h=w*screen.height/screen.width;
  g.beginPath();
  g.roundRect(582,(640-h)/2,w,h,10);
  g.clip();
  g.drawImage(screen,582,(640-h)/2,w,h);
  writeFileSync(new URL('./media/'+lang+'/share.jpg',import.meta.url),c.toBuffer('image/jpeg',94));
}
