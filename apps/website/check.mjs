// Check the actual static output, including guide links that cross languages.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { checkClipCorners, checkMacFilm, checkPhoneFilm } from './capture-check.mjs';
import { chapters, timeline, duration, timecode } from './film/timeline.mjs';

const root = new URL('./dist/', import.meta.url);
const repo = new URL('../../',import.meta.url);
const pages = new Map();
function readPage(url) {
  if (!pages.has(url.pathname)) {
    const html = readFileSync(url, 'utf8');
    pages.set(url.pathname, new JSDOM(html, { url: url.href }).window.document);
  }
  return pages.get(url.pathname);
}

let links = 0;
const tourIds = [];
for (const file of ['index.html', 'en/index.html', 'hosting.html', 'en/hosting.html']) {
  const base = new URL(file, root);
  const doc = readPage(base);
  const ids = [...doc.querySelectorAll('[id]')].map(node=>node.id);
  assert.equal(new Set(ids).size, ids.length, file+' has duplicate ids');
  if (file.endsWith('index.html')) {
    const zh = file === 'index.html';
    const readme = readFileSync(new URL(zh?'README.zh-CN.md':'README.md',repo),'utf8');
    const chapterLinks = [...doc.querySelectorAll('.chapters a[data-start]')];
    assert.deepEqual(chapterLinks.map(link=>Number(link.dataset.start)),
      chapters.map(([id])=>timeline.find(shot=>shot.id===id).start), file+' chapter order');
    assert.equal(doc.querySelector('.watch span').textContent, timecode(duration), file+' film duration');
    const captions = readFileSync(new URL('media/demo.vtt',base),'utf8').trim().split(/\r?\n\r?\n/);
    assert.equal(captions.shift(),'WEBVTT');
    assert.equal(captions.length,timeline.length,file+' caption count');
    const stamp = s=>new Date(s*1000).toISOString().slice(11,23);
    for(const [i,shot] of timeline.entries()){
      const title = zh ? shot.zh.replaceAll('|','') : shot.en.replaceAll('|',' ');
      const range = stamp(shot.start+.3)+' --> '+stamp(shot.start+shot.duration-.2);
      assert.deepEqual(captions[i].split(/\r?\n/),[range,title,zh?shot.subZh:shot.subEn],file+' '+shot.id);
    }
    const assets = new Set([...doc.querySelectorAll('[src],[poster],[href]')].flatMap(element=>
      ['src','poster','href'].map(attr=>element.getAttribute(attr))).filter(Boolean));
    // A README animation is the GIF export of the equivalent inline MP4.
    for (const [,locale,name] of readme.matchAll(/(?:docs\/media\/readme|apps\/website\/media)\/(zh|en)\/([\w.-]+)/g)) {
      assert.equal(locale,zh?'zh':'en',file+' mixed language asset '+name);
      const path = 'media/'+name.replace(/\.gif$/,'.mp4');
      assert.ok(assets.has(path),file+' missing README media '+path);
      if (path.endsWith('.mp4')) {
        assert.ok(doc.querySelector(`video[src="${path}"]`),file+' missing inline player for '+path);
      }
    }
    assert.equal(doc.querySelectorAll('main a[href*="/blob/main/"], iframe').length,0,file+' links out of the tour');
    const text = doc.querySelector('main').textContent;
    assert.doesNotMatch(text,/音乐节|演出表|三个工作区|三个项目|六个会话|festival|three (?:projects|workspaces)|six sessions/i);
    assert.ok(doc.querySelector('a[href="hosting.html"]'),file+' missing local guide');
    assert.equal(doc.querySelectorAll('.clip video[muted][loop][playsinline][preload="none"]').length,13);
    assert.doesNotMatch(text,/查看原图|Full screenshot/i);
    assert.equal(doc.querySelectorAll('.clip :is(a,button,figcaption)').length,0);
    assert.deepEqual([...doc.querySelectorAll('#demo-note a')].map(link=>link.getAttribute('href')),
      ['media/demo.mp4','media/demo.vtt'],file+' film downloads');
    assert.equal(doc.querySelectorAll('.screen video[controls]:not([autoplay]):not([loop])').length,1);
    tourIds.push([...doc.querySelectorAll('[data-tour] .tabs a')].map(a=>a.hash));
  }
  for (const el of doc.querySelectorAll('[href], [src], [poster]')) {
    const ref = el.getAttribute('href') ?? el.getAttribute('src');
    const target = new URL(ref, base);
    if (target.href.startsWith('https://github.com/zhanghexie/muster-console/blob/main/')) {
      const path = target.pathname.split('/blob/main/')[1];
      assert.ok(statSync(new URL(path,repo)).isFile(),file+' → '+path);
    }
    if (target.protocol !== 'file:') continue;
    const message = file + ' → ' + ref;
    assert.ok(target.href.startsWith(root.href), message);
    assert.ok(statSync(fileURLToPath(target)).isFile(), message);
    if (target.pathname.endsWith('.mp4') && target.hash) {
      const start = Number(el.dataset.start);
      assert.equal(target.hash, '#t=' + start, message);
      assert.ok(start >= 0 && start < duration && timeline.some(shot => shot.start === start), message);
    } else if (target.hash) {
      const id = decodeURIComponent(target.hash.slice(1));
      assert.ok(readPage(target).getElementById(id), message);
    }
    if (el.hasAttribute('poster')) {
      const poster = new URL(el.getAttribute('poster'), base);
      assert.ok(poster.href.startsWith(root.href) && statSync(fileURLToPath(poster)).isFile(), message);
      links++;
    }
    links++;
  }
}
assert.ok(tourIds[0].length > 0);
assert.deepEqual(tourIds[0],tourIds[1],'Language switches must preserve the active scene');
console.log('Checked %d local references across %d pages.', links, pages.size);

if (process.argv.includes('--video')) {
  let count = 0;
  for (const path of ['index.html', 'en/index.html']) {
    const page = new URL(path,root);
    const film = fileURLToPath(new URL('media/demo.mp4',page));
    count += await checkMacFilm(film);
    await checkPhoneFilm(film,fileURLToPath(new URL('media/mobile-answer.png',page)));
    for (const clip of readPage(page).querySelectorAll('.clip video')) {
      await checkClipCorners(fileURLToPath(new URL(clip.getAttribute('src'),page)));
    }
  }
  console.log('Checked ' + count + ' desktop frames, both Android answers and the corners of all feature clips.');
}
