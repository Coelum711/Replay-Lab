/**
 * 配音包 export: `voice/<台词 ID>.ogg|.wav` for every voiced line, plus voice-manifest.csv and
 * voice-manifest.json listing every line (voiced or not) with its scene, speaker, 表文 / 裏文,
 * language, mood, version, length and status. Exporting again into the same folder updates the
 * files in place by ID (see voice-folder.js); the manifests are rewritten each time.
 */
import * as replayCore from '../dist/index.js';
import { VOICE_MANIFEST_CSV, VOICE_MANIFEST_JSON, VOICE_STATUS_LABELS, normalizeVoicePackFolder, voicePackCsv, voicePackEntries, voicePackJson } from '../dist/index.js';
import { decodeToPcm, encodeOggVorbis } from './rpgmaker-export.js';
import { closeVoiceFolder, downloadVoiceFiles, emptyTally, openVoiceFolder, writeVoiceFile, writeVoiceManifest } from './voice-folder.js';

/** 16-bit PCM WAV, mono or stereo; Ren'Py plays only this kind of WAV. */
export function encodeWav16(channels, sampleRate) {
  const count = channels.length, frames = channels[0]?.length ?? 0, size = frames * count * 2;
  const bytes = new Uint8Array(44 + size), view = new DataView(bytes.buffer);
  const text = (at, value) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, 36 + size, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, count, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * 2, true); view.setUint16(32, count * 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, size, true);
  let at = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const x = Math.max(-1, Math.min(1, channels[c][i] || 0));
      view.setInt16(at, Math.round(x * (x < 0 ? 32768 : 32767)), true);
      at += 2;
    }
  }
  return bytes;
}

/** First 8 hex digits of the file's SHA-256: changes exactly when the exported audio changes. */
export async function voiceFileVersion(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest.slice(0, 4)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The line's current take as file bytes. Cut points from 剪切音频 are applied when this build has
 * them (they arrive with the audio-trim change), so the game hears the same take as the replay.
 */
export async function renderVoiceFile({ project, line, resolveAsset, format }) {
  const source = await resolveAsset(line.audioAssetId);
  const blob = typeof source === 'string' ? await (await fetch(source)).blob() : source;
  if (!blob) throw new Error('音频读取失败');
  const pcm = await decodeToPcm(blob);
  let channels = pcm.channels;
  if (typeof replayCore.resolveVoiceTrim === 'function' && typeof replayCore.applyVoiceTrimToSamples === 'function') {
    const asset = project.assets.find(item => item.id === line.audioAssetId) ?? null;
    const trim = replayCore.resolveVoiceTrim(line, pcm.duration, asset);
    channels = channels.map(channel => replayCore.applyVoiceTrimToSamples(channel, pcm.sampleRate, trim));
  }
  const data = format === 'wav' ? encodeWav16(channels, pcm.sampleRate) : await encodeOggVorbis(channels, pcm.sampleRate);
  return { data, duration: (channels[0]?.length ?? 0) / pcm.sampleRate };
}

/**
 * Exports into a folder the author picks (desktop app) or as downloads (browser).
 * `lines` limits the pack to a selection; `skipStatuses` leaves lines with those statuses out of the
 * audio (they stay in the manifest without a file). `workspaceId` is the open project folder, where
 * replaced files are backed up. Returns `{ cancelled }` or a summary.
 */
export async function exportVoicePack({ project, lines, resolveAsset, format = 'ogg', folder = 'voice', skipStatuses = [], title = '选择配音包要放进的文件夹', workspaceId = null, onProgress }) {
  const options = { format: format === 'wav' ? 'wav' : 'ogg', folder: normalizeVoicePackFolder(folder) };
  const entries = voicePackEntries(project, options, lines);
  const target = await openVoiceFolder(title, { workspaceId });
  if (globalThis.replayDesktop?.voicePack && !target) return { cancelled: true };
  const tally = emptyTally(), skipped = [], downloads = [];
  const write = async file => {
    if (!target) { downloads.push(file); if (!file.manifest) tally.created += 1; return; }
    if (file.manifest) await writeVoiceManifest(target, file);
    else await writeVoiceFile(target, file, tally);
  };
  try {
    const voiced = entries.filter(entry => entry.file);
    let done = 0;
    for (const entry of voiced) {
      done += 1;
      onProgress?.(`正在导出配音 ${done} / ${voiced.length}`);
      if (skipStatuses.includes(entry.status)) {
        skipped.push(`${entry.id}（${VOICE_STATUS_LABELS[entry.status]}）`);
        entry.file = '';
        continue;
      }
      try {
        const line = project.lines.find(item => item.id === entry.lineId);
        const { data, duration } = await renderVoiceFile({ project, line, resolveAsset, format: options.format });
        entry.version = await voiceFileVersion(data);
        entry.duration = Math.round(duration * 100) / 100;
        await write({ path: entry.file, data });
      } catch (error) {
        skipped.push(`${entry.id}：${error?.message || error}`);
        entry.file = '';
        entry.version = '';
      }
    }
    const encoder = new TextEncoder();
    await write({ path: VOICE_MANIFEST_CSV, data: encoder.encode(voicePackCsv(entries)), manifest: true });
    await write({ path: VOICE_MANIFEST_JSON, data: encoder.encode(voicePackJson(project, entries, options)), manifest: true });
  } finally {
    await closeVoiceFolder(target);
  }
  if (!target) downloadVoiceFiles(downloads);
  const statuses = {};
  for (const entry of entries) statuses[entry.status] = (statuses[entry.status] || 0) + 1;
  return { directory: target?.path ?? null, tally, entries, skipped, statuses, ...options };
}
