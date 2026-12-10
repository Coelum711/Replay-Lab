/**
 * Audio-only dubbing window (web/dub.js): adds script rows to the open project and exports
 * voiced lines as WAV files, one per line or merged with a pause between them.
 */
import { parseActingTag } from '../importers/story-script.js';
import { decodeWav, encodeWav, joinSegments, trimSilence, type MonoPcm } from './segment-audio.js';

export type DubStrength = 'subtle' | 'natural' | 'strong';

export interface DubScriptRow { speaker: string; text: string; actingPreset?: string; actingStrength?: DubStrength; instruct?: string; }

/**
 * One line per row. `角色：台词` or `角色[情绪|强度|补充指令]：台词` set the speaker and mood the
 * same way as the story-script importer; any other non-empty row is a line without a speaker.
 */
export function parseDubScript(input: string): DubScriptRow[] {
  const rows: DubScriptRow[] = [];
  for (const original of input.replace(/\r/g, '').split('\n')) {
    const row = original.replace(/\u00a0/g, ' ').trim();
    if (!row) continue;
    const match = row.match(/^([^:：]{1,50})\s*[:：]\s*(.+)$/);
    if (!match) { rows.push({ speaker: '', text: row }); continue; }
    const head = match[1]!.trim(), text = match[2]!.trim();
    const tagged = head.match(/^(.+?)\s*[\[［]([^\]］]+)[\]］]$/);
    if (!tagged) { rows.push({ speaker: head, text }); continue; }
    const acting = parseActingTag(tagged[2]!);
    rows.push({ speaker: tagged[1]!.trim(), text, actingPreset: acting.actingPreset || undefined,
      ...(acting.actingStrength ? { actingStrength: acting.actingStrength } : {}), ...(acting.instruct ? { instruct: acting.instruct } : {}) });
  }
  return rows;
}

/** `003_亚瑟_你好啊.wav`: numbered so a folder sorts in script order. */
export function dubFileName(index: number, line: { speaker: string; text: string }): string {
  const clean = (value: string, max: number) => Array.from(value.replace(/[\p{P}\p{S}\p{C}]/gu, '').trim().replace(/\s+/g, '_')).slice(0, max).join('');
  const parts = [String(index + 1).padStart(3, '0'), clean(line.speaker, 16), clean(line.text, 16)].filter(Boolean);
  return parts.join('_') + '.wav';
}

function resample(pcm: MonoPcm, sampleRate: number): MonoPcm {
  if (pcm.sampleRate === sampleRate) return pcm;
  const ratio = pcm.sampleRate / sampleRate, length = Math.floor(pcm.samples.length / ratio), samples = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const at = i * ratio, low = Math.floor(at), high = Math.min(pcm.samples.length - 1, low + 1), mix = at - low;
    samples[i] = pcm.samples[low]! * (1 - mix) + pcm.samples[high]! * mix;
  }
  return { sampleRate, samples };
}

/**
 * Joins takes in order with `gapSeconds` of silence between them (0–5 s). Each take's
 * leading/trailing silence is trimmed first so the gap is what you hear.
 */
export function mergeDubWavs(wavs: Array<ArrayBuffer | Uint8Array>, gapSeconds = 0.6): Uint8Array {
  if (!wavs.length) throw new Error('没有可合并的音频。');
  const decoded = wavs.map(wav => decodeWav(wav));
  const sampleRate = decoded[0]!.sampleRate;
  const gap = Math.max(0, Math.min(5, Number(gapSeconds) || 0));
  return encodeWav(joinSegments(decoded.map(pcm => {
    const trimmed = trimSilence(resample(pcm, sampleRate));
    return { pcm: trimmed.samples.length ? trimmed : resample(pcm, sampleRate), pauseAfter: gap };
  }), 0.005));
}
