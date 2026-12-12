import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeReplayProject, parseStoryScriptWithCueIds, planVoiceImport, bindImportedVoice, isImportableVoiceFile,
  voiceStatus, listVoiceTakes, archiveActiveTake
} from '../dist/index.js';

function project() {
  const p = normalizeReplayProject(parseStoryScriptWithCueIds('伊万：你听过潜鸟吗？\n马修：没有。\n伊万：那今晚去听。\n马修：好。'));
  p.assets.push({ id: 'g1', kind: 'voice', name: 'ai take', sourcePath: 'assets/voice/generated/ivan.wav', uri: 'project://assets/voice/generated/ivan.wav', metadata: { generated: true, generatedLineId: p.lines[0].id, speechText: '你听过潜鸟吗？', contentRevision: 'take_1' } });
  Object.assign(p.lines[0], { audioAssetId: 'g1', mouth: 'timed', mouthCues: [{ start: 0, end: 0.2, viseme: 'A' }], metadata: { voiceReview: 'redo' } });
  return p;
}

test('files named by 台词 ID are matched before anything changes; strays, copies and backups are left out', () => {
  const p = project();
  const plan = planVoiceImport(p, [
    { path: 'L0001.wav', size: 10 },
    { path: 'voice/l0002.OGG', size: 10 },
    { path: 'L9999.wav', size: 10 },
    { path: 'L0003.wav', size: 10 },
    { path: 'take2/L0003.ogg', size: 10 },
    { path: 'L0004.wav', size: 0 },
    { path: '.replaylab-backup/2026-12-12_101010/voice/L0001.ogg', size: 10 },
    { path: '配音备份/2026-12-12_101010_game/voice/L0002.ogg', size: 10 },
    { path: 'voice-manifest.csv', size: 10 },
    { path: 'notes.txt', size: 10 }
  ]);
  assert.deepEqual(plan.rows.map(row => [row.action, row.id, row.path]), [
    ['replace', 'L0001', 'L0001.wav'],
    ['add', 'L0002', 'voice/l0002.OGG'],
    ['duplicate-id', 'L0003', 'L0003.wav'],
    ['duplicate-id', 'L0003', 'take2/L0003.ogg'],
    ['unknown-id', 'L9999', 'L9999.wav']
  ]);
  assert.equal(plan.add, 1);
  assert.equal(plan.replace, 1);
  assert.equal(plan.ignored, 5);
  assert.equal(plan.rows[0].character, '伊万');
  assert.equal(plan.rows[0].status, 'redo');
  assert.equal(isImportableVoiceFile('voice/.hidden/L0001.wav'), false);
});

test('a folder that comes with its voice-manifest.json skips untouched exports and knows what the actor read', () => {
  const p = project();
  const manifest = [{ id: 'L0001', text: '你听过潜鸟吗？', spokenText: '', version: 'aaaa1111' }, { id: 'L0002', text: '没有。', spokenText: 'いいえ。', version: 'bbbb2222' }];
  const plan = planVoiceImport(p, [{ path: 'voice/L0001.ogg', size: 9, version: 'aaaa1111' }, { path: 'voice/L0002.ogg', size: 9, version: 'cccc3333' }], manifest);
  assert.deepEqual(plan.rows.map(row => [row.action, row.id, row.recordedText]), [['add', 'L0002', 'いいえ。'], ['same-as-export', 'L0001', '你听过潜鸟吗？']]);
});

test('binding keeps the replaced take in history, drops old mouth timing and the 待重录 mark', () => {
  const p = project(), line = p.lines[0];
  const recording = { id: 'human1', kind: 'voice', name: 'L0001.wav', sourcePath: 'assets/voice/imported/human1_L0001.wav', metadata: { contentRevision: 'media_1' } };
  bindImportedVoice(p, line, recording);
  assert.equal(line.audioAssetId, 'human1');
  assert.equal(line.mouthCues, undefined);
  assert.equal(line.mouth, 'auto');
  assert.equal(line.metadata.voiceReview, undefined);
  assert.equal(voiceStatus(p, line), 'confirmed', 'recorded for the current words');
  const takes = listVoiceTakes(p, line);
  assert.equal(takes.length, 1);
  assert.equal(takes[0].sourcePath, 'assets/voice/generated/ivan.wav');
  assert.equal(takes[0].metadata.speechText, '你听过潜鸟吗？');
  assert.equal('generatedLineId' in takes[0].metadata, false, 'an archived take is not the line\'s live generation');
  assert.ok(archiveActiveTake(p, line), 'a re-roll after an actor\'s take keeps that take too');
  assert.equal(listVoiceTakes(p, line).length, 2);
});

test('an actor\'s take recorded before the script changed shows as 文字改过', () => {
  const p = project(), line = p.lines[1];
  bindImportedVoice(p, line, { id: 'human2', kind: 'voice', name: 'L0002.wav', sourcePath: 'assets/voice/imported/human2.wav' }, '没有吧。');
  assert.equal(voiceStatus(p, line), 'text-changed');
  assert.equal(listVoiceTakes(p, line).length, 0, 'nothing to keep for a line that had no voice');
});
