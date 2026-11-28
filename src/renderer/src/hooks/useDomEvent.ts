import { useEffect, useLayoutEffect, useRef } from 'react';

type DomTarget = Window | Document | HTMLElement | SVGElement | VisualViewport;
type DomEvents<T extends DomTarget> =
  T extends Window ? WindowEventMap :
  T extends Document ? DocumentEventMap :
  T extends HTMLElement ? HTMLElementEventMap :
  T extends SVGElement ? SVGElementEventMap :
  VisualViewportEventMap;
type DomEvent<T extends DomTarget, K extends string> = K extends keyof DomEvents<T> ? DomEvents<T>[K] : Event;
type DomEventOptions = boolean | Pick<AddEventListenerOptions, 'capture' | 'passive'>;

/** A native DOM listener whose registration follows the target and options. */
export function useDomEvent<T extends DomTarget, K extends string>(
  target: T | null,
  name: K,
  listener: (event: DomEvent<T, K>) => void,
  options?: DomEventOptions
): void {
  const committed = useRef({ target, name, listener });
  const capture = typeof options === 'boolean' ? options : options?.capture ?? false;
  const passive = typeof options === 'object' ? options.passive : undefined;
  useLayoutEffect(() => {
    committed.current = { target, name, listener };
  }, [target, name, listener]);

  useEffect(() => {
    if (!target) return;
    const receive = (event: Event): void => {
      if (committed.current.target === target && committed.current.name === name) {
        committed.current.listener(event as DomEvent<T, K>);
      }
    };
    target.addEventListener(name, receive, { capture, passive });
    return () => target.removeEventListener(name, receive, capture);
  }, [target, name, capture, passive]);
}
