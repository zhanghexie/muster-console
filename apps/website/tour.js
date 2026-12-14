// Enhance normal fragment links. Never move or remount a playing video.
(() => {
  const groups = document.querySelectorAll('[data-tour]');
  for (const group of groups) {
    const strip = group.querySelector('.tabs');
    const tabs = [...strip.querySelectorAll('a')];
    const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1)));
    if (!tabs.length || panels.some(panel => !group.contains(panel))) continue;

    const select = (index, user = false) => {
      tabs.forEach((tab, i) => {
        const active = i === index;
        const panel = panels[i];
        if (!active && panel.classList.contains('is-shown')) {
          panel.querySelectorAll('video').forEach(video => video.pause());
        }
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        panel.toggleAttribute('inert', !active);
        panel.setAttribute('aria-hidden', String(!active));
        panel.classList.toggle('is-shown', active);
      });
      strip.style.setProperty('--index', String(index));
      group.dispatchEvent(new Event("scenechange", {bubbles:true}));
      // Keep shareable links, without one Back entry per arrow key.
      if (user && location.protocol !== 'file:') history.replaceState(history.state, '', tabs[index].hash);
    };

    strip.setAttribute('role','tablist');
    tabs.forEach((tab, i) => {
      const panel = panels[i];
      tab.setAttribute('role','tab');
      tab.setAttribute('aria-controls',panel.id);
      panel.setAttribute('role','tabpanel');
      panel.setAttribute('aria-labelledby',tab.id);
      panel.classList.add('xfade');
      tab.addEventListener('click', event => {
        if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        select(i,true);
      });
      tab.addEventListener('keydown', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const targets = {
          ArrowLeft:(i+tabs.length-1)%tabs.length, ArrowRight:(i+1)%tabs.length,
          Home:0, End:tabs.length-1, ' ':i,
        };
        if (!Object.hasOwn(targets,event.key)) return;
        event.preventDefault();
        const next = targets[event.key];
        select(next,true);
        tabs[next].focus({preventScroll:true});
      });
    });
    const linkedIndex = () => tabs.findIndex(tab => tab.hash === location.hash);
    select(Math.max(0,linkedIndex()));
    window.addEventListener('hashchange',()=>{
      const index = linkedIndex();
      if (index >= 0) select(index);
    });
  }

  // Measure the stationary section boxes once. Move only their contents, so
  // reversing scroll retraces the same path and fragment positions stay fixed.
  const language = document.querySelector('header [hreflang]');
  const nav = document.querySelector('.links');
  if (!language || !nav) return;
  const header = document.querySelector('header');
  const chapters = [...document.querySelectorAll('.intro, .sections > section')];
  const intro = document.querySelector('.intro');
  const motion = window.matchMedia('screen and (prefers-reduced-motion: no-preference) and (forced-colors: none)');
  const unit = value => Math.min(1, Math.max(0, value));
  function composeChapter(section, rect, inset, height, remaining) {
    const start = Math.min(rect.top - inset, remaining) / height;
    const end = (rect.bottom - inset) / Math.min(height, rect.height);
    if (!motion.matches || end <= 0 || start >= 1 || (start <= 0 && end >= .65)) {
      if (section.hasAttribute('data-crossing')) {
        section.removeAttribute('data-crossing');
        section.style.removeProperty('--arrival');
        section.style.removeProperty('--departure');
        section.style.removeProperty('--seam');
      }
      return;
    }
    // Keep a still reading area, including short sections at the end of the page.
    const arrival = unit((start - .31) / .65);
    const departure = unit(1 - end / .65);
    const seam = unit(1 - start);
    section.toggleAttribute('data-crossing', true);
    section.style.setProperty('--arrival', arrival.toFixed(4));
    section.style.setProperty('--departure', departure.toFixed(4));
    section.style.setProperty('--seam', seam.toFixed(4));
  }

  // Keep the language link with the chapter that is actually being read.
  const links = [...nav.querySelectorAll('a[href^="#"]')];
  const sections = links.map(link=>document.getElementById(link.hash.slice(1)));
  let current = -1;
  function syncNavigation() {
    const inset = header.getBoundingClientRect().bottom;
    const height = Math.max(1,window.innerHeight - inset);
    const remaining = Math.max(0,document.documentElement.scrollHeight - window.innerHeight - window.scrollY);
    const bounds = new Map(chapters.map(section=>[section,section.getBoundingClientRect()]));
    const readingLine = window.innerHeight * .36;
    let next = -1;
    for (const [index,section] of sections.entries()) {
      if (bounds.get(section).top > readingLine) break;
      next = index;
    }
    if (current !== next) {
      links[current]?.removeAttribute('aria-current');
      current = next;
      const active = links[current];
      if (active) {
        active.setAttribute('aria-current','location');
        if (nav.scrollWidth > nav.clientWidth) {
          nav.scrollLeft = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
        }
      }
    }
    // The compact header groups chapters. A locale switch still lands on the
    // exact example, even when it has no dedicated link in the header.
    const section = chapters.findLast(chapter=>chapter.id && bounds.get(chapter).top <= readingLine);
    const scene = section?.querySelector('.scene.is-shown');
    const id = scene?.id || section?.id || '';
    if (language.hash.slice(1) !== id) language.hash = id;
    if (intro) {
      const travel = unit((inset - bounds.get(intro).top) / Math.min(510, height * .65));
      if (motion.matches && travel < 1) intro.style.setProperty('--sky-offset', (1 - travel).toFixed(4));
      else intro.style.removeProperty('--sky-offset');
    }
    for (const [chapter,rect] of bounds) composeChapter(chapter,rect,inset,height,remaining);
  }
  let scheduled = false;
  function requestUpdate() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(() => { scheduled = false; syncNavigation(); });
  }
  window.addEventListener('scroll',requestUpdate,{passive:true});
  window.addEventListener('resize',requestUpdate);
  window.addEventListener('pageshow',requestUpdate);
  motion.addEventListener?.('change',requestUpdate);
  if (window.ResizeObserver) {
    const sizes = new window.ResizeObserver(requestUpdate);
    for (const element of [header,...chapters]) sizes.observe(element);
  }
  for (const group of groups) {
    group.addEventListener('click',requestUpdate);
    group.addEventListener('keydown',requestUpdate);
  }
  syncNavigation();
})();
