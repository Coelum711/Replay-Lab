import { stripTextTags } from '../core/text-tags.js';

/**
 * Finding a script line again after the author edited it. Re-import tries exact text first and only
 * then "similar" text, with rules chosen so that short or ambiguous lines are never paired by guess:
 * a line may differ from its old self by at most a quarter of its characters (so lines of three
 * characters or fewer must match exactly), and a pair only counts when each side is the other's
 * single best match.
 */

/** The words of a line for comparing: text tags, punctuation, symbols and spaces removed, case folded. */
export function matchText(text: string | null | undefined): string {
  return stripTextTags(String(text ?? '')).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

/** How many single-character edits two lines may differ by and still be the same line. */
export function allowedEdits(a: string, b: string): number {
  return Math.floor(Math.max(Array.from(a).length, Array.from(b).length) / 4);
}

/** Edit distance by character, or Infinity as soon as it must exceed `limit`. */
export function editDistanceWithin(a: string, b: string, limit: number): number {
  const x = Array.from(a), y = Array.from(b);
  if (Math.abs(x.length - y.length) > limit) return Infinity;
  if (!x.length || !y.length) { const distance = Math.max(x.length, y.length); return distance <= limit ? distance : Infinity; }
  let previous = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const current = [i];
    let rowBest = i;
    for (let j = 1; j <= y.length; j++) {
      const value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
      current.push(value);
      if (value < rowBest) rowBest = value;
    }
    if (rowBest > limit) return Infinity;
    previous = current;
  }
  const distance = previous[y.length]!;
  return distance <= limit ? distance : Infinity;
}

/**
 * 0 when two match texts are too different to be the same line (or identical: that is the exact
 * passes' business), otherwise how alike they are, below 1.
 */
export function lineLikeness(a: string, b: string): number {
  if (!a || !b || a === b) return 0;
  const distance = editDistanceWithin(a, b, allowedEdits(a, b));
  return Number.isFinite(distance) ? 1 - distance / Math.max(Array.from(a).length, Array.from(b).length) : 0;
}

export interface LikenessCandidate {
  /** Index on the incoming side (the re-imported script). */
  incoming: number;
  /** Index on the existing side (the project's lines). */
  existing: number;
  score: number;
}

/** The longest run of pairs that keeps both sides in order; pairs must be sorted by `incoming`. */
export function longestOrderedRun<T extends { incoming: number; existing: number }>(pairs: readonly T[]): T[] {
  if (!pairs.length) return [];
  const tails: number[] = [], before: number[] = new Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    let low = 0, high = tails.length;
    while (low < high) { const mid = (low + high) >> 1; if (pairs[tails[mid]!]!.existing < pairs[i]!.existing) low = mid + 1; else high = mid; }
    if (low > 0) before[i] = tails[low - 1]!;
    tails[low] = i;
  }
  const run: T[] = [];
  for (let at = tails[tails.length - 1]!; at >= 0; at = before[at]!) run.unshift(pairs[at]!);
  return run;
}

/**
 * Pairs incoming and existing lines when each is the other's one best candidate; a tie means "not
 * sure" and leaves both unpaired. The result keeps both sides in order.
 */
export function pairMutualBest(candidates: readonly LikenessCandidate[]): Array<{ incoming: number; existing: number; score: number }> {
  const byIncoming = new Map<number, { score: number; existing: number[] }>();
  const byExisting = new Map<number, { score: number; incoming: number[] }>();
  for (const candidate of candidates) {
    if (!(candidate.score > 0)) continue;
    const a = byIncoming.get(candidate.incoming);
    if (!a || candidate.score > a.score) byIncoming.set(candidate.incoming, { score: candidate.score, existing: [candidate.existing] });
    else if (candidate.score === a.score) a.existing.push(candidate.existing);
    const b = byExisting.get(candidate.existing);
    if (!b || candidate.score > b.score) byExisting.set(candidate.existing, { score: candidate.score, incoming: [candidate.incoming] });
    else if (candidate.score === b.score) b.incoming.push(candidate.incoming);
  }
  const pairs: Array<{ incoming: number; existing: number; score: number }> = [];
  for (const [incoming, best] of byIncoming) {
    if (best.existing.length !== 1) continue;
    const existing = best.existing[0]!, back = byExisting.get(existing);
    if (back?.incoming.length === 1 && back.incoming[0] === incoming) pairs.push({ incoming, existing, score: best.score });
  }
  pairs.sort((a, b) => a.incoming - b.incoming);
  return longestOrderedRun(pairs);
}
