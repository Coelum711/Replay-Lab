import type { ReplayLine, ReplayProject } from './types.js';

/**
 * 台词 ID: a short, permanent address for every line that can be shown or voiced (L0001, L0002, …).
 * Exported voice files, engine scripts and re-imported scripts find a line by it, so it must not
 * change when lines are inserted, edited, moved or re-voiced, and a deleted line's ID is never
 * handed out again. Director command rows get none.
 */

export const CUE_ID_PREFIX = 'L';

/** File-name safe on every OS; also fits engine identifiers such as Ren'Py's `start_a170b500`. */
const CUE_ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

export function isValidCueId(value: unknown): value is string {
  return typeof value === 'string' && CUE_ID_PATTERN.test(value) && !value.endsWith('.');
}

/** `L0042`; numbers past 9999 simply grow (`L10000`). */
export function formatCueId(number: number, prefix = CUE_ID_PREFIX): string {
  return `${prefix}${String(Math.max(0, Math.floor(number))).padStart(4, '0')}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Running number of an ID Replay Lab gave out (`L0042` → 42); null for any other ID. */
export function cueIdNumber(id: string, prefix = CUE_ID_PREFIX): number | null {
  const match = new RegExp(`^${escapeRegExp(prefix)}(\\d{4,})$`, 'i').exec(id);
  return match ? Number(match[1]) : null;
}

/**
 * Cleans up a prefix the author typed: ASCII, starting with a letter, at most 8 letters/digits.
 * One that ends in a digit gets `_` so the number stays readable (`E1` → `E1_0042`). Null if unusable.
 */
export function normalizeCueIdPrefix(input: unknown): string | null {
  const value = String(input ?? '').trim();
  const match = /^([A-Za-z][A-Za-z0-9]{0,7})(_?)$/.exec(value);
  if (!match) return null;
  return /\d$/.test(match[1]!) ? `${match[1]}_` : match[1]! + match[2]!;
}

/** The prefix new IDs in this project get. */
export function projectCueIdPrefix(project: Pick<ReplayProject, 'cueIdPrefix'>): string {
  return normalizeCueIdPrefix(project.cueIdPrefix) ?? CUE_ID_PREFIX;
}

/**
 * Switches every ID this project numbered itself (`L0042`) to another prefix (`E1_0042`), keeping
 * the numbers. For putting several episodes into one game folder without clashing names; files
 * already exported under the old names have to be exported again. Returns how many IDs changed.
 */
export function renameCueIdPrefix(project: ReplayProject, nextPrefix: string): number {
  const next = normalizeCueIdPrefix(nextPrefix);
  if (!next) throw new Error('台词 ID 前缀只能是英文字母开头、最多 8 个字母或数字，例如 L、E1、EP2。');
  const previous = projectCueIdPrefix(project);
  let changed = 0;
  if (next !== previous) {
    for (const line of project.lines) {
      if (!isValidCueId(line.cueId)) continue;
      const number = cueIdNumber(line.cueId, previous);
      if (number === null) continue;
      line.cueId = formatCueId(number, next);
      changed += 1;
    }
  }
  project.cueIdPrefix = next;
  return changed;
}

/** IDs that differ only in case would be the same file on macOS and Windows. */
export function cueIdKey(id: string): string {
  return id.toLowerCase();
}

export function lineHasCueSlot(line: Pick<ReplayLine, 'type'>): boolean {
  return line.type !== 'command';
}

/**
 * Gives every shown/voiced line without a usable ID the next free one, in script order, and
 * keeps `project.cueIdNext` ahead of every ID in use. When two lines share an ID (a copied row),
 * the first one keeps it. Returns how many IDs were given out; running it again changes nothing.
 */
export function ensureCueIds(project: ReplayProject): number {
  const prefix = projectCueIdPrefix(project);
  let highest = 0;
  for (const line of project.lines) {
    if (!isValidCueId(line.cueId)) continue;
    const number = cueIdNumber(line.cueId, prefix);
    if (number !== null && number > highest) highest = number;
  }
  const stored = Number(project.cueIdNext);
  let next = Math.max(Number.isSafeInteger(stored) && stored > 0 ? stored : 1, highest + 1);
  const seen = new Set<string>();
  let assigned = 0;
  for (const line of project.lines) {
    if (!lineHasCueSlot(line)) continue;
    if (isValidCueId(line.cueId) && !seen.has(cueIdKey(line.cueId))) {
      seen.add(cueIdKey(line.cueId));
      continue;
    }
    let id = formatCueId(next++, prefix);
    while (seen.has(cueIdKey(id))) id = formatCueId(next++, prefix);
    line.cueId = id;
    seen.add(cueIdKey(id));
    assigned += 1;
  }
  project.cueIdNext = next;
  if (!project.cueIdScope && project.lines.length) project.cueIdScope = deriveCueIdScope(project);
  return assigned;
}

/**
 * The scope comes from the project's own first line ids (random when the lines were created), so
 * opening the same project file twice gives the same scope even before it is saved.
 */
function deriveCueIdScope(project: ReplayProject): string {
  let hash = 2166136261;
  for (const char of project.lines.slice(0, 16).map(line => line.id).join('\u0000')) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return `p${(hash >>> 0).toString(36)}`;
}

/** Finds the shown/voiced line with this ID (case-insensitive). */
export function findLineByCueId(project: ReplayProject, id: string): ReplayLine | undefined {
  const key = cueIdKey(id);
  return project.lines.find(line => lineHasCueSlot(line) && typeof line.cueId === 'string' && cueIdKey(line.cueId) === key);
}
