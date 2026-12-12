import { ACTING_PRESETS } from '../core/acting.js';
import { isValidCueId, lineHasCueSlot } from '../core/cue-ids.js';
import { stripTextTags } from '../core/text-tags.js';
import type { MediaAsset, ReplayLine, ReplayProject } from '../core/types.js';
import { buildScriptOutline } from '../editor/outline.js';
import { isTranslationCacheValid, resolveCachedSpeech, resolveSpeechPolicy } from '../speech/policy.js';
import { listVoiceTakes } from '../speech/takes.js';
import { noteRecordingText, recordingText } from '../speech/recording-text.js';

/**
 * 配音包: every voiced line as `voice/<台词 ID>.ogg|.wav` plus a CSV and a JSON list of all lines, so
 * a game engine (or a voice actor) can find each recording by the line's permanent ID.
 * This file is the pure part: which lines go in, their status and the manifest text.
 */

export type VoicePackFormat = 'ogg' | 'wav';
export interface VoicePackOptions {
  format: VoicePackFormat;
  /** Sub-folder inside the folder the author picks, e.g. `voice`; '' puts files right there (RPG Maker's audio/se). */
  folder: string;
}
export const DEFAULT_VOICE_PACK: VoicePackOptions = { format: 'ogg', folder: 'voice' };
export const VOICE_MANIFEST_CSV = 'voice-manifest.csv';
export const VOICE_MANIFEST_JSON = 'voice-manifest.json';

/** 已确认: the recording says what the line says now. 文字改过: it was made for older wording. */
export type VoiceStatus = 'confirmed' | 'redo' | 'text-changed' | 'unvoiced';
export const VOICE_STATUS_LABELS: Record<VoiceStatus, string> = {
  confirmed: '已确认',
  redo: '待重录',
  'text-changed': '文字改过',
  unvoiced: '未配音'
};

export function boundVoiceAsset(project: ReplayProject, line: ReplayLine): MediaAsset | undefined {
  return line.audioAssetId ? project.assets.find(asset => asset.id === line.audioAssetId) : undefined;
}

const comparable = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** What the line is meant to say right now (裏文, translation or the shown text, without tags). */
export function currentSpokenText(project: ReplayProject, line: ReplayLine): string {
  const cached = resolveCachedSpeech(project, line);
  if (!cached.translationPending) return cached.text;
  // A translation that is only stale for another reason (new provider, style) still matches the
  // wording it was made from; only a changed source text means the words changed.
  const cache = line.speech?.translationCache;
  return cache && cache.sourceText === line.text ? cache.text : cached.text;
}

/**
 * 未配音 without a recording; 待重录 when marked for a redo in the listening pass; 文字改过 when the
 * recording says other words than the line says now (known from the text it was generated from,
 * or noted when a re-import reworded the line); otherwise 已确认. Hand-imported audio nobody
 * described counts as 已确认 unless marked.
 */
export function voiceStatus(project: ReplayProject, line: ReplayLine): VoiceStatus {
  const asset = boundVoiceAsset(project, line);
  if (!asset) return 'unvoiced';
  if (line.metadata?.voiceReview === 'redo') return 'redo';
  const recorded = recordingText(line, asset);
  if (recorded !== undefined && comparable(recorded) !== comparable(currentSpokenText(project, line))) return 'text-changed';
  return 'confirmed';
}

/** "This take is fine for the new wording": the line counts as 已确认 until its words change again. */
export function keepRecordingForCurrentText(project: ReplayProject, line: ReplayLine): boolean {
  const asset = boundVoiceAsset(project, line);
  if (!asset) return false;
  noteRecordingText(line, asset, currentSpokenText(project, line));
  return true;
}

const STRENGTH_LABELS: Record<string, string> = { subtle: '轻', natural: '自然', strong: '强' };

/** The mood the line is (or will be) voiced with, e.g. `压着火气 · 强 · 声音发抖`. */
export function voiceToneLabel(project: ReplayProject, line: ReplayLine): string {
  const voice = resolveSpeechPolicy(project, line).voice;
  const preset = voice.actingPreset ? Object.keys(ACTING_PRESETS).find(name => ACTING_PRESETS[name] === voice.actingPreset) ?? voice.actingPreset : '';
  const strength = preset && voice.actingStrength ? STRENGTH_LABELS[voice.actingStrength] ?? voice.actingStrength : '';
  return [preset, strength, voice.instruct?.trim()].filter(Boolean).join(' · ');
}

/** `voice` / `voice/ep1`; '' for files right inside the picked folder. Throws on anything that could leave it. */
export function normalizeVoicePackFolder(input: unknown): string {
  const parts = String(input ?? '').replace(/\\/g, '/').split('/').map(part => part.trim()).filter(Boolean);
  if (parts.length > 4) throw new Error('子文件夹最多四层。');
  for (const part of parts) {
    if (part === '.' || part === '..' || part.startsWith('.') || /[:*?"<>|\u0000-\u001f]/.test(part) || part.length > 64) throw new Error(`不能用作文件夹名：${part}`);
  }
  return parts.join('/');
}

export function voicePackFilePath(cueId: string, options: VoicePackOptions): string {
  if (!isValidCueId(cueId)) throw new Error(`台词 ID 不能用作文件名：${cueId}`);
  const folder = normalizeVoicePackFolder(options.folder);
  return `${folder ? `${folder}/` : ''}${cueId}.${options.format}`;
}

export interface VoicePackEntry {
  id: string;
  /** Internal line id, for the exporter; not written to the manifest. */
  lineId: string;
  row: number;
  chapter: string;
  scene: string;
  character: string;
  /** 表文: the text shown on screen. */
  text: string;
  /** 裏文: what is spoken when it differs from the shown text (manual or translated); '' otherwise. */
  spokenText: string;
  language: string;
  tone: string;
  /** Short hash of the exported file, filled in by the exporter; '' when nothing was exported. */
  version: string;
  /** Earlier takes kept in the project. */
  takes: number;
  duration: number | null;
  status: VoiceStatus;
  /** Path inside the picked folder; '' when the line has no recording. */
  file: string;
}

/**
 * One manifest entry per shown/voiced line (all of them, voiced or not, so the list doubles as a
 * recording script), in script order. `lines` limits it to a selection.
 */
export function voicePackEntries(project: ReplayProject, options: VoicePackOptions, lines?: readonly ReplayLine[]): VoicePackEntry[] {
  const wanted = lines ? new Set(lines) : null;
  const outline = buildScriptOutline(project.lines);
  const names = new Map(project.characters.map(character => [character.id, character.name]));
  const entries: VoicePackEntry[] = [];
  project.lines.forEach((line, index) => {
    if (!lineHasCueSlot(line) || (wanted && !wanted.has(line)) || !isValidCueId(line.cueId)) return;
    const place = outline[index];
    const asset = boundVoiceAsset(project, line);
    const status = voiceStatus(project, line);
    const shown = stripTextTags(line.text);
    const spoken = line.speech?.textOverride
      ? stripTextTags(line.speech.textOverride)
      : isTranslationCacheValid(line, resolveSpeechPolicy(project, line)) ? line.speech!.translationCache!.text : '';
    const recordedLanguage = asset?.metadata?.targetLanguage;
    const duration = Number(asset?.metadata?.duration);
    entries.push({
      id: line.cueId,
      lineId: line.id,
      row: index + 1,
      chapter: place && place.chapter !== '未分章' ? place.chapter : '',
      scene: place && place.scene !== '默认 Scene' ? place.scene : '',
      character: names.get(line.speakerId) ?? line.sourceSpeaker ?? '',
      text: shown,
      spokenText: spoken && spoken !== shown ? spoken : '',
      language: typeof recordedLanguage === 'string' && recordedLanguage ? recordedLanguage : resolveSpeechPolicy(project, line).targetLanguage,
      tone: voiceToneLabel(project, line),
      version: '',
      takes: listVoiceTakes(project, line).length,
      duration: asset && Number.isFinite(duration) && duration > 0 ? Math.round(duration * 100) / 100 : null,
      status,
      file: asset ? voicePackFilePath(line.cueId, options) : ''
    });
  });
  return entries;
}

const CSV_HEADER = ['ID', '场景', '角色', '表文', '裏文', '朗读语言', '语气', '当前版本', '时长（秒）', '状态', '文件'];

/** UTF-8 with BOM and CRLF, so Excel and Numbers open the Chinese text correctly. */
export function voicePackCsv(entries: readonly VoicePackEntry[]): string {
  const cell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const rows = entries.map(entry => [
    entry.id,
    [entry.chapter, entry.scene].filter(Boolean).join(' / '),
    entry.character,
    entry.text,
    entry.spokenText,
    entry.language,
    entry.tone,
    entry.version,
    entry.duration ?? '',
    VOICE_STATUS_LABELS[entry.status],
    entry.file
  ].map(cell).join(','));
  return '﻿' + [CSV_HEADER.map(cell).join(','), ...rows].join('\r\n') + '\r\n';
}

export function voicePackJson(project: ReplayProject, entries: readonly VoicePackEntry[], options: VoicePackOptions, exportedAt = new Date().toISOString()): string {
  return JSON.stringify({
    format: 'ReplayLabVoicePack',
    version: 1,
    project: project.title,
    idScope: project.cueIdScope ?? null,
    exportedAt,
    audioFormat: options.format,
    folder: normalizeVoicePackFolder(options.folder),
    lines: entries.map(({ lineId: _lineId, ...entry }) => ({ ...entry, statusLabel: VOICE_STATUS_LABELS[entry.status] }))
  }, null, 2) + '\n';
}

export interface VoicePackClash {
  /** Title of the project whose pack is already in the folder ('' if unknown). */
  otherProject: string;
  /** Files of this export that would replace that project's files. */
  files: string[];
}

/**
 * Another project's voice pack already in the picked folder, with files this export would replace
 * (e.g. 第二话's L0001.ogg over 第一话's). Null when the folder holds this project's own pack, no
 * pack, or nothing would be replaced. Manifests from before the ID scope fall back to the title.
 */
export function voicePackClash(project: ReplayProject, entries: readonly VoicePackEntry[], existing: unknown): VoicePackClash | null {
  if (!existing || typeof existing !== 'object') return null;
  const manifest = existing as { idScope?: unknown; project?: unknown; lines?: unknown };
  const sameProject = typeof manifest.idScope === 'string' && manifest.idScope
    ? manifest.idScope === project.cueIdScope
    : String(manifest.project ?? '') === project.title;
  if (sameProject) return null;
  const theirs = new Set((Array.isArray(manifest.lines) ? manifest.lines : [])
    .map(line => String((line as { file?: unknown })?.file ?? '').toLowerCase()).filter(Boolean));
  const files = entries.filter(entry => entry.file && theirs.has(entry.file.toLowerCase())).map(entry => entry.file);
  return files.length ? { otherProject: String(manifest.project ?? ''), files } : null;
}
