import { useEffect } from 'preact/hooks';
import { store, useStore, Sheet as SheetId } from '../app/store';
import { Projects, QC, ExportPage } from './Pages';
import { Script, Subtitles, Characters } from './Workspaces';
import { Timeline } from './Timeline';
import { Mixer } from './Mixer';
import { t } from './i18n';

const TITLES: Record<SheetId, [string, string, string]> = {
  projects: ['📁', 'My projects', 'Open, create, back up or delete projects.'],
  script: ['✎', 'Text of the lines', 'Correct the recognised text and the translation. Changes are saved by themselves.'],
  timeline: ['✂', 'Editing', 'Move, trim and split clips on the tracks.'],
  mixer: ['🎚', 'Sound', 'Volume, pan and effects of each track.'],
  characters: ['🎭', 'Voices and roles', 'Names of the characters found in the video and who voices them.'],
  subtitles: ['💬', 'Subtitles', 'Subtitles of the video and their checks.'],
  formats: ['⤓', 'Other formats', 'Sound files, stems, subtitles, REAPER, actor packages.'],
  qc: ['✓', 'Detailed check', 'Loudness of the mix and every problem found in the project.'],
};

const NEED_PROJECT: SheetId[] = ['script', 'timeline', 'mixer', 'characters', 'subtitles', 'formats', 'qc'];

export function openSheet(id: SheetId) { store.set({ sheet: id }); }
export function closeSheet() { store.set({ sheet: undefined }); }

export function SheetHost() {
  const id = useStore(s => s.sheet);
  const p = useStore(s => s.project);
  useEffect(() => {
    if (!id) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !store.state.settingsOpen) closeSheet(); };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [id]);
  if (!id || (NEED_PROJECT.includes(id) && !p)) return null;
  const [icon, title, hint] = TITLES[id];
  return (
    <div class="overlay sheet-overlay" data-testid="sheet" data-sheet={id} onClick={e => { if (e.target === e.currentTarget) closeSheet(); }}>
      <div class="overlay-card sheet-card" role="dialog" aria-label={t(title)}>
        <div class="sheet-head">
          <div><h2>{icon} {t(title)}</h2><div class="small muted">{t(hint)}</div></div>
          <button class="toast-x" data-testid="sheet-close" aria-label={t('Close')} title={t('Close')} onClick={closeSheet}>✕</button>
        </div>
        <div class="sheet-body" key={id}>
          {id === 'projects' ? <Projects /> : id === 'script' ? <Script /> : id === 'timeline' ? <Timeline /> : id === 'mixer' ? <Mixer />
            : id === 'characters' ? <Characters /> : id === 'subtitles' ? <Subtitles /> : id === 'formats' ? <ExportPage /> : <QC />}
        </div>
      </div>
    </div>
  );
}
