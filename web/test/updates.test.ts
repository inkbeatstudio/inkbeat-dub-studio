import { describe, it, expect } from 'vitest';
import { compareVersions, parseRelease } from '../src/app/updates';
describe('update logic', () => {
  it('compares semantic versions', () => {
    expect(compareVersions('0.5.1', '0.5.0')).toBe(1);
    expect(compareVersions('v0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0')).toBe(0);
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBe(-1);
    expect(compareVersions('0.4.9', '0.5.0')).toBe(-1);
  });
  it('picks the APK asset from a GitHub release', () => {
    const r = parseRelease({ tag_name: 'v0.6.0', body: 'notes', html_url: 'https://x/rel', assets: [{ name: 'INKBEAT-Setup-0.6.0.exe', browser_download_url: 'https://x/exe' }, { name: 'inkbeat-0.6.0.apk', browser_download_url: 'https://x/apk' }] });
    expect(r).toEqual({ latest: '0.6.0', notes: 'notes', url: 'https://x/rel', apkUrl: 'https://x/apk' });
  });
});
