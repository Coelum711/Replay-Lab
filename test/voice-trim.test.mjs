import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  StoryScriptImporter, compilePerformance, buildAudioSchedule, buildEditBundle,
  resolveVoiceTrim, setVoiceTrim, trimmedVoiceDuration, detectVoiceTailEnd, applyVoiceTrimToSamples,
  adoptGeneratedSpeechAsset, archiveActiveTake, activateVoiceTake
} from '../dist/index.js';

function project() {
  const p = StoryScriptImporter.parse('亚瑟：第一句\n王耀：第二句', { title: 't' });
  p.assets.push(
    { id: 'v1', kind: 'voice', name: 'v1', sourcePath: 'assets/voice/a.wav', metadata: { duration: 3, contentRevision: 'take_a', generated: true } },
    { id: 'v2', kind: 'voice', name: 'v2', sourcePath: 'assets/voice/b.wav', metadata: { duration: 1 } });
  p.lines[0].audioAssetId = 'v1';
  p.lines[1].audioAssetId = 'v2';
  return p;
}

test('cut points are clamped and only apply to the take they were set on', () => {
  const p = project(), line = p.lines[0], asset = p.assets[0];
  setVoiceTrim(line, asset, { start: 0.2, end: 2.4 });
  assert.deepEqual(line.voiceTrim, { start: 0.2, end: 2.4, revision: 'take_a' });
  const resolved = resolveVoiceTrim(line, 3, asset);
  assert.equal(resolved.start, 0.2); assert.equal(resolved.end, 2.4);
  assert.ok(Math.abs(resolved.length - 2.2) < 1e-9);
  assert.ok(resolved.fadeOut > 0 && resolved.fadeIn > 0, 'both cut edges fade so nothing clicks');
  assert.ok(Math.abs(trimmedVoiceDuration(line, asset) - 2.2) < 1e-9);
  // An end past the file is the natural end; an untouched trim is no trim.
  setVoiceTrim(line, asset, { start: 0, end: 3 });
  assert.equal(line.voiceTrim, undefined);
  setVoiceTrim(line, asset, { end: 1.5 });
  // A different take (new contentRevision) ignores the stale points.
  assert.equal(resolveVoiceTrim(line, 3, { ...asset, metadata: { ...asset.metadata, contentRevision: 'take_b' } }), null);
  setVoiceTrim(line, asset, null);
  assert.equal(line.voiceTrim, undefined);
});

test('the timeline uses the trimmed length and the next line follows without a gap', () => {
  const p = project();
  const before = compilePerformance(p);
  const gap = before.lines[1].start - before.lines[0].end;
  setVoiceTrim(p.lines[0], p.assets[0], { start: 0.5, end: 2 });
  const perf = compilePerformance(p);
  assert.ok(Math.abs(perf.lines[0].duration - 1.5) < 1e-6, `got ${perf.lines[0].duration}`);
  assert.ok(Math.abs(perf.lines[1].start - (1.5 + gap)) < 1e-6, 'next line moves up by the cut amount, keeping the usual spacing');
  assert.ok(Math.abs(perf.duration - before.duration + 1.5) < 1e-6);

  const voice = buildAudioSchedule(perf).filter(event => event.kind === 'voice');
  assert.equal(voice[0].sourceOffset, 0.5);
  assert.ok(Math.abs(voice[0].end - 1.5) < 1e-6);
  assert.ok(voice[0].fadeOut > 0);
  assert.equal(voice[1].sourceOffset, undefined, 'untrimmed lines are unchanged');
  assert.equal(voice[1].end, undefined);

  const bundle = buildEditBundle(perf, { fps: 30, width: 1280, height: 720 });
  const doc = new JSDOM(bundle.xml, { contentType: 'text/xml' }).window.document;
  const clip = doc.querySelector('media > audio > track clipitem');
  assert.equal(clip.querySelector('in').textContent, '15', 'AE/PR clip starts 0.5 s into the file');
  assert.equal(clip.querySelector('end').textContent, '45');
  assert.equal(clip.querySelector('out').textContent, '60');

  // A trim set on another take is ignored by the compiler too.
  p.assets[0].metadata.contentRevision = 'take_new';
  assert.ok(Math.abs(compilePerformance(p).lines[0].duration - 3) < 1e-6);
});

test('a fixed line length still caps a trimmed voice', () => {
  const p = project();
  setVoiceTrim(p.lines[0], p.assets[0], { end: 2.5 });
  p.lines[0].duration = 1.2;
  const voice = buildAudioSchedule(compilePerformance(p)).find(event => event.kind === 'voice');
  assert.ok(Math.abs(voice.end - 1.2) < 1e-6);
  assert.equal(voice.fadeOut, 0.04);
});

test('a new take or switching takes clears the cut points', () => {
  const p = project(), line = p.lines[0];
  setVoiceTrim(line, p.assets[0], { end: 2 });
  adoptGeneratedSpeechAsset(p, line, { ...p.assets[0], metadata: { ...p.assets[0].metadata, contentRevision: 'take_b' } });
  assert.equal(line.voiceTrim, undefined);
  setVoiceTrim(line, p.assets[0], { end: 2 });
  const archived = archiveActiveTake(p, line);
  activateVoiceTake(p, line, archived.id);
  assert.equal(line.voiceTrim, undefined);
});

function synthTake(rate = 16000) {
  // 1 s of a voiced vowel, 0.5 s of breathy noise, 0.3 s of near-silence.
  const speech = rate, breath = rate * 0.5, silence = rate * 0.3;
  const out = new Float32Array(speech + breath + silence);
  let seed = 7; const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff * 2 - 1; };
  for (let i = 0; i < speech; i++) out[i] = 0.6 * Math.sin(2 * Math.PI * 180 * i / rate) + 0.2 * Math.sin(2 * Math.PI * 360 * i / rate);
  for (let i = 0; i < breath; i++) out[speech + i] = 0.035 * noise();
  for (let i = 0; i < silence; i++) out[speech + breath + i] = 0.0005 * noise();
  return { samples: out, rate };
}

test('auto-detect finds where the last word ends and drops the breath and silence after it', () => {
  const { samples, rate } = synthTake();
  const end = detectVoiceTailEnd(samples, rate);
  assert.ok(end !== null);
  assert.ok(end >= 1.0 && end <= 1.15, `end ${end}`);
  // A clean take with nothing to cut is left alone.
  const clean = samples.slice(0, rate);
  assert.equal(detectVoiceTailEnd(clean, rate), null);
  assert.equal(detectVoiceTailEnd(new Float32Array(rate), rate), null, 'pure silence');
});

test('applying a trim to samples cuts and fades the edges', () => {
  const rate = 1000, samples = new Float32Array(rate * 2).fill(1);
  const out = applyVoiceTrimToSamples(samples, rate, { start: 0.5, end: 1.5, fadeIn: 0.01, fadeOut: 0.06, length: 1 });
  assert.equal(out.length, 1000);
  assert.equal(out[0], 0);
  assert.equal(out[500], 1);
  assert.ok(out[out.length - 1] < 0.05);
  assert.equal(applyVoiceTrimToSamples(samples, rate, null), samples);
});

test('the reading panel shows the trim editor and stores edits on the line', async () => {
  const dom = new JSDOM('<div id="h"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: { getItem: () => null } });
  const { renderLineTakePanel } = await import('../web/line-take-panel.js?trim');
  const p = project(), line = p.lines[0];
  const host = dom.window.document.getElementById('h');
  const trims = [];
  const render = () => { host.replaceChildren(); renderLineTakePanel(host, { project: p, line, workspace: null, resolveAsset: async () => null, onChanged() {}, onEdit() {}, onTrim: label => trims.push(label), clearAudio() {}, bgmOptions: '', setBgm() {}, importBgm() {}, character: p.characters[0] }); };
  render();
  const editor = host.querySelector('[data-voice-trim]');
  assert.ok(editor, 'trim editor is shown for a voiced line');
  assert.ok(editor.querySelector('[data-trim-auto]') && editor.querySelector('[data-trim-preview]') && editor.querySelector('[data-trim-wave]'));
  const endInput = editor.querySelector('[data-trim-end]');
  assert.equal(endInput.value, '3.00');
  endInput.value = '2.25'; endInput.dispatchEvent(new dom.window.Event('change'));
  assert.equal(line.voiceTrim.end, 2.25);
  assert.equal(line.voiceTrim.revision, 'take_a');
  assert.deepEqual(trims, ['剪切音频结尾']);
  render();
  const reopened = host.querySelector('[data-voice-trim]');
  assert.ok(reopened.open, 'a trimmed line opens the editor');
  assert.equal(reopened.querySelector('[data-trim-end]').value, '2.25');
  reopened.querySelector('[data-trim-reset]').click();
  assert.equal(line.voiceTrim, undefined);
  // Lines without a voice show no editor.
  line.audioAssetId = null; render();
  assert.equal(host.querySelector('[data-voice-trim]'), null);
});
