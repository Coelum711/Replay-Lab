import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeReplayProject, parseStoryScriptWithCueIds, createLine, ensureCueIds,
  voiceStatus, currentSpokenText, voiceToneLabel, voicePackEntries, voicePackCsv, voicePackJson,
  normalizeVoicePackFolder, voicePackFilePath,
  normalizeCueIdPrefix, renameCueIdPrefix, projectCueIdPrefix, readCueMarker, writeCueIdsIntoStoryScript
} from '../dist/index.js';

function voicedProject() {
  const project = normalizeReplayProject(parseStoryScriptWithCueIds([
    '当前场景：海边',
    '伊万[压着火气|强]：你听过潜鸟吗？ ||| 潜鸟、聞いたことある？',
    '马修：没有，说说看。',
    '海浪声很大。'
  ].join('\n')));
  project.assets.push(
    { id: 'v1', kind: 'voice', name: 'ivan', sourcePath: 'assets/voice/ivan.wav', metadata: { generated: true, speechText: '潜鸟、聞いたことある？', targetLanguage: 'ja-JP', duration: 1.5, contentRevision: 'take_1' } },
    { id: 'v2', kind: 'voice', name: 'matthew', sourcePath: 'assets/voice/matthew.wav', metadata: { generated: true, speechText: '没有。', duration: 0.8 } }
  );
  project.lines[0].audioAssetId = 'v1';
  project.lines[1].audioAssetId = 'v2';
  return project;
}

test('a line\'s voice status says whether its recording still fits the words', () => {
  const project = voicedProject();
  const [ivan, matthew, narration] = project.lines;
  assert.equal(voiceStatus(project, ivan), 'confirmed', 'made for the 裏文 it still has');
  assert.equal(voiceStatus(project, matthew), 'text-changed', 'made for 没有。 but the line now says more');
  assert.equal(voiceStatus(project, narration), 'unvoiced');
  ivan.metadata = { ...ivan.metadata, voiceReview: 'redo' };
  assert.equal(voiceStatus(project, ivan), 'redo', '标记重录 from the listening pass');
  project.assets.push({ id: 'human', kind: 'voice', name: 'recorded by hand' });
  narration.audioAssetId = 'human';
  assert.equal(voiceStatus(project, narration), 'confirmed', 'hand-imported audio carries no text to compare');
  ivan.speech.textOverride = '潜鸟、知ってる？';
  delete ivan.metadata.voiceReview;
  assert.equal(voiceStatus(project, ivan), 'text-changed', 'in 表里 mode the 裏文 is what counts');
});

test('a translation that is only stale for another reason does not count as changed words', () => {
  const project = voicedProject();
  const matthew = project.lines[1];
  Object.assign(project.settings, { logLanguage: 'zh-CN', speechLanguage: 'ja-JP', translationProvider: 'new-provider' });
  matthew.speech.translationCache = { sourceText: matthew.text, sourceLanguage: 'zh-CN', targetLanguage: 'ja-JP', text: 'いいえ、話して。', provider: 'old-provider' };
  project.assets.find(asset => asset.id === 'v2').metadata.speechText = 'いいえ、話して。';
  assert.equal(currentSpokenText(project, matthew), 'いいえ、話して。');
  assert.equal(voiceStatus(project, matthew), 'confirmed');
  matthew.text = '没有。你说说看。';
  assert.equal(voiceStatus(project, matthew), 'text-changed');
});

test('the manifest lists every line in order, voiced or not, with what an engine or a voice actor needs', () => {
  const project = voicedProject();
  const entries = voicePackEntries(project, { format: 'ogg', folder: 'voice' });
  assert.deepEqual(entries.map(entry => [entry.id, entry.file, entry.status]), [
    ['L0001', 'voice/L0001.ogg', 'confirmed'],
    ['L0002', 'voice/L0002.ogg', 'text-changed'],
    ['L0003', '', 'unvoiced']
  ]);
  const [ivan] = entries;
  assert.equal(ivan.scene, '海边');
  assert.equal(ivan.character, '伊万');
  assert.equal(ivan.text, '你听过潜鸟吗？');
  assert.equal(ivan.spokenText, '潜鸟、聞いたことある？');
  assert.equal(ivan.language, 'ja-JP');
  assert.equal(ivan.tone, '压着火气 · 强');
  assert.equal(ivan.duration, 1.5);
  assert.equal(voiceToneLabel(project, project.lines[2]), '');
  assert.equal(entries[1].spokenText, '', 'no separate spoken text');
  assert.deepEqual(voicePackEntries(project, { format: 'wav', folder: '' }, [project.lines[1]]).map(entry => entry.file), ['L0002.wav'], 'a selection, flat in the picked folder');
});

test('the CSV opens in Excel (BOM, CRLF, quoted cells) and the JSON is for programs', () => {
  const entry = { id: 'L0009', lineId: 'line_x', row: 9, chapter: '第一章', scene: '海边', character: '伊万', text: '他说："走,吧"\n第二行', spokenText: '', language: 'zh-CN', tone: '温柔', version: 'abcd1234', takes: 2, duration: 1.25, status: 'confirmed', file: 'voice/L0009.ogg' };
  const csv = voicePackCsv([entry]);
  assert.ok(csv.startsWith('﻿"ID","场景","角色","表文","裏文","朗读语言","语气","当前版本","时长（秒）","状态","文件"\r\n'));
  assert.ok(csv.includes('"L0009","第一章 / 海边","伊万","他说：""走,吧""\n第二行","","zh-CN","温柔","abcd1234","1.25","已确认","voice/L0009.ogg"\r\n'));
  const json = JSON.parse(voicePackJson({ title: '第一话' }, [entry], { format: 'ogg', folder: 'voice' }, '2026-12-12T00:00:00.000Z'));
  assert.equal(json.format, 'ReplayLabVoicePack');
  assert.equal(json.project, '第一话');
  assert.equal(json.folder, 'voice');
  assert.equal(json.lines[0].statusLabel, '已确认');
  assert.equal('lineId' in json.lines[0], false, 'internal ids stay out of the pack');
});

test('the voice sub-folder cannot leave the picked folder', () => {
  assert.equal(normalizeVoicePackFolder('voice'), 'voice');
  assert.equal(normalizeVoicePackFolder('/voice/ep1/'), 'voice/ep1');
  assert.equal(normalizeVoicePackFolder('voice\\ep1'), 'voice/ep1');
  assert.equal(normalizeVoicePackFolder(''), '');
  for (const bad of ['..', 'voice/../..', '.replaylab-backup', 'a/b/c/d/e', 'a:b']) assert.throws(() => normalizeVoicePackFolder(bad), /文件夹/);
  assert.equal(voicePackFilePath('start_a170b500', { format: 'ogg', folder: 'voice' }), 'voice/start_a170b500.ogg');
  assert.throws(() => voicePackFilePath('../x', { format: 'ogg', folder: 'voice' }), /台词 ID/);
});

test('a project can switch its ID prefix for multi-episode games; numbers and engine IDs stay', () => {
  assert.equal(normalizeCueIdPrefix('E1'), 'E1_');
  assert.equal(normalizeCueIdPrefix(' EP '), 'EP');
  assert.equal(normalizeCueIdPrefix('ep2_'), 'ep2_');
  for (const bad of ['1E', '有', 'ABCDEFGHI', '', 'E-1']) assert.equal(normalizeCueIdPrefix(bad), null, bad);
  const project = voicedProject();
  project.lines[2].cueId = 'start_a170b500';
  assert.equal(renameCueIdPrefix(project, 'E1'), 2);
  assert.deepEqual(project.lines.map(line => line.cueId), ['E1_0001', 'E1_0002', 'start_a170b500']);
  assert.equal(projectCueIdPrefix(project), 'E1_');
  project.lines.push(createLine(project, '伊万', '走吧。'));
  ensureCueIds(project);
  assert.equal(project.lines[3].cueId, 'E1_0004', 'numbering carries on after the highest number ever given');
  assert.equal(readCueMarker('伊万：走吧。 #E1_0004'), 'E1_0004', 'scripts can carry the new IDs');
  assert.equal(writeCueIdsIntoStoryScript('伊万：走吧。', ['E1_0004']).text, '伊万：走吧。 #E1_0004');
  assert.throws(() => renameCueIdPrefix(project, '第一话'), /前缀/);
});
