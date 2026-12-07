import { useEffect, useState } from 'preact/hooks';
import { useStore, edit, toast, getDb, runtime, computePeaks, store } from '../app/store';
import { mediaUsage, unusedProcessed, removeMedia, matchMissing } from '../core/library';
import { byId } from '../core/model';
import { formatClock } from '../core/time';
import { pickFiles, sha256Hex, decodeToPcm } from '../app/media';
import { Btn, Panel, Empty, fmtBytes } from './widgets';
import { t } from './i18n';

export function MediaLib() {
  const p = useStore(s => s.project)!;
  const [stored, setStored] = useState<Set<string> | null>(null);
  const refresh = () => getDb()?.listMediaKeys().then(k => setStored(new Set(k)));
  useEffect(() => { refresh(); }, [p.media.length]);
  const usage = mediaUsage(p);
  const unused = unusedProcessed(p);
  const missing = stored ? p.media.filter(m => !stored.has(m.id)) : [];
  const cleanup = async () => {
    if (!unused.length || !confirm(`${t('Remove unused processed copies')}: ${unused.length}? ${t('Originals are never removed.')}`)) return;
    const ids = unused.map(m => m.id);
    if (edit('Remove unused processed media', d => removeMedia(d, ids))) {
      for (const id of ids) { await getDb()?.deleteMedia(id); runtime.dropPcm(id); }
      toast(`${ids.length} ${t('processed copies removed')}`, 'ok'); refresh();
    }
  };
  const relink = async () => {
    const files = await pickFiles('audio/*,video/*,.wav', true);
    if (!files.length) return;
    const meta = await Promise.all(files.map(async f => ({ name: f.name, size: f.size, checksum: await sha256Hex(await f.arrayBuffer()) })));
    const m = matchMissing(missing, meta);
    let n = 0;
    for (const [id, i] of m) {
      const f = files[i]; const asset = byId(p.media, id)!;
      await getDb()!.putMedia(id, f);
      if (asset.frames > 0) { const dec = await decodeToPcm(await f.arrayBuffer(), p.sampleRate); runtime.setPcm(id, dec.channels); computePeaks(id, dec.channels); }
      n++;
    }
    toast(`${n}/${missing.length} ${t('media relinked')}`, n ? 'ok' : 'warn'); refresh();
    if (n && p.video && m.has(p.video.mediaId)) store.set({});
  };
  return (
    <div class="col">
      <Panel title={`${t('Media library')} (${p.media.length})`}>
        <div class="row">
          <Btn disabled={!unused.length} onClick={cleanup}>🧹 {t('Remove unused processed copies')} ({unused.length})</Btn>
          <Btn kind={missing.length ? 'primary' : ''} disabled={!missing.length} onClick={relink}>🔗 {t('Relink missing media')} ({missing.length})</Btn>
          <span class="small muted">{t('Originals (imports, recordings) are immutable and never cleaned automatically. Processed copies keep a link to their parent.')}</span>
        </div>
      </Panel>
      {!p.media.length ? <Empty>{t('No media yet.')}</Empty> :
        <div class="panel" style={{ overflow: 'auto' }}>
          <table class="t" data-testid="media-table"><thead><tr><th>{t('Name')}</th><th>{t('Type')}</th><th>{t('Source')}</th><th>{t('Derived from')}</th><th>{t('Duration')}</th><th>{t('Size')}</th><th>{t('Used by')}</th><th>{t('Stored')}</th></tr></thead><tbody>
            {usage.map(u => <tr>
              <td>{u.media.name}{u.media.note && <div class="small muted">{u.media.note}</div>}</td>
              <td class="small">{u.media.kind}{u.media.width ? ` ${u.media.width}×${u.media.height}` : ''}</td>
              <td>{u.original ? <span class="badge real">{t('original')}</span> : <span class="badge partial">{t(u.media.source)}</span>}</td>
              <td class="small muted">{byId(p.media, u.media.parentId)?.name ?? '—'}</td>
              <td class="mono small">{formatClock(Math.round(u.media.durationSec * p.sampleRate), p.sampleRate)}</td>
              <td class="small">{fmtBytes(u.media.size)}</td>
              <td class="small">{u.video ? t('video') + ' · ' : ''}{u.clips} {t('clips')}{u.takes ? ` · ${u.takes} ${t('takes')}` : ''}{u.children ? ` · ${u.children} ${t('derived')}` : ''}</td>
              <td>{stored === null ? '…' : stored.has(u.media.id) ? '✓' : <span class="sev-error">{t('missing')}</span>}</td>
            </tr>)}
          </tbody></table>
        </div>}
    </div>
  );
}
