import { ComponentChildren, JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { runtime, TransportStateExport } from './hooks';
import { t } from './i18n';

export function Btn(p: JSX.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: string; small?: boolean; icon?: boolean; pressed?: boolean }) {
  const { kind, small, icon, pressed, class: cls, ...rest } = p;
  return <button type="button" class={`btn ${kind ?? ''} ${small ? 'small' : ''} ${icon ? 'icon' : ''} ${pressed !== undefined ? 'toggle' : ''} ${cls ?? ''}`} aria-pressed={pressed === undefined ? undefined : pressed} {...rest} />;
}

export function Field({ label, children }: { label: string; children: ComponentChildren }) {
  return <label class="field"><span>{label}</span>{children}</label>;
}

/** Text input that commits on blur/Enter (keeps undo history clean). */
export function TextIn({ value, onCommit, placeholder, area, ...rest }: { value: string; onCommit: (v: string) => void; placeholder?: string; area?: boolean; [k: string]: any }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => { if (v !== value) onCommit(v); };
  if (area) return <textarea value={v} placeholder={placeholder} onInput={e => setV((e.target as HTMLTextAreaElement).value)} onBlur={commit} {...rest} />;
  return <input type="text" value={v} placeholder={placeholder} onInput={e => setV((e.target as HTMLInputElement).value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') { (e.target as HTMLInputElement).blur(); } e.stopPropagation(); }} {...rest} />;
}

export function NumIn({ value, onCommit, step = 1, min, max, ...rest }: { value: number; onCommit: (v: number) => void; step?: number; min?: number; max?: number; [k: string]: any }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  const commit = () => { const n = Number(v); if (Number.isFinite(n) && n !== value) onCommit(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n))); else setV(String(value)); };
  return <input type="number" value={v} step={step} min={min} max={max} onInput={e => setV((e.target as HTMLInputElement).value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') commit(); e.stopPropagation(); }} {...rest} />;
}

export function Slider({ label, value, min, max, step = 0.1, unit = '', onInput, fmt, disabled }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onInput: (v: number) => void; fmt?: (v: number) => string; disabled?: boolean }) {
  return (
    <label class="sl">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} aria-label={label} onInput={e => onInput(Number((e.target as HTMLInputElement).value))} onDblClick={() => onInput(Math.max(min, Math.min(max, 0)))} />
      <output>{fmt ? fmt(value) : `${Math.round(value * 100) / 100}${unit}`}</output>
    </label>
  );
}

export function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return <label class="inline"><input type="checkbox" checked={value} onChange={e => onChange((e.target as HTMLInputElement).checked)} />{label}</label>;
}

export function Select<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label?: string }) {
  return <select value={value} aria-label={label} onChange={e => onChange((e.target as HTMLSelectElement).value as T)}>{options.map(([k, v]) => <option value={k}>{v}</option>)}</select>;
}

export function Knob({ value, min, max, onInput, label, size = 44, onStart, onEnd, testid }: { value: number; min: number; max: number; onInput: (v: number) => void; label: string; size?: number; onStart?: (v: number) => void; onEnd?: () => void; testid?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const frac = (value - min) / (max - min);
  const onDown = (e: PointerEvent) => {
    const el = ref.current!; el.setPointerCapture(e.pointerId); onStart?.(value);
    const y0 = e.clientY, v0 = value;
    const mv = (ev: PointerEvent) => onInput(Math.max(min, Math.min(max, v0 + ((y0 - ev.clientY) / 150) * (max - min))));
    const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); onEnd?.(); };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
  };
  return <div ref={ref} class="knob" data-testid={testid} role="slider" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
    style={{ width: size, height: size, '--r': `${-135 + frac * 270}deg` }} onPointerDown={onDown as any} onDblClick={() => onInput(0)}
    onKeyDown={e => { const st = (max - min) / 50; if (e.key === 'ArrowUp' || e.key === 'ArrowRight') onInput(Math.min(max, value + st)); if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') onInput(Math.max(min, value - st)); e.stopPropagation(); }} />;
}

/** Peak meter bound directly to runtime state (no Preact re-render per frame). */
export function Meter({ get, vertical }: { get: (s: TransportStateExport) => number; vertical?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => runtime.subscribe(s => {
    const v = get(s);
    const db = 20 * Math.log10(v + 1e-9);
    const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
    if (ref.current) { if (vertical) ref.current.style.height = pct + '%'; else ref.current.style.width = pct + '%'; }
  }), []);
  return <div class={vertical ? 'vmeter' : 'meterbar'}><div ref={ref} /></div>;
}

export function Badge({ kind }: { kind: 'real' | 'demo' | 'native' | 'unavailable' | 'partial' }) {
  const label = { real: 'REAL WEB', demo: 'DEMO', native: 'NATIVE ONLY', unavailable: 'UNAVAILABLE', partial: 'PARTIAL' }[kind];
  return <span class={`badge ${kind}`}>{label}</span>;
}

export function Panel({ title, children, extra, class: cls }: { title?: string; children: ComponentChildren; extra?: ComponentChildren; class?: string }) {
  return <section class={`panel ${cls ?? ''}`}>{title && <h3>{title}<span class="spacer" />{extra}</h3>}{children}</section>;
}

export function Empty({ children }: { children: ComponentChildren }) { return <div class="empty">{children}</div>; }

export function Stars({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return <span class="stars" role="radiogroup" aria-label={t('Rating')}>{[1, 2, 3, 4, 5].map(i => <button aria-label={`${i}`} class={i <= value ? 'on' : ''} onClick={() => onChange(i === value ? 0 : i)}>★</button>)}</span>;
}

export const fmtDb = (v: number) => (v <= -96 ? '-∞' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`);
export const fmtBytes = (b: number) => b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`;

// ---------- activity / progress (animations respect prefers-reduced-motion and the lite tier) ----------
export function Spinner({ size = 16, label }: { size?: number; label?: string }) {
  return <span class="spinner" role={label ? 'status' : undefined} aria-label={label} style={{ width: `${size}px`, height: `${size}px` }} />;
}

/** Determinate circular progress (0..1). */
export function ProgressRing({ f, size = 40, stroke = 4, label }: { f: number; size?: number; stroke?: number; label?: string }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, v = Math.max(0, Math.min(1, f));
  return (
    <span class="ring" style={{ width: `${size}px`, height: `${size}px` }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle class="ring-bg" cx={size / 2} cy={size / 2} r={r} stroke-width={stroke} fill="none" />
        <circle class="ring-fg" cx={size / 2} cy={size / 2} r={r} stroke-width={stroke} fill="none" stroke-dasharray={c} stroke-dashoffset={c * (1 - v)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      {label && <span class="ring-label">{label}</span>}
    </span>
  );
}

/** Linear progress; without `f` it is an indeterminate moving stripe. */
export function ProgressBar({ f, thin }: { f?: number; thin?: boolean }) {
  return (
    <div class={`pbar ${f === undefined ? 'indet' : ''} ${thin ? 'thin' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={f === undefined ? undefined : Math.round(f * 100)}>
      <div class="pbar-fill" style={f === undefined ? undefined : { width: `${Math.max(2, Math.min(100, f * 100))}%` }} />
    </div>
  );
}

/** Placeholder block with a shimmer while content loads. */
export function Skeleton({ w = '100%', h = 14, r = 6 }: { w?: string; h?: number; r?: number }) {
  return <span class="skeleton" aria-hidden="true" style={{ width: w, height: `${h}px`, borderRadius: `${r}px` }} />;
}

/** Button that shows a spinner and stays disabled while its async action runs. */
export function AsyncBtn({ onClick, children, ...rest }: Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & { kind?: string; small?: boolean; onClick: () => Promise<unknown> | void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Btn {...rest} disabled={busy || rest.disabled} aria-busy={busy} class={`${busy ? 'is-busy' : ''} ${rest.class ?? ''}`}
      onClick={async () => { if (busy) return; setBusy(true); try { await onClick(); } finally { setBusy(false); } }}>
      {busy && <Spinner size={12} />}{children}
    </Btn>
  );
}
