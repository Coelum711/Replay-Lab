import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createProject, createLine, normalizeReplayProject,
  ensureCueIds, formatCueId, cueIdNumber, isValidCueId, findLineByCueId, lineHasCueSlot,
  readCueMarker, stripCueMarker, canWriteCueMarker,
  parseStoryScript, parseStoryScriptWithCueIds, writeCueIdsIntoStoryScript,
  StoryScriptCueImporter, createDefaultImporterRegistry,
  reimportScriptPreservingSetup, duplicateOutlineGroup, searchReplayLines
} from '../dist/index.js';

const cueIds = project => project.lines.map(line => line.cueId);
const speakerName = (project, line) => project.characters.find(character => character.id === line.speakerId)?.name;

test('台词 IDs go out in script order, skip director commands and stay put on later passes', () => {
  const project = createProject('ids');
  project.lines.push(createLine(project, '伊万', '你听过潜鸟吗？'), createLine(project, 'Director', '/bgm sea', 'command'), createLine(project, '马修', '没有。'));
  assert.equal(ensureCueIds(project), 2);
  assert.deepEqual(cueIds(project), ['L0001', undefined, 'L0002']);
  assert.equal(project.cueIdNext, 3);
  assert.equal(ensureCueIds(project), 0);
  assert.deepEqual(cueIds(project), ['L0001', undefined, 'L0002']);
  assert.equal(findLineByCueId(project, 'l0002'), project.lines[2]);
  assert.equal(lineHasCueSlot(project.lines[1]), false);
});

test('a deleted line takes its ID with it: new lines continue after the highest ID ever given', () => {
  const project = createProject('ids');
  project.lines.push(createLine(project, 'A', 'one'), createLine(project, 'A', 'two'), createLine(project, 'A', 'three'));
  ensureCueIds(project);
  project.lines.pop();
  project.lines.splice(1, 0, createLine(project, 'A', 'inserted at row 2'));
  ensureCueIds(project);
  assert.deepEqual(cueIds(project), ['L0001', 'L0004', 'L0002'], 'L0003 belonged to the deleted line');

  const legacy = createProject('no counter yet');
  const old = createLine(legacy, 'A', 'old');
  old.cueId = 'L0042';
  legacy.lines.push(old, createLine(legacy, 'A', 'new'));
  ensureCueIds(legacy);
  assert.deepEqual(cueIds(legacy), ['L0042', 'L0043']);
  assert.equal(formatCueId(12345), 'L12345');
  assert.equal(cueIdNumber('L0042'), 42);
  assert.equal(cueIdNumber('start_a170b500'), null);
});

test('a copied line gets its own ID while the first holder keeps it; broken IDs are replaced', () => {
  const project = createProject('ids');
  const first = createLine(project, 'A', 'original');
  first.cueId = 'L0001';
  const copy = createLine(project, 'A', 'original');
  copy.cueId = 'l0001';
  const broken = createLine(project, 'A', 'odd id');
  broken.cueId = '有 空格';
  const engine = createLine(project, 'A', 'from Ren\'Py');
  engine.cueId = 'start_a170b500';
  project.lines.push(first, copy, broken, engine);
  ensureCueIds(project);
  assert.deepEqual(cueIds(project), ['L0001', 'L0002', 'L0003', 'start_a170b500']);
  assert.equal(isValidCueId('../escape'), false);
  assert.equal(isValidCueId('L0001.'), false);
});

test('opening an older project gives every line an ID once and keeps them through save and reload', () => {
  const project = createProject('older');
  project.lines.push(createLine(project, '伊万', '一'), createLine(project, 'Director', '/wait 1', 'command'), createLine(project, '马修', '二'));
  const raw = JSON.parse(JSON.stringify(project));
  raw.cueIdsFromSource = true;
  const opened = normalizeReplayProject(raw);
  assert.deepEqual(cueIds(opened), ['L0001', undefined, 'L0002']);
  assert.equal(opened.cueIdNext, 3);
  assert.equal('cueIdsFromSource' in opened, false, 'the import-time flag never reaches the saved project');
  const reopened = normalizeReplayProject(JSON.parse(JSON.stringify(opened)));
  assert.deepEqual(cueIds(reopened), ['L0001', undefined, 'L0002']);
});

test('a script row\'s ID is read only from the very end and only in the agreed shape', () => {
  assert.equal(readCueMarker('伊万：你好 #L0042'), 'L0042');
  assert.equal(readCueMarker('伊万：你好。#L0042'), 'L0042');
  assert.equal(readCueMarker('伊万：你好 ＃L0042'), 'L0042');
  assert.equal(readCueMarker('伊万：你好 #E1_0042  '), 'E1_0042');
  assert.equal(readCueMarker('伊万：邮箱是 abc#L0042'), null, 'glued to ASCII text it is part of the dialogue');
  assert.equal(readCueMarker('伊万：我们去 #A1'), null);
  assert.equal(readCueMarker('伊万：今年是 #2024'), null);
  assert.equal(readCueMarker('伊万：编号 #L042'), null);
  assert.equal(readCueMarker('伊万：#L0042 你好'), null, 'only the end of the row counts');
  assert.equal(stripCueMarker('伊万：你好 ||| こんにちは #L0042'), '伊万：你好 ||| こんにちは');
  assert.equal(stripCueMarker('伊万：今年是 #2024'), '伊万：今年是 #2024');
  assert.equal(canWriteCueMarker('L0042'), true);
  assert.equal(canWriteCueMarker('start_a170b500'), false);
});

test('a story script with IDs reads exactly like the same script without them', () => {
  const marked = [
    '当前场景：海边 #L0099',
    '角色：伊万、马修',
    '【时间：夜晚】 #L0003',
    '伊万[生气|强]：你听过潜鸟吗？ ||| 潜鸟、聞いたことある？ #L0042',
    '',
    '马修：没有。 #L0007',
    '海浪声很大。'
  ].join('\n');
  const project = parseStoryScriptWithCueIds(marked);
  const plain = parseStoryScript(marked.replace(/ ?#L\d+/g, ''));
  const shape = p => p.lines.map(line => ({ speaker: speakerName(p, line), type: line.type, text: line.text, speech: line.speech, sceneTitle: line.sceneTitle }));
  assert.deepEqual(shape(project), shape(plain));
  assert.deepEqual(cueIds(project), ['L0003', 'L0042', 'L0007', undefined]);
  assert.equal(project.lines[0].text, '【时间：夜晚】', 'a bracketed narration row stays narration even with a colon inside');
  assert.equal(project.characters.some(character => character.name.startsWith('【')), false);
  assert.equal(project.lines[0].sceneTitle, '海边', 'an ID on a scene row is dropped, not kept in the title');
  assert.equal(project.lines[1].speech.textOverride, '潜鸟、聞いたことある？');
  assert.equal(project.cueIdsFromSource, true);

  const copied = parseStoryScriptWithCueIds('伊万：一 #L0005\n伊万：一 #L0005');
  assert.deepEqual(cueIds(copied), [undefined, undefined], 'an ID on two rows (a copied row) is kept by neither: they are found by their words');
  assert.equal(parseStoryScriptWithCueIds('伊万：一\n马修：二').cueIdsFromSource, undefined);
});

test('writing IDs back only touches voiced rows, keeps line endings and reads back the same', () => {
  const script = '当前场景：海边\r\n角色：伊万、马修\r\n\r\n伊万：你好 #L0001\r\n马修：嗯。\r\n【海浪声】';
  const project = normalizeReplayProject(parseStoryScriptWithCueIds(script));
  const ids = project.lines.filter(lineHasCueSlot).map(line => line.cueId);
  assert.deepEqual(ids, ['L0001', 'L0002', 'L0003']);
  const result = writeCueIdsIntoStoryScript(script, ids);
  assert.equal(result.aligned, true);
  assert.equal(result.written, 2);
  assert.equal(result.text, '当前场景：海边\r\n角色：伊万、马修\r\n\r\n伊万：你好 #L0001\r\n马修：嗯。 #L0002\r\n【海浪声】 #L0003');
  assert.deepEqual(cueIds(parseStoryScriptWithCueIds(result.text)), ids);
  assert.equal(writeCueIdsIntoStoryScript(result.text, ids).written, 0);
  assert.match(writeCueIdsIntoStoryScript(result.text.replace('#L0002', '#L0999'), ids).text, /马修：嗯。 #L0002\r\n/);
  const off = writeCueIdsIntoStoryScript(script, ids.slice(1));
  assert.equal(off.aligned, false);
  assert.equal(off.text, script);
  assert.equal(writeCueIdsIntoStoryScript('伊万：你好', ['start_a170b500']).text, '伊万：你好', 'IDs a row cannot carry are left out');
});

test('auto-detect sends a script that carries IDs to the story importer', () => {
  const script = '伊万：你好 #L0001\n马修：嗯。 #L0002\n伊万：走吧。 #L0003';
  const importer = createDefaultImporterRegistry().choose(script);
  assert.equal(importer.id, 'story-script');
  assert.equal(importer, StoryScriptCueImporter);
  const project = importer.parse(script, {});
  assert.deepEqual(cueIds(project), ['L0001', 'L0002', 'L0003']);
  assert.deepEqual(project.lines.map(line => line.text), ['你好', '嗯。', '走吧。']);
});

test('re-importing finds a line by its ID even after the wording changed', () => {
  const original = '伊万：你听过潜鸟吗？\n马修：没有。';
  const first = normalizeReplayProject(parseStoryScriptWithCueIds(original));
  const [ivan, matthew] = first.lines;
  Object.assign(ivan, { audioAssetId: 'voice-ivan', expression: 'angry', expressionMode: 'set' });
  const withIds = writeCueIdsIntoStoryScript(original, cueIds(first)).text;
  const edited = '马修：先说好。\n' + withIds.replace('你听过潜鸟吗？', '你听说过潜鸟的叫声吗？');
  const { project, report } = reimportScriptPreservingSetup(first, parseStoryScriptWithCueIds(edited));
  const kept = project.lines.find(line => line.text === '你听说过潜鸟的叫声吗？');
  assert.equal(kept.cueId, 'L0001');
  assert.equal(kept.id, ivan.id);
  assert.equal(kept.audioAssetId, 'voice-ivan');
  assert.equal(kept.expression, 'angry');
  assert.equal(project.lines.find(line => line.text === '没有。').cueId, matthew.cueId);
  assert.equal(project.lines.find(line => line.text === '先说好。').cueId, 'L0003', 'a new row gets a new ID, never an old one');
  assert.equal(report.matchedByCueId, 2);
  assert.equal(report.reusedLineAuthoring, 2);
});

test('a row copied with its ID and then edited: the voice stays with the copy that kept the words', () => {
  const first = normalizeReplayProject(parseStoryScriptWithCueIds('伊万：你听过潜鸟吗？\n马修：没有。'));
  Object.assign(first.lines[0], { audioAssetId: 'voice-ivan' });
  const withIds = writeCueIdsIntoStoryScript('伊万：你听过潜鸟吗？\n马修：没有。', cueIds(first)).text;
  const [row, rest] = [withIds.split('\n')[0], withIds.split('\n').slice(1).join('\n')];
  const edited = [row.replace('你听过潜鸟吗？', '你听说过潜鸟的叫声吗？'), row, rest].join('\n');
  const { project } = reimportScriptPreservingSetup(first, parseStoryScriptWithCueIds(edited));
  const kept = project.lines.find(line => line.text === '你听过潜鸟吗？'), changed = project.lines.find(line => line.text === '你听说过潜鸟的叫声吗？');
  assert.equal(kept.id, first.lines[0].id);
  assert.equal(kept.cueId, 'L0001');
  assert.equal(kept.audioAssetId, 'voice-ivan');
  assert.notEqual(changed.cueId, 'L0001');
  assert.equal(changed.audioAssetId ?? null, null, 'the edited copy is a new line without the old take');
});

test('the same ID on a row with another speaker keeps only the ID', () => {
  const first = normalizeReplayProject(parseStoryScriptWithCueIds('伊万：好的。'));
  Object.assign(first.lines[0], { audioAssetId: 'voice-ivan', expression: 'angry', expressionMode: 'set' });
  const { project } = reimportScriptPreservingSetup(first, parseStoryScriptWithCueIds('马修：好的。 #L0001'));
  assert.equal(project.lines[0].cueId, 'L0001');
  assert.equal(speakerName(project, project.lines[0]), '马修');
  assert.equal(project.lines[0].audioAssetId, null, 'Ivan\'s recording must not play for Matthew');
  assert.notEqual(project.lines[0].id, first.lines[0].id);
});

test('without IDs in the script, unchanged lines keep theirs and new lines get fresh ones', () => {
  const first = normalizeReplayProject(parseStoryScriptWithCueIds('A：one\nA：two'));
  const { project } = reimportScriptPreservingSetup(first, parseStoryScriptWithCueIds('A：zero\nA：one\nA：three'));
  assert.deepEqual(project.lines.map(line => [line.text, line.cueId]), [['zero', 'L0003'], ['one', 'L0001'], ['three', 'L0004']]);
});

test('a re-import ignores IDs an importer or normalize made up for the incoming copy', () => {
  const first = normalizeReplayProject(parseStoryScript('A：alpha\nA：beta'));
  const incoming = normalizeReplayProject(parseStoryScript('A：beta\nA：alpha'));
  assert.deepEqual(cueIds(incoming), ['L0001', 'L0002'], 'its own numbering says nothing about the current project');
  const { project, report } = reimportScriptPreservingSetup(first, incoming);
  assert.deepEqual(project.lines.map(line => [line.text, line.cueId]), [['beta', 'L0002'], ['alpha', 'L0001']]);
  assert.equal(report.matchedByCueId, 0);
});

test('duplicating a scene gives the copies new IDs; search finds a line by its ID', () => {
  const project = normalizeReplayProject(parseStoryScript('当前场景：海边\nA：one\nA：two'));
  duplicateOutlineGroup(project, 0, 'scene');
  ensureCueIds(project);
  assert.deepEqual(cueIds(project), ['L0001', 'L0002', 'L0003', 'L0004']);
  const hits = searchReplayLines(project, 'l0004');
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].fields, ['cue']);
});
