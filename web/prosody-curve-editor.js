/**
 * Intonation curve editor shared by the Studio 朗读 panel and the 声音 page.
 *
 * Works like a curves adjustment: click empty space to add a point, drag points anywhere, double-click a point
 * or drag it out of the box to delete it; the two end points stay at 0 % and 100 % and only move up and down.
 * Unlike a colour curve the neutral line is the horizontal middle, not a diagonal: 0 keeps the take's own
 * intonation, up raises the pitch and down lowers it, by at most ±4 semitones. The line drawn through the
 * points is the very curve the audio follows (the monotone cubic of `prosodyTangents`), the spoken text runs
 * along the top one character per slot, and the current take's waveform sits faintly behind the grid.
 */
import { normalizeProsodyCurve, prosodyTangents, PROSODY_LIMIT, PROSODY_MAX_POINTS } from '../dist/speech/prosody.js';

export const CURVE_SNAP = 0.5;
export const CURVE_MAX_POINTS = PROSODY_MAX_POINTS;
/** Neighbouring points stay at least this far apart (share of the line). */
export const CURVE_MIN_GAP = 0.01;

const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
const tidy = value => Math.round(value * 1000) / 1000 || 0;
const px = value => Math.round(value * 100) / 100;

/* ───────── editing logic (no DOM; unit tested) ───────── */

/** Editable copy of a stored curve: sorted, ends at 0 % and 100 %. Old nine-point curves open exactly as saved. */
export function curvePoints(stored) {
  let curve;
  try { curve = normalizeProsodyCurve(stored); } catch { curve = normalizeProsodyCurve(); }
  return curve.map(({ position, semitones }) => ({ position, semitones }));
}
/** Vertical value in 0.5-semitone steps, or free (to the hundredth) while Alt is held. */
export function snapSemitones(value, free = false) {
  const v = clamp(Number(value) || 0, -PROSODY_LIMIT, PROSODY_LIMIT);
  return tidy(free ? Math.round(v * 100) / 100 : Math.round(v / CURVE_SNAP) * CURVE_SNAP);
}
/** One keyboard step to the next 0.5-semitone line above or below (an off-grid 1.3 goes to 1.5 or 1.0). */
export function stepSemitones(value, direction) {
  const v = Number(value) || 0, steps = v / CURVE_SNAP;
  const next = direction > 0 ? Math.floor(steps + 1e-9) + 1 : Math.ceil(steps - 1e-9) - 1;
  return snapSemitones(next * CURVE_SNAP);
}
/** Adds a point between the ends. Returns { points, index }, or null when the curve is full or the spot is too close to a point. */
export function insertCurvePoint(points, position, semitones) {
  if (points.length >= CURVE_MAX_POINTS) return null;
  const at = clamp(Number(position) || 0, 0, 1), index = points.findIndex(point => point.position > at);
  if (index <= 0) return null;
  if (at - points[index - 1].position < CURVE_MIN_GAP || points[index].position - at < CURVE_MIN_GAP) return null;
  const next = points.map(point => ({ ...point }));
  next.splice(index, 0, { position: tidy(at), semitones: clamp(Number(semitones) || 0, -PROSODY_LIMIT, PROSODY_LIMIT) });
  return { points: next, index };
}
/** Moves a point. The ends keep their place and only change height; the others never pass a neighbour. */
export function moveCurvePoint(points, index, position, semitones) {
  const next = points.map(point => ({ ...point })), point = next[index];
  if (!point) return next;
  point.semitones = clamp(Number(semitones) || 0, -PROSODY_LIMIT, PROSODY_LIMIT);
  if (index > 0 && index < next.length - 1) {
    const lo = next[index - 1].position + CURVE_MIN_GAP, hi = next[index + 1].position - CURVE_MIN_GAP;
    if (lo <= hi) point.position = tidy(clamp(Number(position), lo, hi));
  }
  return next;
}
/** Removes a point; the two ends cannot be removed. */
export function removeCurvePoint(points, index) {
  if (index <= 0 || index >= points.length - 1) return points.map(point => ({ ...point }));
  return points.filter((_, i) => i !== index).map(point => ({ ...point }));
}
/** SVG path of the curve: every piece of the monotone cubic is drawn as the identical cubic Bézier, so what you see is what you hear. */
export function curvePath(points, x, y) {
  if (!points.length) return '';
  const m = prosodyTangents(points);
  let d = `M${px(x(points[0].position))} ${px(y(points[0].semitones))}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i], b = points[i + 1], third = (b.position - a.position) / 3;
    d += ` C${px(x(a.position + third))} ${px(y(a.semitones + m[i] * third))} ${px(x(b.position - third))} ${px(y(b.semitones - m[i + 1] * third))} ${px(x(b.position))} ${px(y(b.semitones))}`;
  }
  return d;
}
/** Loudest sample per column, scaled so the loudest column is 1 (the waveform is only a faint guide). */
export function waveformPeaks(samples, columns) {
  const out = new Float32Array(Math.max(0, Math.floor(columns) || 0));
  if (!samples?.length || !out.length) return out;
  const per = samples.length / out.length;
  let top = 0;
  for (let c = 0; c < out.length; c += 1) {
    const from = Math.floor(c * per), to = Math.max(from + 1, Math.min(samples.length, Math.floor((c + 1) * per)));
    const step = Math.max(1, Math.floor((to - from) / 256));
    let peak = 0;
    for (let i = from; i < to; i += step) { const v = Math.abs(samples[i]) || 0; if (v > peak) peak = v; }
    out[c] = peak; if (peak > top) top = peak;
  }
  if (top > 1e-4) for (let c = 0; c < out.length; c += 1) out[c] = Math.min(1, out[c] / top);
  return out;
}
/** Characters laid along the top; the same units the emotion bridge's text anchors count. */
export const curveTextUnits = text => Array.from(String(text ?? '').trim());
const MIN_GLYPH = 10; // px per character below which a line is shown in stretches
const CUT_AFTER = /[\s，。！？、；：…—～,.!?;:~]/;
/**
 * Where the spoken text goes above the grid. It is only a rough guide to where you are in the sentence, not an
 * exact per-character alignment: while every character has room (10 px or more) the line is spread across the
 * width; a long line in a narrow box shows the start of each stretch at its place instead of scrolling.
 * Returns pieces { text, from, to, at, anchor, size } with `at` as a share of the width.
 */
export function curveTextLayout(units, span) {
  const n = units.length;
  if (!n || !(span > 0)) return [];
  if (span / n >= MIN_GLYPH) {
    const size = clamp(span / n * 0.9, MIN_GLYPH - 0.5, 16);
    return units.map((unit, i) => ({ text: /\s/.test(unit) ? '\u00a0' : unit, from: i, to: i + 1, at: (i + 0.5) / n, anchor: 'middle', size }));
  }
  // Cut the line into a few stretches, moving each cut to a nearby punctuation mark or space so no stretch starts mid-word.
  const stretches = Math.max(2, Math.floor(span / (MIN_GLYPH * 5.5))), reach = Math.max(2, Math.round(n / stretches / 3)), cuts = [0];
  for (let r = 1; r < stretches; r += 1) {
    const even = Math.round(r * n / stretches);
    let cut = even, best = Infinity;
    for (let k = Math.max(1, even - reach); k <= Math.min(n - 1, even + reach); k += 1) if (CUT_AFTER.test(units[k - 1]) && Math.abs(k - even) < best) { best = Math.abs(k - even); cut = k; }
    if (cut > cuts.at(-1) && cut < n) cuts.push(cut);
  }
  cuts.push(n);
  const pieces = [];
  for (let r = 0; r < cuts.length - 1; r += 1) {
    const from = cuts[r], to = cuts[r + 1];
    const room = Math.max(1, Math.floor((to - from) / n * span / MIN_GLYPH) - 1), chars = Array.from(units.slice(from, to).join('').trim());
    pieces.push({ text: chars.length > room ? `${chars.slice(0, room).join('')}…` : chars.join(''), from, to, at: from / n, anchor: 'start', size: MIN_GLYPH });
  }
  return pieces;
}
/** The few characters around a spot on the line (a rough range, about a tenth of the line, at least three characters). */
export function curveTextNear(units, position) {
  if (!units.length) return { from: 0, to: 0 };
  const at = clamp(Math.floor(position * units.length), 0, units.length - 1), reach = Math.max(1, Math.round(units.length * 0.05));
  return { from: Math.max(0, at - reach), to: Math.min(units.length, at + reach + 1) };
}
const signed = value => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)}`;
const describe = value => Math.abs(value) < 0.05 ? '保持原本的语调' : value > 0 ? '升调' : '降调';

/* ───────── component ───────── */

const NS = 'http://www.w3.org/2000/svg';
const OUT_OF_BOX = 28; // dragging a point this far past the grid deletes it
const DRAG_START = 3; // a click that wobbles less than this does not move (or re-snap) a point
let instances = 0, nextPointId = 0;

/**
 * @param {object} options
 * @param {Document} [options.document]
 * @param {Array<{position:number,semitones:number}>} [options.curve] stored curve (undefined = flat)
 * @param {string} [options.text] spoken text shown along the top
 * @param {Float32Array|null} [options.waveform] mono samples of the current take
 * @param {boolean} [options.disabled]
 * @param {string} [options.svgId]
 * @param {(curve:Array) => void} [options.onInput] while dragging
 * @param {(curve:Array, label:string) => void} [options.onCommit] once per finished edit
 */
export function createProsodyCurveEditor({ document: doc = globalThis.document, curve, text = '', waveform = null, disabled = false, svgId, onInput, onCommit } = {}) {
  const uid = `prosody-curve-${++instances}`;
  const svgNode = (name, attrs = {}, parent) => { const el = doc.createElementNS(NS, name); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v)); parent?.append(el); return el; };
  const html = (tag, props = {}) => Object.assign(doc.createElement(tag), props);
  const withIds = list => list.map(point => ({ ...point, id: ++nextPointId }));
  const plain = () => points.map(({ position, semitones }) => ({ position, semitones }));

  let points = withIds(curvePoints(curve));
  let units = curveTextUnits(text), samples = waveform || null, playhead = null, locked = !!disabled;
  let selected = null, drag = null, notice = '', width = 0, height = 0, laidOut = '', viaKeys = false;

  const root = html('div', { className: 'prosody-curve-editor' });
  const frame = html('div', { className: 'prosody-curve-frame' });
  const svg = svgNode('svg', { class: 'prosody-curve', role: 'group', 'aria-roledescription': '语调曲线', 'aria-describedby': `${uid}-help` });
  if (svgId) svg.id = svgId;
  svg.setAttribute('aria-label', '语调曲线：中间横线是保持原本的语调，往上升调、往下降调，最多 4 个半音。Tab 切换控制点，上下方向键调音高，左右方向键挪位置，Delete 删除，Insert 加点。');
  const backdrop = svgNode('g', { class: 'prosody-backdrop', 'aria-hidden': 'true' }, svg);
  const wave = svgNode('path', { class: 'prosody-wave', 'aria-hidden': 'true' }, svg);
  const guide = svgNode('line', { class: 'prosody-guide', 'aria-hidden': 'true' }, svg);
  const line = svgNode('path', { class: 'prosody-line', 'aria-hidden': 'true' }, svg);
  const head = svgNode('line', { class: 'prosody-playhead', 'aria-hidden': 'true' }, svg);
  const handleLayer = svgNode('g', { class: 'prosody-handles' }, svg);
  const tip = svgNode('g', { class: 'prosody-tip', 'aria-hidden': 'true' }, svg);
  const tipBox = svgNode('rect', { rx: 4, height: 18 }, tip), tipText = svgNode('text', {}, tip);
  const readout = html('div', { className: 'prosody-curve-readout' });
  const help = html('div', { className: 'prosody-curve-help', id: `${uid}-help` });
  help.append(
    html('div', { className: 'prosody-curve-meaning', textContent: '中间横线 = 保持原本的语调（不是 Procreate 那种对角线）：往上升调，往下降调，最多 ±4 半音。' }),
    html('small', { className: 'muted', textContent: '点空白处加点 · 拖点上下左右移 · 双击或拖出框外删除 · 首尾两点只能上下拖 · 吸附 0.5 半音（按住 ⌥/Alt 不吸附）· 选中后方向键微调' }));
  frame.append(svg);
  root.append(frame, readout, help);
  let chars = [], handles = new Map();

  const geometry = () => {
    const left = 34, right = width - 14, top = 38, bottom = height - 14;
    return { left, right, top, bottom, mid: (top + bottom) / 2, span: right - left, scale: (bottom - top) / (2 * PROSODY_LIMIT) };
  };
  let g = null;
  const xOf = position => g.left + position * g.span, yOf = semitones => g.mid - semitones * g.scale;
  const indexOf = id => points.findIndex(point => point.id === id);
  const near = position => { const { from, to } = curveTextNear(units, position), text = units.slice(from, to).join('').trim(); return text ? `「${text}」附近` : ''; };

  function measure() {
    const rect = svg.getBoundingClientRect();
    width = Math.max(260, Math.round(rect.width) || Math.round(frame.clientWidth || 0) || width || 640);
    height = Math.max(160, Math.round(rect.height) || height || 232);
    g = geometry();
  }
  function layout() {
    const key = `${width}x${height}|${units.join('')}|${samples ? samples.length : 0}`;
    if (key === laidOut) return;
    laidOut = key;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    backdrop.replaceChildren();
    svgNode('rect', { class: 'prosody-plot', x: g.left, y: g.top, width: g.span, height: g.bottom - g.top, rx: 3 }, backdrop);
    for (let s = -PROSODY_LIMIT + 1; s < PROSODY_LIMIT; s += 1) if (s) svgNode('line', { class: s % 2 ? 'prosody-grid minor' : 'prosody-grid', x1: g.left, x2: g.right, y1: px(yOf(s)), y2: px(yOf(s)) }, backdrop);
    for (const q of [0.25, 0.5, 0.75]) svgNode('line', { class: 'prosody-grid', x1: px(xOf(q)), x2: px(xOf(q)), y1: g.top, y2: g.bottom }, backdrop);
    svgNode('line', { class: 'prosody-zero', x1: g.left, x2: g.right, y1: px(g.mid), y2: px(g.mid) }, backdrop);
    const label = (content, x, y, anchor, className = 'prosody-label') => { const t = svgNode('text', { class: className, x: px(x), y: px(y), 'text-anchor': anchor }, backdrop); t.textContent = content; return t; };
    for (const s of [4, 2, 0, -2, -4]) label(s ? signed(s).replace('.0', '') : '0', g.left - 6, yOf(s) + 3.5, 'end', 'prosody-label prosody-tick');
    label('↑ 升调', g.left + 6, g.top + 13, 'start');
    label('↓ 降调', g.left + 6, g.bottom - 6, 'start');
    label('保持原本的语调', g.right - 16, g.mid - 6, 'end', 'prosody-label prosody-zero-label');
    chars = [];
    const pieces = curveTextLayout(units, g.span);
    if (pieces.length) {
      const row = svgNode('g', { class: 'prosody-text' }, backdrop);
      for (const piece of pieces) {
        const t = svgNode('text', { class: 'prosody-char', x: px(xOf(piece.at) + (piece.anchor === 'start' ? 1 : 0)), y: g.top - 12, 'text-anchor': piece.anchor }, row);
        t.style.fontSize = `${px(piece.size)}px`;
        t.textContent = piece.text;
        chars.push({ el: t, from: piece.from, to: piece.to });
      }
    } else label('（这句没有可朗读的文字）', g.left, g.top - 12, 'start');
    if (samples?.length) {
      const columns = Math.max(1, Math.floor(g.span / 2)), peaks = waveformPeaks(samples, columns), half = (g.bottom - g.top) * 0.42;
      let d = '';
      for (let c = 0; c < columns; c += 1) if (peaks[c] > 0.01) d += `M${px(g.left + (c + 0.5) * 2)} ${px(g.mid - peaks[c] * half)}v${px(peaks[c] * half * 2)}`;
      wave.setAttribute('d', d);
    } else wave.removeAttribute('d');
  }

  function handleFor(point) {
    let handle = handles.get(point.id);
    if (!handle) {
      handle = svgNode('g', { class: 'prosody-handle', role: 'slider', tabindex: 0, 'aria-orientation': 'vertical', 'aria-valuemin': -PROSODY_LIMIT, 'aria-valuemax': PROSODY_LIMIT });
      handle.dataset.pointId = String(point.id);
      svgNode('circle', { class: 'prosody-hit', r: 13 }, handle);
      svgNode('circle', { class: 'prosody-point', r: 6 }, handle);
      handles.set(point.id, handle);
    }
    return handle;
  }
  function update() {
    if (!g) measure();
    layout();
    const removing = drag?.removing ? drag.id : null;
    const shown = points.filter(point => point.id !== removing);
    line.setAttribute('d', curvePath(shown, xOf, yOf));
    // Handles: keep elements (and keyboard focus) across redraws; DOM order follows the points.
    const alive = new Set(points.map(point => point.id));
    for (const [id, handle] of handles) if (!alive.has(id)) { handle.remove(); handles.delete(id); }
    let before = null;
    for (let i = points.length - 1; i >= 0; i -= 1) {
      const point = points[i], handle = handleFor(point), end = i === 0 || i === points.length - 1;
      if (handle.parentNode !== handleLayer || handle.nextSibling !== before) handleLayer.insertBefore(handle, before);
      before = handle;
      const x = drag?.removing && point.id === removing ? drag.x : xOf(point.position), y = drag?.removing && point.id === removing ? drag.y : yOf(point.semitones);
      handle.setAttribute('transform', `translate(${px(x)} ${px(y)})`);
      handle.dataset.point = String(i);
      handle.setAttribute('class', `prosody-handle${end ? ' end' : ''}${point.id === selected ? ' selected' : ''}${point.id === removing ? ' removing' : ''}`);
      handle.setAttribute('tabindex', locked ? '-1' : '0');
      const where = i === 0 ? '句首' : i === points.length - 1 ? '句尾' : `句子 ${Math.round(point.position * 100)}% 处`, around = near(point.position);
      handle.setAttribute('aria-label', `语调控制点 ${i + 1}/${points.length}，${where}${around ? `（${around}）` : ''}`);
      handle.setAttribute('aria-valuenow', String(point.semitones));
      handle.setAttribute('aria-valuetext', `${signed(point.semitones)} 半音，${describe(point.semitones)}`);
      handle.setAttribute('aria-disabled', String(locked));
    }
    const current = points.find(point => point.id === selected) || null;
    const range = current ? curveTextNear(units, current.position) : null;
    for (const { el, from, to } of chars) el.setAttribute('class', range && from < range.to && to > range.from ? 'prosody-char active' : 'prosody-char');
    if (current && current.id !== removing) {
      const x = px(xOf(current.position));
      for (const [k, v] of Object.entries({ x1: x, x2: x, y1: g.top - 8, y2: px(yOf(current.semitones)) })) guide.setAttribute(k, v);
      guide.style.display = '';
    } else guide.style.display = 'none';
    const showTip = current && (drag || (viaKeys && svg.contains(doc.activeElement)));
    if (showTip) {
      const label = drag?.removing ? '松手删除' : `${signed(current.semitones)} 半音`, x = drag?.removing ? drag.x : xOf(current.position), y = drag?.removing ? drag.y : yOf(current.semitones);
      const w = label.length * 7 + 12, tx = clamp(x - w / 2, 2, width - w - 2), ty = y - 30 < g.top - 4 ? y + 14 : y - 30;
      tipText.textContent = label;
      tipBox.setAttribute('x', px(tx)); tipBox.setAttribute('y', px(ty)); tipBox.setAttribute('width', w);
      tipText.setAttribute('x', px(tx + w / 2)); tipText.setAttribute('y', px(ty + 13)); tipText.setAttribute('text-anchor', 'middle');
      tip.style.display = '';
    } else tip.style.display = 'none';
    if (playhead === null) head.style.display = 'none';
    else {
      const x = px(xOf(clamp(playhead, 0, 1)));
      for (const [k, v] of Object.entries({ x1: x, x2: x, y1: g.top - 2, y2: g.bottom + 2 })) head.setAttribute(k, v);
      head.style.display = '';
    }
    const around = current ? near(current.position) : '';
    readout.textContent = notice || (current
      ? `${points.indexOf(current) === 0 ? '句首' : points.indexOf(current) === points.length - 1 ? '句尾' : `第 ${points.indexOf(current) + 1} 个点 · ${Math.round(current.position * 100)}%`}${around ? `（${around}）` : ''} · ${signed(current.semitones)} 半音（${describe(current.semitones)}）${drag?.removing ? ' · 松手删除' : ''}`
      : `${points.length} 个点 · 点空白处加点（最多 ${CURVE_MAX_POINTS} 个）`);
    svg.classList.toggle('disabled', locked);
  }

  const emit = () => normalizeProsodyCurve(plain());
  const commit = label => { notice = ''; update(); onCommit?.(emit(), label); };
  const local = event => {
    const rect = svg.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * (rect.width ? width / rect.width : 1), y: (event.clientY - rect.top) * (rect.height ? height / rect.height : 1) };
  };
  const outside = ({ x, y }) => x < g.left - OUT_OF_BOX || x > g.right + OUT_OF_BOX || y < g.top - OUT_OF_BOX || y > g.bottom + OUT_OF_BOX;

  function pointerDown(event) {
    if (locked || drag || (event.button ?? 0) !== 0) return;
    if (!g) measure();
    viaKeys = false;
    const at = local(event), handle = event.target?.closest?.('.prosody-handle');
    let id = handle ? Number(handle.dataset.pointId) : null, added = false;
    if (id === null || indexOf(id) < 0) {
      if (at.x < g.left - 8 || at.x > g.right + 8 || at.y < g.top - 8 || at.y > g.bottom + 8) return;
      const result = insertCurvePoint(points, (at.x - g.left) / g.span, snapSemitones((g.mid - at.y) / g.scale, event.altKey));
      if (!result) {
        notice = points.length >= CURVE_MAX_POINTS ? `已经 ${CURVE_MAX_POINTS} 个点了，先删掉几个再加` : '离旁边的点太近了，直接拖那个点吧';
        update(); notice = '';
        return;
      }
      const fresh = result.points[result.index];
      points = result.points.map((point, i) => i === result.index ? { ...fresh, id: ++nextPointId } : point);
      id = points[result.index].id; added = true;
    }
    event.preventDefault();
    selected = id;
    const point = points[indexOf(id)];
    drag = { id, pointerId: event.pointerId, before: points.map(p => ({ ...p })), added, moved: added, removing: false, x: at.x, y: at.y, startX: at.x, startY: at.y, grabX: at.x - xOf(point.position), grabY: added ? 0 : at.y - yOf(point.semitones) };
    try { svg.setPointerCapture?.(event.pointerId); } catch { /* synthetic pointers */ }
    handles.get(id)?.focus?.({ preventScroll: true });
    update();
    if (added) onInput?.(emit());
  }
  function pointerMove(event) {
    if (!drag || (drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
    const at = local(event), index = indexOf(drag.id), end = index === 0 || index === points.length - 1;
    if (!drag.moved && !drag.removing && Math.hypot(at.x - drag.startX, at.y - drag.startY) < DRAG_START) return;
    drag.x = at.x; drag.y = at.y;
    drag.removing = !end && outside(at);
    if (!drag.removing) {
      const position = (at.x - drag.grabX - g.left) / g.span, semitones = snapSemitones((g.mid - (at.y - drag.grabY)) / g.scale, event.altKey);
      const next = moveCurvePoint(points, index, position, semitones);
      if (next[index].position !== points[index].position || next[index].semitones !== points[index].semitones) {
        points = next.map((point, i) => ({ ...point, id: points[i].id }));
        drag.moved = true;
      }
    }
    update();
    onInput?.(drag.removing ? normalizeProsodyCurve(plain().filter((_, i) => i !== index)) : emit());
  }
  function pointerUp(event) {
    if (!drag || (drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
    const finished = drag;
    drag = null;
    try { svg.releasePointerCapture?.(finished.pointerId); } catch { /* already released */ }
    if (finished.removing) {
      points = points.filter(point => point.id !== finished.id);
      selected = null;
      commit('删除语调控制点');
    } else if (finished.moved) commit(finished.added ? '添加语调控制点' : '修改语调曲线');
    else update();
  }
  function cancelDrag() {
    if (!drag) return;
    points = drag.before; selected = indexOf(drag.id) >= 0 ? drag.id : null;
    try { svg.releasePointerCapture?.(drag.pointerId); } catch { /* already released */ }
    drag = null;
    update();
    onInput?.(emit());
  }
  function remove(id) {
    const index = indexOf(id);
    if (locked || index <= 0 || index >= points.length - 1) return false;
    points = points.filter(point => point.id !== id);
    selected = points[index - 1]?.id ?? null;
    commit('删除语调控制点');
    handles.get(selected)?.focus?.({ preventScroll: true });
    return true;
  }
  function keyDown(event) {
    const handle = event.target?.closest?.('.prosody-handle');
    if (event.key === 'Escape' && drag) { event.preventDefault(); event.stopPropagation(); cancelDrag(); return; }
    if (!handle || locked) return;
    viaKeys = true;
    const id = Number(handle.dataset.pointId), index = indexOf(id);
    if (index < 0) return;
    const point = points[index], end = index === 0 || index === points.length - 1;
    const fine = event.altKey, big = event.shiftKey;
    let next = null, label = '微调语调曲线';
    switch (event.key) {
      case 'ArrowUp': case 'ArrowDown': case 'PageUp': case 'PageDown': {
        const direction = event.key === 'ArrowUp' || event.key === 'PageUp' ? 1 : -1, twice = big || event.key.startsWith('Page');
        const value = fine && !event.key.startsWith('Page') ? snapSemitones(point.semitones + 0.1 * direction, true)
          : twice ? stepSemitones(stepSemitones(point.semitones, direction), direction) : stepSemitones(point.semitones, direction);
        next = moveCurvePoint(points, index, point.position, value);
        break;
      }
      case 'ArrowLeft': case 'ArrowRight':
        if (end) break;
        next = moveCurvePoint(points, index, point.position + (fine ? 0.002 : big ? 0.05 : 0.01) * (event.key === 'ArrowRight' ? 1 : -1), point.semitones);
        break;
      case 'Home':
        next = moveCurvePoint(points, index, point.position, 0); label = '语调控制点归零';
        break;
      case 'Delete': case 'Backspace':
        event.preventDefault(); event.stopPropagation();
        if (!remove(id)) { notice = '首尾两点不能删，可以拖回中间横线'; update(); notice = ''; }
        return;
      case 'Insert': case '+': case '=': {
        const from = index === points.length - 1 ? index - 1 : index, a = points[from], b = points[from + 1];
        const result = insertCurvePoint(points, (a.position + b.position) / 2, (a.semitones + b.semitones) / 2);
        event.preventDefault(); event.stopPropagation();
        if (!result) { notice = points.length >= CURVE_MAX_POINTS ? `已经 ${CURVE_MAX_POINTS} 个点了` : '这里放不下新点了'; update(); notice = ''; return; }
        points = result.points.map((p, i) => i === result.index ? { ...p, id: ++nextPointId } : p);
        selected = points[result.index].id;
        commit('添加语调控制点');
        handles.get(selected)?.focus?.({ preventScroll: true });
        return;
      }
      default: return;
    }
    event.preventDefault(); event.stopPropagation();
    if (!next) return;
    selected = id;
    if (next[index].position === point.position && next[index].semitones === point.semitones) { update(); return; }
    points = next.map((p, i) => ({ ...p, id: points[i].id }));
    commit(label);
  }

  svg.addEventListener('pointerdown', pointerDown);
  svg.addEventListener('pointermove', pointerMove);
  svg.addEventListener('pointerup', pointerUp);
  svg.addEventListener('pointercancel', cancelDrag);
  svg.addEventListener('lostpointercapture', event => { if (drag && event.pointerId === drag.pointerId) pointerUp(event); });
  // The first click captured the pointer on <svg>, so the browser aims dblclick at the svg: find the point by position.
  svg.addEventListener('dblclick', event => {
    const handle = event.target?.closest?.('.prosody-handle');
    let id = handle ? Number(handle.dataset.pointId) : null;
    if (id === null) {
      if (!g) measure();
      const at = local(event);
      let best = 14 * 14;
      for (const point of points) { const d = (xOf(point.position) - at.x) ** 2 + (yOf(point.semitones) - at.y) ** 2; if (d <= best) { best = d; id = point.id; } }
    }
    if (id === null) return;
    event.preventDefault();
    remove(id);
  });
  svg.addEventListener('keydown', keyDown);
  svg.addEventListener('focusin', event => { const handle = event.target?.closest?.('.prosody-handle'); if (handle && !drag) { selected = Number(handle.dataset.pointId); update(); } });
  svg.addEventListener('focusout', () => { if (!drag) setTimeout(() => { if (!svg.contains(doc.activeElement)) update(); }, 0); });

  const Observer = doc.defaultView?.ResizeObserver;
  const observer = Observer ? new Observer(() => {
    if (!root.isConnected) { observer.disconnect(); return; }
    if (!frame.clientWidth) return; // closed <details>: keep the last layout
    measure(); update();
  }) : null;
  observer?.observe(frame);

  measure(); update();

  return {
    element: root,
    svg,
    /** Current curve, normalised. */
    curve: emit,
    /** Replaces the points unless they already match (a host refresh after our own commit keeps focus and selection). */
    setCurve(next) {
      const incoming = curvePoints(next);
      if (drag || (incoming.length === points.length && incoming.every((p, i) => p.position === points[i].position && p.semitones === points[i].semitones))) return;
      const keep = selected === null ? -1 : indexOf(selected);
      points = withIds(incoming);
      selected = keep >= 0 && keep < points.length ? points[keep].id : null;
      update();
    },
    setText(next) { const u = curveTextUnits(next); if (u.join('') === units.join('')) return; units = u; update(); },
    setWaveform(next) { if (next === samples) return; samples = next?.length ? next : null; laidOut = ''; update(); },
    /** 0..1 share of the take, or null to hide. */
    setPlayhead(fraction) { const next = Number.isFinite(fraction) ? clamp(fraction, 0, 1) : null; if (next === playhead) return; playhead = next; update(); },
    setDisabled(value) { if (locked === !!value) return; locked = !!value; if (locked) cancelDrag(); update(); },
    /** Re-measures after the editor became visible (e.g. a <details> opened). */
    refresh() { measure(); laidOut = ''; update(); },
    /** Client coordinates of a curve value; for tests and tooling. */
    clientPoint(position, semitones) {
      const rect = svg.getBoundingClientRect(), sx = rect.width ? rect.width / width : 1, sy = rect.height ? rect.height / height : 1;
      return { x: rect.left + xOf(position) * sx, y: rect.top + yOf(semitones) * sy };
    },
    destroy() { observer?.disconnect(); cancelDrag(); }
  };
}
