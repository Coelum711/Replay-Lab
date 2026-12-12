import type { ScreenBlocker } from './types.js';

/** Colour and opacity of a held veil at an absolute time. */
export function blockerAt(blocker: ScreenBlocker, time: number): { color: string; alpha: number } {
  const t = blocker.fade > 0 ? Math.max(0, Math.min(1, (time - blocker.at) / blocker.fade)) : 1;
  const eased = t * t * (3 - 2 * t);
  const from = blocker.fromAlpha > 0 ? blocker.fromColor : blocker.color;
  const rgb = (hex: string) => { const n = parseInt(/^#[0-9a-f]{6}$/i.test(hex) ? hex.slice(1) : '000000', 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const a = rgb(from), b = rgb(blocker.color);
  const color = '#' + a.map((v, i) => Math.round(v + (b[i]! - v) * eased).toString(16).padStart(2, '0')).join('');
  return { color, alpha: blocker.fromAlpha + (blocker.alpha - blocker.fromAlpha) * eased };
}
