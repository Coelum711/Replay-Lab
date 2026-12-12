import type { ReplayProject, ReplayLine, ProsodyPoint } from '../core/types.js';
import { resolveSpeechPolicy } from './policy.js';

export const PROSODY_LIMIT = 4;
export const PROSODY_MAX_POINTS = 33;
export function normalizeProsodyCurve(input?: readonly ProsodyPoint[]): ProsodyPoint[] {
  if (!input?.length) return [{position:0,semitones:0},{position:1,semitones:0}];
  if (input.length > PROSODY_MAX_POINTS) throw new Error(`语调曲线最多支持 ${PROSODY_MAX_POINTS} 个控制点。`);
  const points = input.map(p => {
    if (!Number.isFinite(p.position) || !Number.isFinite(p.semitones)) throw new Error('语调曲线包含无效数值。');
    return {position:Math.max(0,Math.min(1,p.position)),semitones:Math.max(-PROSODY_LIMIT,Math.min(PROSODY_LIMIT,p.semitones))};
  }).sort((a,b)=>a.position-b.position);
  const unique = points.filter((p,i)=>i===points.length-1 || p.position!==points[i+1].position);
  if (unique[0].position!==0) unique.unshift({position:0,semitones:unique[0].semitones});
  if (unique.at(-1)!.position!==1) unique.push({position:1,semitones:unique.at(-1)!.semitones});
  return unique;
}
export function prosodyIsFlat(curve?: readonly ProsodyPoint[]): boolean {
  return normalizeProsodyCurve(curve).every(p=>Math.abs(p.semitones)<0.001);
}

/**
 * Slopes (semitones per unit of position) of the monotone cubic through sorted points:
 * Fritsch–Carlson, with the PCHIP choice of tangents (weighted harmonic mean inside, shape-preserving
 * three-point ends). A point that is higher or lower than both neighbours gets a flat tangent, and every
 * piece stays between its two points, so the curve never passes ±4 or grows a bump nobody drew.
 */
export function prosodyTangents(curve: readonly ProsodyPoint[]): number[] {
  const n = curve.length;
  if (n < 2) return new Array(n).fill(0);
  const h: number[] = [], d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(curve[i + 1].position - curve[i].position);
    d.push(h[i] > 0 ? (curve[i + 1].semitones - curve[i].semitones) / h[i] : 0);
  }
  if (n === 2) return [d[0], d[0]];
  const m = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) continue; // turning point or flat neighbour: level tangent
    const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1];
    m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
  }
  m[0] = endTangent(h[0], h[1], d[0], d[1]);
  m[n - 1] = endTangent(h[n - 2], h[n - 3], d[n - 2], d[n - 3]);
  return m;
}
function endTangent(h0: number, h1: number, d0: number, d1: number): number {
  const m = h0 + h1 > 0 ? ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1) : 0;
  if (Math.sign(m) !== Math.sign(d0)) return 0;
  if (Math.sign(d0) !== Math.sign(d1) && Math.abs(m) > Math.abs(3 * d0)) return 3 * d0;
  return m;
}

/** position → semitone offset for one curve, with the tangents worked out once (the audio path samples it per block and per sample). */
export function prosodySampler(curve: readonly ProsodyPoint[]): (position: number) => number {
  const points = curve.map(p => ({ position: p.position, semitones: p.semitones }));
  const m = prosodyTangents(points), last = points.length - 1;
  return position => {
    if (last < 0) return 0;
    if (!(position > points[0].position)) return points[0].semitones;
    if (position >= points[last].position) return points[last].semitones;
    let lo = 0, hi = last;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid].position <= position) lo = mid; else hi = mid; }
    const a = points[lo], b = points[hi], h = b.position - a.position;
    if (!(h > 0)) return b.semitones;
    const t = (position - a.position) / h, t2 = t * t, t3 = t2 * t;
    const value = (2 * t3 - 3 * t2 + 1) * a.semitones + (t3 - 2 * t2 + t) * h * m[lo] + (3 * t2 - 2 * t3) * b.semitones + (t3 - t2) * h * m[hi];
    return Math.min(Math.max(a.semitones, b.semitones), Math.max(Math.min(a.semitones, b.semitones), value));
  };
}
/** Smooth offset envelope in semitones (monotone cubic through the points); zero preserves the existing natural contour. */
export function prosodyOffsetAt(curve: readonly ProsodyPoint[], position: number): number {
  return prosodySampler(curve)(position);
}

/** Most pitch directions sent to the emotion bridge; the old nine-point editor never sent more. */
export const PROSODY_INSTRUCTION_POINTS = 9;
/**
 * The points worth describing in words. Points in the middle of a level stretch add nothing (the curve is
 * flat there anyway); if more than `max` remain, the least telling one (smallest triangle with its
 * neighbours, Visvalingam–Whyatt) goes first. Both ends always stay.
 */
export function prosodyKeyPoints(input: readonly ProsodyPoint[] | undefined, max = PROSODY_INSTRUCTION_POINTS): ProsodyPoint[] {
  const curve = normalizeProsodyCurve(input), same = (a: number, b: number) => Math.abs(a - b) < 0.05;
  const points = curve.filter((p, i) => i === 0 || i === curve.length - 1 || !(same(p.semitones, curve[i - 1].semitones) && same(p.semitones, curve[i + 1].semitones)));
  while (points.length > Math.max(2, max)) {
    let drop = 1, smallest = Infinity;
    for (let i = 1; i < points.length - 1; i++) {
      const a = points[i - 1], b = points[i], c = points[i + 1];
      const area = Math.abs((b.position - a.position) * (c.semitones - a.semitones) - (c.position - a.position) * (b.semitones - a.semitones));
      if (area < smallest) { smallest = area; drop = i; }
    }
    points.splice(drop, 1);
  }
  return points;
}
/** Approximate anchors refer to the actual spoken text, never untranslated subtitles. */
export function prosodyInstruction(input: readonly ProsodyPoint[] | undefined, text: string): string {
  const curve=normalizeProsodyCurve(input);
  if(prosodyIsFlat(curve))return '';
  const units=Array.from(text.trim());
  const directions=prosodyKeyPoints(curve).map(({position,semitones:shift})=>{
    const start=Math.max(0,Math.min(units.length-14,Math.round(position*units.length)-6));
    const anchor=units.slice(start,start+14).join('').replace(/[\r\n]/g,' ');
    return `${Math.round(position*100)}%${anchor?` (approximate text anchor ${JSON.stringify(anchor)})`:''}: ${Math.abs(shift)<0.15?'natural pitch':`${shift>0?'raise':'lower'} ${Math.abs(shift).toFixed(1)} semitones from natural pitch`}`;
  });
  return 'Intonation direction, not spoken dialogue. Preserve the requested emotion and accent. Follow these approximate pitch offsets, gliding smoothly between them and retaining natural within-word inflections: '+directions.join('; ')+'. Keep the dialogue unchanged; do not read these directions aloud. These are delivery targets, not exact timing constraints.';
}
export function assertProsodyReenactment(project:ReplayProject,line:ReplayLine):void {
  const policy=resolveSpeechPolicy(project,line);
  if(policy.ttsProvider!=='voicebox-local'||policy.voice.mode!=='experimental-clone-instruct'||policy.voice.modelSize!=='1.7B'){
    throw new Error('按曲线重录需要角色选择 Voicebox 的「实验：克隆 + 情绪」及 1.7B。普通克隆可以使用本地微调。');
  }
}
