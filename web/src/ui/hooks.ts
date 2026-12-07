import { useEffect, useRef, useState } from 'preact/hooks';
import { runtime } from '../app/store';
import type { TransportState } from '../app/runtime';

export { runtime };
export type TransportStateExport = TransportState;

/** Subscribe to transport at frame rate with a selector (re-renders only on change). */
export function useTransport<T>(sel: (s: TransportState) => T, eq: (a: T, b: T) => boolean = Object.is): T {
  const [v, setV] = useState(() => sel(runtime.state));
  const ref = useRef(v);
  useEffect(() => runtime.subscribe(s => { const n = sel(s); if (!eq(n, ref.current)) { ref.current = n; setV(n); } }), []);
  return v;
}

export function useSize<T extends HTMLElement>(): [preact.RefObject<T>, { w: number; h: number }] {
  const ref = useRef<T>(null);
  const [s, setS] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setS({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, s];
}
