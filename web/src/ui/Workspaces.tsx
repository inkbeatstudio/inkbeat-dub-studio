import { useState, useMemo } from 'preact/hooks';
import { store, useStore, edit, runtime, seek, toast, importSubtitleText } from '../app/store';
import * as E from '../core/edit';
import { byId, cueText, CueStatus } from '../core/model';
import { samplesToTimecode, timecodeToSamples, FPS, formatClock, msToSamples } from '../core/time';
import { detectSpeech, mixToMono } from '../core/vad';
import { checkSubtitles, shiftCues, splitCue, mergeCues, searchReplace, cps } from '../core/subtitles';
import { FX_PRESETS, applyPreset } from '../engine/fxparams';
import { exportSubtitles } from '../app/exporter';
import { checkGlossary } from '../core/library';
import { lengthBudget } from '../core/autoanalysis';
import { uid } from '../core/model';
import { pickFiles } from '../app/media';
import { Btn, Panel, TextIn, NumIn, Select, Empty, Toggle, Badge } from './widgets';
import { addCueAtPlayhead, VideoPanel } from './Studio';
import { t } from './i18n';

const STATUSES: CueStatus[] = ['todo', 'recorded', 'approved', 'retake'];

function TcIn({ value, onCommit }: { value: number; onCommit: (s: number) => void }) {
  const p = store.state.project!; const f = FPS[p.fps];
  return <TextIn value={samplesToTimecode(value, p.sampleRate, f)} class="mono" style={{ width: '9.5em' }} onCommit={v => { try { onCommit(timecodeToSamples(v, p.sampleRate, f)); } catch (e) { toast((e as Error).message, 'error'); } }} />;
}

export function Script() {
  const p = useStore(s => s.project)!;
  const sel = useStore(s => s.sel);
  const [vadThr, setVadThr] = useState(10);
  const [onlyChar, setOnlyChar] = useState('');
  const suggest = () => {
    const orig = p.clips.find(c => byId(p.tracks, c.trackId)?.kind === 'original');
    const pcm = orig && runtime.pcm.get(orig.mediaId);
    if (!orig || !pcm) return toast(t('Needs an Original track with decoded audio (import a video with audio)'), 'warn');
    const mono = mixToMono(pcm).subarray(orig.srcOffset, orig.srcOffset + orig.length);
    const regions = detectSpeech(mono, p.sampleRate, { thresholdDb: vadThr });
    let added = 0;
    edit('Suggest cues (VAD)', d => {
      for (const r of regions) {
        const s = orig.start + r.start, e = orig.start + r.end;
        if (d.cues.some(c => c.start < e && c.end > s)) continue;
        E.addCue(d, s, e, { origin: 'vad', confidence: r.confidence, notes: `VAD suggestion, confidence ${(r.confidence * 100).toFixed(0)}% — review` });
        added++;
      }
    });
    toast(`${regions.length} ${t('speech regions found')}, ${added} ${t('new cues added (overlaps skipped). Energy-based, may include music/SFX.')}`, 'info', 9000);
  };
  const cues = p.cues.filter(c => !onlyChar || c.characterId === onlyChar);
  return (
    <div class="col">
      <Panel title={t('Script & translation')} extra={<span class="small muted">{p.cues.length} {t('cues')}</span>}>
        <div class="row">
          <Btn kind="primary" onClick={addCueAtPlayhead}>+ {t('Cue at playhead')}</Btn>
          <Btn onClick={async () => { const [f] = await pickFiles('.srt,.vtt,.ass,.ssa'); if (f) importSubtitleText(await f.text(), f.name); }}>⤒ {t('Import subtitles → cues')}</Btn>
          <Btn onClick={suggest} title={t('Energy-based voice activity detection on the Original track')}>✦ {t('Suggest cues from original audio')}</Btn>
          <label class="inline">{t('VAD threshold')} <input type="number" style={{ width: '70px' }} value={vadThr} onInput={e => setVadThr(Number((e.target as HTMLInputElement).value))} /> dB</label>
          <span class="spacer" />
          <div style={{ minWidth: '160px' }}><Select label="filter" value={onlyChar} options={[['', t('All characters')], ...p.characters.map(c => [c.id, c.name] as [string, string])]} onChange={setOnlyChar} /></div>
        </div>
        <div class="small muted" style={{ marginTop: '6px' }}>{t('The text and the translation can be filled in automatically (step 1, “Get the text of the lines”); check them here. Workflow: Original → Translation → Adapted (lip-sync) → Approved.')}</div>
      </Panel>
      <Glossary />
      {!cues.length ? <Empty>{t('No cues.')}</Empty> :
        <div class="panel" style={{ overflow: 'auto' }}>
          <table class="t" data-testid="script-table">
            <thead><tr><th>#</th><th>{t('In / Out')}</th><th>{t('Character')}</th><th>{t('Original')}</th><th>{t('Translation')}</th><th>{t('Adapted')}</th><th>{t('Approved')}</th><th>{t('Emotion / notes')}</th><th>{t('Status')}</th><th /></tr></thead>
            <tbody>
              {cues.map(c => {
                const dur = (c.end - c.start) / p.sampleRate;
                const txt = cueText(c);
                const rate = txt.length / Math.max(0.1, dur);
                return (
                  <tr class={sel.cueId === c.id ? 'sel' : ''} onClick={() => store.set({ sel: { ...sel, cueId: c.id } })}>
                    <td class="mono"><a href="#" onClick={e => { e.preventDefault(); seek(c.start); }}>{String(c.number).padStart(3, '0')}</a>{c.origin === 'vad' && <div><span class="badge partial" title={c.notes}>VAD</span></div>}</td>
                    <td><TcIn value={c.start} onCommit={v => edit('Cue in', d => E.updateCue(d, c.id, { start: v }))} /><TcIn value={c.end} onCommit={v => edit('Cue out', d => E.updateCue(d, c.id, { end: v }))} /><div class={`small ${rate > 17 ? 'sev-warning' : 'muted'}`}>{dur.toFixed(2)} s · {rate.toFixed(0)} {t('ch/s')}</div>{(() => { const b = lengthBudget(dur, c.original, c.approved || c.adapted || c.translation); return <div class={`small ${b.status === 'long' ? 'sev-warning' : b.status === 'short' ? 'sev-info' : 'muted'}`} title={t('Lip-sync budget: characters / syllables vs original')}>≤{b.maxChars} {t('chars')} · {b.textSyllables}/{b.origSyllables} {t('syll.')}</div>; })()}</td>
                    <td style={{ minWidth: '110px' }}><Select label="character" value={c.characterId ?? ''} options={[['', '—'], ...p.characters.map(ch => [ch.id, ch.name] as [string, string])]} onChange={v => edit('Assign character', d => E.updateCue(d, c.id, { characterId: v || undefined }))} /></td>
                    <td style={{ minWidth: '160px' }}><TextIn area value={c.original} onCommit={v => edit('Edit original', d => E.updateCue(d, c.id, { original: v }))} /></td>
                    <td style={{ minWidth: '160px' }}><TextIn area value={c.translation} onCommit={v => edit('Edit translation', d => E.updateCue(d, c.id, { translation: v }))} /></td>
                    <td style={{ minWidth: '160px' }}><TextIn area value={c.adapted} onCommit={v => edit('Edit adapted', d => E.updateCue(d, c.id, { adapted: v }))} /></td>
                    <td style={{ minWidth: '160px' }}><TextIn area value={c.approved} onCommit={v => edit('Edit approved', d => E.updateCue(d, c.id, { approved: v }))} />
                      <Btn small onClick={() => edit('Approve text', d => E.updateCue(d, c.id, { approved: c.adapted || c.translation || c.original }))}>✓ {t('approve text')}</Btn></td>
                    <td style={{ minWidth: '140px' }}><TextIn value={c.emotion} placeholder={t('emotion')} onCommit={v => edit('Emotion', d => E.updateCue(d, c.id, { emotion: v }))} /><TextIn area value={c.notes} placeholder={t('notes')} onCommit={v => edit('Notes', d => E.updateCue(d, c.id, { notes: v }))} /></td>
                    <td><Select label="status" value={c.status} options={STATUSES.map(s => [s, t(s)] as [CueStatus, string])} onChange={v => edit('Cue status', d => E.updateCue(d, c.id, { status: v }))} /></td>
                    <td><Btn small kind="danger" title={t('Delete cue (takes are kept)')} onClick={() => edit('Delete cue', d => E.deleteCue(d, c.id, true))}>✕</Btn></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>}
    </div>
  );
}

export function Subtitles() {
  const p = useStore(s => s.project)!;
  const sel = useStore(s => s.sel);
  const [shiftMs, setShiftMs] = useState(0);
  const [find, setFind] = useState(''); const [repl, setRepl] = useState('');
  const issues = useMemo(() => checkSubtitles(p.subtitles, p.sampleRate), [p.subtitles]);
  const byCue = new Map<string, string[]>(); issues.forEach(i => byCue.set(i.cueId, [...(byCue.get(i.cueId) ?? []), i.message]));
  const subs = p.subtitles;
  const selSub = byId(subs, sel.subId);
  return (
    <div class="studio" style={{ gridTemplateRows: 'auto' }}>
      <div class="col">
        <Panel title={`${t('Subtitles')} (${subs.length})`} extra={<Badge kind="real" />}>
          <div class="row">
            <Btn onClick={async () => { const [f] = await pickFiles('.srt,.vtt,.ass,.ssa'); if (f) importSubtitleText(await f.text(), f.name, false); }}>⤒ {t('Import SRT/VTT/ASS')}</Btn>
            <Btn onClick={() => exportSubtitles('srt', 'subtitles')}>SRT</Btn><Btn onClick={() => exportSubtitles('vtt', 'subtitles')}>VTT</Btn><Btn onClick={() => exportSubtitles('ass', 'subtitles')}>ASS</Btn>
            <Btn onClick={() => edit('Subtitles from cues', d => { d.subtitles = E.subtitlesFromCues(d).map(s => ({ ...s, id: crypto.randomUUID?.() ?? s.id })); })}>{t('Cues → subtitles')}</Btn>
            <Btn onClick={() => edit('Cues from subtitles', d => { E.cuesFromSubtitles(d, d.subtitles); })}>{t('Subtitles → cues')}</Btn>
          </div>
          <div class="row" style={{ marginTop: '8px' }}>
            <label class="inline">{t('Shift all')} <NumIn value={shiftMs} step={10} onCommit={setShiftMs} style={{ width: '90px' }} /> ms</label>
            <Btn small onClick={() => edit('Shift subtitles', d => { d.subtitles = shiftCues(d.subtitles, msToSamples(shiftMs, d.sampleRate)); })}>{t('Apply shift')}</Btn>
            <input type="text" placeholder={t('Find')} value={find} onInput={e => setFind((e.target as HTMLInputElement).value)} style={{ width: '120px' }} />
            <input type="text" placeholder={t('Replace')} value={repl} onInput={e => setRepl((e.target as HTMLInputElement).value)} style={{ width: '120px' }} />
            <Btn small onClick={() => { let n = 0; edit('Search/replace', d => { const r = searchReplace(d.subtitles, find, repl); d.subtitles = r.cues; n = r.count; }); toast(`${n} ${t('replacements')}`, 'info'); }}>{t('Replace all')}</Btn>
          </div>
        </Panel>
        <div class="panel" style={{ overflow: 'auto', maxHeight: '55vh' }}>
          <table class="t" data-testid="subs-table">
            <thead><tr><th>#</th><th>{t('Start')}</th><th>{t('End')}</th><th>{t('Speaker')}</th><th>{t('Text')}</th><th>CPS</th><th /></tr></thead>
            <tbody>
              {subs.map((s, i) => (
                <tr class={sel.subId === s.id ? 'sel' : ''} onClick={() => { store.set({ sel: { ...sel, subId: s.id } }); }}>
                  <td class="mono"><a href="#" onClick={e => { e.preventDefault(); seek(s.start); }}>{i + 1}</a></td>
                  <td><TcIn value={s.start} onCommit={v => edit('Sub start', d => { const x = byId(d.subtitles, s.id)!; if (v < x.end) x.start = v; })} /></td>
                  <td><TcIn value={s.end} onCommit={v => edit('Sub end', d => { const x = byId(d.subtitles, s.id)!; if (v > x.start) x.end = v; })} /></td>
                  <td style={{ width: '100px' }}><TextIn value={s.speaker ?? ''} onCommit={v => edit('Sub speaker', d => { byId(d.subtitles, s.id)!.speaker = v || undefined; })} /></td>
                  <td><TextIn area value={s.text} onCommit={v => edit('Sub text', d => { byId(d.subtitles, s.id)!.text = v; })} />{byCue.get(s.id) && <div class="small sev-warning">{byCue.get(s.id)!.join(' · ')}</div>}</td>
                  <td class={`mono ${cps(s, p.sampleRate) > 17 ? 'sev-warning' : ''}`}>{cps(s, p.sampleRate).toFixed(1)}</td>
                  <td><Btn small kind="danger" onClick={() => edit('Delete subtitle', d => { d.subtitles = d.subtitles.filter(x => x.id !== s.id); })}>✕</Btn></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!subs.length && <Empty>{t('No subtitles. Import a file or convert from cues.')}</Empty>}
        </div>
      </div>
      <div class="col">
        <VideoPanel showCountdown={false} />
        <Panel title={t('Edit selected')}>
          {selSub ? <div class="row">
            <Btn onClick={() => edit('Split subtitle', d => { const i = d.subtitles.findIndex(x => x.id === selSub.id); const r = splitCue(d.subtitles[i], Math.round(runtime.position)); if (!r) throw new Error(t('Playhead must be inside the subtitle')); d.subtitles.splice(i, 1, ...r); })}>✂ {t('Split at playhead')}</Btn>
            <Btn onClick={() => edit('Merge with next', d => { const i = d.subtitles.findIndex(x => x.id === selSub.id); if (i < 0 || i + 1 >= d.subtitles.length) throw new Error(t('No next subtitle')); d.subtitles.splice(i, 2, mergeCues(d.subtitles[i], d.subtitles[i + 1])); })}>⧉ {t('Merge with next')}</Btn>
            <Btn onClick={() => edit('Set start', d => { const x = byId(d.subtitles, selSub.id)!; const pos = Math.round(runtime.position); if (pos < x.end) x.start = pos; })}>[ {t('Start = playhead')}</Btn>
            <Btn onClick={() => edit('Set end', d => { const x = byId(d.subtitles, selSub.id)!; const pos = Math.round(runtime.position); if (pos > x.start) x.end = pos; })}>] {t('End = playhead')}</Btn>
          </div> : <div class="muted small">{t('Select a subtitle row.')}</div>}
          <div class="row" style={{ marginTop: '8px' }}>
            <Btn onClick={() => { const pos = Math.round(runtime.position); edit('Add subtitle', d => { d.subtitles.push({ id: crypto.randomUUID?.() ?? String(Date.now()), start: pos, end: pos + 2 * d.sampleRate, text: '' }); d.subtitles.sort((a, b) => a.start - b.start); }); }}>+ {t('Subtitle at playhead')}</Btn>
          </div>
        </Panel>
        <Panel title={`${t('Checks')} (${issues.length})`}>
          <div class="small muted">{t('Rules: ≤17 CPS, ≥833 ms, ≤42 chars/line, ≤2 lines, no overlaps, gap ≥80 ms (configurable in code; verify your client spec).')}</div>
          <div style={{ maxHeight: '200px', overflow: 'auto' }}>{issues.slice(0, 200).map(i => <div class={`small sev-${i.severity}`}>• {formatClock(byId(subs, i.cueId)?.start ?? 0, p.sampleRate)} {i.message}</div>)}</div>
        </Panel>
      </div>
    </div>
  );
}

export function Characters() {
  const p = useStore(s => s.project)!;
  const [name, setName] = useState('');
  return (
    <div class="col">
      <Panel title={t('Characters')}>
        <div class="row">
          <input type="text" placeholder={t('New character name')} value={name} onInput={e => setName((e.target as HTMLInputElement).value)} onKeyDown={e => e.stopPropagation()} style={{ maxWidth: '240px' }} />
          <Btn kind="primary" disabled={!name.trim()} onClick={() => { edit('Add character', d => { E.addCharacter(d, name.trim()); }); setName(''); }}>+ {t('Add')}</Btn>
        </div>
      </Panel>
      {!p.characters.length && <Empty>{t('No characters yet. They are also created from subtitle speaker names.')}</Empty>}
      <div class="fx">
        {p.characters.map(ch => {
          const cues = p.cues.filter(c => c.characterId === ch.id);
          const approved = cues.filter(c => c.status === 'approved').length;
          const tr = byId(p.tracks, ch.trackId);
          return (
            <div class="panel" style={{ borderTop: `4px solid ${ch.color}` }}>
              <div class="row"><input type="color" value={ch.color} aria-label={t('Colour')} onChange={e => edit('Character colour', d => { const c = byId(d.characters, ch.id)!; c.color = (e.target as HTMLInputElement).value; const t2 = byId(d.tracks, c.trackId); if (t2) t2.color = c.color; })} />
                <TextIn value={ch.name} onCommit={v => edit('Rename character', d => { byId(d.characters, ch.id)!.name = v; })} /></div>
              <div class="col" style={{ marginTop: '6px' }}>
                <TextIn value={ch.actor} placeholder={t('Actor')} onCommit={v => edit('Actor', d => { byId(d.characters, ch.id)!.actor = v; })} />
                <TextIn value={ch.aliases.join(', ')} placeholder={t('Aliases (comma separated)')} onCommit={v => edit('Aliases', d => { byId(d.characters, ch.id)!.aliases = v.split(',').map(s => s.trim()).filter(Boolean); })} />
                <TextIn value={ch.voice} placeholder={t('Voice description')} onCommit={v => edit('Voice', d => { byId(d.characters, ch.id)!.voice = v; })} />
                <TextIn value={ch.pronunciation} placeholder={t('Pronunciation / honorifics')} onCommit={v => edit('Pronunciation', d => { byId(d.characters, ch.id)!.pronunciation = v; })} />
                <Select label="fx preset" value={ch.fxPreset ?? ''} options={[['', t('Voice FX preset…')], ...FX_PRESETS.map(pr => [pr.id, pr.nameUa] as [string, string])]} onChange={id => edit('Character FX preset', d => { const c = byId(d.characters, ch.id)!; c.fxPreset = id || undefined; const track = E.ensureCharacterTrack(d, c.id); const pr = FX_PRESETS.find(x => x.id === id); if (pr) track.fx = applyPreset(pr); })} />
                <div class="small muted">{cues.length} {t('cues')} · {approved} {t('approved')} · {t('track')}: {tr?.name ?? '—'}</div>
                <Btn small kind="danger" onClick={() => edit('Delete character', d => { d.characters = d.characters.filter(c => c.id !== ch.id); d.cues.forEach(c => { if (c.characterId === ch.id) c.characterId = undefined; }); })}>{t('Delete')}</Btn>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export { Toggle };

function Glossary() {
  const p = useStore(s => s.project)!;
  const [src, setSrc] = useState(''); const [dst, setDst] = useState('');
  const g = p.glossary ?? [];
  const issues = checkGlossary(p);
  return (
    <Panel title={`${t('Glossary')} (${g.length})`} extra={issues.length ? <span class="sev-warning small">{issues.length} {t('term issues')}</span> : <span class="small muted">{t('consistent')}</span>}>
      <div class="row">
        <input type="text" placeholder={t('Source term')} value={src} onInput={e => setSrc((e.target as HTMLInputElement).value)} onKeyDown={e => e.stopPropagation()} style={{ maxWidth: '200px' }} />
        <input type="text" placeholder={t('Agreed translation')} value={dst} onInput={e => setDst((e.target as HTMLInputElement).value)} onKeyDown={e => e.stopPropagation()} style={{ maxWidth: '200px' }} />
        <Btn small disabled={!src.trim()} onClick={() => { edit('Add glossary term', d => { d.glossary = [...(d.glossary ?? []), { id: uid(), source: src.trim(), target: dst.trim(), note: '' }]; }); setSrc(''); setDst(''); }}>+ {t('Add')}</Btn>
        {g.map(term => <span class="badge partial" style={{ cursor: 'pointer' }} title={t('Click to remove')} onClick={() => edit('Remove glossary term', d => { d.glossary = (d.glossary ?? []).filter(x => x.id !== term.id); })}>{term.source} → {term.target || '?'} ✕</span>)}
      </div>
      {issues.length > 0 && <div class="small" style={{ marginTop: '6px' }}>{issues.slice(0, 20).map(i => <div class="sev-warning">• #{String(i.number).padStart(3, '0')} {i.message}</div>)}</div>}
    </Panel>
  );
}
