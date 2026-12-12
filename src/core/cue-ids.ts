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
  let highest = 0;
  for (const line of project.lines) {
    if (!isValidCueId(line.cueId)) continue;
    const number = cueIdNumber(line.cueId);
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
    let id = formatCueId(next++);
    while (seen.has(cueIdKey(id))) id = formatCueId(next++);
    line.cueId = id;
    seen.add(cueIdKey(id));
    assigned += 1;
  }
  project.cueIdNext = next;
  return assigned;
}

/** Finds the shown/voiced line with this ID (case-insensitive). */
export function findLineByCueId(project: ReplayProject, id: string): ReplayLine | undefined {
  const key = cueIdKey(id);
  return project.lines.find(line => lineHasCueSlot(line) && typeof line.cueId === 'string' && cueIdKey(line.cueId) === key);
}
