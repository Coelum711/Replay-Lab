/**
 * Non-destructive cut points for a line's voice take. The audio file is never rewritten:
 * the line stores where playback starts/ends, and timing, preview and every export read it.
 */
import type { MediaAsset, ReplayLine, VoiceTrim } from './types.js';

/** Default fade at a trimmed end, long enough to avoid a click, short enough to be inaudible. */
export const VOICE_TRIM_FADE_OUT = 0.06;
/** Fade at a trimmed start (only applied when the start moved). */
export const VOICE_TRIM_FADE_IN = 0.01;
const MIN_LENGTH = 0.05;

export interface ResolvedVoiceTrim {
  /** Seconds into the asset where playback begins. */
  start: number;
  /** Seconds into the asset where playback stops; null = natural end of the file. */
  end: number | null;
  fadeIn: number;
  fadeOut: number;
  /** Audible length in seconds, or null when the end is natural and the file length unknown. */
  length: number | null;
}

const finite = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** Whether the stored trim still belongs to the take that is bound now (a new take invalidates it). */
export function voiceTrimMatches(trim: VoiceTrim | null | undefined, asset: MediaAsset | null | undefined): boolean {
  if (!trim || !asset) return false;
  const revision = asset.metadata?.contentRevision;
  return (trim.revision ?? null) === (typeof revision === 'string' ? revision : null);
}

/**
 * Clamped cut points for `line`, or null when the line has no (valid) trim.
 * `assetDuration` is the bound file's length in seconds if known.
 */
export function resolveVoiceTrim(line: Pick<ReplayLine, 'voiceTrim'>, assetDuration?: number | null, asset?: MediaAsset | null): ResolvedVoiceTrim | null {
  const trim = line.voiceTrim;
  if (!trim) return null;
  if (asset !== undefined && !voiceTrimMatches(trim, asset)) return null;
  const total = finite(assetDuration) !== null && Number(assetDuration) > 0 ? Number(assetDuration) : null;
  let start = Math.max(0, finite(trim.start) ?? 0);
  let end = finite(trim.end);
  if (total !== null) {
    start = Math.min(start, Math.max(0, total - MIN_LENGTH));
    if (end !== null && end >= total - 1e-4) end = null;
  }
  if (end !== null) end = Math.max(start + MIN_LENGTH, end);
  if (start <= 1e-4 && end === null) return null;
  const length = end !== null ? end - start : total !== null ? total - start : null;
  const fadeOut = end === null ? 0 : Math.max(0, Math.min(length ?? Infinity, finite(trim.fadeOut) ?? VOICE_TRIM_FADE_OUT));
  return { start, end, fadeIn: start > 1e-4 ? VOICE_TRIM_FADE_IN : 0, fadeOut, length };
}

/** Audible voice length after the trim; falls back to the raw file length. NaN if unknown. */
export function trimmedVoiceDuration(line: Pick<ReplayLine, 'voiceTrim'>, asset: MediaAsset | null | undefined): number {
  const total = Number(asset?.metadata?.duration);
  const trim = resolveVoiceTrim(line, Number.isFinite(total) ? total : null, asset ?? null);
  if (!trim) return total;
  return trim.length ?? NaN;
}

/** Stores cut points for the line's current take (pass null/empty to clear). */
export function setVoiceTrim(line: ReplayLine, asset: MediaAsset | null | undefined, patch: { start?: number | null; end?: number | null; fadeOut?: number | null } | null): void {
  if (!patch || !asset) { delete line.voiceTrim; return; }
  const total = Number(asset.metadata?.duration);
  const start = Math.max(0, Number(patch.start) || 0);
  const rawEnd = finite(patch.end);
  const end = rawEnd === null || (Number.isFinite(total) && total > 0 && rawEnd >= total - 1e-4) ? null : Math.max(start + MIN_LENGTH, rawEnd);
  if (start <= 1e-4 && end === null) { delete line.voiceTrim; return; }
  const revision = asset.metadata?.contentRevision;
  const fadeOut = finite(patch.fadeOut);
  line.voiceTrim = {
    start: round(start),
    end: end === null ? null : round(end),
    ...(fadeOut !== null ? { fadeOut: Math.max(0, fadeOut) } : {}),
    ...(typeof revision === 'string' ? { revision } : {})
  };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export interface TailDetectOptions {
  /** Analysis frame, seconds. */
  frame?: number;
  /** A frame is loud speech if within this many dB of the take's peak frame. */
  speechDb?: number;
  /** Quieter frames still count as speech when tonal (low zero-crossing rate)… */
  quietDb?: number;
  /** …i.e. a zero-crossing rate below this (crossings per sample). Breath/hiss is noise-like and crosses far more often. */
  maxZcr?: number;
  /** Consecutive speech frames needed so a click or pop is not taken as the last word. */
  minRun?: number;
  /** Kept after the last speech frame so the final consonant is not clipped. */
  tailPad?: number;
}

/**
 * Finds where the last real speech ends, ignoring trailing silence and breath/hiss noise.
 * Returns the suggested end time in seconds, or null when nothing should be cut.
 */
export function detectVoiceTailEnd(samples: Float32Array, sampleRate: number, options: TailDetectOptions = {}): number | null {
  if (!samples.length || !(sampleRate > 0)) return null;
  const hop = Math.max(16, Math.round((options.frame ?? 0.01) * sampleRate));
  const frames = Math.floor(samples.length / hop);
  if (frames < 4) return null;
  const rms = new Float32Array(frames), zcr = new Float32Array(frames);
  let peak = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0, crossings = 0, prev = samples[f * hop]!;
    for (let i = f * hop; i < (f + 1) * hop; i++) {
      const s = samples[i]!; sum += s * s;
      if ((s >= 0) !== (prev >= 0)) crossings++;
      prev = s;
    }
    rms[f] = Math.sqrt(sum / hop); zcr[f] = crossings / hop;
    if (rms[f]! > peak) peak = rms[f]!;
  }
  if (peak < 1e-4) return null;
  const loud = peak * Math.pow(10, -(options.speechDb ?? 26) / 20);
  const quiet = peak * Math.pow(10, -(options.quietDb ?? 40) / 20);
  const maxZcr = options.maxZcr ?? 0.18;
  const isSpeech = (f: number) => rms[f]! >= loud || (rms[f]! >= quiet && zcr[f]! < maxZcr);
  const minRun = Math.max(1, options.minRun ?? 3);
  let last = -1;
  for (let f = frames - 1, run = 0; f >= 0; f--) {
    run = isSpeech(f) ? run + 1 : 0;
    if (run >= minRun) { last = f + minRun - 1; break; }
  }
  if (last < 0) return null;
  // Walk forward through the decaying tail of that last word while it is still tonal.
  while (last + 1 < frames && rms[last + 1]! >= quiet && zcr[last + 1]! < maxZcr) last++;
  const total = samples.length / sampleRate;
  const end = Math.min(total, (last + 1) * hop / sampleRate + (options.tailPad ?? 0.08));
  // Not worth trimming less than ~50 ms.
  return total - end < 0.05 ? null : round(end);
}

/** Cuts a decoded take the same way playback does (for exports that write audio files). */
export function applyVoiceTrimToSamples(samples: Float32Array, sampleRate: number, trim: ResolvedVoiceTrim | null): Float32Array {
  if (!trim) return samples;
  const from = Math.min(samples.length, Math.round(trim.start * sampleRate));
  const to = trim.end === null ? samples.length : Math.max(from, Math.min(samples.length, Math.round(trim.end * sampleRate)));
  const out = samples.slice(from, to);
  const fadeIn = Math.min(out.length, Math.round(trim.fadeIn * sampleRate));
  for (let i = 0; i < fadeIn; i++) out[i]! *= i / fadeIn;
  const fadeOut = Math.min(out.length, Math.round(trim.fadeOut * sampleRate));
  for (let i = 0; i < fadeOut; i++) out[out.length - 1 - i]! *= i / fadeOut;
  return out;
}
