/**
 * Export chosen voice takes as Ogg Vorbis, the only format RPG Maker MZ's vorbisdecoder plays,
 * named by 台词 ID (`L0042.ogg`) so a re-rolled line replaces its old file instead of adding one.
 */
import { closeVoiceFolder, downloadVoiceFiles, emptyTally, listVoiceFiles, openVoiceFolder, writeVoiceFile } from './voice-folder.js';
import { createOggEncoder } from './vendor/wasm-media-encoders/index.js';

/** `L0042.ogg`: the line's permanent 台词 ID, so the name survives inserts, edits and re-rolls. */
export function rpgMakerFileName(cueId) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(String(cueId ?? ''))) throw new Error(`这句没有可用的台词 ID：${cueId}`);
  return `${cueId}.ogg`;
}

/** Mono-or-stereo PCM → Ogg Vorbis bytes. Chunks are copied because the encoder reuses its buffer. */
export async function encodeOggVorbis(channels, sampleRate, { quality = 5 } = {}) {
  const encoder = await createOggEncoder();
  encoder.configure({ channels: channels.length, sampleRate, vbrQuality: quality });
  const parts = [];
  const step = 4096;
  for (let at = 0; at < channels[0].length; at += step) parts.push(encoder.encode(channels.map(channel => channel.subarray(at, at + step))).slice());
  parts.push(encoder.finalize().slice());
  const total = parts.reduce((sum, part) => sum + part.length, 0), out = new Uint8Array(total);
  let cursor = 0; for (const part of parts) { out.set(part, cursor); cursor += part.length; }
  return stabilizeOggSerial(out);
}

const OGG_CRC = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let r = i << 24; for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; table[i] = r >>> 0; }
  return table;
})();

/**
 * The encoder gives every stream a random serial number, so the same take never encoded to the
 * same bytes twice and every re-export looked like a change. A fixed serial (and the page
 * checksums redone to match) makes identical audio give identical files.
 */
export function stabilizeOggSerial(bytes, serial = 0x524c4142) {
  const out = bytes.slice(), view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let at = 0; at < out.length;) {
    if (at + 27 > out.length || out[at] !== 0x4f || out[at + 1] !== 0x67 || out[at + 2] !== 0x67 || out[at + 3] !== 0x53) throw new Error('Ogg 数据损坏');
    const segments = out[at + 26];
    let size = 27 + segments;
    for (let i = 0; i < segments; i++) size += out[at + 27 + i];
    if (at + size > out.length) throw new Error('Ogg 数据不完整');
    view.setUint32(at + 14, serial, true);
    view.setUint32(at + 22, 0, true);
    let crc = 0;
    for (let i = at; i < at + size; i++) crc = ((crc << 8) ^ OGG_CRC[((crc >>> 24) ^ out[i]) & 0xff]) >>> 0;
    view.setUint32(at + 22, crc, true);
    at += size;
  }
  return out;
}

export async function decodeToPcm(blob) {
  const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
  const context = new AudioContext();
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer());
    const channels = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, i) => audio.getChannelData(i).slice());
    return { channels, sampleRate: audio.sampleRate, duration: audio.duration };
  } finally { void context.close(); }
}

/**
 * Encodes each line's current take and hands the files to the desktop folder export
 * (or downloads them in a plain browser). Returns what was written and what was skipped.
 * `confirmOverwrite({ files })`: asked when files of the same name but other content are in the
 * folder already (perhaps another project's, numbered from L0001 too); false cancels.
 */
export async function exportLinesForRpgMaker({ project, lines, resolveAsset, onProgress, workspaceId = null, confirmOverwrite }) {
  const files = [], skipped = [];
  let index = 0;
  for (const line of lines) {
    index += 1;
    const number = project.lines.indexOf(line) + 1;
    if (!line.audioAssetId) { skipped.push(`第 ${number} 行没有配音`); continue; }
    onProgress?.(`正在转换 ${index} / ${lines.length}`);
    const source = await resolveAsset(line.audioAssetId);
    const blob = typeof source === 'string' ? await (await fetch(source)).blob() : source;
    if (!blob) { skipped.push(`第 ${number} 行的音频读取失败`); continue; }
    const pcm = await decodeToPcm(blob);
    const data = await encodeOggVorbis(pcm.channels, pcm.sampleRate);
    const speaker = project.characters.find(character => character.id === line.speakerId)?.name;
    files.push({ path: rpgMakerFileName(line.cueId), data, speaker });
  }
  if (!files.length) return { written: [], skipped, directory: null, tally: emptyTally() };
  const folder = await openVoiceFolder('选择 RPG Maker 工程的 audio/se 文件夹', { workspaceId });
  if (!folder) {
    if (globalThis.replayDesktop?.voicePack) return { written: [], skipped, directory: null, cancelled: true, tally: emptyTally() };
    downloadVoiceFiles(files);
    return { written: files.map(file => file.path), skipped, directory: null, tally: { ...emptyTally(), created: files.length } };
  }
  if (confirmOverwrite) {
    // There is no manifest in an SE folder to tell whose files these are: a file of the same name
    // and another size is a take that would be replaced.
    const sizes = new Map((await listVoiceFiles(folder)).map(file => [file.name.toLowerCase(), file.size]));
    const replaced = files.filter(file => sizes.has(file.path.toLowerCase()) && sizes.get(file.path.toLowerCase()) !== file.data.length).map(file => file.path);
    if (replaced.length && !(await confirmOverwrite({ files: replaced }))) {
      await closeVoiceFolder(folder);
      return { written: [], skipped, directory: null, cancelled: true, tally: emptyTally() };
    }
  }
  const tally = emptyTally();
  try { for (const file of files) await writeVoiceFile(folder, file, tally); }
  finally { await closeVoiceFolder(folder); }
  return { written: tally.written, skipped, directory: folder.path, tally };
}
