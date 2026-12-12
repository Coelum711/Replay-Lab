import type { MediaAsset, ReplayLine } from '../core/types.js';

/**
 * What a line's current recording says, so its status can tell "the words changed since". A
 * generated take knows the text it was made from (`speechText`); a note on the line covers takes
 * that don't (hand-imported audio whose line was reworded) and takes the author decided to keep
 * after rewording. The note belongs to one take: a new recording or take makes it stale.
 */
export interface RecordingTextNote {
  assetId: string;
  revision: string | null;
  text: string;
}

function revisionOf(asset: MediaAsset): string | null {
  const revision = asset.metadata?.contentRevision;
  return typeof revision === 'string' ? revision : null;
}

/** The words of the bound recording as far as Replay Lab knows; undefined for undescribed hand-imported audio. */
export function recordingText(line: ReplayLine, asset: MediaAsset | undefined): string | undefined {
  if (!asset) return undefined;
  const note = line.metadata?.recordingText as Partial<RecordingTextNote> | undefined;
  if (note && note.assetId === asset.id && (note.revision ?? null) === revisionOf(asset) && typeof note.text === 'string') return note.text;
  const generated = asset.metadata?.speechText;
  return typeof generated === 'string' ? generated : undefined;
}

/** Records what the bound recording says (e.g. "keep this take for the new wording"). */
export function noteRecordingText(line: ReplayLine, asset: MediaAsset, text: string): void {
  const note: RecordingTextNote = { assetId: asset.id, revision: revisionOf(asset), text };
  line.metadata = { ...(line.metadata ?? {}), recordingText: note };
}
