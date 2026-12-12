import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeReplayProject, parseStoryScriptWithCueIds, reimportScriptPreservingSetup,
  voiceStatus, keepRecordingForCurrentText
} from '../dist/index.js';

/** A project from a script, with a generated take on every line that names one in `voiced`. */
function voiced(script, voicedTexts = []) {
  const project = normalizeReplayProject(parseStoryScriptWithCueIds(script));
  for (const line of project.lines) {
    const spoken = line.speech?.textOverride || line.text;
    if (!voicedTexts.includes(line.text)) continue;
    const id = `voice-${line.cueId}`;
    project.assets.push({ id, kind: 'voice', name: id, metadata: { generated: true, speechText: spoken, contentRevision: `take-${line.cueId}` } });
    Object.assign(line, { audioAssetId: id, expression: 'angry', expressionMode: 'set' });
    line.speech.prosodyCurve = [{ position: 0, semitones: 0 }, { position: 1, semitones: 2 }];
  }
  return project;
}
const reimport = (project, script) => reimportScriptPreservingSetup(project, parseStoryScriptWithCueIds(script));
const find = (project, text) => project.lines.find(line => line.text === text);

test('a small rewording keeps the voice, mood and curve, and the line is marked 文字改过', () => {
  const first = voiced('伊万：开始吧。\n伊万：你听过潜鸟吗？\n马修：没有。', ['你听过潜鸟吗？']);
  const old = find(first, '你听过潜鸟吗？');
  const { project, report } = reimport(first, '伊万：开始吧。\n伊万：你听说过潜鸟吗？\n马修：没有。');
  const line = find(project, '你听说过潜鸟吗？');
  assert.equal(line.id, old.id);
  assert.equal(line.cueId, old.cueId, 'the 台词 ID stays');
  assert.equal(line.audioAssetId, old.audioAssetId);
  assert.equal(line.expression, 'angry');
  assert.equal(line.speech.prosodyCurve.length, 2, '曲线 kept');
  assert.equal(report.matchedBySimilarText, 1);
  assert.deepEqual(report.voiceTextChanged.map(change => [change.cueId, change.before, change.after]), [[old.cueId, '你听过潜鸟吗？', '你听说过潜鸟吗？']]);
  assert.equal(voiceStatus(project, line), 'text-changed');
});

test('changed punctuation only still finds the line, and still flags the take', () => {
  const first = voiced('伊万：好啊。\n马修：走吧。', ['好啊。']);
  const { project, report } = reimport(first, '伊万：好啊！\n马修：走吧。');
  const line = find(project, '好啊！');
  assert.equal(line.audioAssetId, first.lines[0].audioAssetId);
  assert.equal(report.matchedBySimilarText, 1);
  assert.equal(voiceStatus(project, line), 'text-changed', 'punctuation changes the delivery');
});

test('short lines are never guessed: 好啊 → 是的 / 好的 become new lines', () => {
  for (const replacement of ['是的', '好的']) {
    const first = voiced('伊万：开始吧。\n伊万：好啊\n马修：没有。', ['好啊']);
    const { project, report } = reimport(first, `伊万：开始吧。\n伊万：${replacement}\n马修：没有。`);
    const line = find(project, replacement);
    assert.equal(line.audioAssetId, null, `${replacement} must not get the recording of 好啊`);
    assert.notEqual(line.cueId, first.lines[1].cueId);
    assert.equal(report.voiceTextChanged.length, 0);
  }
});

test('two old lines equally like a new one: neither is picked', () => {
  const first = voiced('伊万：我知道了呀\n伊万：我知道了呀', ['我知道了呀']);
  const { project } = reimport(first, '伊万：我知道了啊');
  assert.equal(project.lines[0].audioAssetId, null);
});

test('a reworded line is only looked for between the same unchanged neighbours', () => {
  const first = voiced('A：第一句话在这里。\nA：你听过潜鸟的叫声吗？\nA：第三句话在这里。\nA：第四句话在这里。', ['你听过潜鸟的叫声吗？']);
  const voice = first.lines[1].audioAssetId;
  const reworded = reimport(first, 'A：第一句话在这里。\nA：第三句话在这里。\nA：第四句话在这里。\nA：你听说过潜鸟的叫声吗？').project;
  assert.equal(find(reworded, '你听说过潜鸟的叫声吗？').audioAssetId, null, 'reworded and moved to another stretch: not taken for the same line');
  const movedAsIs = reimport(first, 'A：第一句话在这里。\nA：第三句话在这里。\nA：第四句话在这里。\nA：你听过潜鸟的叫声吗？').project;
  assert.equal(find(movedAsIs, '你听过潜鸟的叫声吗？').audioAssetId, voice, 'an unchanged line still follows wherever it moves');
  const movedRepunctuated = reimport(first, 'A：第一句话在这里。\nA：第三句话在这里。\nA：第四句话在这里。\nA：你听过潜鸟的叫声吗。').project;
  assert.equal(find(movedRepunctuated, '你听过潜鸟的叫声吗。').audioAssetId, voice, 'the same words by the same speaker, once in each script: the same line');
});

test('表里: a new 表文 with the same 裏文 keeps the take as it is', () => {
  const first = voiced('伊万：你好。 ||| こんにちは。', ['你好。']);
  const { project, report } = reimport(first, '伊万：您好啊。 ||| こんにちは。');
  const line = project.lines[0];
  assert.equal(line.audioAssetId, first.lines[0].audioAssetId);
  assert.equal(line.text, '您好啊。');
  assert.equal(report.voiceTextChanged.length, 0);
  assert.equal(voiceStatus(project, line), 'confirmed', 'only the 裏文 is spoken');
});

test('表里: a 裏文 changed in the script takes effect and flags the take', () => {
  const first = voiced('伊万：你好。 ||| こんにちは。', ['你好。']);
  const { project, report } = reimport(first, '伊万：你好。 ||| こんばんは。');
  const line = project.lines[0];
  assert.equal(line.speech.textOverride, 'こんばんは。', 'before, the old 裏文 silently won');
  assert.equal(line.audioAssetId, first.lines[0].audioAssetId);
  assert.deepEqual(report.voiceTextChanged.map(change => [change.before, change.after]), [['こんにちは。', 'こんばんは。']]);
  assert.equal(voiceStatus(project, line), 'text-changed');
});

test('a 裏文 written in the app survives a re-import of a script that has none', () => {
  const first = voiced('伊万：你好。', ['你好。']);
  first.lines[0].speech.textOverride = 'Hello.';
  first.assets[0].metadata.speechText = 'Hello.';
  const { project } = reimport(first, '伊万：你好！');
  assert.equal(project.lines[0].speech.textOverride, 'Hello.');
  assert.equal(voiceStatus(project, project.lines[0]), 'confirmed', 'the spoken words did not change');
});

test('hand-imported audio remembers its old words, can be kept, and changing the words back clears the mark', () => {
  const first = normalizeReplayProject(parseStoryScriptWithCueIds('伊万：你听过潜鸟吗？\n马修：没有。'));
  first.assets.push({ id: 'human', kind: 'voice', name: 'recorded' });
  first.lines[0].audioAssetId = 'human';
  assert.equal(voiceStatus(first, first.lines[0]), 'confirmed');
  const { project } = reimport(first, '伊万：你听说过潜鸟吗？\n马修：没有。');
  const line = project.lines[0];
  assert.equal(voiceStatus(project, line), 'text-changed');
  assert.equal(keepRecordingForCurrentText(project, line), true);
  assert.equal(voiceStatus(project, line), 'confirmed', '保留这条: fine for the new words');
  const again = reimport(project, '伊万：你听说过那潜鸟吗？\n马修：没有。').project;
  assert.equal(voiceStatus(again, again.lines[0]), 'text-changed', 'kept for one wording, not for every later one');
  const back = reimport(again, '伊万：你听说过潜鸟吗？\n马修：没有。').project;
  assert.equal(voiceStatus(back, back.lines[0]), 'confirmed', 'back to the words it was kept for');
});

test('the same words with a different count of copies are still never guessed', () => {
  const first = voiced('伊万：好的。', ['好的。']);
  const { project } = reimport(first, '伊万：好的！\n伊万：好的？');
  assert.deepEqual(project.lines.map(line => line.audioAssetId), [null, null]);
});

test('a long script where every line changed a little re-imports quickly and keeps the voices', () => {
  const rows = Array.from({ length: 1500 }, (_, i) => `${i % 3 ? '伊万' : '马修'}：这是第${i}句比较长的台词，用来测试速度`);
  const first = voiced(rows.join('\n'), []);
  first.lines.forEach((line, i) => { first.assets.push({ id: `v${i}`, kind: 'voice', name: 'v', metadata: { speechText: line.text } }); line.audioAssetId = `v${i}`; });
  const started = performance.now();
  const { project, report } = reimport(first, rows.map(row => row + '吧').join('\n'));
  assert.ok(performance.now() - started < 4000, `took ${Math.round(performance.now() - started)} ms`);
  assert.ok(report.matchedBySimilarText > 1400, `matched ${report.matchedBySimilarText}`);
  assert.equal(project.lines.filter(line => line.audioAssetId).length, report.matchedBySimilarText);
});
