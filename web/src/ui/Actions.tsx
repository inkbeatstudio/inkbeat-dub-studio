import { useState } from 'preact/hooks';
import { useStore, edit, toast, store } from '../app/store';
import { BUILTIN_MACROS, Macro, MacroStep, MacroScope, planMacro, STEP_LABELS } from '../core/macros';
import { runMacro, MacroRunReport } from '../app/macros';
import { FX_PRESETS } from '../engine/fxparams';
import { uid } from '../core/model';
import { Btn, Panel, Select, Empty, Badge } from './widgets';
import { t } from './i18n';

const SCOPES: [MacroScope, string][] = [['selected-clip', 'Selected clip'], ['cue-takes', 'All takes of selected cue'], ['selected-takes', 'Selected (comped) take of every cue'], ['dialogue-clips', 'All audible dialogue clips']];
const NEW_STEP: Record<MacroStep['type'], MacroStep> = {
  dehum: { type: 'dehum', f0: 50 }, declick: { type: 'declick', threshold: 6 }, denoise: { type: 'denoise', noiseMs: 400, reductionDb: 15 },
  'fit-to-cue': { type: 'fit-to-cue' }, dereverb: { type: 'dereverb', rt60: 0.8, reductionDb: 12 }, 'match-eq': { type: 'match-eq' }, normalize: { type: 'normalize', peakDb: -1 }, preset: { type: 'preset', presetId: 'clean-dialogue' }, qc: { type: 'qc' },
};

function StepEditor({ s, onChange }: { s: MacroStep; onChange: (s: MacroStep) => void }) {
  const num = (v: number, set: (n: number) => void, step = 1) => <input type="number" value={v} step={step} style={{ width: '80px' }} onChange={e => set(Number((e.target as HTMLInputElement).value))} onKeyDown={e => e.stopPropagation()} />;
  switch (s.type) {
    case 'dehum': return <Select label="hz" value={String(s.f0)} options={[['50', '50 Hz'], ['60', '60 Hz']]} onChange={v => onChange({ ...s, f0: Number(v) as 50 | 60 })} />;
    case 'declick': return <span class="small">{t('threshold')} {num(s.threshold, n => onChange({ ...s, threshold: n }))}×</span>;
    case 'denoise': return <span class="small">{t('noise')} {num(s.noiseMs, n => onChange({ ...s, noiseMs: n }), 50)} ms · {t('reduction')} {num(s.reductionDb, n => onChange({ ...s, reductionDb: n }))} dB</span>;
    case 'dereverb': return <span class="small">RT60 {num(s.rt60, n => onChange({ ...s, rt60: n }), 0.1)} s · {t('reduction')} {num(s.reductionDb, n => onChange({ ...s, reductionDb: n }))} dB</span>;
    case 'normalize': return <span class="small">{t('peak')} {num(s.peakDb, n => onChange({ ...s, peakDb: n }), 0.5)} dBFS</span>;
    case 'preset': return <Select label="preset" value={s.presetId} options={FX_PRESETS.map(p => [p.id, p.nameUa] as [string, string])} onChange={v => onChange({ ...s, presetId: v })} />;
    default: return <span class="small muted">—</span>;
  }
}

export function Actions() {
  const p = useStore(s => s.project)!;
  const sel = useStore(s => s.sel);
  const custom = p.macros ?? [];
  const all = [...BUILTIN_MACROS, ...custom];
  const [id, setId] = useState(all[0].id);
  const [draft, setDraft] = useState<Macro | null>(null);
  const [report, setReport] = useState<MacroRunReport | null>(null);
  const [prog, setProg] = useState('');
  const m = draft ?? all.find(x => x.id === id) ?? all[0];
  const plan = planMacro(p, m, sel);
  const run = async () => {
    try { setReport(null); const r = await runMacro(m, setProg); setReport(r); toast(`${t('Macro finished')}: ${m.name}`, 'ok'); }
    catch (e) { toast((e as Error).message, 'error', 8000); } finally { setProg(''); }
  };
  const saveDraft = () => {
    if (!draft) return;
    edit('Save macro', d => { const list = d.macros ?? []; const i = list.findIndex(x => x.id === draft.id); if (i >= 0) list[i] = draft; else list.push(draft); d.macros = list; });
    setId(draft.id); setDraft(null);
  };
  const upd = (fn: (m: Macro) => void) => { const c = structuredClone(m); c.builtin = false; if (!draft && m.builtin) { c.id = uid(); c.name = m.name + ' (copy)'; } fn(c); setDraft(c); };
  return (
    <div class="grid2">
      <div class="col">
        <Panel title={t('Action Builder')} extra={<Badge kind="real" />}>
          <div class="small muted">{t('Declarative macros: analysis and repair steps run in the C++ engine; every run creates processed copies and is ONE undo step. No arbitrary code.')}</div>
          <div class="row" style={{ marginTop: '8px' }}>
            <div style={{ flex: 1, minWidth: '220px' }}><Select label="macro" value={m.id} options={all.map(x => [x.id, (x.builtin ? '★ ' : '') + x.name] as [string, string])} onChange={v => { setDraft(null); setId(v); }} /></div>
            <Btn onClick={() => { setDraft({ id: uid(), name: t('New macro'), scope: 'selected-clip', steps: [] }); }}>+ {t('New')}</Btn>
            {!m.builtin && !draft && <Btn kind="danger" onClick={() => { edit('Delete macro', d => { d.macros = (d.macros ?? []).filter(x => x.id !== m.id); }); setId(BUILTIN_MACROS[0].id); }}>{t('Delete')}</Btn>}
          </div>
        </Panel>
        <Panel title={draft ? t('Editing (unsaved)') : m.builtin ? t('Built-in macro (edit to make a copy)') : t('Macro')}>
          <div class="grid2">
            <input type="text" value={m.name} aria-label="name" onInput={e => upd(c => { c.name = (e.target as HTMLInputElement).value; })} onKeyDown={e => e.stopPropagation()} />
            <Select label="scope" value={m.scope} options={SCOPES.map(([k, v]) => [k, t(v)] as [MacroScope, string])} onChange={v => upd(c => { c.scope = v; })} />
          </div>
          <table class="t" style={{ marginTop: '8px' }} data-testid="macro-steps"><tbody>
            {m.steps.map((s, i) => <tr>
              <td class="mono">{i + 1}</td><td><b>{t(STEP_LABELS[s.type])}</b></td>
              <td><StepEditor s={s} onChange={ns => upd(c => { c.steps[i] = ns; })} /></td>
              <td class="row" style={{ gap: '3px' }}>
                <Btn small icon disabled={i === 0} onClick={() => upd(c => { [c.steps[i - 1], c.steps[i]] = [c.steps[i], c.steps[i - 1]]; })}>↑</Btn>
                <Btn small icon disabled={i === m.steps.length - 1} onClick={() => upd(c => { [c.steps[i + 1], c.steps[i]] = [c.steps[i], c.steps[i + 1]]; })}>↓</Btn>
                <Btn small icon kind="danger" onClick={() => upd(c => { c.steps.splice(i, 1); })}>✕</Btn>
              </td></tr>)}
          </tbody></table>
          <div class="row" style={{ marginTop: '8px' }}>
            <div style={{ width: '220px' }}><Select label="add step" value="" options={[['', t('+ Add step…')], ...Object.keys(NEW_STEP).map(k => [k, t(STEP_LABELS[k as MacroStep['type']])] as [string, string])]} onChange={v => v && upd(c => { c.steps.push(structuredClone(NEW_STEP[v as MacroStep['type']])); })} /></div>
            {draft && <><Btn kind="primary" onClick={saveDraft}>{t('Save macro')}</Btn><Btn onClick={() => setDraft(null)}>{t('Discard')}</Btn></>}
          </div>
        </Panel>
      </div>
      <div class="col">
        <Panel title={t('Dry run (plan)')}>
          {plan.errors.length > 0 && <div class="sev-error small">{plan.errors.map(e => <div>• {e}</div>)}</div>}
          <ol class="small">{plan.steps.map(s => <li>{s}</li>)}</ol>
          <div class="small"><b>{plan.targets.length}</b> {t('target clip(s)')}:</div>
          <div style={{ maxHeight: '200px', overflow: 'auto' }} class="small">{plan.targets.map(tg => <div>• {tg.name} {tg.issues.length > 0 && <span class="sev-warning">({tg.issues.join(', ')})</span>}</div>)}</div>
          {!plan.targets.length && <Empty>{t('Select a clip (Timeline) or a cue (Dubbing) to define the scope.')}</Empty>}
          <div class="row" style={{ marginTop: '8px' }}>
            <Btn kind="primary" data-testid="run-macro" disabled={plan.errors.length > 0 || !!draft} onClick={run}>▶ {t('Run macro')}</Btn>
            {draft && <span class="small muted">{t('Save the macro first')}</span>}
            <span class="small mono">{prog}</span>
          </div>
        </Panel>
        {report && <Panel title={t('Result')}>
          <div class="small" data-testid="macro-report">{report.processed} {t('processed copies')} · {report.gainChanges} {t('gain changes')} · {report.presets} {t('presets')}{report.qcIssues !== undefined ? ` · QC: ${report.qcIssues}` : ''} · {(report.ms / 1000).toFixed(2)} s</div>
          {report.skipped.length > 0 && <div class="small sev-warning">{report.skipped.join('; ')}</div>}
          <div class="small muted" style={{ maxHeight: '180px', overflow: 'auto' }}>{report.log.map(l => <div>{l}</div>)}</div>
          <div class="small muted">{t('Undo (Ctrl+Z) reverts the whole macro.')}</div>
        </Panel>}
      </div>
    </div>
  );
}
export { store };
