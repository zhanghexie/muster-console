import { useEffect, type MutableRefObject, type RefObject } from 'react';

type Flow = ReadonlyArray<{ id: string; n: number; speed: number; color: string }>;
/** Own SVG particles and animation frames for currently active memory flows. */
export function useMemoryFlowParticles(cardRef: RefObject<HTMLElement | null>, pathRefs: MutableRefObject<Record<string, SVGPathElement | null>>, flow: Flow, flowEdges: ReadonlySet<string>): void {
  useEffect(() => {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      return;
    const movers: Array<{ el: SVGCircleElement; path: SVGPathElement; len: number; speed: number; t: number }> = [];
    const layer = cardRef.current?.querySelector('#mflow-particles');
    if (!layer) return;
    layer.replaceChildren();
    for (const cfg of flow) {
      if (!flowEdges.has(cfg.id)) continue; // 真信号门控：无近期事件不挂粒子
      const path = pathRefs.current[cfg.id];
      if (!path) continue;
      let len = 1;
      try {
        len = path.getTotalLength() || 1;
      } catch {
        len = 1;
      }
      for (let i = 0; i < cfg.n; i++) {
        const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        c.setAttribute('r', '2.1');
        c.setAttribute('class', 'mflow-particle');
        c.setAttribute('fill', cfg.color);
        layer.appendChild(c);
        movers.push({ el: c, path, len, speed: cfg.speed, t: Math.random() * (len / cfg.speed) });
      }
    }
    let last = performance.now();
    let raf = 0;
    const tick = (now: number): void => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      for (const m of movers) {
        m.t = (m.t + dt) % (m.len / m.speed);
        try {
          const pt = m.path.getPointAtLength(Math.min(m.len, m.t * m.speed));
          m.el.setAttribute('cx', String(pt.x));
          m.el.setAttribute('cy', String(pt.y));
        } catch {
          /* jsdom 无 path 测长 */
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      layer.replaceChildren();
    };
  }, [cardRef, pathRefs, flow, flowEdges]);

}
