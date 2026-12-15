import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
// @ts-expect-error The static site renders both languages from this plain JS module.
import { features } from '../../apps/website/features.mjs';

const website = path.resolve(process.cwd(), 'apps/website');
const source = (file: string) => fs.readFileSync(path.join(website, file), 'utf8');

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

test.each(['zh', 'en'])('Afterglow keeps overlapping sets and ignores touching endpoints (%s)', (language) => {
  const sample = new DOMParser().parseFromString(source('example/index.html'), 'text/html');
  const code = sample.querySelector('script')!.textContent!;
  // Exercise the same offline file that opens in the embedded browser.
  Function('document', 'location', code)(sample, { search: '?lang=' + language });
  const stars = [...sample.querySelectorAll('input')];
  expect(stars).toHaveLength(3);
  expect(stars[0].getAttribute('aria-label')).toContain(language === 'zh' ? '收藏' : 'Save');
  const set = (n: number) => {
    stars[n].checked = !stars[n].checked;
    stars[n].dispatchEvent(new Event('change', { bubbles: true }));
  };
  const warning = sample.querySelector('output')!;
  set(0);
  set(2);
  expect(warning.textContent).toBe('');
  set(1);
  expect(warning.textContent).toContain('15');
  expect(warning.textContent).toContain('30');
  set(2);
  expect(stars.map(el => el.checked)).toEqual([true,true,false]);
  expect(warning.textContent).toContain(language === 'zh' ? '15 分钟' : '15 minutes');
  expect(warning.textContent).not.toContain('30');
  set(1);
  expect(sample.querySelector('#total')!.textContent).toBe('★ 1');
  expect(warning.textContent).toBe('');
});

function player(supported: boolean) {
  document.body.innerHTML = '<a href="#file" data-watch>Play</a><figure class="screen"><a class="poster" data-watch href="#file">Poster</a><video hidden controls tabindex="0"></video></figure>';
  const video = document.querySelector('video')!;
  const poster = document.querySelector<HTMLElement>('.poster')!;
  const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
  vi.spyOn(video,'canPlayType').mockReturnValue(supported ? 'maybe' : '');
  video.scrollIntoView = vi.fn();
  Function('document', source('player.js'))(document);
  return { video, poster, play };
}

test('website keeps a direct link when inline playback is unavailable', () => {
  const { video, poster, play } = player(false);
  expect(poster.dispatchEvent(new MouseEvent('click', {cancelable:true}))).toBe(true);
  expect(video.hidden).toBe(true);
  expect(play).not.toHaveBeenCalled();
});

test('the film opens on request, supports keyboard replay and keeps controls on blocked playback', async () => {
  const { video, poster, play } = player(true);
  expect(play).not.toHaveBeenCalled();
  expect(poster.dispatchEvent(new MouseEvent('click', {cancelable:true,ctrlKey:true}))).toBe(true);
  expect(poster.hidden).toBe(false);
  play.mockRejectedValueOnce(new DOMException('Blocked', 'NotAllowedError'));
  poster.click();
  await Promise.resolve();
  expect(video.hidden).toBe(false);
  expect(video.controls).toBe(true);
  expect(document.activeElement).toBe(video);
  expect(poster.hidden).toBe(true);
  Object.defineProperty(video, 'ended', {value:true});
  video.currentTime = 15;
  document.querySelector<HTMLElement>('[data-watch]')!.click();
  expect(video.currentTime).toBe(0);
  expect(play).toHaveBeenCalledTimes(2);
});

test('a keyboard-selected chapter starts at its fractional timestamp, including after playback ends', async () => {
  const { video, play } = player(true);
  const link = document.querySelector<HTMLAnchorElement>('[data-watch]')!;
  link.dataset.start = '46.5';
  link.href = 'media/demo.mp4#t=46.5';
  Object.defineProperty(video, 'ended', { value: true });
  link.click();
  await Promise.resolve();
  expect(video.currentTime).toBe(46.5);
  expect(document.activeElement).toBe(video);
  expect(play).toHaveBeenCalledOnce();
  link.dataset.start = '0';
  link.click();
  expect(video.currentTime).toBe(0);
});

function tour(hash = '') {
  window.history.replaceState(null, '', location.pathname + hash);
  document.body.innerHTML = `<section id="workspace" data-tour>
    <div class="tabs">${['parallel','stage','delegate'].map(id=>`<a id="tab-${id}" href="#${id}">${id}</a>`).join('')}</div>
    <div class="xfade-stack">${['parallel','stage','delegate'].map(id=>`<div class="scene" id="${id}"><video></video></div>`).join('')}</div>
  </section>`;
  const handlers: Record<string, EventListener> = {};
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(()=>{});
  Function('document','window',source('tour.js'))(document, {
    addEventListener: (event: string, callback: EventListener) => { handlers[event] = callback; }
  });
  const tabs = [...document.querySelectorAll<HTMLAnchorElement>('[role=tab]')];
  const panels = [...document.querySelectorAll<HTMLElement>('[role=tabpanel]')];
  function check(index: number) {
    expect(tabs).toHaveLength(3);
    expect(panels.filter(panel => panel.classList.contains('is-shown'))).toEqual([panels[index]]);
    expect(document.querySelector<HTMLElement>('.tabs')!.style.getPropertyValue('--index')).toBe(String(index));
    for (let i = 0; i < tabs.length; i++) {
      expect(tabs[i].tabIndex).toBe(i === index ? 0 : -1);
      expect(tabs[i].getAttribute('aria-selected')).toBe(String(i === index));
      expect(tabs[i].getAttribute('aria-controls')).toBe(panels[i].id);
      expect(panels[i].getAttribute('aria-labelledby')).toBe(tabs[i].id);
      expect(panels[i].hasAttribute('inert')).toBe(i !== index);
      expect(panels[i].getAttribute('aria-hidden')).toBe(String(i !== index));
    }
  }
  return {tabs, panels, check, pause, handlers};
}

test('feature tabs keep one interactive scene, stop the previous clip and preserve direct links', () => {
  const {tabs, panels, check, pause, handlers} = tour('#stage');
  check(1);
  expect(pause).not.toHaveBeenCalled();
  expect(tabs[2].dispatchEvent(new MouseEvent('click', {cancelable:true,metaKey:true}))).toBe(true);
  check(1);
  tabs[0].click();
  check(0);
  expect(location.hash).toBe('#parallel');
  expect(pause.mock.instances[0]).toBe(panels[1].querySelector('video'));
  tabs[1].click();
  tabs[2].click();
  tabs[2].click();
  check(2);
  expect(pause).toHaveBeenCalledTimes(3);
  history.replaceState(null, '', '#stage');
  handlers.hashchange(new Event('hashchange'));
  check(1);
  history.replaceState(null, '', location.pathname);
});

test('feature tabs support wraparound and Home/End without stealing modified key presses', () => {
  const { tabs, check } = tour();
  check(0);
  tabs[0].focus();
  const press = (key: string, shiftKey = false) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, cancelable:true }));
  expect(press('ArrowRight',true)).toBe(true);
  check(0);
  for (const [key,index] of [['ArrowLeft',2],['ArrowRight',0],['End',2],['Home',0],['ArrowRight',1],[' ',1]] as const) {
    expect(press(key)).toBe(false);
    check(index);
    expect(document.activeElement).toBe(tabs[index]);
  }
  history.replaceState(null, '', location.pathname);
});

test('the displayed chapter follows scrubbing and clears at the end of the film', () => {
  document.body.innerHTML = '<figure class="screen"><video></video></figure><div class="chapters"><a data-start="0"></a><a data-start="14.5"></a></div>';
  Function('document',source('player.js'))(document);
  const film = document.querySelector('video')!;
  const selected = () => document.querySelector<HTMLElement>('[aria-current="time"]')?.dataset.start;
  film.currentTime = 14.5;
  film.dispatchEvent(new Event('seeking'));
  expect(selected()).toBe('14.5');
  film.currentTime = 14.49;
  film.dispatchEvent(new Event('timeupdate'));
  expect(selected()).toBe('0');
  Object.defineProperty(film,'ended',{value:true});
  film.dispatchEvent(new Event('ended'));
  expect(selected()).toBeUndefined();
});

test.each(['zh','en'])('feature clips keep their posters without a caption or screenshot link (%s)', lang=>{
  const translate = (zh:string, en:string)=>lang==='zh' ? zh : en;
  const markup = features(translate, ()=>'', lang==='zh' ? '' : '../');
  const page = new DOMParser().parseFromString(markup,'text/html');
  expect(page.querySelectorAll('.clip > video[poster][aria-label]')).toHaveLength(13);
  expect(page.querySelector('.clip :is(a,button,figcaption)')).toBeNull();
});

function featureLoops() {
  const doc = document.implementation.createHTMLDocument();
  Object.defineProperty(doc, 'hidden', {value:false, writable:true});
  doc.body.innerHTML = '<figure class="screen"><video controls></video></figure>' +
    ['a','b'].map((id,i) =>
      `<section id="${id}" ${i?'inert':''}><figure class="clip"><video controls muted playsinline loop></video></figure></section>`
    ).join('');
  const [film,...videos] = [...doc.querySelectorAll('video')];
  const state = new Set<HTMLVideoElement>();
  for (const video of [film,...videos]) {
    vi.spyOn(video,'canPlayType').mockReturnValue('maybe');
    vi.spyOn(video,'paused','get').mockImplementation(()=>!state.has(video));
    vi.spyOn(video,'play').mockImplementation(async ()=>{
      state.add(video);
      video.dispatchEvent(new Event('play'));
    });
    vi.spyOn(video,'pause').mockImplementation(()=>{
      state.delete(video);
      video.dispatchEvent(new Event('pause'));
    });
  }
  const motion = Object.assign(new EventTarget(),{matches:false});
  const connection = Object.assign(new EventTarget(),{saveData:false});
  let emit: (rows:object[])=>void;
  const viewport = {
    matchMedia:()=>motion, navigator:{connection},
    IntersectionObserver: class {
      constructor(cb:typeof emit) { emit = cb; }
      observe() {}
    },
  };
  Function('document','window',source('player.js'))(doc,viewport);
  const scroll = (first:number, second=first)=>emit(videos.map((target,index)=>{
    const height = index ? second : first;
    return {target, isIntersecting:height>0, boundingClientRect:{height:100}, intersectionRect:{height}};
  }));
  return {doc,film,videos,scroll,state,motion,connection};
}

test('each visible clip loops from first intersection without interrupting the film or its neighbor', async ()=>{
  const {film,videos:[home,agent],scroll,state} = featureLoops();
  agent.closest('section')!.removeAttribute('inert');
  scroll(1,0);
  expect([...state]).toEqual([home]);
  expect(film.play).not.toHaveBeenCalled();
  await film.play();
  scroll(10,1);
  expect([...state]).toEqual([home,film,agent]);
  expect(home.play).toHaveBeenCalledOnce();
  expect(agent.muted && agent.loop && !agent.controls).toBe(true);
  scroll(0,1);
  expect([...state]).toEqual([film,agent]);
  scroll(0,0);
  expect([...state]).toEqual([film]);
  expect(film.controls && !film.loop).toBe(true);
});

test('only the selected tab plays at identical bounds and resumes on returning to the page', ()=>{
  const {doc,videos:[a,b],scroll,state} = featureLoops();
  scroll(5);
  expect([...state]).toEqual([a]);
  a.closest('section')!.setAttribute('inert','');
  b.closest('section')!.removeAttribute('inert');
  doc.dispatchEvent(new Event('scenechange'));
  expect([...state]).toEqual([b]);
  b.currentTime = 1.5;
  Object.assign(doc,{hidden:true});
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(state.size).toBe(0);
  Object.assign(doc,{hidden:false});
  doc.dispatchEvent(new Event('visibilitychange'));
  expect([...state]).toEqual([b]);
  expect(b.currentTime).toBe(1.5);
  scroll(0);
  expect(state.size).toBe(0);
  scroll(1);
  expect([...state]).toEqual([b]);
});

test('reduced motion and data saver allow manual playback via native controls', async ()=>{
  const {videos:[a],scroll,state,motion,connection} = featureLoops();
  scroll(60);
  motion.matches = true;
  motion.dispatchEvent(new Event('change'));
  expect(state.size).toBe(0);
  expect(a.controls).toBe(true);
  await a.play();
  expect(state.has(a)).toBe(true);
  expect(a.loop).toBe(false);
  scroll(0);
  connection.saveData=true;
  motion.matches=false;
  motion.dispatchEvent(new Event('change'));
  scroll(80);
  expect(state.size).toBe(0);
  expect(a.controls).toBe(true);
  connection.saveData=false;
  connection.dispatchEvent(new Event('change'));
  expect(state.has(a)).toBe(true);
  expect(a.loop && !a.controls).toBe(true);
});

test('a blocked loop falls back to native controls without repeated attempts', async()=>{
  const {videos:[a],scroll} = featureLoops();
  vi.mocked(a.play).mockRejectedValueOnce(new DOMException('blocked','NotAllowedError'));
  scroll(70);
  await Promise.resolve();
  expect(a.controls).toBe(true);
  scroll(0);
  scroll(80);
  expect(a.play).toHaveBeenCalledOnce();
  await a.play();
  expect(a.paused).toBe(false);
});

test('interrupting a pending play on scroll does not disable the next autoplay', async()=>{
  const {videos:[a],scroll} = featureLoops();
  vi.mocked(a.play).mockRejectedValueOnce(new DOMException('interrupted','AbortError'));
  scroll(5);
  scroll(0);
  await Promise.resolve();
  scroll(1);
  expect(a.play).toHaveBeenCalledTimes(2);
  expect(a.controls || a.paused).toBe(false);
});

test('scrolling between sections is reversible, coalesced and cleared on reduced motion', () => {
  document.body.innerHTML = `
    <header><div class="links"><a href="#first">First</a><a href="#second">Second</a></div>
      <a hreflang="en" href="/en/">English</a></header>
    <div class="sections"><section id="first"></section><section id="second"></section></div>`;
  const first = document.querySelector<HTMLElement>('#first')!;
  const second = document.querySelector<HTMLElement>('#second')!;
  const events: Record<string, () => void> = {};
  const motion = { matches:true, addEventListener: (_:string, fn:()=>void) => { events.motion = fn; } };
  const frames: Array<()=>void> = [];
  const viewport = {
    innerHeight:1100, scrollY:0, matchMedia:()=>motion,
    requestAnimationFrame: (draw:()=>void) => frames.push(draw),
    addEventListener: (name:string, fn:()=>void) => { events[name] = fn; },
  };
  const box = (top:number, height=1000) => ({ top, bottom:top+height, height }) as DOMRect;
  vi.spyOn(document.documentElement,'scrollHeight','get').mockReturnValue(2100);
  vi.spyOn(document.querySelector('header')!,'getBoundingClientRect').mockReturnValue(box(0,100));
  vi.spyOn(first,'getBoundingClientRect').mockImplementation(()=>box(100-viewport.scrollY));
  vi.spyOn(second,'getBoundingClientRect').mockImplementation(()=>box(1100-viewport.scrollY));
  Function('document','window',source('tour.js'))(document,viewport);
  function scroll(y:number) {
    viewport.scrollY = y;
    events.scroll();
    events.scroll();
    expect(frames).toHaveLength(1);
    frames.shift()!();
  }
  expect(document.querySelector('[data-crossing]')).toBeNull();
  scroll(500);
  const entering = second.style.getPropertyValue('--arrival');
  expect(Number(entering)).toBeGreaterThan(0);
  expect(Number(entering)).toBeLessThan(1);
  expect(Number(first.style.getPropertyValue('--departure'))).toBeGreaterThan(0);
  expect(second.style.getPropertyValue('--seam')).toBe('0.5000');
  scroll(1000);
  expect(document.querySelector('[data-crossing]')).toBeNull();
  expect(document.querySelector('[aria-current]')?.textContent).toBe('Second');
  scroll(500);
  expect(second.style.getPropertyValue('--arrival')).toBe(entering);
  motion.matches = false;
  events.motion();
  frames.shift()!();
  expect(document.querySelector('[data-crossing]')).toBeNull();
  expect(second.style.getPropertyValue('--arrival')).toBe('');
  scroll(600);
  expect(first.style.getPropertyValue('--departure')).toBe('');
});

test('the landing page keeps the language switch on a chapter omitted from the short navigation', () => {
  document.body.innerHTML = `
    <header><div class="links"><a href="#coding">Workbench</a></div><a hreflang="en" href="/en/">English</a></header>
    <section class="intro"></section>
    <div class="sections"><section id="coding"></section><section id="memory"></section></div>`;
  const links = document.querySelector<HTMLAnchorElement>('header [hreflang]')!;
  const sky = document.querySelector<HTMLElement>('.intro')!;
  const events: Record<string, () => void> = {};
  const viewport = {
    innerHeight:900, scrollY:0,
    matchMedia:()=>({matches:true}),
    requestAnimationFrame:(fn:()=>void)=>fn(),
    addEventListener:(name:string,fn:()=>void)=>{ events[name]=fn; },
  };
  vi.spyOn(document.documentElement,'scrollHeight','get').mockReturnValue(2700);
  document.querySelectorAll('section').forEach((el,i)=>{
    vi.spyOn(el,'getBoundingClientRect').mockImplementation(()=>{
      const top = i*900-viewport.scrollY;
      return {top,bottom:top+900,height:900} as DOMRect;
    });
  });
  Function('document','window',source('tour.js'))(document,viewport);
  expect(sky.style.getPropertyValue('--sky-offset')).toBe('1.0000');
  viewport.scrollY = 255;
  events.scroll();
  expect(sky.style.getPropertyValue('--sky-offset')).toBe('0.5000');
  viewport.scrollY = 1800;
  events.scroll();
  expect(sky.style.getPropertyValue('--sky-offset')).toBe('');
  expect(links.hash).toBe('#memory');
  expect(document.querySelector('[aria-current]')?.textContent).toBe('Workbench');
});
