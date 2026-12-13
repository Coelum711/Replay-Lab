import { parseStoryScript, StoryScriptImporter } from './story-script.js';
import type { ReplayImporter } from './types.js';
import { cueIdKey, isValidCueId, lineHasCueSlot } from '../core/cue-ids.js';
import type { ReplayProject } from '../core/types.js';

/**
 * 台词 IDs written into a story script: `伊万[生气]：你好 ||| こんにちは #L0042`.
 *
 * The ID is the last thing on the row, so the rest keeps the usual
 * `角色[情绪|强度|补充]：表文 ||| 裏文` format and scripts without IDs read exactly as before.
 * A marker is `#` (or full-width `＃`) and an ASCII ID that starts with a letter and ends in at
 * least four digits (`L0042`, `E1_0042`). It may not follow an ASCII letter, digit or `_`, so
 * text like `abc#L0042` or a short `#tag2` stays part of the dialogue.
 *
 * The markers are taken off the raw text before parseStoryScript runs and put back on the lines
 * afterwards, so the row parser itself never sees them (`【时间：夜晚】 #L0003` stays narration).
 */
const MARKER = /(?<![A-Za-z0-9_])[#＃]([A-Za-z][A-Za-z0-9_]{0,40}?\d{4,})[ \t 　]*$/;
const TRAILING_SPACE = /[ \t 　]+$/;

/** The ID at the end of one script row, or null. */
export function readCueMarker(row: string): string | null {
  const match = MARKER.exec(row);
  return match && isValidCueId(match[1]) ? match[1]! : null;
}

/** The row without its trailing ID (unchanged when it has none). */
export function stripCueMarker(row: string): string {
  return readCueMarker(row) ? row.replace(MARKER, '').replace(TRAILING_SPACE, '') : row;
}

/** IDs that a script row can carry and be read back from, e.g. `L0042` but not Ren'Py's `start_a170b500`. */
export function canWriteCueMarker(id: string): boolean {
  return readCueMarker(`x #${id}`) === id;
}

/**
 * Which rows become a shown/voiced line. Every row is parsed on its own: in a story script a row
 * yields at most one line and whether it does never depends on the rows around it.
 */
function voicedRowFlags(rows: readonly string[]): boolean[] {
  return rows.map(row => {
    if (!row.trim()) return false;
    const lines = parseStoryScript(row).lines;
    return lines.length === 1 && lineHasCueSlot(lines[0]!);
  });
}

/**
 * parseStoryScript plus ID markers: each marked row's line gets that cueId, and the project is
 * flagged `cueIdsFromSource` so a re-import can find lines by them. When the same ID is on two
 * rows (a copied row), neither keeps it: a re-import finds them by their words. Unmarked rows get no ID here; the project gives
 * them fresh ones when it is normalized or re-imported.
 */
export function parseStoryScriptWithCueIds(input: string, title?: string): ReplayProject {
  const rows = input.replace(/\r/g, '').split('\n');
  const markers = rows.map(readCueMarker);
  if (!markers.some(Boolean)) return parseStoryScript(input, title);
  const cleaned = rows.map((row, index) => markers[index] ? stripCueMarker(row) : row);
  const project = parseStoryScript(cleaned.join('\n'), title);
  const flags = voicedRowFlags(cleaned);
  const rowIndexes = flags.flatMap((voiced, index) => voiced ? [index] : []);
  const voicedLines = project.lines.filter(lineHasCueSlot);
  // If the per-row reading ever disagreed with the real parse, attaching IDs could shift them onto
  // the wrong lines; dropping them is the safe failure (the lines just get fresh IDs).
  if (rowIndexes.length !== voicedLines.length) return project;
  // A copied row carries the same ID, and either copy may be the one edited afterwards: an ID on
  // two rows says nothing about which is the line, so neither keeps it and both are found by text.
  const uses = new Map<string, number>();
  for (const rowIndex of rowIndexes) { const id = markers[rowIndex]; if (id) uses.set(cueIdKey(id), (uses.get(cueIdKey(id)) ?? 0) + 1); }
  let kept = 0;
  rowIndexes.forEach((rowIndex, k) => {
    const id = markers[rowIndex];
    if (!id || uses.get(cueIdKey(id))! > 1) return;
    voicedLines[k]!.cueId = id;
    kept += 1;
  });
  if (kept) project.cueIdsFromSource = true;
  return project;
}

export interface CueIdWriteBack {
  text: string;
  /** Rows whose marker was added or changed. */
  written: number;
  /** False when the script's voiced rows don't line up with the IDs given; the text is then unchanged. */
  aligned: boolean;
}

/**
 * Puts each line's 台词 ID at the end of its row, replacing an older marker, and leaves every
 * other row (scene and cast rows, commands, blank rows, line endings) untouched.
 * `cueIds[k]` belongs to the k-th row that becomes a shown/voiced line, which is the k-th
 * non-command line of the project parsed from this text.
 */
export function writeCueIdsIntoStoryScript(text: string, cueIds: ReadonlyArray<string | null | undefined>): CueIdWriteBack {
  const parts = text.split(/(\r?\n)/);
  const rows = parts.filter((_, index) => index % 2 === 0);
  const flags = voicedRowFlags(rows.map(stripCueMarker));
  if (flags.filter(Boolean).length !== cueIds.length) return { text, written: 0, aligned: false };
  let k = 0;
  let written = 0;
  for (let index = 0; index < parts.length; index += 2) {
    if (!flags[index / 2]) continue;
    const id = cueIds[k++];
    if (!id || !canWriteCueMarker(id)) continue;
    const next = `${stripCueMarker(parts[index]!).replace(TRAILING_SPACE, '')} #${id}`;
    if (next !== parts[index]) { parts[index] = next; written += 1; }
  }
  return { text: parts.join(''), written, aligned: true };
}

/** Story-script importer that also reads ID markers; scripts carrying them are recognised as story scripts. */
export const StoryScriptCueImporter: ReplayImporter = {
  ...StoryScriptImporter,
  sniff(input, context) {
    const base = StoryScriptImporter.sniff(input, context);
    const rows = input.split(/\r?\n/).filter(row => row.trim());
    const marked = rows.filter(row => readCueMarker(row)).length;
    return marked && marked * 3 >= rows.length ? Math.min(0.99, base + 0.85) : base;
  },
  parse(input, context) {
    return parseStoryScriptWithCueIds(input, context?.title ?? context?.sourceName ?? 'Imported story script');
  }
};
