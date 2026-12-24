import { useEffect, useState } from 'preact/hooks';
import { setKv, toast } from '../app/store';
import { detectDevice, DeviceProfile, TIER_PLAN, ProcessingPolicy, Tier } from '../app/device';
import { policy, setPolicy } from '../app/autoprep';
import { MODEL_REGISTRY, consentedModels, downloadModel, deleteModel, ModelEntry } from '../app/ml';
import { CAPABILITIES } from '../app/capabilities';
import { Btn, Panel, Select, Toggle, Badge, Spinner, ProgressBar } from './widgets';
import { t } from './i18n';

export function ModelsPage() {
  const [dev, setDev] = useState<DeviceProfile | null>(null);
  const [pol, setPol] = useState<ProcessingPolicy>(policy);
  const [consent, setConsent] = useState<string[]>([]);
  const [prog, setProg] = useState<Record<string, string>>({});
  const [pf, setPf] = useState<Record<string, number>>({});
  const [ask, setAsk] = useState<ModelEntry | null>(null);
  useEffect(() => { detectDevice().then(setDev); consentedModels().then(setConsent); }, []);
  const tier: Tier = pol.tierOverride ?? dev?.tier ?? 'standard';
  const savePol = (p: ProcessingPolicy) => { setPol(p); setPolicy(p); setKv('policy', p); };
  const download = async (m: ModelEntry) => {
    setAsk(null);
    try { await downloadModel(m, (s, f) => { setProg(x => ({ ...x, [m.id]: `${t(s.split(' ')[0])} ${Math.round(f * 100)}%` })); setPf(x => ({ ...x, [m.id]: f })); }); toast(`${m.id}: ${t('ready (cached in this browser)')}`, 'ok'); }
    catch (e) { toast(`${m.id}: ${(e as Error).message}`, 'error', 10000); }
    finally { setProg(x => ({ ...x, [m.id]: '' })); setPf(x => { const y = { ...x }; delete y[m.id]; return y; }); setConsent(await consentedModels()); }
  };
  return (
    <div class="col">
      <div class="grid2">
        <Panel title={t('This device')}>
          {!dev ? <div class="muted small">…</div> : <div class="small" data-testid="device-profile">
            <div>{t('Tier')}: <b>{tier}</b> <span class="muted">({dev.reason}{pol.tierOverride ? `, ${t('overridden')}` : ''})</span></div>
            <div>{t('Memory')}: {dev.memoryGb ? `≥ ${dev.memoryGb} GB` : t('not reported')} · {t('CPU threads')}: {dev.cores} · WebGPU: {dev.webgpu ? t('yes') : t('no')} · {dev.mobile ? t('mobile') : t('desktop')}{dev.battery !== undefined ? ` · ${t('battery')} ${Math.round(dev.battery * 100)}%${dev.charging ? ' ⚡' : ''}` : ''}</div>
            <div class="muted" style={{ marginTop: '4px' }}>{t('Plan')}: {TIER_PLAN[tier].note}</div>
          </div>}
        </Panel>
        <Panel title={t('Load policy')}>
          <div class="col small">
            <Select label="engine" value={pol.engine} options={[['auto', t('Speech detection: Silero model, fallback energy (recommended)')], ['silero', t('Speech detection: Silero model only')], ['energy', t('Speech detection: energy only (lightest)')]]} onChange={v => savePol({ ...pol, engine: v })} />
            <Select label="tier" value={pol.tierOverride ?? ''} options={[['', t('Tier: automatic')], ['lite', 'lite'], ['standard', 'standard'], ['pro', 'pro']]} onChange={v => savePol({ ...pol, tierOverride: (v || undefined) as Tier | undefined })} />
            <Toggle label={t('Run automatic analysis only while charging (phones/tablets)')} value={pol.chargingOnly} onChange={v => savePol({ ...pol, chargingOnly: v })} />
            <div class="muted">{t('Analysis runs in a background worker on one CPU thread, only on speech regions, once per import; results are cached in the project. Pause/cancel in Analysis.')}</div>
          </div>
        </Panel>
      </div>
      <ModelsFolder />
      <Panel title={t('Model manager')}>
        <div class="small muted">{t('Built in: Silero VAD v5 (2.3 MB, MIT upstream). Optional models download from the Hugging Face hub only after your consent, are cached in this browser and then work offline. Sizes are approximate; hub availability and licenses must be confirmed on first download.')}</div>
        <table class="t" style={{ marginTop: '8px' }} data-testid="model-table"><thead><tr><th>{t('Model')}</th><th>{t('Task')}</th><th>{t('Size')}</th><th>{t('Recommended for')}</th><th>{t('License (to verify)')}</th><th>{t('Status')}</th><th /></tr></thead><tbody>
          <tr><td>silero_vad_v5</td><td>VAD</td><td>2.3 MB</td><td>lite · standard · pro</td><td class="small">MIT (upstream)</td><td><Badge kind="real" /></td><td class="small muted">{t('built in')}</td></tr>
          {MODEL_REGISTRY.map(m => {
            const ok = consent.includes(m.id);
            return <tr>
              <td>{m.id}<div class="small muted">{m.hf} · {m.note}</div></td><td>{m.task}</td><td>≈{m.approxMb} MB</td>
              <td class="small">{m.tiers.join(' · ')}{m.tiers.includes(tier) ? ' ✓' : ''}</td><td class="small">{m.license}</td>
              <td class="small">{prog[m.id] ? <div style={{ minWidth: '140px' }}><div class="row" style={{ gap: '6px' }}><Spinner size={12} />{prog[m.id]}</div><ProgressBar f={pf[m.id]} thin /></div> : ok ? <span class="check">✓</span> : null}{!prog[m.id] && ' ' + (ok ? t('downloaded') : t('not downloaded'))}</td>
              <td>{ok ? <Btn small kind="danger" onClick={async () => { await deleteModel(m); setConsent(await consentedModels()); }}>{t('Delete')}</Btn> : <Btn small onClick={() => setAsk(m)}>{t('Download')}</Btn>}</td>
            </tr>;
          })}
        </tbody></table>
        {ask && <div class="panel" style={{ marginTop: '8px', borderColor: 'var(--accent)' }}>
          <b>{t('Download')} {ask.id}?</b>
          <div class="small">≈{ask.approxMb} MB {t('from')} huggingface.co ({ask.hf}). {t('License')}: {ask.license}. {!ask.tiers.includes(tier) ? t('Not recommended for this device tier — it may be slow.') : ''}</div>
          <div class="row" style={{ marginTop: '6px' }}><Btn kind="primary" onClick={() => download(ask)}>{t('I agree, download')}</Btn><Btn onClick={() => setAsk(null)}>{t('Cancel')}</Btn></div>
        </div>}
      </Panel>
      <Panel title={t('Capabilities in this build')}>
        <table class="t cap" data-testid="capabilities"><thead><tr><th>{t('Area')}</th><th>{t('Feature')}</th><th>{t('Status')}</th><th>{t('Notes')}</th></tr></thead><tbody>
          {CAPABILITIES.map(c => <tr><td>{c.area}</td><td>{c.feature}</td><td><Badge kind={c.status} /></td><td class="small muted">{c.note}</td></tr>)}
        </tbody></table>
      </Panel>
    </div>
  );
}

/** Desktop app: where the optional models are stored (the install folder, chosen in the installer). */
function ModelsFolder() {
  const d = window.inkbeatDesktop;
  const [info, setInfo] = useState<{ dir: string; nextToApp: boolean; bytes: number } | null>(null);
  useEffect(() => { d?.modelsInfo?.().then(setInfo).catch(() => {}); }, []);
  if (!d?.modelsInfo || !info) return null;
  return (
    <Panel title={t('Where models are stored')}>
      <div class="row small" style={{ gap: '10px' }}>
        <span class="mono" data-testid="models-dir">{info.dir}</span>
        <span class="muted">{(info.bytes / 1e6).toFixed(0)} MB</span>
        <Btn small onClick={() => d.openModels?.()}>📂 {t('Open folder')}</Btn>
      </div>
      <div class="small muted" style={{ marginTop: '4px' }}>{info.nextToApp ? t('Next to the program, in the folder you chose when installing. Updates keep these files.') : t('The program folder is not writable (for example Program Files), so models are kept in your user folder instead.')}</div>
    </Panel>
  );
}
