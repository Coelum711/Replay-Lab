/**
 * Writing voice files into a folder the author picks, updated in place (desktop app only).
 * The main process compares each file with what is already there, leaves identical files alone
 * and copies a changed one away before replacing it (desktop/voice-pack.mjs): into the open
 * project's exports/配音备份/ when there is one, so old takes never end up inside a game build.
 */
import { desktopResult } from '../dist/index.js';

const call = (desktop, request) => desktopResult(desktop.voicePack(request));

/** Opens a folder picker; null when the author cancels or outside the desktop app. */
export async function openVoiceFolder(title, { workspaceId = null, desktop = globalThis.replayDesktop } = {}) {
  if (!desktop?.voicePack) return null;
  return await call(desktop, { action: 'choose', title, workspaceId });
}

/** The voice-manifest.json already in an opened folder, parsed; null when there is none or it is unreadable. */
export async function readVoiceManifest(folder, desktop = globalThis.replayDesktop) {
  try { const text = await call(desktop, { action: 'read-manifest', token: folder.token }); return text ? JSON.parse(text) : null; }
  catch { return null; }
}

/** `{ name, size }` of the audio files directly in a sub-folder of an opened folder; [] when there are none or it cannot be read. */
export async function listVoiceFiles(folder, sub = '', desktop = globalThis.replayDesktop) {
  try { const list = await call(desktop, { action: 'list', token: folder.token, folder: sub }); return Array.isArray(list) ? list.map(item => ({ name: String(item.name), size: Number(item.size) })) : []; }
  catch { return []; }
}

/** Writes one recording `{ path, data }` into an opened folder and adds the outcome to `tally`. */
export async function writeVoiceFile(folder, file, tally, desktop = globalThis.replayDesktop) {
  const result = await call(desktop, { action: 'write', token: folder.token, path: file.path, data: file.data });
  tally[result.status] = (tally[result.status] || 0) + 1;
  if (result.backup) { tally.backup = result.backup.slice(0, -(result.path.length + 1)); tally.backupIn = result.backupIn; }
  tally.written.push(result.path);
  return result;
}

/** The manifests are rewritten every time and not counted. */
export async function writeVoiceManifest(folder, file, desktop = globalThis.replayDesktop) {
  return await call(desktop, { action: 'write', token: folder.token, path: file.path, data: file.data });
}

export async function closeVoiceFolder(folder, desktop = globalThis.replayDesktop) {
  if (folder) await call(desktop, { action: 'close', token: folder.token }).catch(() => {});
}

export function emptyTally() {
  return { created: 0, updated: 0, unchanged: 0, backup: null, backupIn: null, written: [] };
}

/** `新写入 2，更新 1（旧文件先备份到 …），没变 5` */
export function describeVoiceTally(tally) {
  const where = tally.backupIn === 'project' ? `工程文件夹的 ${tally.backup}` : `所选文件夹的 ${tally.backup}`;
  const parts = [];
  if (tally.created) parts.push(`新写入 ${tally.created}`);
  if (tally.updated) parts.push(`更新 ${tally.updated}（旧文件先备份到${where}）`);
  if (tally.unchanged) parts.push(`没变 ${tally.unchanged}`);
  return parts.join('，') || '没有写入文件';
}

/** Browser fallback: one download per file. */
export function downloadVoiceFiles(files) {
  for (const file of files) {
    const name = file.path.split('/').pop();
    const type = name.endsWith('.ogg') ? 'audio/ogg' : name.endsWith('.wav') ? 'audio/wav' : name.endsWith('.json') ? 'application/json' : 'text/csv';
    const url = URL.createObjectURL(new Blob([file.data], { type }));
    const link = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}
