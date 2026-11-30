/**
 * Stage layers: images (later GIFs and video) placed on a timeline that is cut into scenes and lines.
 * Every time is stored as "line + seconds into that line", so re-rolled voice or edited pauses move
 * the layer with its lines instead of leaving it at a stale absolute second.
 */
import { moveCurveValue } from './move-curves.js';

/** A moment on the script: `offset` seconds into line `lineId`; `offset: null` means the end of that line. */
export interface LayerAnchor { lineId: string; offset: number | null }

/** Values a keyframe sets; anything left out keeps the previous value. */
export interface LayerPose {
  /** Centre, as a fraction of the stage width / height. */
  x: number;
  y: number;
  /** Width as a fraction of the stage width (height follows the image's aspect ratio). */
  width: number;
  opacity: number;
  /** Degrees, clockwise. */
  rotation: number;
}

export interface LayerKeyframe extends Partial<LayerPose> {
  id: string;
  at: LayerAnchor;
  /** Speed curve used to arrive at this keyframe from the previous one. */
  curve: string;
}

export interface LayerFrame {
  /** Corner radius in stage pixels (1280-wide stage). */
  radius: number;
  borderWidth: number;
  borderColor: string;
  shadow: boolean;
  /** Crop shape. */
  mask: 'rect' | 'circle';
}

/** `dialogue`: not a picture — a clip on the 对话框 row that moves, scales, fades or hides the textbox. */
export type LayerKind = 'image' | 'dialogue';
/** `characters`: above the characters, under the textbox. `top`: over everything, textbox included. */
export type LayerZ = 'characters' | 'top';

export interface StageLayer {
  id: string;
  name: string;
  kind: LayerKind;
  assetId: string | null;
  /** Timeline row the clip sits on (purely organisational). */
  track: string;
  z: LayerZ;
  start: LayerAnchor;
  end: LayerAnchor;
  base: LayerPose;
  frame: LayerFrame;
  /** Seconds of fade at the start / end. */
  fadeIn: number;
  fadeOut: number;
  keyframes: LayerKeyframe[];
  hidden?: boolean;
  /** Built-in emote mark drawn instead of the image (see LAYER_EMOTES). */
  emote?: string | null;
  /** Character whose head the layer follows; x / y are then offsets from the head, in stage fractions. */
  follow?: string | null;
  /** Animated images (GIF / WebP / APNG): play speed (1 = as authored) and whether to loop or stop on the last frame. */
  speed?: number;
  loop?: boolean;
}

export interface ResolvedLayer extends Omit<StageLayer, 'start' | 'end' | 'keyframes'> {
  /** Drawn after (in front of) the textbox: its track sits above the 对话框 row (or the old `z: 'top'`). */
  front?: boolean;
  start: number;
  end: number;
  keyframes: Array<Partial<LayerPose> & { time: number; curve: string }>;
}

export const DEFAULT_LAYER_POSE: LayerPose = { x: 0.72, y: 0.3, width: 0.34, opacity: 1, rotation: 0 };
export const DEFAULT_LAYER_FRAME: LayerFrame = { radius: 10, borderWidth: 3, borderColor: '#ffffff', shadow: true, mask: 'rect' };
export interface LayerTrack { key: string; label: string }
/** The textbox's own row. It cannot be deleted; rows above it draw in front of the textbox. */
export const DIALOGUE_TRACK: LayerTrack = { key: 'dialogue', label: '对话框' };
/** A dialogue clip's pose: x / y are offsets from where the textbox normally sits, width is its scale. */
export const DIALOGUE_POSE: LayerPose = { x: 0, y: 0, width: 1, opacity: 1, rotation: 0 };
/** Timeline rows, top row first. The top row is drawn in front, like an editor's layer stack. */
export const LAYER_TRACKS: ReadonlyArray<LayerTrack> = [
  { key: 'emote', label: '漫符' }, { key: 'pip', label: '画中画' }, { key: 'image', label: '图片' }, { key: 'extra', label: '更多' }
];
/** Built-in emote marks a layer can show instead of an image. */
export const LAYER_EMOTES: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'anger', label: '怒' }, { key: 'sweat', label: '汗' }, { key: 'surprise', label: '！' }, { key: 'question', label: '？' },
  { key: 'surprise-question', label: '！？' }, { key: 'dots', label: '…' }, { key: 'heart', label: '心' }, { key: 'note', label: '音符' },
  { key: 'sparkle', label: '闪' }, { key: 'gloom', label: '黑线' }, { key: 'steam', label: '冒气' }, { key: 'idea', label: '灵光' }
];

/** The project's track order (top first), plus any track a layer still uses. */
export function layerTracks(project: { layerTracks?: LayerTrack[] | null; layers?: Array<{ track?: string }> | null }): LayerTrack[] {
  const tracks: LayerTrack[] = [];
  for (const track of project.layerTracks?.length ? project.layerTracks : LAYER_TRACKS) {
    const key = String(track?.key ?? '').trim();
    if (key && !tracks.some(t => t.key === key)) tracks.push({ key, label: String(track.label || key) });
  }
  // Older projects have no 对话框 row: put it on top, which is where the textbox always drew.
  if (!tracks.some(t => t.key === DIALOGUE_TRACK.key)) tracks.unshift({ ...DIALOGUE_TRACK });
  for (const layer of project.layers ?? []) {
    const key = String(layer.track || 'pip');
    if (!tracks.some(t => t.key === key)) tracks.push({ key, label: LAYER_TRACKS.find(t => t.key === key)?.label ?? key });
  }
  return tracks;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const finite = (v: unknown, fallback: number) => Number.isFinite(Number(v)) ? Number(v) : fallback;

export function normalizeLayer(raw: Partial<StageLayer> & { id: string }): StageLayer {
  const anchor = (a: Partial<LayerAnchor> | undefined, fallbackEnd: boolean): LayerAnchor => ({
    lineId: String(a?.lineId ?? ''),
    offset: a?.offset === null || (a?.offset === undefined && fallbackEnd) ? null : Math.max(0, finite(a?.offset, 0))
  });
  const dialogue = raw.kind === 'dialogue';
  const base = { ...(dialogue ? DIALOGUE_POSE : DEFAULT_LAYER_POSE), ...(raw.base ?? {}) };
  const track = dialogue ? DIALOGUE_TRACK.key : String(raw.track ?? 'pip') === DIALOGUE_TRACK.key ? 'pip' : String(raw.track ?? 'pip');
  const frame = { ...DEFAULT_LAYER_FRAME, ...(raw.frame ?? {}) };
  return {
    id: raw.id,
    name: String(raw.name ?? '图层'),
    kind: dialogue ? 'dialogue' : 'image',
    assetId: dialogue ? null : raw.assetId ?? null,
    track,
    z: raw.z === 'top' ? 'top' : 'characters',
    start: anchor(raw.start, false),
    end: anchor(raw.end, true),
    base: { x: clamp(finite(base.x, 0.5), -1, 2), y: clamp(finite(base.y, 0.5), -1, 2), width: clamp(finite(base.width, 0.3), 0.01, 3), opacity: clamp(finite(base.opacity, 1), 0, 1), rotation: finite(base.rotation, 0) },
    frame: { radius: clamp(finite(frame.radius, 0), 0, 400), borderWidth: clamp(finite(frame.borderWidth, 0), 0, 60), borderColor: /^#[0-9a-f]{6}$/i.test(String(frame.borderColor)) ? String(frame.borderColor) : '#ffffff', shadow: !!frame.shadow, mask: frame.mask === 'circle' ? 'circle' : 'rect' },
    fadeIn: clamp(finite(raw.fadeIn, 0), 0, 10),
    fadeOut: clamp(finite(raw.fadeOut, 0), 0, 10),
    keyframes: (raw.keyframes ?? []).map(k => ({ ...k, id: String(k.id), at: anchor(k.at, false), curve: typeof k.curve === 'string' ? k.curve : 'easeInOut' })),
    ...(raw.hidden ? { hidden: true } : {}),
    ...(!dialogue && raw.emote && LAYER_EMOTES.some(e => e.key === raw.emote) ? { emote: raw.emote } : {}),
    ...(raw.follow ? { follow: String(raw.follow) } : {}),
    ...(raw.speed !== undefined && Number.isFinite(Number(raw.speed)) && Number(raw.speed) !== 1 ? { speed: clamp(Number(raw.speed), 0.1, 8) } : {}),
    ...(raw.loop === false ? { loop: false } : {})
  };
}

/** Absolute seconds of an anchor, or null when its line no longer exists. */
export function anchorTime(anchor: LayerAnchor, lines: ReadonlyArray<{ lineId: string; start: number; duration: number }>): number | null {
  const line = lines.find(item => item.lineId === anchor.lineId);
  if (!line) return null;
  return line.start + (anchor.offset === null ? line.duration : clamp(anchor.offset, 0, line.duration));
}

/** The anchor for an absolute time: the line that is showing then, and the seconds into it. */
export function anchorAt(time: number, lines: ReadonlyArray<{ lineId: string; start: number; duration: number }>, snapToEnd = false): LayerAnchor | null {
  const shown = lines.filter(line => line.duration > 0);
  if (!shown.length) return null;
  const line = shown.find(item => time >= item.start && time < item.start + item.duration) ?? (time < shown[0]!.start ? shown[0]! : shown[shown.length - 1]!);
  const offset = clamp(time - line.start, 0, line.duration);
  if (snapToEnd && offset >= line.duration - 1e-6) return { lineId: line.lineId, offset: null };
  return { lineId: line.lineId, offset: Math.round(offset * 1000) / 1000 };
}

/** Layers with times resolved; layers whose lines were deleted are dropped (and reported by the editor). */
export function resolveLayers(layers: readonly StageLayer[] | undefined, lines: ReadonlyArray<{ lineId: string; start: number; duration: number }>, tracks: readonly LayerTrack[] = LAYER_TRACKS): ResolvedLayer[] {
  const out: Array<ResolvedLayer & { order: number }> = [];
  for (const [order, raw] of (layers ?? []).entries()) {
    const layer = normalizeLayer(raw);
    if (layer.kind === 'dialogue' || layer.hidden || (!layer.assetId && !layer.emote)) continue;
    const resolved = resolveTimes(layer, lines);
    if (resolved) out.push({ ...resolved, order });
  }
  // Draw order: bottom track first, top track last (in front); inside a track, later layers are in front.
  const rank = (key: string) => { const at = tracks.findIndex(t => t.key === key); return at < 0 ? tracks.length : at; };
  const dialogueRank = rank(DIALOGUE_TRACK.key);
  return out.sort((a, b) => rank(b.track) - rank(a.track) || a.order - b.order)
    .map(({ order: _order, ...layer }) => ({ ...layer, front: rank(layer.track) < dialogueRank || layer.z === 'top' }));
}

function resolveTimes(layer: StageLayer, lines: ReadonlyArray<{ lineId: string; start: number; duration: number }>): ResolvedLayer | null {
  const start = anchorTime(layer.start, lines), end = anchorTime(layer.end, lines);
  if (start === null || end === null || end <= start) return null;
  const keyframes = layer.keyframes
    .map(k => ({ ...pick(k), time: anchorTime(k.at, lines), curve: k.curve }))
    .filter((k): k is Partial<LayerPose> & { time: number; curve: string } => k.time !== null && k.time >= start && k.time <= end)
    .sort((a, b) => a.time - b.time);
  return { ...layer, start, end, keyframes };
}

/** Clips on the 对话框 row with times resolved, in array order (a later clip wins where two overlap). */
export function resolveDialogueClips(layers: readonly StageLayer[] | undefined, lines: ReadonlyArray<{ lineId: string; start: number; duration: number }>): ResolvedLayer[] {
  const out: ResolvedLayer[] = [];
  for (const raw of layers ?? []) {
    if (raw.kind !== 'dialogue') continue;
    const layer = normalizeLayer(raw);
    if (layer.hidden) continue;
    const resolved = resolveTimes(layer, lines);
    if (resolved) out.push(resolved);
  }
  return out;
}

/** The textbox's pose at `time`: offsets / scale / opacity from the clip covering it, or null (untouched). */
export function dialoguePoseAt(clips: readonly ResolvedLayer[] | undefined, time: number): LayerPose | null {
  for (let i = (clips?.length ?? 0) - 1; i >= 0; i--) {
    const pose = layerPoseAt(clips![i]!, time);
    if (pose) return pose;
  }
  return null;
}

function pick(k: Partial<LayerPose>): Partial<LayerPose> {
  const out: Partial<LayerPose> = {};
  for (const key of ['x', 'y', 'width', 'opacity', 'rotation'] as const) if (Number.isFinite(Number(k[key]))) out[key] = Number(k[key]);
  return out;
}

/**
 * Pose of a layer at absolute `time`, or null when it is not on screen. Between keyframes each value
 * eases with the later keyframe's curve (overshoot curves may pass the target); fades scale opacity.
 */
export function layerPoseAt(layer: ResolvedLayer, time: number): LayerPose | null {
  if (time < layer.start || time >= layer.end) return null;
  const pose: LayerPose = { ...layer.base };
  let from: LayerPose = { ...layer.base }, fromTime = layer.start;
  for (const key of layer.keyframes) {
    const target: LayerPose = { ...from, ...pick(key) };
    if (time >= key.time) { from = target; fromTime = key.time; Object.assign(pose, target); continue; }
    const span = key.time - fromTime;
    const p = span > 0 ? moveCurveValue(key.curve, (time - fromTime) / span) : 1;
    for (const field of ['x', 'y', 'width', 'opacity', 'rotation'] as const) pose[field] = from[field] + (target[field] - from[field]) * p;
    break;
  }
  const fadeIn = layer.fadeIn > 0 ? clamp((time - layer.start) / layer.fadeIn, 0, 1) : 1;
  const fadeOut = layer.fadeOut > 0 ? clamp((layer.end - time) / layer.fadeOut, 0, 1) : 1;
  pose.opacity = clamp(pose.opacity, 0, 1) * fadeIn * fadeOut;
  pose.width = Math.max(0.005, pose.width);
  return pose;
}

/**
 * Which frame of an animated image shows `elapsed` seconds after the layer appears. Pure, so scrubbing,
 * preview and export always pick the same frame. `durations` are seconds per frame.
 */
export function animatedFrameAt(durations: readonly number[], elapsed: number, speed = 1, loop = true): number {
  if (durations.length <= 1) return 0;
  const steps = durations.map(d => (Number.isFinite(d) && d > 0.005 ? d : 0.1));
  const total = steps.reduce((sum, d) => sum + d, 0);
  let t = Math.max(0, elapsed) * Math.max(0.01, speed);
  if (t >= total) { if (!loop) return steps.length - 1; t %= total; }
  for (let i = 0; i < steps.length; i++) { if (t < steps[i]!) return i; t -= steps[i]!; }
  return steps.length - 1;
}

/** Image formats that may carry animation, recognised from their first bytes. */
export function animatedImageType(bytes: Uint8Array): 'image/gif' | 'image/webp' | 'image/png' | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 6 && ascii(0, 3) === 'GIF') return 'image/gif';
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(1, 4) === 'PNG') {
    // APNG has an acTL chunk before the first IDAT.
    const head = ascii(8, Math.min(bytes.length, 4096));
    const actl = head.indexOf('acTL'), idat = head.indexOf('IDAT');
    return actl >= 0 && (idat < 0 || actl < idat) ? 'image/png' : null;
  }
  return null;
}
