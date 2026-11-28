import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Schedule one browser frame for a committed set of inputs. */
export function useNextAnimationFrame(identity: readonly unknown[] | null, draw: FrameRequestCallback): void {
  const [key, setKey] = useState(identity);
  const changed = key === null ? identity !== null : identity === null ||
    key.length !== identity.length || key.some((part, index) => !Object.is(part, identity[index]));
  if (changed) setKey(identity);
  const currentKey = changed ? identity : key;
  const committed = useRef({ key: currentKey, draw });
  useLayoutEffect(() => { committed.current = { key: currentKey, draw }; }, [currentKey, draw]);
  useEffect(() => {
    if (currentKey === null) return;
    const id = requestAnimationFrame(time => {
      if (committed.current.key === currentKey) committed.current.draw(time);
    });
    return () => cancelAnimationFrame(id);
  }, [currentKey]);
}
