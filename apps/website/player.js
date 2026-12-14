// A normal video link remains usable when JS or inline playback is unavailable.
const demo = document.querySelector('.screen video');
const poster = document.querySelector('.screen .poster');
const links = document.querySelectorAll('[data-watch]');

if (demo?.canPlayType('video/mp4') && poster) {
  for (const link of links) link.addEventListener('click', async event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    poster.hidden = true;
    demo.hidden = false;
    demo.focus({preventScroll:true});
    demo.scrollIntoView({block:'center'});
    try {
      if (link.hasAttribute('data-start')) demo.currentTime = Number(link.dataset.start);
      else if (demo.ended) demo.currentTime = 0;
      await demo.play();
    } catch (error) {
      if (error.name === 'AbortError') return;
      if (error.name === 'NotAllowedError') return; // Keep the native controls for a user gesture.
      poster.hidden = false;
      demo.hidden = true;
      location.assign(link.href);
    }
  });
}

// Reflect scrubbing and ordinary playback in the chapter strip too.
if (demo) {
  const chapters = [...document.querySelectorAll('.chapters [data-start]')];
  let current;
  function syncChapter() {
    const next = demo.ended ? null : chapters.findLast(a => Number(a.dataset.start) <= demo.currentTime);
    if (next === current) return;
    current?.removeAttribute('aria-current');
    next?.setAttribute('aria-current','time');
    current = next;
  }
  for (const event of ['play','seeking','timeupdate','ended']) demo.addEventListener(event, syncChapter);
}
for (const playing of document.querySelectorAll('video')) playing.addEventListener('play', () => {
  for (const video of document.querySelectorAll('video')) {
    if (video !== playing && !video.paused) video.pause();
  }
});

// The full film starts on request. Silent feature loops share a single playback
// slot. Overlapping tabs all intersect the viewport, even the inert ones.
function watchClips() {
  const clips = [...document.querySelectorAll('.clip video')].filter(v=>v.canPlayType('video/mp4'));
  if (!clips.length || !window.IntersectionObserver) return;

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const connection = window.navigator.connection;
  const automatic = () => !reduced.matches && !connection?.saveData;
  const visible = new Map();
  const held = new Set();
  let current = null;

  function stop() {
    const previous = current;
    current = null;
    previous?.pause();
  }

  async function start(video, manual = false) {
    stop();
    current = video;
    video.loop = automatic();
    video.muted = true;
    if (manual) {
      held.delete(video);
      if (demo && !demo.paused) demo.pause();
    }
    try {
      await video.play();
    } catch (error) {
      if (current !== video || error.name === 'AbortError') return;
      // Don't retry a blocked autoplay until the visitor asks to play it.
      current = null;
      held.add(video);
      if (manual) video.controls = true;
    }
  }

  function sync() {
    if (document.hidden || (demo && !demo.paused)) return stop();
    const eligible = video => !video.closest('[inert]') && !held.has(video);
    if (current && eligible(current) && visible.get(current) >= .2) return;
    stop();
    if (!automatic()) return;
    let best;
    for (const [video, ratio] of visible) {
      if (ratio >= .45 && eligible(video) && (!best || ratio > visible.get(best))) best = video;
    }
    if (best) start(best);
  }

  const observer = new window.IntersectionObserver(entries=>{
    for (const entry of entries) {
      const ratio = entry.isIntersecting
        ? entry.intersectionRect.height / Math.max(1, Math.min(entry.boundingClientRect.height, entry.rootBounds?.height || Infinity))
        : 0;
      visible.set(entry.target,ratio);
    }
    sync();
  },{threshold:[0,.1,.2,.3,.4,.45,.5,.6,.7,.8,.9,1]});

  for (const video of clips) {
    const toggle = video.closest('.clip').querySelector('.clip-toggle');
    const label = () => {
      toggle.textContent = video.paused ? toggle.dataset.play : toggle.dataset.pause;
      toggle.toggleAttribute('data-playing',!video.paused);
    };
    video.controls = false;
    toggle.hidden = false;
    label();
    for (const event of ['play','pause','ended']) video.addEventListener(event,label);
    toggle.addEventListener('click',()=>{
      if (video.paused) start(video,true);
      else {
        held.add(video);
        stop();
      }
    });
    observer.observe(video);
  }
  function preferencesChanged() {
    if (!automatic()) stop();
    sync();
  }
  reduced.addEventListener('change',preferencesChanged);
  connection?.addEventListener?.('change',preferencesChanged);
  document.addEventListener('visibilitychange',sync);
  document.addEventListener('scenechange',sync);
  demo?.addEventListener('play',sync);
  demo?.addEventListener('pause',sync);
  demo?.addEventListener('ended',sync);
}
watchClips();
