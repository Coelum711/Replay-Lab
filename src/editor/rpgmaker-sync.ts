import { cueIdKey, isValidCueId, lineHasCueSlot } from '../core/cue-ids.js';
import { stripTextTags } from '../core/text-tags.js';
import type { ReplayLine, ReplayProject } from '../core/types.js';
import type { RpgMakerBlock, RpgMakerFile, RpgMakerScan, RpgMakerScope } from '../importers/rpgmaker.js';
import { pairMutualBest } from './line-matching.js';

/**
 * 写回 RPG Maker: each line of the project is looked for among the 显示文字 of an RPG Maker
 * project (only in the places tagged <ReplayLab>, when it uses the tag), and a 显示文字 that is
 * found gets a comment right above it: `<voice:L0042>` when its recording is in audio/voice/,
 * `<line:L0042>` when it has none, so a plugin never asks for a file that is not there.
 * Nothing is guessed:
 *  1. a 显示文字 already marked with a line's ID is that line, whatever its words are now;
 *  2. otherwise the words must be exactly the same as the player reads them; words that occur the
 *     same number of times on both sides pair up in order, first by speaker, then regardless;
 *  3. words that occur a different number of times are told apart by the speaker and the 显示文字
 *     right before and after; when that does not single one out, the line is listed, not marked.
 * A 显示文字 that already carries an ID that is not this project's (another Replay Lab project's,
 * or a line deleted here) is not taken over unless the author asks for it.
 */

export type RpgMakerSyncMatch = 'id' | 'text' | 'context';
export type RpgMakerSyncStatus = RpgMakerSyncMatch | 'taken' | 'ambiguous' | 'missing';

export interface RpgMakerSyncRow {
  status: RpgMakerSyncStatus;
  lineId: string;
  /** The line's 台词 ID. */
  id: string;
  /** 1-based position in the script. */
  row: number;
  character: string;
  text: string;
  /** The 显示文字 found for the line (also for `taken`). */
  block?: RpgMakerBlock;
  /** The ID the 显示文字 is marked with now, when it is not this line's. */
  markedAs?: string;
  /** Found by its ID, but the words in RPG Maker are not the line's any more. */
  textDiffers?: boolean;
  /** For `ambiguous`: how many 显示文字 have these words. */
  candidates?: number;
}

export interface RpgMakerSyncPlan {
  rows: RpgMakerSyncRow[];
  /** Marked 显示文字 whose ID is not a line of this project; they are left as they are. */
  stale: RpgMakerBlock[];
  /**
   * Marked with an ID of this project, but holding other words while this line's words are in
   * another 显示文字: most likely marked by another Replay Lab project that numbers from L0001 too.
   * They are not taken by ID (the line is looked for by its words instead) and are left as they are.
   */
  suspect: RpgMakerBlock[];
  /** 显示文字 in the read places that no line of the project matched. */
  unmatched: number;
  /** All 显示文字 read. */
  blocks: number;
  title: string;
  scope: RpgMakerScope;
}

/** Words as compared: text tags off and whitespace runs as one space, on both sides alike. */
const wordsOf = (text: string) => stripTextTags(String(text ?? '')).replace(/\s+/g, ' ').trim();

function groupBy<T>(values: readonly T[], key: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const k = key(value), list = groups.get(k);
    if (list) list.push(value); else groups.set(k, [value]);
  }
  return groups;
}

/**
 * Finds every line among the 显示文字 of `scan` (from scanRpgMakerProject). `lines` limits the rows
 * to a selection; all lines still take part, so a selected line never takes the place of another.
 */
export function planRpgMakerSync(project: ReplayProject, scan: RpgMakerScan, lines?: readonly ReplayLine[]): RpgMakerSyncPlan {
  const wanted = lines ? new Set(lines) : null;
  const characters = new Map(project.characters.map(character => [character.id, character]));
  const items = project.lines
    .map((line, index) => ({ line, row: index + 1 }))
    .filter(({ line }) => lineHasCueSlot(line) && isValidCueId(line.cueId))
    .map(({ line, row }) => ({ line, row, key: cueIdKey(line.cueId!), words: wordsOf(line.text) }));
  const byKey = new Map<string, number>();
  items.forEach((item, i) => { if (!byKey.has(item.key)) byKey.set(item.key, i); });
  const blocks = scan.blocks, words = blocks.map(block => wordsOf(block.text));

  // Who says a 显示文字, as a character of this project: by name or by the RPG Maker name it was imported with.
  const speakerOf = blocks.map(block => {
    const name = block.speaker || '旁白';
    const found = project.characters.filter(character => character.name === name || (character.aliases ?? []).includes(name));
    return found.length === 1 ? found[0]!.id : `?${name}`;
  });

  const blockOf = new Array<number>(items.length).fill(-1), lineOf = new Array<number>(blocks.length).fill(-1);
  const how = new Array<RpgMakerSyncMatch | null>(items.length).fill(null);
  const pair = (i: number, b: number, kind: RpgMakerSyncMatch) => { blockOf[i] = b; lineOf[b] = i; how[i] = kind; };

  // 1. By the marker. The first 显示文字 with an ID owns it; a later one is a copy (a copied event).
  // A marker on other words while the line's own words are in another 显示文字 is not trusted: two
  // Replay Lab projects in one game both number from L0001 (see `suspect`).
  const owned = new Set<string>();
  const foreign = new Set<number>(), suspect = new Set<number>();
  const blocksWithWords = groupBy(blocks.map((_, b) => b), b => words[b]!);
  blocks.forEach((block, b) => {
    const marker = block.marker;
    if (!marker) return;
    const key = isValidCueId(marker.id) ? cueIdKey(marker.id) : null;
    const i = key === null ? undefined : byKey.get(key);
    if (i === undefined) { foreign.add(b); return; }
    const own = items[i]!.words;
    if (own && words[b] !== own && blocksWithWords.has(own)) { foreign.add(b); suspect.add(b); return; }
    if (owned.has(key!)) return;
    owned.add(key!);
    pair(i, b, 'id');
  });

  // 2 & 3. By the words, first among 显示文字 that are free, then among those marked for someone else.
  const free = (b: number) => lineOf[b] < 0 && !foreign.has(b);
  // The neighbour on one side agrees when both are the same line already found, or have the same
  // words, or neither side has one (the very start or end).
  const neighbourAgrees = (i: number, b: number) =>
    i < 0 || i >= items.length || b < 0 || b >= blocks.length
      ? (i < 0 || i >= items.length) && (b < 0 || b >= blocks.length)
      : blockOf[i] === b || items[i]!.words === words[b];
  const contextScore = (i: number, b: number) =>
    (speakerOf[b] === items[i]!.line.speakerId ? 1 : 0) + (neighbourAgrees(i - 1, b - 1) ? 1 : 0) + (neighbourAgrees(i + 1, b + 1) ? 1 : 0);
  const byWords = (allowed: (b: number) => boolean) => {
    const open = () => ({ lines: items.map((_, i) => i).filter(i => blockOf[i] < 0 && items[i]!.words), blocks: blocks.map((_, b) => b).filter(allowed) });
    const inOrder = (lineKey: (i: number) => string, blockKey: (b: number) => string) => {
      const { lines: ls, blocks: bs } = open();
      const targets = groupBy(bs, blockKey);
      for (const [key, group] of groupBy(ls, lineKey)) {
        const found = targets.get(key);
        if (found && found.length === group.length) group.forEach((i, n) => pair(i, found[n]!, 'text'));
      }
    };
    inOrder(i => `${items[i]!.words}\u0000${items[i]!.line.speakerId}`, b => `${words[b]}\u0000${speakerOf[b]}`);
    inOrder(i => items[i]!.words, b => words[b]!);
    const { lines: ls, blocks: bs } = open();
    const targets = groupBy(bs, b => words[b]!);
    for (const [key, group] of groupBy(ls, i => items[i]!.words)) {
      const found = targets.get(key);
      if (!found) continue;
      const candidates = group.flatMap(i => found.map(b => ({ incoming: b, existing: i, score: contextScore(i, b) })));
      for (const match of pairMutualBest(candidates)) pair(match.existing, match.incoming, 'context');
    }
  };
  byWords(free);
  byWords(b => lineOf[b] < 0 && foreign.has(b));

  const rows: RpgMakerSyncRow[] = [];
  const left = groupBy(blocks.map((_, b) => b).filter(b => lineOf[b] < 0), b => words[b]!);
  items.forEach((item, i) => {
    if (wanted && !wanted.has(item.line)) return;
    const { line } = item;
    const base = { lineId: line.id, id: line.cueId!, row: item.row, character: characters.get(line.speakerId)?.name ?? line.sourceSpeaker ?? '', text: line.text };
    const b = blockOf[i]!;
    if (b < 0) {
      const count = left.get(item.words)?.length ?? 0;
      rows.push(count ? { ...base, status: 'ambiguous', candidates: count } : { ...base, status: 'missing' });
      return;
    }
    const block = blocks[b]!, marker = block.marker;
    const markedAs = marker && (!isValidCueId(marker.id) || cueIdKey(marker.id) !== item.key) ? marker.id : undefined;
    rows.push({
      ...base,
      status: foreign.has(b) ? 'taken' : how[i]!,
      block,
      ...(markedAs ? { markedAs } : {}),
      ...(how[i] === 'id' && words[b] !== item.words ? { textDiffers: true } : {})
    });
  });
  return {
    rows,
    stale: [...foreign].filter(b => lineOf[b] < 0).map(b => blocks[b]!),
    suspect: [...suspect].map(b => blocks[b]!),
    unmatched: blocks.filter((_, b) => lineOf[b] < 0 && !foreign.has(b)).length,
    blocks: blocks.length,
    title: scan.title,
    scope: scan.scope
  };
}

export interface RpgMakerMarkerEdit {
  block: RpgMakerBlock;
  /** The comment to put above the 显示文字, e.g. `<voice:L0042>`. */
  marker: string;
  /** A new comment, or the marker already there rewritten. */
  change: 'insert' | 'update';
}

/** The marker each found line needs. `voiced`: 台词 ID keys (cueIdKey) whose recording is in the game. */
export function rpgMakerMarkerEdits(plan: RpgMakerSyncPlan, voiced: ReadonlySet<string>, { replaceTaken = false }: { replaceTaken?: boolean } = {}): RpgMakerMarkerEdit[] {
  const edits: RpgMakerMarkerEdit[] = [];
  for (const row of plan.rows) {
    if (!row.block || (row.status === 'taken' && !replaceTaken)) continue;
    const marker = `<${voiced.has(cueIdKey(row.id)) ? 'voice' : 'line'}:${row.id}>`;
    const current = row.block.marker ? `<${row.block.marker.kind}:${row.block.marker.id}>` : null;
    if (current !== marker) edits.push({ block: row.block, marker, change: current ? 'update' : 'insert' });
  }
  return edits;
}

export interface RpgMakerDataChange {
  /** The path of the file as it was given, e.g. `data/Map002.json`. */
  path: string;
  /** The file's new text, laid out the way RPG Maker writes it. */
  text: string;
  inserted: number;
  updated: number;
}

type Json = unknown;
const isMapFile = (name: string) => /^Map\d{3,}\.json$/i.test(name);
const baseName = (path: string) => path.split('/').pop() ?? path;

function listAt(root: Json, path: ReadonlyArray<string | number>): Array<{ code?: number; indent?: number; parameters?: unknown[] }> | null {
  let at: any = root;
  for (const step of path) { if (at === null || typeof at !== 'object') return null; at = at[step]; }
  return Array.isArray(at) ? at : null;
}

/**
 * RPG Maker MZ / MV write data files with one map event, common event or troop per line. Only the
 * lines of what changed are rewritten, so the rest of the file stays byte for byte as it was; a
 * file laid out some other way is written whole, in RPG Maker's layout.
 */
function rewriteDataText(text: string, original: Json, next: Json, changed: ReadonlySet<number>, isMap: boolean): string {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = text.slice(bom.length);
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const itemsOf = (value: any): unknown[] => (isMap ? value?.events : value) ?? [];
  const before = itemsOf(original), after = itemsOf(next);
  const wanted = new Map<string, number>();
  for (const item of changed) wanted.set(JSON.stringify(before[item]), item);
  const rows = body.split(/\r?\n/), found = new Map<number, number>();
  rows.forEach((row, index) => {
    const trimmed = row.trim().replace(/,$/, '');
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return;
    let value: Json;
    try { value = JSON.parse(trimmed); } catch { return; }
    const item = wanted.get(JSON.stringify(value));
    if (item !== undefined) found.set(item, found.has(item) ? -1 : index);
  });
  if ([...changed].every(item => (found.get(item) ?? -1) >= 0)) {
    for (const [item, index] of found) {
      const row = rows[index]!;
      rows[index] = `${/^\s*/.exec(row)![0]}${JSON.stringify(after[item])}${/,\s*$/.test(row) ? ',' : ''}`;
    }
    const result = rows.join(eol);
    try { if (JSON.stringify(JSON.parse(result)) === JSON.stringify(next)) return bom + result; } catch { /* written whole below */ }
  }
  return bom + rpgMakerDataLayout(next, isMap, eol);
}

/** RPG Maker's own layout: arrays one entry per line; a map's settings, tiles and then one event per line. */
export function rpgMakerDataLayout(value: Json, isMap = false, eol = '\n'): string {
  const list = (items: readonly unknown[]) => `[${eol}${items.map(item => JSON.stringify(item ?? null)).join(`,${eol}`)}${eol}]`;
  if (Array.isArray(value)) return list(value);
  if (isMap && value && typeof value === 'object' && Array.isArray((value as { events?: unknown }).events)) {
    const { data, events, ...rest } = value as Record<string, unknown>;
    const parts: string[] = [];
    const head = JSON.stringify(rest).slice(1, -1);
    if (head) parts.push(head);
    if (data !== undefined) parts.push(`"data":${JSON.stringify(data)}`);
    parts.push(`"events":${list(events as unknown[])}`);
    return `{${eol}${parts.join(`,${eol}`)}${eol}}`;
  }
  return JSON.stringify(value);
}

/**
 * Puts the markers into the data files they belong to. `files` must be the very texts the scan was
 * made from (a 显示文字 that is no longer where it was is an error, not a guess). Returns only the
 * files that change.
 */
export function applyRpgMakerMarkers(files: readonly RpgMakerFile[], edits: readonly RpgMakerMarkerEdit[]): RpgMakerDataChange[] {
  const changes: RpgMakerDataChange[] = [];
  for (const [name, group] of groupBy(edits, edit => edit.block.file.toLowerCase())) {
    const source = files.find(file => baseName(file.path).toLowerCase() === name);
    if (!source) throw new Error(`找不到 ${group[0]!.block.file}`);
    const text = source.text.replace(/^\uFEFF/, '');
    const original = JSON.parse(text) as Json, next = JSON.parse(text) as Json;
    const changed = new Set<number>();
    let inserted = 0, updated = 0;
    const ordered = [...group].sort((a, b) => {
      const x = JSON.stringify(a.block.path), y = JSON.stringify(b.block.path);
      return x === y ? b.block.index - a.block.index : x < y ? -1 : 1;
    });
    for (const { block, marker, change } of ordered) {
      const list = listAt(next, block.path);
      if (!list || list[block.index]?.code !== 101) throw new Error(`${block.file} 在读取之后变了（${block.scene}），请重新写回`);
      if (change === 'insert') { list.splice(block.index, 0, { code: 108, indent: block.indent, parameters: [marker] }); inserted += 1; }
      else {
        const above = list[block.index - 1];
        if (above?.code !== 108) throw new Error(`${block.file} 在读取之后变了（${block.scene}），请重新写回`);
        above.parameters = [marker];
        updated += 1;
      }
      changed.add(block.item);
    }
    changes.push({ path: source.path, text: rewriteDataText(source.text, original, next, changed, isMapFile(baseName(source.path))), inserted, updated });
  }
  return changes;
}
