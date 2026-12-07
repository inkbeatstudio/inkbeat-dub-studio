// Android (Capacitor) export: write the file to the app cache in chunks, then open the system
// share sheet so the user can save it to Files/Drive or send it. Loaded only inside the native app.
import { registerPlugin } from '@capacitor/core';
import { toast } from './store';

interface FsPlugin {
  writeFile(o: { path: string; data: string; directory: string; recursive?: boolean }): Promise<{ uri: string }>;
  appendFile(o: { path: string; data: string; directory: string }): Promise<void>;
}
interface SharePlugin { share(o: { title?: string; dialogTitle?: string; files?: string[] }): Promise<unknown> }
const Filesystem = registerPlugin<FsPlugin>('Filesystem');
const Share = registerPlugin<SharePlugin>('Share');

const CHUNK = 3 * 1024 * 1024;   // multiple of 3 so each base64 chunk is padding-free

export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  return btoa(bin);
}

export async function saveNative(data: Uint8Array | string, name: string) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const path = `exports/${name.replace(/[\\/:*?"<>|]/g, '_')}`;
  const first = await Filesystem.writeFile({ path, data: toBase64(bytes.subarray(0, CHUNK)), directory: 'CACHE', recursive: true });
  for (let o = CHUNK; o < bytes.length; o += CHUNK) await Filesystem.appendFile({ path, data: toBase64(bytes.subarray(o, o + CHUNK)), directory: 'CACHE' });
  try { await Share.share({ title: name, dialogTitle: name, files: [first.uri] }); }
  catch (e) { if (!/cancel/i.test(String((e as Error)?.message))) toast(`${name}: ${(e as Error).message}`, 'warn'); }
}
