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

// Silent clips follow their own visibility, independently of the on-demand film.
// Stacked tabs share the same bounds, so only the selected scene may play.
function watchClips() {
  const clips = [...document.querySelectorAll('.clip video')].filter(v=>v.canPlayType('video/mp4'));
  if (!clips.length || !window.IntersectionObserver) return;

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const connection = window.navigator.connection;
  const visible = new Set();
  const blocked = new Set();

  function sync() {
    for (const video of clips) {
      if (document.hidden || !visible.has(video) || video.closest('[inert]')) {
        if (!video.paused) video.pause();
      } else if (video.paused && !video.controls) {
        video.play().catch(error => {
          // Scrolling away or changing tabs can interrupt a pending play().
          if (error.name === 'AbortError') return;
          blocked.add(video);
          video.controls = true;
        });
      }
    }
  }

  const observer = new window.IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting) visible.add(target);
      else visible.delete(target);
    }
    sync();
  });

  function preferencesChanged() {
    const automatic = !reduced.matches && !connection?.saveData;
    for (const video of clips) {
      if (!automatic && video.loop && !video.paused) video.pause();
      video.loop = automatic;
      video.controls = !automatic || blocked.has(video);
    }
    sync();
  }

  for (const video of clips) {
    video.muted = true;
    observer.observe(video);
  }
  preferencesChanged();
  reduced.addEventListener('change',preferencesChanged);
  connection?.addEventListener?.('change',preferencesChanged);
  document.addEventListener('visibilitychange',sync);
  document.addEventListener('scenechange',sync);
}
watchClips();
