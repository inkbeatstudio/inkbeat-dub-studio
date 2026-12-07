import { useState } from 'preact/hooks';
import { useStore } from '../app/store';
import { Btn, Panel, Select, Toggle } from './widgets';
import { t } from './i18n';

// Viewport presets (CSS px). These are browser viewport sizes, NOT hardware emulation.
export const DEVICES: { id: string; name: string; w: number; h: number; kind: 'phone' | 'tablet' | 'desktop' }[] = [
  { id: 'android-s', name: 'Android small (360×640)', w: 360, h: 640, kind: 'phone' },
  { id: 'android-l', name: 'Android large (412×915)', w: 412, h: 915, kind: 'phone' },
  { id: 's21p', name: 'Galaxy S21+ (384×854)', w: 384, h: 854, kind: 'phone' },
  { id: 'iphone', name: 'iPhone 15 (393×852)', w: 393, h: 852, kind: 'phone' },
  { id: 'iphone-pm', name: 'iPhone Pro Max (430×932)', w: 430, h: 932, kind: 'phone' },
  { id: 'tab8', name: 'Android tablet 8" (600×960)', w: 600, h: 960, kind: 'tablet' },
  { id: 'tab10', name: 'Android tablet 10" (800×1280)', w: 800, h: 1280, kind: 'tablet' },
  { id: 'tab12', name: 'Android tablet 12" (900×1440)', w: 900, h: 1440, kind: 'tablet' },
  { id: 'ipad-mini', name: 'iPad mini (744×1133)', w: 744, h: 1133, kind: 'tablet' },
  { id: 'ipad-air', name: 'iPad Air (820×1180)', w: 820, h: 1180, kind: 'tablet' },
  { id: 'ipad-11', name: 'iPad Pro 11" (834×1194)', w: 834, h: 1194, kind: 'tablet' },
  { id: 'ipad-13', name: 'iPad Pro 13" (1032×1376)', w: 1032, h: 1376, kind: 'tablet' },
  { id: 'desktop', name: 'Desktop (1366×768)', w: 1366, h: 768, kind: 'desktop' },
  { id: 'fhd', name: 'Desktop FHD (1920×1080)', w: 1920, h: 1080, kind: 'desktop' },
];
const WS: [string, string][] = [['studio', 'Dubbing'], ['timeline', 'Timeline'], ['mixer', 'Mixer'], ['script', 'Script'], ['subtitles', 'Subtitles'], ['characters', 'Characters'], ['qc', 'QC'], ['export', 'Export'], ['projects', 'Projects'], ['models', 'Models'], ['settings', 'Settings']];

export function Lab() {
  const p = useStore(s => s.project);
  const lang = useStore(s => s.lang);
  const [dev, setDev] = useState('android-l');
  const [land, setLand] = useState(false);
  const [ws, setWs] = useState('studio');
  const [theme, setTheme] = useState(useStore(s => s.theme));
  const [scale, setScale] = useState('1');
  const [custom, setCustom] = useState({ w: 400, h: 800 });
  const [safe, setSafe] = useState(true);
  const [zoom, setZoom] = useState(0.6);
  const d = dev === 'custom' ? { w: custom.w, h: custom.h } : DEVICES.find(x => x.id === dev)!;
  const w = land ? d.h : d.w, h = land ? d.w : d.h;
  const src = `index.html?embed=1&ws=${ws}&theme=${theme}&lang=${lang}&scale=${scale}${p ? `&project=${p.id}` : ''}`;
  return (
    <div class="lab">
      <Panel title="Visual Lab">
        <div class="col">
          <Select label="device" value={dev} options={[...DEVICES.map(x => [x.id, x.name] as [string, string]), ['custom', t('Custom size')]]} onChange={setDev} />
          {dev === 'custom' && <div class="row"><input type="number" value={custom.w} onInput={e => setCustom({ ...custom, w: Number((e.target as HTMLInputElement).value) })} /> × <input type="number" value={custom.h} onInput={e => setCustom({ ...custom, h: Number((e.target as HTMLInputElement).value) })} /></div>}
          <Toggle label={t('Landscape')} value={land} onChange={setLand} />
          <Toggle label={t('Safe-area frame')} value={safe} onChange={setSafe} />
          <Select label="workspace" value={ws} options={WS.map(([k, v]) => [k, t(v)] as [string, string])} onChange={setWs} />
          <Select label="theme" value={theme} options={[['dark', t('Dark')], ['light', t('Light')], ['contrast', t('High contrast')]]} onChange={v => setTheme(v as any)} />
          <Select label="text scale" value={scale} options={[['0.9', '90%'], ['1', '100%'], ['1.3', '130%'], ['1.5', '150%'], ['2', '200%']]} onChange={setScale} />
          <label class="sl"><span>{t('Zoom')}</span><input type="range" min={0.25} max={1} step={0.05} value={zoom} onInput={e => setZoom(Number((e.target as HTMLInputElement).value))} /><output>{Math.round(zoom * 100)}%</output></label>
          <div class="small muted">{t('The frame runs the real app (same code, same project storage). Device presets are viewport sizes — not hardware emulation. Screenshots: docs/previews/.')}</div>
          <Btn small onClick={() => window.open(src, '_blank')}>{t('Open frame in new tab')}</Btn>
          <div class="small mono">{w}×{h}</div>
        </div>
      </Panel>
      <div class="stage">
        <div class="device" style={{ width: w * zoom + 24 + 'px', height: h * zoom + 24 + 'px', padding: safe ? '12px' : '4px' }}>
          <iframe title="preview" src={src} style={{ width: w + 'px', height: h + 'px', transform: `scale(${zoom})` }} />
        </div>
      </div>
    </div>
  );
}
