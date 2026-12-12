import { createCharacter } from '../core/project.js';
import { makeId } from '../core/id.js';
import { resolveCharacterName } from '../core/character-name.js';
import { cueIdKey, ensureCueIds, isValidCueId, lineHasCueSlot } from '../core/cue-ids.js';
import { stripTextTags } from '../core/text-tags.js';
import type { ReplayLine, ReplayProject, ScenePatch } from '../core/types.js';
import { noteRecordingText, recordingText } from '../speech/recording-text.js';
import { lineLikeness, longestOrderedRun, matchText, pairMutualBest } from './line-matching.js';

/** A matched line that keeps its recording although the words it should say changed. */
export interface ScriptReimportVoiceChange {
  cueId: string;
  lineId: string;
  /** What was said before (the 裏文 when there is one). */
  before: string;
  after: string;
}

export interface ScriptReimportReport {
  lines: number;
  reusedCharacters: number;
  createdCharacters: number;
  retainedCharacters: number;
  unusedRetainedCharacters: number;
  /** Unchanged source lines whose local performance authoring was carried over. */
  reusedLineAuthoring: number;
  /** Script rows that found their line by its 台词 ID marker (counted in reusedLineAuthoring when kept). */
  matchedByCueId: number;
  /** Lines found again although their words changed (other punctuation, or a similar line in the same place). */
  matchedBySimilarText: number;
  /** Matched lines with a recording whose words changed: listed for the author, marked 文字改过. */
  voiceTextChanged: ScriptReimportVoiceChange[];
  /** Manually-authored /director command rows reinserted around surviving source lines. */
  preservedCommands: number;
  ambiguousNames: string[];
}

export interface ScriptReimportResult {
  project: ReplayProject;
  report: ScriptReimportReport;
}

function unique(ids: string[] | undefined): string[] | undefined {
  return ids ? [...new Set(ids)] : ids;
}

export function remapLineCharacters(line: ReplayLine, idMap: Map<string, string>): ReplayLine {
  const clone = structuredClone(line);
  const remap = (id: string): string => idMap.get(id) ?? id;
  clone.speakerId = remap(clone.speakerId);
  clone.stageIds = unique(clone.stageIds?.map(remap));
  if (clone.stagePositions) {
    const next: typeof clone.stagePositions = {};
    for (const [id, position] of Object.entries(clone.stagePositions)) if (next[remap(id)] === undefined) next[remap(id)] = position;
    clone.stagePositions = next;
  }
  if (clone.stageTransforms) {
    const next: typeof clone.stageTransforms = {};
    for (const [id, transform] of Object.entries(clone.stageTransforms)) if (next[remap(id)] === undefined) next[remap(id)] = transform ? structuredClone(transform) : null;
    clone.stageTransforms = next;
  }
  if (clone.scene) {
    clone.scene.enterIds = unique(clone.scene.enterIds?.map(remap));
    clone.scene.exitIds = unique(clone.scene.exitIds?.map(remap));
  }
  if (clone.command?.characterId) clone.command.characterId = remap(clone.command.characterId);
  return clone;
}

/** How far apart (in lines) a similar line may sit from its old place inside one stretch of script. */
const SIMILAR_WINDOW = 40;

function withWords(prefix: string, words: string | null): string | null {
  return words === null ? null : prefix + words;
}

function lineSourceKey(line: ReplayLine): string {
  // Character ids are already remapped before matching. Exclude chapter/scene
  // anchors so moving an unchanged line between sections does not lose its work.
  return `${line.speakerId}\u0000${line.type}\u0000${line.text}`;
}

function hasAuthoredSpeech(line: ReplayLine): boolean {
  const speech = line.speech as Record<string, unknown> | undefined;
  if (!speech) return false;
  return Object.entries(speech).some(([key, value]) => {
    if ((key === 'languageOverride' || key === 'sourceLanguage') && (value === null || value === undefined || value === '')) return false;
    if (Array.isArray(value)) return value.length > 0;
    return value !== null && value !== undefined && value !== '';
  });
}

function hasAuthoredScene(scene: ScenePatch | undefined): boolean {
  if (!scene) return false;
  if (scene.background !== undefined || scene.cg !== undefined || scene.bgm !== undefined || scene.ambient !== undefined) return true;
  if (scene.enterIds?.length || scene.exitIds?.length) return true;
  if (scene.camera && scene.camera !== 'none') return true;
  if (scene.transition && scene.transition !== 'cut') return true;
  if (scene.cameraCurve && scene.cameraCurve !== 'sigmoid') return true;
  if (scene.transitionCurve && scene.transitionCurve !== 'quadraticR') return true;
  if (scene.backgroundMethod && scene.backgroundMethod !== 'replace') return true;
  return scene.backgroundMethodDuration !== null && scene.backgroundMethodDuration !== undefined;
}

/**
 * Carry local authoring from an unchanged source line without overwriting richer
 * data newly supplied by an importer when the old field was still at its default.
 */
function preserveLineAuthoring(imported: ReplayLine, previous: ReplayLine): ReplayLine {
  const next = structuredClone(imported);
  next.id = previous.id;
  // The line keeps its 台词 ID, so exported voice files and engine scripts still find it.
  if (isValidCueId(previous.cueId)) next.cueId = previous.cueId;

  if (previous.textEffect && previous.textEffect !== 'all') next.textEffect = previous.textEffect;
  if (previous.textEffectDuration !== null && previous.textEffectDuration !== undefined) next.textEffectDuration = previous.textEffectDuration;
  if (hasAuthoredSpeech(previous)) next.speech = structuredClone(previous.speech);
  // A 裏文 written in the script is the author's latest word and wins over the carried one.
  const scriptedSpoken = imported.speech?.textOverride;
  if (scriptedSpoken) next.speech = { ...next.speech, textOverride: scriptedSpoken };
  if (previous.duration !== null && previous.duration !== undefined) next.duration = previous.duration;
  if (previous.expressionMode === 'set' || (previous.expression && previous.expression !== 'default')) { next.expression = previous.expression ?? 'default'; next.expressionMode = 'set'; }
  if (previous.pose) next.pose = previous.pose;
  if (previous.mouth && previous.mouth !== 'auto') next.mouth = previous.mouth;
  if (previous.mouthCues?.length) next.mouthCues = structuredClone(previous.mouthCues);
  if (previous.puppetParams && Object.keys(previous.puppetParams).length) next.puppetParams = structuredClone(previous.puppetParams);
  if (previous.audioAssetId) next.audioAssetId = previous.audioAssetId;
  if (previous.sfxAssetId) next.sfxAssetId = previous.sfxAssetId;
  if (previous.bubble) next.bubble = structuredClone(previous.bubble);
  if (previous.dialogueStyleId) next.dialogueStyleId = previous.dialogueStyleId;
  if (previous.stageMethod) next.stageMethod = structuredClone(previous.stageMethod);
  if (previous.stageMode === 'custom') next.stageMode = 'custom';
  if (previous.stageIds?.length) next.stageIds = [...previous.stageIds];
  if (previous.stagePositions && Object.keys(previous.stagePositions).length) next.stagePositions = { ...previous.stagePositions };
  if (previous.stageTransforms && Object.keys(previous.stageTransforms).length) next.stageTransforms = structuredClone(previous.stageTransforms);
  if (previous.cameraTransform !== undefined) next.cameraTransform = previous.cameraTransform === null ? null : structuredClone(previous.cameraTransform);
  if (hasAuthoredScene(previous.scene)) next.scene = structuredClone(previous.scene);
  if (previous.metadata && Object.keys(previous.metadata).length) next.metadata = structuredClone(previous.metadata);
  return next;
}

/**
 * Replace only the script while preserving the current project's authoring setup.
 *
 * In addition to character/material setup, unchanged source lines keep their
 * line ids and non-default local performance authoring. This means inserting or
 * deleting unrelated Log lines no longer discards expressions, voice, staging,
 * camera/BGM scene work, bubbles, etc. on the lines that still match exactly.
 *
 * This remains deliberately conservative: a source line whose speaker/type/text
 * changed is treated as new until importers provide stronger stable message ids.
 */
export function reimportScriptPreservingSetup(current: ReplayProject, imported: ReplayProject): ScriptReimportResult {
  const next = structuredClone(current);
  const idMap = new Map<string, string>();
  const ambiguousNames: string[] = [];
  let reusedCharacters = 0;
  let createdCharacters = 0;

  for (const importedCharacter of imported.characters) {
    const resolution = resolveCharacterName(next.characters, importedCharacter.name);
    if (resolution.character) {
      idMap.set(importedCharacter.id, resolution.character.id);
      reusedCharacters += 1;
      continue;
    }

    const created = createCharacter(importedCharacter.name);
    // Script import may infer semantic role/staging, but must not smuggle visual
    // bindings or template references into the preserved project.
    created.kind = importedCharacter.kind;
    created.showOnStage = importedCharacter.showOnStage;
    created.defaultPosition = importedCharacter.defaultPosition;
    created.aliases = [...(importedCharacter.aliases ?? [])];
    while (next.characters.some(character => character.id === created.id)) created.id = makeId('char');
    next.characters.push(created);
    idMap.set(importedCharacter.id, created.id);
    createdCharacters += 1;
    if (resolution.kind === 'ambiguous') ambiguousNames.push(importedCharacter.name);
  }

  const remappedLines = imported.lines.map(line => remapLineCharacters(line, idMap));

  // Rows that carry a 台词 ID (`#L0042` in the script) find their line by it first, however much
  // the wording changed. Only IDs that came from the source count: an importer's own numbering
  // would otherwise pair unrelated lines.
  const claimed = new Set<ReplayLine>();
  const cueMatches = new Map<number, ReplayLine>();
  if (imported.cueIdsFromSource) {
    const previousByCue = new Map<string, ReplayLine>();
    for (const line of current.lines) {
      if (!lineHasCueSlot(line) || !isValidCueId(line.cueId)) continue;
      const key = cueIdKey(line.cueId);
      if (!previousByCue.has(key)) previousByCue.set(key, line);
    }
    remappedLines.forEach((line, index) => {
      if (!lineHasCueSlot(line) || !isValidCueId(line.cueId)) return;
      const previous = previousByCue.get(cueIdKey(line.cueId));
      if (!previous || claimed.has(previous)) return;
      claimed.add(previous);
      cueMatches.set(index, previous);
    });
  } else {
    // Without source IDs, an imported line's cueId means nothing here; the project gives out its own.
    for (const line of remappedLines) delete line.cueId;
  }

  // Then by text, from strict to loose (see line-matching.ts): the same shown text; the same 裏文;
  // the same words with other punctuation or spacing; last, a similar line by the same speaker in
  // the same stretch of script. A key shared by a different number of lines on each side is
  // ambiguous: there is no telling which copy owned which voice or staging, so none is carried.
  const matches = new Map<number, { previous: ReplayLine; similar: boolean }>();
  for (const [index, previous] of cueMatches) matches.set(index, { previous, similar: false });
  const spokenOf = (line: ReplayLine) => stripTextTags(line.speech?.textOverride || line.text).replace(/\s+/g, ' ').trim();
  const pairByKey = (incomingKey: (line: ReplayLine) => string | null, existingKey: (line: ReplayLine) => string | null, similar: boolean) => {
    const incoming = new Map<string, number[]>();
    const existing = new Map<string, ReplayLine[]>();
    remappedLines.forEach((line, index) => {
      if (line.type === 'command' || matches.has(index)) return;
      const key = incomingKey(line);
      if (key === null) return;
      const list = incoming.get(key);
      if (list) list.push(index); else incoming.set(key, [index]);
    });
    for (const line of current.lines) {
      if (line.type === 'command' || claimed.has(line)) continue;
      const key = existingKey(line);
      if (key === null) continue;
      const list = existing.get(key);
      if (list) list.push(line); else existing.set(key, [line]);
    }
    for (const [key, indexes] of incoming) {
      const lines = existing.get(key);
      if (!lines || (lines.length !== indexes.length && (lines.length > 1 || indexes.length > 1))) continue;
      indexes.forEach((index, n) => {
        const previous = lines[n];
        if (!previous) return;
        claimed.add(previous);
        matches.set(index, { previous, similar });
      });
    }
  };
  const who = (line: ReplayLine) => `${line.speakerId}\u0000${line.type}\u0000`;
  const loose = (text: string) => { const words = matchText(text); return words ? words : null; };
  pairByKey(lineSourceKey, lineSourceKey, false);
  // 表里: when the script gives a 裏文, the spoken words decide; the shown text may have changed freely.
  pairByKey(line => line.speech?.textOverride ? who(line) + spokenOf(line) : null, line => who(line) + spokenOf(line), false);
  pairByKey(line => line.speech?.textOverride ? null : withWords(who(line), loose(line.text)), line => withWords(who(line), loose(line.text)), true);
  pairByKey(line => line.speech?.textOverride ? withWords(who(line), loose(line.speech.textOverride)) : null, line => withWords(who(line), loose(spokenOf(line))), true);

  // Similar lines: only between neighbours that already matched in order, by the same speaker,
  // within a quarter of the characters, and only when each is the other's single best candidate.
  const existingIndex = new Map(current.lines.map((line, index) => [line, index] as const));
  const anchors = longestOrderedRun([...matches].map(([incoming, match]) => ({ incoming, existing: existingIndex.get(match.previous) ?? -1 })).filter(pair => pair.existing >= 0).sort((a, b) => a.incoming - b.incoming));
  const bounds = [{ incoming: -1, existing: -1 }, ...anchors, { incoming: remappedLines.length, existing: current.lines.length }];
  for (let k = 0; k + 1 < bounds.length; k += 1) {
    const from = bounds[k]!, to = bounds[k + 1]!;
    const incoming: number[] = [], existing: number[] = [];
    for (let i = from.incoming + 1; i < to.incoming; i += 1) if (remappedLines[i]!.type !== 'command' && !matches.has(i)) incoming.push(i);
    for (let j = from.existing + 1; j < to.existing; j += 1) if (current.lines[j]!.type !== 'command' && !claimed.has(current.lines[j]!)) existing.push(j);
    if (!incoming.length || !existing.length) continue;
    const scale = existing.length / incoming.length;
    const candidates: Array<{ incoming: number; existing: number; score: number }> = [];
    const wordCache = new Map<string, string>();
    const wordsOf = (j: number, spoken: boolean) => {
      const key = `${spoken ? 's' : 't'}${j}`;
      let words = wordCache.get(key);
      if (words === undefined) { const previous = current.lines[j]!; words = matchText(spoken ? spokenOf(previous) : previous.text); wordCache.set(key, words); }
      return words;
    };
    incoming.forEach((i, a) => {
      const line = remappedLines[i]!, override = line.speech?.textOverride;
      const words = matchText(override || line.text);
      if (!words) return;
      // Only around the same relative place in this stretch of script.
      const centre = Math.round(a * scale);
      for (let b = Math.max(0, centre - SIMILAR_WINDOW); b <= Math.min(existing.length - 1, centre + SIMILAR_WINDOW); b += 1) {
        const j = existing[b]!, previous = current.lines[j]!;
        if (previous.speakerId !== line.speakerId || previous.type !== line.type) continue;
        const score = lineLikeness(words, wordsOf(j, !!override));
        if (score > 0) candidates.push({ incoming: i, existing: j, score });
      }
    });
    for (const pair of pairMutualBest(candidates)) {
      const previous = current.lines[pair.existing]!;
      claimed.add(previous);
      matches.set(pair.incoming, { previous, similar: true });
    }
  }

  let reusedLineAuthoring = 0;
  let matchedBySimilarText = 0;
  const voiceTextChanged: ScriptReimportVoiceChange[] = [];
  const authoredLines = remappedLines.map((remapped, index) => {
    const match = matches.get(index);
    if (!match) return remapped;
    const previous = match.previous;
    // Same ID but another speaker or kind of line: the old voice, face and staging belong to
    // someone else, so only the ID carries over.
    if (cueMatches.has(index) && (previous.speakerId !== remapped.speakerId || previous.type !== remapped.type)) return { ...remapped, cueId: previous.cueId };
    reusedLineAuthoring += 1;
    if (match.similar) matchedBySimilarText += 1;
    const next = preserveLineAuthoring(remapped, previous);
    // An engine's identifiers change with the wording (Ren'Py hashes the line); the engine looks
    // voices up by the new one, so it replaces the line's old ID.
    if (imported.cueIdsFromSource === 'engine' && isValidCueId(remapped.cueId)) next.cueId = remapped.cueId;
    const before = spokenOf(previous), after = spokenOf(next);
    const asset = next.audioAssetId ? current.assets.find(item => item.id === next.audioAssetId) : undefined;
    if (asset && before !== after) {
      // The recording still says the old words: remember them for audio that never knew its text,
      // so the line shows as 文字改过 until it is re-recorded or kept on purpose.
      if (recordingText(next, asset) === undefined) noteRecordingText(next, asset, before);
      voiceTextChanged.push({ cueId: next.cueId ?? '', lineId: next.id, before, after });
    }
    return next;
  });

  // Director commands are authored editing decisions, not imported Log content.
  // Re-anchor each command cluster to the nearest surviving source line id so a
  // source-aware reimport does not throw away /expression, /dismiss, /bgm, etc.
  const survivingIds = new Set(authoredLines.map(line => line.id));
  const before = new Map<string, ReplayLine[]>();
  const after = new Map<string, ReplayLine[]>();
  const tail: ReplayLine[] = [];
  for (let index = 0; index < current.lines.length; index += 1) {
    const command = current.lines[index]!;
    if (command.type !== 'command') continue;
    let nextId: string | null = null;
    let prevId: string | null = null;
    for (let j = index + 1; j < current.lines.length; j += 1) {
      const candidate = current.lines[j]!;
      if (candidate.type !== 'command' && survivingIds.has(candidate.id)) { nextId = candidate.id; break; }
    }
    if (!nextId) {
      for (let j = index - 1; j >= 0; j -= 1) {
        const candidate = current.lines[j]!;
        if (candidate.type !== 'command' && survivingIds.has(candidate.id)) { prevId = candidate.id; break; }
      }
    }
    const clone = structuredClone(command);
    if (nextId) { const list = before.get(nextId) ?? []; list.push(clone); before.set(nextId, list); }
    else if (prevId) { const list = after.get(prevId) ?? []; list.push(clone); after.set(prevId, list); }
    else tail.push(clone);
  }
  next.lines = [];
  let preservedCommands = 0;
  for (const line of authoredLines) {
    const prefix = before.get(line.id) ?? [];
    next.lines.push(...prefix, line); preservedCommands += prefix.length;
    const suffix = after.get(line.id) ?? [];
    next.lines.push(...suffix); preservedCommands += suffix.length;
  }
  next.lines.push(...tail); preservedCommands += tail.length;
  delete next.cueIdsFromSource;
  ensureCueIds(next);

  const importedTargetIds = new Set(idMap.values());
  const unusedRetainedCharacters = next.characters.filter(character => !importedTargetIds.has(character.id)).length;
  return {
    project: next,
    report: {
      lines: next.lines.length,
      reusedCharacters,
      createdCharacters,
      retainedCharacters: Math.max(0, next.characters.length - createdCharacters),
      unusedRetainedCharacters,
      reusedLineAuthoring,
      matchedByCueId: cueMatches.size,
      matchedBySimilarText,
      voiceTextChanged,
      preservedCommands,
      ambiguousNames: [...new Set(ambiguousNames)]
    }
  };
}
