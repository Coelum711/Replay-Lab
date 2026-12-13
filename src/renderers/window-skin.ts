/**
 * Drawing helpers for textbox skins: nine-slice images, speaker-colour tinting, and
 * RPG Maker MV/MZ `Window.png` (192×192: back 0,0 · pattern 0,96 · frame 96,0 · text colours 96,144).
 */
type Img = CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; width?: number | SVGAnimatedLength; height?: number | SVGAnimatedLength };
const dims = (img: Img) => ({ w: Number(img.naturalWidth ?? img.width ?? 0), h: Number(img.naturalHeight ?? img.height ?? 0) });

/** Draws a source rectangle as a nine-slice: corners keep their size (× scale), edges and centre stretch. */
export function drawNineSlice(ctx: CanvasRenderingContext2D, img: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, slice: number, dx: number, dy: number, dw: number, dh: number, scale = 1, skipCentre = false): void {
  if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) return;
  const s = Math.max(0, Math.min(slice, sw / 2, sh / 2));
  if (!s) { ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh); return; }
  const d = Math.min(s * scale, dw / 2, dh / 2);
  const xs = [sx, sx + s, sx + sw - s, sx + sw], ys = [sy, sy + s, sy + sh - s, sy + sh];
  const xd = [dx, dx + d, dx + dw - d, dx + dw], yd = [dy, dy + d, dy + dh - d, dy + dh];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    if (skipCentre && r === 1 && c === 1) continue;
    const w = xs[c + 1]! - xs[c]!, h = ys[r + 1]! - ys[r]!, W = xd[c + 1]! - xd[c]!, H = yd[r + 1]! - yd[r]!;
    if (w > 0 && h > 0 && W > 0 && H > 0) ctx.drawImage(img, xs[c]!, ys[r]!, w, h, xd[c]!, yd[r]!, W, H);
  }
}

const scratches: Array<HTMLCanvasElement | OffscreenCanvas | null> = [null, null];
function scratchCanvas(w: number, h: number, slot = 0): CanvasRenderingContext2D | null {
  let canvas = scratches[slot] ?? null;
  if (!canvas) canvas = scratches[slot] = typeof document !== 'undefined' ? document.createElement('canvas') : typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : null;
  if (!canvas) return null;
  canvas.width = Math.max(1, Math.ceil(w)); canvas.height = Math.max(1, Math.ceil(h));
  return canvas.getContext('2d', { willReadFrequently: slot === 0 }) as CanvasRenderingContext2D | null;
}

/** Nine-slice image multiplied by `color`, keeping the image's own transparency (white art becomes the colour). */
export function drawTintedNineSlice(ctx: CanvasRenderingContext2D, img: Img, slice: number, dx: number, dy: number, dw: number, dh: number, scale: number, color: string | null): void {
  const { w, h } = dims(img);
  if (!color) { drawNineSlice(ctx, img, 0, 0, w, h, slice, dx, dy, dw, dh, scale); return; }
  // Tint on one scratch canvas, then cut it back to the art's alpha using an untinted copy in one draw
  // (destination-in per slice would erase every slice but the last).
  const off = scratchCanvas(dw, dh, 0), mask = scratchCanvas(dw, dh, 1);
  if (!off || !mask) { drawNineSlice(ctx, img, 0, 0, w, h, slice, dx, dy, dw, dh, scale); return; }
  drawNineSlice(off, img, 0, 0, w, h, slice, 0, 0, dw, dh, scale);
  drawNineSlice(mask, img, 0, 0, w, h, slice, 0, 0, dw, dh, scale);
  off.globalCompositeOperation = 'multiply'; off.fillStyle = color; off.fillRect(0, 0, dw, dh);
  off.globalCompositeOperation = 'destination-in'; off.drawImage(mask.canvas as CanvasImageSource, 0, 0);
  off.globalCompositeOperation = 'source-over';
  ctx.drawImage(off.canvas as CanvasImageSource, 0, 0, Math.ceil(dw), Math.ceil(dh), dx, dy, Math.ceil(dw), Math.ceil(dh));
}

/** Window.png check: RPG Maker skins are square, 192 px at 1× (MV/MZ). */
export function looksLikeRpgWindowSkin(img: Img): boolean {
  const { w, h } = dims(img);
  return w > 0 && w === h && w % 192 === 0;
}

/** What the frame part of a Window.png looks like: its corner size and the area inside its border. */
export interface RpgFrameShape {
  /** Corner size in source pixels: the edges are uniform past it, so the border keeps its drawn thickness at any size. */
  slice: number;
  /** White where the frame encloses (border included), transparent outside; same size as the frame block. */
  mask: HTMLCanvasElement | OffscreenCanvas | null;
}
const frameShapes = new WeakMap<object, RpgFrameShape>();

/**
 * Reads the frame block (96,0 · 96×96 at 1×): everything not reachable from the outside through transparent
 * pixels is "inside" (so rounded or decorated corners keep their shape), and the corner size is the smallest
 * slice after which the edges repeat. Falls back to RPG Maker's 24 px when the image can't be read.
 */
export function rpgFrameShape(img: Img): RpgFrameShape {
  const known = frameShapes.get(img as object);
  if (known) return known;
  const unit = dims(img).w / 192 || 1, q = Math.round(96 * unit);
  const shape: RpgFrameShape = { slice: 24 * unit, mask: null };
  frameShapes.set(img as object, shape);
  const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(q, q) : null;
  if (!canvas) return shape;
  canvas.width = q; canvas.height = q;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | null;
  if (!ctx) return shape;
  let px: Uint8ClampedArray;
  try { ctx.drawImage(img, q, 0, q, q, 0, 0, q, q); px = ctx.getImageData(0, 0, q, q).data; } catch { return shape; }
  const solid = (k: number) => px[k * 4 + 3]! >= 128;
  const outside = new Uint8Array(q * q), stack: number[] = [];
  const seed = (x: number, y: number) => { const k = y * q + x; if (!outside[k] && !solid(k)) { outside[k] = 1; stack.push(k); } };
  for (let i = 0; i < q; i++) { seed(i, 0); seed(i, q - 1); seed(0, i); seed(q - 1, i); }
  while (stack.length) {
    const k = stack.pop()!, x = k % q, y = (k - x) / q;
    if (x > 0) seed(x - 1, y); if (x < q - 1) seed(x + 1, y); if (y > 0) seed(x, y - 1); if (y < q - 1) seed(x, y + 1);
  }
  let inside = 0;
  for (let k = 0; k < q * q; k++) if (!outside[k]) inside++;
  if (inside < q * q * 0.25) return shape;              // no closed border: keep the plain fallback
  const mask = ctx.createImageData(q, q);
  for (let k = 0; k < q * q; k++) if (!outside[k]) { mask.data[k * 4] = mask.data[k * 4 + 1] = mask.data[k * 4 + 2] = 255; mask.data[k * 4 + 3] = 255; }
  ctx.clearRect(0, 0, q, q); ctx.putImageData(mask, 0, 0);
  shape.mask = canvas;
  // Corner size: the smallest s where the four edge bands (s deep) repeat column by column / row by row.
  const same = (a: number, b: number) => { for (let c = 0; c < 4; c++) if (Math.abs(px[a * 4 + c]! - px[b * 4 + c]!) > 24) return false; return true; };
  const insideAt = (x: number, y: number) => !outside[y * q + x];
  const uniform = (s: number) => {
    for (let d = 0; d < s; d++) for (let t = s + 1; t < q - s; t++) {
      if (!same(d * q + t, d * q + s) || insideAt(t, d) !== insideAt(s, d)) return false;                         // top band
      if (!same((q - 1 - d) * q + t, (q - 1 - d) * q + s) || insideAt(t, q - 1 - d) !== insideAt(s, q - 1 - d)) return false; // bottom
      if (!same(t * q + d, s * q + d) || insideAt(d, t) !== insideAt(d, s)) return false;                         // left
      if (!same(t * q + q - 1 - d, s * q + q - 1 - d) || insideAt(q - 1 - d, t) !== insideAt(q - 1 - d, s)) return false; // right
    }
    return true;
  };
  for (let s = Math.max(2, Math.round(2 * unit)); s < q / 2 - 1; s++) if (uniform(s)) { shape.slice = s; break; }
  return shape;
}

/**
 * An RPG Maker window: stretched back + tiled pattern (at the default 192/255 opacity), then the frame.
 * With `fill`, the inside of the frame (its own shape, read from the skin) is that colour instead: a name tag
 * in the speaker's colour that matches the textbox border exactly.
 */
export function drawRpgWindow(ctx: CanvasRenderingContext2D, img: Img, x: number, y: number, w: number, h: number, scale = 1, backOpacity = 192 / 255, fill: string | null = null): void {
  const unit = dims(img).w / 192 || 1, q = 96 * unit, m = 4 * scale;
  const shape = rpgFrameShape(img);
  ctx.save();
  if (fill) {
    const off = shape.mask ? scratchCanvas(w, h, 1) : null;
    if (off && shape.mask) {
      drawNineSlice(off, shape.mask as CanvasImageSource, 0, 0, shape.mask.width, shape.mask.height, shape.slice, 0, 0, w, h, scale / unit);
      off.globalCompositeOperation = 'source-in'; off.fillStyle = fill; off.fillRect(0, 0, w, h); off.globalCompositeOperation = 'source-over';
      ctx.drawImage(off.canvas as CanvasImageSource, 0, 0, Math.ceil(w), Math.ceil(h), x, y, Math.ceil(w), Math.ceil(h));
    } else { ctx.fillStyle = fill; ctx.fillRect(x + m, y + m, w - m * 2, h - m * 2); }
  } else {
    ctx.globalAlpha *= backOpacity;
    ctx.drawImage(img, 0, 0, q, q, x + m, y + m, w - m * 2, h - m * 2);
    const tile = 96 * scale;
    ctx.beginPath(); ctx.rect(x + m, y + m, w - m * 2, h - m * 2); ctx.clip();
    for (let ty = y + m; ty < y + h - m; ty += tile) for (let tx = x + m; tx < x + w - m; tx += tile) ctx.drawImage(img, 0, q, q, q, tx, ty, tile, tile);
  }
  ctx.restore();
  // The frame's middle holds the scroll arrows and pause sign, not fill: RPG Maker draws only corners and edges.
  drawNineSlice(ctx, img, q, 0, q, q, shape.slice, x, y, w, h, scale / unit, true);
}

/** Text colour n (0 = normal text) from the 8×4 swatch grid, like `\C[n]` in RPG Maker. */
export function rpgTextColor(img: Img, n: number): string {
  const unit = dims(img).w / 192 || 1;
  const ctx = scratchCanvas(1, 1);
  if (!ctx) return '#ffffff';
  const i = Math.max(0, Math.min(31, Math.floor(n)));
  const px = (96 + (i % 8) * 12 + 6) * unit, py = (144 + Math.floor(i / 8) * 12 + 6) * unit;
  try {
    ctx.clearRect(0, 0, 1, 1); ctx.drawImage(img, px, py, 1, 1, 0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map(v => (v ?? 255).toString(16).padStart(2, '0')).join('')}`;
  } catch { return '#ffffff'; }
}
