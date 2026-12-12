import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { normalizeProsodyCurve, prosodyOffsetAt, prosodySampler, prosodyTangents, prosodyKeyPoints, prosodyInstruction, PROSODY_MAX_POINTS } from '../dist/index.js';
import { processPitchCurve } from '../web/prosody-dsp.js';
import { curvePoints, snapSemitones, stepSemitones, insertCurvePoint, moveCurvePoint, removeCurvePoint, curvePath, waveformPeaks, curveTextLayout, curveTextNear, createProsodyCurveEditor } from '../web/prosody-curve-editor.js';

const wave = [[0, 0], [0.15, 3], [0.3, -1], [0.5, 4], [0.62, -4], [0.8, 2], [1, -1]].map(([position, semitones]) => ({ position, semitones }));
const oldNine = [0, 0, 2, 0, 0, 0, -1.5, 0, 0].map((semitones, i) => ({ position: i / 8, semitones }));
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('the smooth curve passes through every point and never leaves the range of its two neighbours', () => {
  const f = prosodySampler(wave);
  for (const p of wave) assert.ok(near(f(p.position), p.semitones), `through ${p.position}`);
  for (let i = 0; i < wave.length - 1; i += 1) {
    const a = wave[i], b = wave[i + 1], lo = Math.min(a.semitones, b.semitones), hi = Math.max(a.semitones, b.semitones);
    let previous = a.semitones;
    for (let k = 1; k <= 200; k += 1) {
      const v = f(a.position + (b.position - a.position) * k / 200);
      assert.ok(v >= lo - 1e-9 && v <= hi + 1e-9, `segment ${i} stays within its points`);
      assert.ok(b.semitones >= a.semitones ? v >= previous - 1e-9 : v <= previous + 1e-9, `segment ${i} adds no wiggle`);
      previous = v;
    }
  }
  for (let k = 0; k <= 1000; k += 1) assert.ok(Math.abs(f(k / 1000)) <= 4);
});

test('turning points are level, equal neighbours stay flat, two points are a straight line', () => {
  const m = prosodyTangents(wave);
  for (let i = 1; i < wave.length - 1; i += 1) assert.equal(m[i], 0, 'peaks and troughs have a flat tangent');
  const plateau = normalizeProsodyCurve([{ position: 0, semitones: 0 }, { position: 0.3, semitones: 2 }, { position: 0.7, semitones: 2 }, { position: 1, semitones: 0 }]);
  for (let k = 0; k <= 20; k += 1) assert.ok(near(prosodyOffsetAt(plateau, 0.3 + 0.4 * k / 20), 2));
  const ramp = [{ position: 0, semitones: -2 }, { position: 1, semitones: 3 }];
  for (const x of [0, 0.25, 0.5, 0.9, 1]) assert.ok(near(prosodyOffsetAt(ramp, x), -2 + 5 * x));
  assert.equal(prosodyOffsetAt(ramp, -1), -2); assert.equal(prosodyOffsetAt(ramp, 2), 3);
  // A rising run is smooth rather than a polyline: between the points the curve differs from straight segments.
  const rising = [{ position: 0, semitones: 0 }, { position: 0.5, semitones: 4 }, { position: 1, semitones: 0 }];
  assert.ok(near(prosodyOffsetAt(rising, 0.25), 3), 'bulges like the drawn curve (straight lines would give 2)');
});

test('the drawn path is the same curve the audio follows', () => {
  const x = position => 34 + position * 592, y = semitones => 116 - semitones * 22.5;
  const numbers = curvePath(wave, x, y).match(/-?\d+(\.\d+)?/g).map(Number);
  const f = prosodySampler(wave);
  let [x0, y0] = numbers;
  for (let i = 2; i < numbers.length; i += 6) {
    const [x1, y1, x2, y2, x3, y3] = numbers.slice(i, i + 6);
    for (const t of [0.1, 0.33, 0.5, 0.8]) {
      const bx = (1 - t) ** 3 * x0 + 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t ** 2 * x2 + t ** 3 * x3;
      const by = (1 - t) ** 3 * y0 + 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t ** 2 * y2 + t ** 3 * y3;
      assert.ok(Math.abs(by - y(f((bx - 34) / 592))) < 0.05, `Bézier matches the spline at t=${t}`);
    }
    [x0, y0] = [x3, y3];
  }
});

test('local fine-tune follows the smooth curve, not straight lines between points', () => {
  const sr = 24000, x = Float32Array.from({ length: sr * 4 }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 220 * i / sr));
  const [y] = processPitchCurve([x], sr, [{ position: 0, semitones: 0 }, { position: 0.5, semitones: 4 }, { position: 1, semitones: 0 }]);
  let crossings = 0;
  for (let i = Math.floor(0.8 * sr); i < 1.2 * sr; i += 1) if (y[i] >= 0 && y[i - 1] < 0) crossings += 1;
  const hz = crossings / 0.4, curve = 220 * 2 ** (3 / 12), straight = 220 * 2 ** (2 / 12);
  assert.ok(Math.abs(hz - curve) < 5, `about +3 semitones around 25 % (got ${hz.toFixed(1)} Hz)`);
  assert.ok(Math.abs(hz - straight) > 8, 'not the +2 a straight line would give');
});

test('old nine-point curves open unchanged and stay editable', () => {
  const points = curvePoints(oldNine);
  assert.deepEqual(points, oldNine);
  const moved = moveCurvePoint(points, 2, 0.3, 3);
  assert.deepEqual(moved.map(p => p.semitones), [0, 0, 3, 0, 0, 0, -1.5, 0, 0]);
  assert.equal(moved[2].position, 0.3);
  assert.deepEqual(curvePoints(undefined), [{ position: 0, semitones: 0 }, { position: 1, semitones: 0 }]);
  assert.deepEqual(curvePoints([{ position: NaN, semitones: 1 }]), [{ position: 0, semitones: 0 }, { position: 1, semitones: 0 }], 'broken data opens flat');
});

test('editing rules: fixed ends, neighbours never cross, 0.5 snapping unless free, 33 points at most', () => {
  assert.equal(snapSemitones(1.26), 1.5); assert.equal(snapSemitones(-1.24), -1); assert.equal(snapSemitones(9), 4); assert.equal(snapSemitones(1.26, true), 1.26);
  assert.equal(stepSemitones(1.3, 1), 1.5); assert.equal(stepSemitones(1.3, -1), 1); assert.equal(stepSemitones(1.5, 1), 2); assert.equal(stepSemitones(-1, -1), -1.5);
  assert.equal(stepSemitones(4, 1), 4); assert.equal(stepSemitones(-4, -1), -4);
  const flat = curvePoints();
  const added = insertCurvePoint(flat, 0.4, 2);
  assert.equal(added.index, 1); assert.deepEqual(added.points[1], { position: 0.4, semitones: 2 });
  assert.equal(insertCurvePoint(added.points, 0.405, 0), null, 'too close to a point');
  assert.equal(insertCurvePoint(added.points, 0, 1), null, 'the ends are already there');
  assert.equal(insertCurvePoint(added.points, 1, 1), null);
  const ends = moveCurvePoint(added.points, 0, 0.5, -3);
  assert.deepEqual(ends[0], { position: 0, semitones: -3 }, 'an end only moves up and down');
  assert.equal(moveCurvePoint(added.points, 2, 0.2, 1)[2].position, 1, 'the last point stays at 100 %');
  const pushed = moveCurvePoint(insertCurvePoint(added.points, 0.6, 0).points, 1, 0.9, 1);
  assert.ok(pushed[1].position < pushed[2].position, 'a point cannot pass its neighbour');
  assert.equal(removeCurvePoint(added.points, 0).length, 3, 'the ends cannot be removed');
  assert.deepEqual(removeCurvePoint(added.points, 1), flat);
  let full = curvePoints();
  while (full.length < PROSODY_MAX_POINTS) full = insertCurvePoint(full, (full.length - 1) / 40, 0)?.points ?? full;
  assert.equal(full.length, 33);
  assert.equal(insertCurvePoint(full, 0.99, 1), null, 'no 34th point');
  assert.doesNotThrow(() => normalizeProsodyCurve(full));
});

test('the bridge hears the turning points, at most nine, so long curves cannot blow the instruction size', () => {
  assert.deepEqual(prosodyKeyPoints(oldNine).map(p => p.position), [0, 0.125, 0.25, 0.375, 0.625, 0.75, 0.875, 1], 'an old nine-point curve loses only its idle middle point');
  const keys = prosodyKeyPoints([{ position: 0, semitones: 0 }, { position: 0.25, semitones: 2 }, { position: 0.5, semitones: 2 }, { position: 0.75, semitones: 2 }, { position: 1, semitones: 0 }]);
  assert.deepEqual(keys.map(p => p.position), [0, 0.25, 0.75, 1], 'the middle of a level stretch adds nothing');
  const zigzag = Array.from({ length: 33 }, (_, i) => ({ position: i / 32, semitones: i % 2 ? 3 : -3 }));
  const reduced = prosodyKeyPoints(zigzag);
  assert.equal(reduced.length, 9); assert.equal(reduced[0].position, 0); assert.equal(reduced.at(-1).position, 1);
  const text = '这是一句很长很长的台词，用来测试三十三个点的曲线会不会让提示太长。'.repeat(3);
  assert.ok(prosodyInstruction(zigzag, text).length < 1400);
  assert.match(prosodyInstruction(wave, 'This is a line of dialogue for the curve.'), /15%.*raise 3\.0.*62%.*lower 4\.0/);
  assert.match(prosodyInstruction(wave, 'x'), /gliding smoothly/);
});

test('the text is a rough guide: spread out while there is room, a long line shows the start of each stretch', () => {
  const short = curveTextLayout(Array.from('这是一句台词'), 592);
  assert.deepEqual(short.map(p => p.at), [0.5, 1.5, 2.5, 3.5, 4.5, 5.5].map(i => i / 6));
  const long = Array.from('这是一句很长很长的台词，'.repeat(6)), pieces = curveTextLayout(long, 217); // 72 characters, narrow Studio inspector
  assert.ok(pieces.length >= 2 && pieces.length < long.length);
  assert.equal(pieces[0].from, 0); assert.equal(pieces.at(-1).to, long.length);
  pieces.forEach((piece, i) => {
    if (i) assert.equal(piece.from, pieces[i - 1].to, 'the stretches cover the line in order');
    assert.ok(Array.from(piece.text).length * 10 <= (piece.to - piece.from) / long.length * 217 + 1e-6, 'each stretch fits its own space');
    assert.ok(long.slice(piece.from, piece.to).join('').startsWith(piece.text.replace('…', '')), 'and starts with its own words');
  });
  assert.ok(pieces.some(piece => piece.text.endsWith('…')));
  const spoken = Array.from('我早就说过了，这座岛上根本没有什么宝藏，你们偏偏不信，现在好了，船也没了，只能在这里等人来救我们。');
  const stretches = curveTextLayout(spoken, 217);
  assert.deepEqual(stretches.map(piece => piece.text.slice(0, 2)), ['我早', '你们', '船也'], 'cuts move to nearby punctuation instead of splitting 什么');
  stretches.slice(1).forEach(piece => assert.match(spoken[piece.from - 1], /[，。]/));
  const line = Array.from('这是一句台词，对应下面曲线');
  assert.deepEqual(curveTextNear(line, 0.38), { from: 3, to: 6 }, 'about three characters around the spot');
  assert.deepEqual(curveTextNear(line, 0), { from: 0, to: 2 });
  assert.deepEqual(curveTextNear([], 0.5), { from: 0, to: 0 });
});

test('waveform peaks are scaled to the loudest column', () => {
  const samples = Float32Array.from({ length: 1000 }, (_, i) => (i < 500 ? 0.1 : 0.4) * Math.sin(i));
  const peaks = waveformPeaks(samples, 10);
  assert.equal(peaks.length, 10); assert.ok(near(Math.max(...peaks), 1)); assert.ok(peaks[0] < 0.3);
  assert.equal(waveformPeaks(null, 10).length, 10); assert.equal(waveformPeaks(samples, 0).length, 0);
});

function mount(options = {}) {
  const dom = new JSDOM('<div id="host"></div>', { url: 'http://localhost/' }), w = dom.window;
  const commits = [];
  const editor = createProsodyCurveEditor({ document: w.document, onCommit: (curve, label) => commits.push({ curve, label }), ...options });
  w.document.getElementById('host').append(editor.element);
  const pointer = (type, target, at, extra = {}) => target.dispatchEvent(new w.PointerEvent(type, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, pointerId: 1, button: 0, ...extra }));
  const key = (target, k, extra = {}) => { const event = new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }); target.dispatchEvent(event); return event; };
  const handles = () => [...editor.svg.querySelectorAll('.prosody-handle')];
  return { w, editor, commits, pointer, key, handles, plot: editor.svg.querySelector('.prosody-plot') };
}

test('editor: click adds a snapped point, drags move it both ways, the ends only move up and down', () => {
  const { editor, commits, pointer, handles, plot } = mount({ text: '这是一句台词' });
  assert.equal(handles().length, 2);
  const at = editor.clientPoint(0.4, 1.3);
  pointer('pointerdown', plot, at); pointer('pointerup', plot, at);
  assert.equal(commits.length, 1); assert.equal(commits[0].label, '添加语调控制点');
  assert.deepEqual(commits[0].curve[1], { position: 0.4, semitones: 1.5 });
  const middle = handles()[1].querySelector('.prosody-point');
  pointer('pointerdown', middle, editor.clientPoint(0.4, 1.5));
  pointer('pointermove', middle, editor.clientPoint(0.55, -2.2));
  pointer('pointerup', middle, editor.clientPoint(0.55, -2.2));
  assert.deepEqual(commits.at(-1).curve[1], { position: 0.55, semitones: -2 });
  pointer('pointerdown', middle, editor.clientPoint(0.55, -2));
  pointer('pointermove', middle, editor.clientPoint(0.55, -2.37), { altKey: true });
  pointer('pointerup', middle, editor.clientPoint(0.55, -2.37), { altKey: true });
  assert.ok(near(commits.at(-1).curve[1].semitones, -2.37, 0.011), 'Alt drags without snapping');
  const first = handles()[0];
  pointer('pointerdown', first, editor.clientPoint(0, 0));
  pointer('pointermove', first, editor.clientPoint(0.3, 3));
  pointer('pointerup', first, editor.clientPoint(0.3, 3));
  assert.deepEqual(commits.at(-1).curve[0], { position: 0, semitones: 3 });
  const count = commits.length;
  pointer('pointerdown', first, editor.clientPoint(0, 3)); pointer('pointerup', first, editor.clientPoint(0, 3));
  assert.equal(commits.length, count, 'a click without movement records nothing');
  editor.setCurve([{ position: 0, semitones: 0 }, { position: 0.5, semitones: 1.3 }, { position: 1, semitones: 0 }]);
  const old = handles()[1], spot = editor.clientPoint(0.5, 1.3);
  pointer('pointerdown', old, spot); pointer('pointermove', old, { x: spot.x + 1, y: spot.y + 1.5 }); pointer('pointerup', old, { x: spot.x + 1, y: spot.y + 1.5 });
  assert.equal(commits.length, count, 'a wobbly click does not re-snap an off-grid point');
});

test('editor: drag out of the box or double-click deletes; the ends stay', () => {
  const { w, editor, commits, pointer, handles } = mount({ curve: [{ position: 0, semitones: 0 }, { position: 0.3, semitones: 2 }, { position: 0.6, semitones: -1 }, { position: 1, semitones: 0 }] });
  const point = handles()[1];
  pointer('pointerdown', point, editor.clientPoint(0.3, 2));
  pointer('pointermove', point, editor.clientPoint(0.3, 6.5));
  assert.match(editor.element.textContent, /松手删除/);
  pointer('pointerup', point, editor.clientPoint(0.3, 6.5));
  assert.equal(commits.at(-1).label, '删除语调控制点');
  assert.deepEqual(commits.at(-1).curve.map(p => p.position), [0, 0.6, 1]);
  // After the first click the pointer is captured by <svg>, so a real dblclick arrives on the svg, not on the point.
  const at = editor.clientPoint(0.6, -1);
  editor.svg.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true, clientX: at.x + 4, clientY: at.y - 3 }));
  assert.deepEqual(commits.at(-1).curve.map(p => p.position), [0, 1]);
  const count0 = commits.length;
  editor.svg.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true, clientX: editor.clientPoint(0.5, 3).x, clientY: editor.clientPoint(0.5, 3).y }));
  assert.equal(commits.length, count0, 'a double-click on empty grid deletes nothing');
  const count = commits.length;
  handles()[0].dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  pointer('pointerdown', handles()[1], editor.clientPoint(1, 0)); pointer('pointermove', handles()[1], editor.clientPoint(1.4, 0)); pointer('pointerup', handles()[1], editor.clientPoint(1.4, 0));
  assert.equal(commits.length, count); assert.equal(handles().length, 2);
});

test('editor: keyboard nudges stay inside the editor and the points are labelled sliders', () => {
  const { w, editor, commits, key, handles } = mount({ curve: oldNine, text: '这是一句台词，对应下面曲线' });
  let leaked = 0;
  w.addEventListener('keydown', () => { leaked += 1; });
  const handle = handles()[2];
  assert.equal(handle.getAttribute('role'), 'slider');
  assert.equal(handle.getAttribute('aria-valuenow'), '2');
  assert.match(handle.getAttribute('aria-valuetext'), /\+2\.0 半音，升调/);
  handle.focus();
  assert.ok(key(handle, 'ArrowUp').defaultPrevented);
  assert.equal(commits.at(-1).curve[2].semitones, 2.5);
  key(handle, 'ArrowDown', { altKey: true });
  assert.equal(commits.at(-1).curve[2].semitones, 2.4);
  key(handle, 'ArrowRight');
  assert.equal(commits.at(-1).curve[2].position, 0.26);
  key(handle, 'Home');
  assert.equal(commits.at(-1).curve[2].semitones, 0);
  key(handle, 'Delete');
  assert.equal(commits.at(-1).curve.length, 8);
  key(handles()[0], 'Delete');
  assert.equal(commits.at(-1).curve.length, 8, 'the start point cannot be deleted');
  key(handles()[0], 'Insert');
  assert.equal(commits.at(-1).curve.length, 9);
  assert.equal(leaked, 0, 'Studio shortcuts never see the keys the curve used');
  assert.equal(handles()[1], w.document.activeElement, 'focus follows the new point');
});

test('editor: text sits over its slot, the waveform is drawn, a refresh with the same curve keeps focus', () => {
  const { w, editor, handles } = mount({ curve: oldNine, text: '这是一句台词', waveform: Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 7)) });
  const chars = [...editor.svg.querySelectorAll('.prosody-char')];
  assert.deepEqual(chars.map(t => t.textContent).join(''), '这是一句台词');
  chars.forEach((t, i) => assert.ok(Math.abs(Number(t.getAttribute('x')) - editor.clientPoint((i + 0.5) / 6, 0).x) < 0.01));
  assert.ok(editor.svg.querySelector('.prosody-wave').getAttribute('d').length > 100);
  assert.match(editor.element.textContent, /保持原本的语调/);
  const focused = handles()[3];
  focused.focus();
  editor.setCurve(oldNine);
  assert.equal(w.document.activeElement, focused);
  editor.setCurve([{ position: 0, semitones: 1 }, { position: 1, semitones: 1 }]);
  assert.equal(handles().length, 2);
  editor.setDisabled(true);
  assert.equal(handles()[0].getAttribute('tabindex'), '-1');
});

test('editor: long lines fit without scrolling; a selected point marks roughly where it is, not one exact character', () => {
  const text = '这是一句很长很长的台词，'.repeat(6);
  const { editor, pointer, handles } = mount({ curve: oldNine, text });
  assert.equal(editor.svg.style.minWidth, '', 'no sideways scrolling');
  const pieces = [...editor.svg.querySelectorAll('.prosody-char')];
  assert.ok(pieces.length < Array.from(text).length && pieces.some(t => t.textContent.endsWith('…')));
  pointer('pointerdown', handles()[4], editor.clientPoint(0.5, 0)); pointer('pointerup', handles()[4], editor.clientPoint(0.5, 0));
  const marked = pieces.filter(t => t.getAttribute('class').includes('active'));
  assert.ok(marked.length >= 1 && marked.length <= 2);
  assert.match(editor.element.querySelector('.prosody-curve-readout').textContent, /50%（「.+」附近）/);
  const short = mount({ curve: oldNine, text: '这是一句台词，对应下面曲线' });
  short.pointer('pointerdown', short.handles()[3], short.editor.clientPoint(0.375, 0)); short.pointer('pointerup', short.handles()[3], short.editor.clientPoint(0.375, 0));
  assert.equal([...short.editor.svg.querySelectorAll('.prosody-char.active')].map(t => t.textContent).join(''), '句台词');
  assert.match(short.editor.element.querySelector('.prosody-curve-readout').textContent, /38%（「句台词」附近）/);
});

test('editor: a full curve refuses the 34th point and says why', () => {
  let curve = curvePoints();
  while (curve.length < 33) curve = insertCurvePoint(curve, (curve.length - 1) / 40, 0).points;
  const { editor, commits, pointer, plot } = mount({ curve });
  const at = editor.clientPoint(0.97, 2);
  pointer('pointerdown', plot, at); pointer('pointerup', plot, at);
  assert.equal(commits.length, 0);
  assert.match(editor.element.textContent, /已经 33 个点了/);
});

test('Studio 朗读 panel: an old nine-point curve opens as nine draggable points; edits and 归零 save to the line', async () => {
  const dom = new JSDOM('<div id="h"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: { getItem: () => null } });
  const { renderLineTakePanel } = await import('../web/line-take-panel.js');
  const { StoryScriptImporter } = await import('../dist/index.js');
  const project = StoryScriptImporter.parse('亚瑟：这是一句台词', { title: 't' });
  const line = project.lines[0], edits = [];
  line.speech = { ...line.speech, prosodyCurve: oldNine.map(p => ({ ...p })) };
  const host = dom.window.document.getElementById('h');
  renderLineTakePanel(host, { project, line, workspace: null, resolveAsset: async () => null, onChanged() {}, onEdit: label => edits.push(label), clearAudio() {}, bgmOptions: '', setBgm() {}, importBgm() {}, character: project.characters[0] });
  const details = host.querySelector('[data-pitch-curve]');
  assert.equal(details.open, true);
  assert.equal(host.querySelectorAll('[data-pitch-point]').length, 0, 'the old sliders are gone');
  const handles = details.querySelectorAll('[data-pitch-editor] .prosody-handle');
  assert.equal(handles.length, 9);
  assert.equal([...details.querySelectorAll('.prosody-char')].map(t => t.textContent).join(''), '这是一句台词');
  for (const name of ['pitch-fine-tune', 'pitch-reenact', 'pitch-from-take']) assert.ok(details.querySelector(`[data-${name}]`), name);
  handles[2].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  assert.equal(line.speech.prosodyCurve.length, 9);
  assert.deepEqual(line.speech.prosodyCurve[2], { position: 0.25, semitones: 2.5 });
  assert.deepEqual(edits, ['微调语调曲线']);
  [...details.querySelectorAll('button')].find(button => button.textContent === '归零').click();
  assert.equal(line.speech.prosodyCurve, undefined);
  assert.deepEqual(edits, ['微调语调曲线', '清空语调曲线']);
});
