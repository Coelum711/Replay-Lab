import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRpgMakerProject, readRpgMakerProject, rpgMakerPlainText, rpgMakerMarker, isRpgMakerDataFile, normalizeReplayProject, reimportScriptPreservingSetup, voiceStatus } from '../dist/index.js';
import { sampleGame } from './helpers/rpgmaker-sample.mjs';

const speakerOf = (project, line) => project.characters.find(character => character.id === line.speakerId)?.name;

test('every 显示文字 in maps, common events and troops becomes a line, in the editor\'s order', () => {
  const project = parseRpgMakerProject(sampleGame());
  assert.equal(project.title, '潜鸟之夜');
  assert.deepEqual(project.lines.map(line => [speakerOf(project, line), line.type, line.text, line.cueId, line.sceneTitle || '']), [
    ['旁白', 'narration', '海浪拍打着礁石。', undefined, '海边 · 海浪'],
    ['People1-4', 'dialogue', '今天风大。', undefined, '海边 · 渔夫'],
    ['村长', 'dialogue', '欢迎来到村庄。\n你身上有 100G 吗？', undefined, '村庄 · 村长'],
    ['リード', 'dialogue', '给你。', 'L0042', ''],
    ['プリシア', 'dialogue', '晚安。', undefined, '公共事件 · 旅店'],
    ['史莱姆', 'dialogue', '咕噜。', undefined, '敌群 · 史莱姆']
  ], 'maps follow the editor tree (海边 before 村庄); choices are not lines; a <voice:…> comment keeps its ID');
  assert.equal(project.cueIdsFromSource, true);
  assert.deepEqual(project.characters.find(character => character.name === 'リード').aliases, ['リード']);
  const opened = normalizeReplayProject(project);
  assert.deepEqual(opened.lines.map(line => line.cueId), ['L0043', 'L0044', 'L0045', 'L0042', 'L0046', 'L0047'], 'new IDs continue after the marked one');
});

test('RPG Maker escape codes become the words a player reads', () => {
  const context = { actors: ['', 'リード'], currency: 'G' };
  assert.equal(rpgMakerPlainText('\\C[2]红\\C[0]字\\I[64]和\\{大\\}字\\.\\|\\!\\>快\\<\\^', context), '红字和大字快');
  assert.equal(rpgMakerPlainText('\\N[1]有 \\V[3] 个，花了 10\\G。\\\\', context), 'リード有  个，花了 10G。\\');
  assert.equal(rpgMakerPlainText('\\FS[20]插件\\MyCode[1,2]代码\\N[9]', context), '插件代码');
  assert.deepEqual(rpgMakerMarker({ code: 108, parameters: [' <line:E1_0007> '] }), { kind: 'line', id: 'E1_0007' });
  assert.equal(rpgMakerMarker({ code: 108, parameters: ['普通注释'] }), null);
  assert.equal(rpgMakerMarker({ code: 401, parameters: ['<voice:L0001>'] }), null, 'only a comment counts');
  for (const name of ['data/Map001.json', 'Map120.json', 'data/CommonEvents.json', 'data/Troops.json', 'data/System.json']) assert.equal(isRpgMakerDataFile(name), true, name);
  for (const name of ['data/Animations.json', 'js/plugins.js', 'package.json', 'data/Map1.json']) assert.equal(isRpgMakerDataFile(name), false, name);
});

test('changing a line in RPG Maker and importing again keeps its voice; a renamed speaker is still found', () => {
  const first = normalizeReplayProject(parseRpgMakerProject(sampleGame()));
  const elder = first.lines[2];
  first.assets.push({ id: 'v-elder', kind: 'voice', name: 'v', metadata: { generated: true, speechText: elder.text } });
  elder.audioAssetId = 'v-elder';
  first.characters.find(character => character.name === 'リード').name = 'Reed';
  const { project, report } = reimportScriptPreservingSetup(first, parseRpgMakerProject(sampleGame({ elder: '欢迎来到我们的\\C[2]村庄\\C[0]。' })));
  const changed = project.lines[2];
  assert.equal(changed.cueId, elder.cueId);
  assert.equal(changed.audioAssetId, 'v-elder');
  assert.equal(voiceStatus(project, changed), 'text-changed');
  assert.equal(report.matchedByCueId, 1, 'the line marked <voice:L0042> is found by its ID');
  assert.equal(speakerOf(project, project.lines[3]), 'Reed');
  assert.equal(project.characters.some(character => character.name === 'リード'), false);
});

test('with a <ReplayLab> tag anywhere, only the tagged maps, common events and troops are read', () => {
  const partial = readRpgMakerProject(sampleGame({ tags: { beachEvent: true, innComment: true } }));
  assert.deepEqual(partial.scope, { tagged: true, maps: ['海边'], commonEvents: ['旅店'], troops: [] });
  assert.deepEqual(partial.project.lines.map(line => line.text), ['海浪拍打着礁石。', '今天风大。', '晚安。'], '村庄 and the troop are left alone');
  const byNote = readRpgMakerProject(sampleGame({ tags: { villageNote: true } }));
  assert.deepEqual(byNote.scope.maps, ['村庄'], 'a map note works too, in any letter case');
  assert.deepEqual(byNote.project.lines.map(line => line.cueId), [undefined, 'L0042']);
  const whole = readRpgMakerProject(sampleGame());
  assert.equal(whole.scope.tagged, false);
  assert.equal(whole.project.lines.length, 6, 'no tag anywhere: everything');
});
