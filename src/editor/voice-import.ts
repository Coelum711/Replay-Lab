import { cueIdKey, isValidCueId, lineHasCueSlot } from '../core/cue-ids.js';
import { makeId } from '../core/id.js';
import type { MediaAsset, ReplayLine, ReplayProject } from '../core/types.js';
import { currentSpokenText, voiceStatus, type VoiceStatus } from '../exporters/voice-pack.js';
import { listVoiceTakes } from '../speech/takes.js';

/**
 * 按 ID 导回配音: a folder of recordings named by 台词 ID (`L0042.wav`, e.g. back from a voice
 * actor) is matched to the lines before anything changes, so the author sees which lines get a
 * voice for the first time and which replace one; replaced takes stay in the line's history.
 */

const AUDIO = /\.(wav|ogg|oga|opus|mp3|m4a|aac|flac|webm)$/i;

export interface VoiceImportFile {
  /** Path inside the picked folder, e.g. `voice/L0042.wav`. */
  path: string;
  size: number;
  /** Short content hash, only needed to recognise files exactly as Replay Lab exported them. */
  version?: string;
}

/** What a voice-manifest.json in the folder says about a line (written by the voice-pack export). */
export interface VoiceImportManifestLine {
  id: string;
  text?: string;
  spokenText?: string;
  version?: string;
}

export type VoiceImportAction = 'add' | 'replace' | 'same-as-export' | 'unknown-id' | 'duplicate-id';

export interface VoiceImportRow {
  action: VoiceImportAction;
  path: string;
  /** The file name without extension, i.e. the 台词 ID it claims. */
  id: string;
  lineId?: string;
  row?: number;
  character?: string;
  text?: string;
  /** Status of the line's current recording (for add / replace). */
  status?: VoiceStatus;
  /** The words the actor read, from the manifest the folder came with; undefined without one. */
  recordedText?: string;
}

export interface VoiceImportPlan {
  rows: VoiceImportRow[];
  add: number;
  replace: number;
  /** Other files in the folder that are not audio or sit in backup / hidden folders. */
  ignored: number;
}

const stemOf = (path: string) => { const name = path.split('/').pop() ?? ''; return name.replace(/\.[^.]+$/, ''); };

/** Files a voice import never looks at: backups, hidden folders, the manifests themselves, non-audio. */
export function isImportableVoiceFile(path: string): boolean {
  const parts = path.split('/').filter(Boolean);
  if (parts.some(part => part.startsWith('.') || part === '配音备份')) return false;
  return AUDIO.test(parts.at(-1) ?? '');
}

/**
 * Matches recordings to lines by file name = 台词 ID (case-insensitive). Two files claiming the same
 * ID are both left out; a file identical to what Replay Lab exported for that ID (per the folder's
 * voice-manifest.json) is skipped as nothing new.
 */
export function planVoiceImport(project: ReplayProject, files: readonly VoiceImportFile[], manifest: readonly VoiceImportManifestLine[] = []): VoiceImportPlan {
  const lineByKey = new Map<string, { line: ReplayLine; row: number }>();
  project.lines.forEach((line, index) => {
    if (lineHasCueSlot(line) && isValidCueId(line.cueId) && !lineByKey.has(cueIdKey(line.cueId))) lineByKey.set(cueIdKey(line.cueId), { line, row: index + 1 });
  });
  const exported = new Map(manifest.filter(entry => entry && typeof entry.id === 'string').map(entry => [cueIdKey(entry.id), entry]));
  const names = new Map(project.characters.map(character => [character.id, character.name]));
  const audio = files.filter(file => isImportableVoiceFile(file.path) && file.size > 0);
  const claims = new Map<string, number>();
  for (const file of audio) { const key = cueIdKey(stemOf(file.path)); claims.set(key, (claims.get(key) ?? 0) + 1); }
  const rows: VoiceImportRow[] = audio.map(file => {
    const id = stemOf(file.path), key = cueIdKey(id), target = lineByKey.get(key);
    if (!target) return { action: 'unknown-id', path: file.path, id };
    const { line, row } = target;
    const entry = exported.get(key);
    const base = { path: file.path, id: line.cueId!, lineId: line.id, row, character: names.get(line.speakerId) ?? line.sourceSpeaker ?? '', text: line.text, status: voiceStatus(project, line) };
    const recordedText = entry ? (entry.spokenText || entry.text) : undefined;
    if ((claims.get(key) ?? 0) > 1) return { ...base, action: 'duplicate-id' };
    if (entry?.version && file.version && entry.version === file.version) return { ...base, action: 'same-as-export', recordedText };
    return { ...base, action: line.audioAssetId ? 'replace' : 'add', recordedText };
  });
  const order: Record<VoiceImportAction, number> = { replace: 0, add: 1, 'duplicate-id': 2, 'unknown-id': 3, 'same-as-export': 4 };
  rows.sort((a, b) => order[a.action] - order[b.action] || (a.row ?? Infinity) - (b.row ?? Infinity) || a.path.localeCompare(b.path));
  return {
    rows,
    add: rows.filter(row => row.action === 'add').length,
    replace: rows.filter(row => row.action === 'replace').length,
    ignored: files.length - audio.length
  };
}

/**
 * Binds an imported recording to a line. The recording it replaces goes into the line's take
 * history (switchable back like a re-roll); mouth timing made for the old audio is dropped and a
 * 待重录 mark is cleared. The recording keeps the words the actor read as its `speechText`, so the
 * line shows 文字改过 if the script changed after the recording script was exported.
 */
export function bindImportedVoice(project: ReplayProject, line: ReplayLine, asset: MediaAsset, recordedText?: string): void {
  const previous = line.audioAssetId ? project.assets.find(item => item.id === line.audioAssetId) : undefined;
  if (previous && (previous.sourcePath || previous.uri) && !listVoiceTakes(project, line).some(take => take.sourcePath && take.sourcePath === previous.sourcePath)) {
    const { generatedLineId: _generatedLineId, ...metadata } = previous.metadata ?? {};
    project.assets.push({ ...previous, id: makeId('take'), name: `${previous.name} · 历史版本`, metadata: { ...metadata, takeOfLineId: line.id, archivedAt: new Date().toISOString() } });
  }
  asset.metadata = { ...(asset.metadata ?? {}), importedByCueId: true, speechText: recordedText ?? currentSpokenText(project, line) };
  if (!project.assets.includes(asset)) project.assets.push(asset);
  line.audioAssetId = asset.id;
  delete line.mouthCues;
  if (line.mouth === 'timed') line.mouth = 'auto';
  if (line.metadata?.voiceReview === 'redo') delete line.metadata.voiceReview;
}
