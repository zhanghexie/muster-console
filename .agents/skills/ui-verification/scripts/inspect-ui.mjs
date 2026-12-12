// This function runs in the isolated page. Keep snapshots free of DOM text and input values.
function inspect({ selector, rules, index }) {
  const elements = [...document.querySelectorAll(selector)];
  const rect = (el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height };
  };
  function rendered(el) {
    const r = rect(el);
    if (!r.width || !r.height || getComputedStyle(el).visibility !== 'visible') return false;
    for (let node = el; node; node = node.parentElement) {
      const css = getComputedStyle(node);
      if (Number(css.opacity) === 0 || css.contentVisibility === 'hidden') return false;
    }
    return true;
  }
  const visible = elements.filter(rendered);
  const errors = [],
    warnings = [];
  const el = index == null ? (visible[0] ?? elements[0]) : elements[index];
  const result = {
    target: selector,
    matches: elements.length,
    visibleMatches: visible.length,
    index: elements.indexOf(el),
    visible: !!el && rendered(el),
    theme: document.documentElement.dataset.theme ?? null,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    forcedColors: matchMedia('(forced-colors: active)').matches,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    documentOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
  };
  const out = { metrics: result, errors, warnings };
  if (rules.visible === false) {
    if (result.visible) errors.push('expected hidden or absent target');
    return out;
  }
  if (!result.visible) {
    errors.push('target is not visible');
    return out;
  }
  if (visible.length > 1 && index == null) warnings.push('multiple visible matches, measuring first');
  // CDP only attributes text to its immediate host. Sample nested text without exporting it.
  result.fontPaths = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const hosts = new Set([el]);
  for (let i = 0; i < 100 && result.fontPaths.length < 8; i++) {
    const node = walker.nextNode();
    if (!node) break;
    const host = node.parentElement;
    if (!node.nodeValue.trim() || hosts.has(host) || !rendered(host)) continue;
    hosts.add(host);
    let path = '';
    for (let current = host; current !== el; current = current.parentElement) {
      const index = Array.prototype.indexOf.call(current.parentElement.children, current) + 1;
      path = ' > :nth-child(' + index + ')' + path;
    }
    result.fontPaths.push(':scope' + path);
  }
  const r = el.getBoundingClientRect(),
    css = getComputedStyle(el);
  let left = Math.max(0, r.left),
    right = Math.min(innerWidth, r.right),
    top = Math.max(0, r.top),
    bottom = Math.min(innerHeight, r.bottom);
  for (let p = el.parentElement; p; p = p.parentElement) {
    const pr = p.getBoundingClientRect(),
      style = getComputedStyle(p);
    // Client/offset dimensions use local CSS units. DOMRect already includes zoom/scale.
    if (p === document.documentElement) continue;
    const sx = p.offsetWidth ? pr.width / p.offsetWidth : 1;
    const sy = p.offsetHeight ? pr.height / p.offsetHeight : 1;
    const x = pr.left + p.clientLeft * sx,
      y = pr.top + p.clientTop * sy;
    if (style.overflowX !== 'visible') {
      left = Math.max(left, x);
      right = Math.min(right, x + p.clientWidth * sx);
    }
    if (style.overflowY !== 'visible') {
      top = Math.max(top, y);
      bottom = Math.min(bottom, y + p.clientHeight * sy);
    }
  }
  const clipped = right - left < r.width - 1 || bottom - top < r.height - 1;
  const hit = (x, y) => el.contains(document.elementFromPoint(x, y));
  const centerHit = hit(r.left + r.width / 2, r.top + r.height / 2);
  const hits = [0.15, 0.5, 0.85]
    .flatMap((a) => [0.15, 0.5, 0.85].map((b) => hit(left + (right - left) * a, top + (bottom - top) * b)))
    .filter(Boolean).length;
  const disabled = el.matches(':disabled') || !!el.closest('[inert],[aria-disabled=true]');
  const focused = el === document.activeElement;
  const scrollX = el.scrollWidth > el.clientWidth + 1,
    scrollY = el.scrollHeight > el.clientHeight + 1;
  Object.assign(result, {
    bounds: rect(el),
    clientWidth: el.clientWidth,
    scrollWidth: el.scrollWidth,
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
    scrollX,
    scrollY,
    clipped,
    centerHit,
    hits,
    disabled,
    focused,
    focusWithin: el.contains(document.activeElement),
    focusTag: document.activeElement?.localName,
    fontFamily: css.fontFamily,
    fontSize: css.fontSize,
    fontWeight: css.fontWeight,
    lineHeight: css.lineHeight,
    color: css.color,
    background: css.backgroundColor,
    border: css.borderColor,
    radius: css.borderRadius,
    padding: css.padding,
    gap: css.gap,
    styles: {}
  });
  if (right <= left || bottom <= top) errors.push('outside visible area or fully clipped');
  const flag = (condition, rule, message) => {
    if (condition && rules[rule] !== false) (rules[rule] ? errors : warnings).push(message);
  };
  flag(clipped, 'inside', 'clipped by ancestor or viewport');
  flag(!hits || (rules.clickable && (!centerHit || disabled)), 'clickable', 'hit test failed or disabled');
  flag(scrollX || result.documentOverflowX, 'fitX', 'horizontal overflow');
  if (rules.fitY && scrollY) errors.push('vertical overflow');
  if (rules.focused != null && focused !== rules.focused) errors.push('focus mismatch');
  if (rules.gap) {
    const { selector: peer, side, px, tolerance = 1 } = rules.gap;
    const peers = [...document.querySelectorAll(peer)].filter(rendered);
    if (peers.length !== 1) errors.push('gap needs one visible reference');
    else {
      const b = peers[0].getBoundingClientRect();
      result.measuredGap = {
        left: r.left - b.right,
        right: b.left - r.right,
        top: r.top - b.bottom,
        bottom: b.top - r.bottom
      }[side];
      if (Math.abs(result.measuredGap - px) > tolerance) errors.push('gap mismatch at ' + side);
    }
  }
  if (rules.avoid) {
    const others = [...document.querySelectorAll(rules.avoid)].filter(rendered);
    if (!others.length) errors.push('missing visible overlap reference');
    for (const other of others) {
      const b = other.getBoundingClientRect();
      if (
        Math.min(b.right, r.right) - Math.max(b.left, r.left) > 1 &&
        Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top) > 1
      )
        errors.push('overlap with ' + rules.avoid);
    }
  }
  if (rules.align) {
    const { selector: peer, edge, tolerance = 1 } = rules.align;
    const peers = [...document.querySelectorAll(peer)].filter(rendered);
    if (peers.length !== 1 || Math.abs(peers[0].getBoundingClientRect()[edge] - r[edge]) > tolerance)
      errors.push('alignment mismatch at ' + edge);
  }
  for (const [key, value] of Object.entries(rules.styles ?? {})) {
    const actual = css[key];
    let expected = value;
    if (value.includes('var(')) {
      // Resolve tokens in the target's inherited context, with no layout contribution.
      const probe = document.createElement('span');
      probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none';
      for (const [, name] of value.matchAll(/var\(\s*(--[\w-]+)/g)) {
        const token = css.getPropertyValue(name);
        if (!token.trim()) errors.push('missing token ' + name);
        probe.style.setProperty(name, token);
      }
      probe.style[key] = value;
      document.body.append(probe);
      try {
        expected = getComputedStyle(probe)[key];
      } finally {
        probe.remove();
      }
    }
    result.styles[key] = { actual, expected };
    if (!actual || actual !== expected) errors.push(key + ' expected ' + expected + ' received ' + actual);
  }
  return out;
}

function validate(rules, index) {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw new Error('Invalid expectations');
  if (index != null && (!Number.isSafeInteger(index) || index < 0)) throw new Error('Invalid index');
  for (const [key, value] of Object.entries(rules)) {
    if (['visible', 'inside', 'clickable', 'fitX', 'fitY', 'focused'].includes(key) && typeof value === 'boolean')
      continue;
    if (key === 'font' && typeof value === 'string' && value.trim()) continue;
    if (
      key === 'gap' &&
      typeof value?.selector === 'string' &&
      ['left', 'right', 'top', 'bottom'].includes(value.side) &&
      Number.isFinite(value.px) &&
      Number.isFinite(value.tolerance ?? 1) &&
      (value.tolerance ?? 1) >= 0
    )
      continue;
    if (key === 'avoid' && typeof value === 'string' && value.trim()) continue;
    if (
      key === 'styles' &&
      value &&
      typeof value === 'object' &&
      Object.keys(value).length &&
      Object.entries(value).every(([k, v]) => /^[a-z][a-zA-Z]+$/.test(k) && typeof v === 'string' && v)
    )
      continue;
    if (
      key === 'align' &&
      typeof value?.selector === 'string' &&
      ['left', 'right', 'top', 'bottom'].includes(value.edge) &&
      Number.isFinite(value.tolerance ?? 1) &&
      (value.tolerance ?? 1) >= 0
    )
      continue;
    throw new Error('Unknown or invalid expectation: ' + key);
  }
  if (rules.visible === false && Object.keys(rules).length > 1)
    throw new Error('Hidden targets only accept visible:false');
}

export async function inspector(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  return async (selector, rules = {}, index) => {
    validate(rules, index);
    const result = await page.evaluate(inspect, { selector, rules, index });
    if (result.metrics.visible) {
      const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
      const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
      const nodeId = nodeIds[result.metrics.index];
      if (!nodeId) throw new Error('Target disappeared during font inspection');
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      const groups = await Promise.all(
        result.metrics.fontPaths.map(async (selector) => {
          const child = await cdp.send('DOM.querySelector', { nodeId, selector });
          if (!child.nodeId) return [];
          return (await cdp.send('CSS.getPlatformFontsForNode', child)).fonts;
        })
      );
      result.metrics.platformFonts = [...fonts, ...groups.flat()];
      delete result.metrics.fontPaths;
      if (rules.font && !result.metrics.platformFonts.some((f) => f.familyName === rules.font && f.glyphCount > 0))
        result.errors.push('no rendered glyphs in font ' + rules.font);
    }
    return result;
  };
}
