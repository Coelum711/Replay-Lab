import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeReplayProject, readRpgMakerProject, parseRpgMakerProject, scanRpgMakerProject, planRpgMakerSync,
  rpgMakerMarkerEdits, applyRpgMakerMarkers, rpgMakerDataLayout, cueIdKey
} from '../dist/index.js';
import { sampleGame } from './helpers/rpgmaker-sample.mjs';

const imported = files => normalizeReplayProject(parseRpgMakerProject(files));
const keys = (...ids) => new Set(ids.map(cueIdKey));
const withChanges = (files, changes) => files.map(file => changes.find(change => change.path === file.path) ?? file);
const json = (files, name) => JSON.parse(files.find(file => file.path.endsWith(`/${name}`)).text);
const write = (project, files, voiced = new Set(), options) => {
  const plan = planRpgMakerSync(project, scanRpgMakerProject(files));
  const edits = rpgMakerMarkerEdits(plan, voiced, options);
  return { plan, edits, changes: applyRpgMakerMarkers(files, edits) };
};

/** One map, one event per 显示文字: `[speaker, text]` pairs (speaker '' = narrator), in order. */
function oneMap(blocks, { markers = {} } = {}) {
  const events = [null, ...blocks.map(([speaker, text], n) => ({ id: n + 1, name: `EV${n + 1}`, note: '', pages: [{ list: [
    ...(markers[n] ? [{ code: 108, indent: 0, parameters: [markers[n]] }] : []),
    { code: 101, indent: 0, parameters: ['', 0, 0, 2, speaker] }, { code: 401, indent: 0, parameters: [text] }, { code: 0, indent: 0, parameters: [] }
  ] }], x: n, y: 0 }))];
  return [
    { path: 'G/data/System.json', text: JSON.stringify({ gameTitle: '门' }) },
    { path: 'G/data/MapInfos.json', text: JSON.stringify([null, { id: 1, name: '走廊', order: 1 }]) },
    { path: 'G/data/Map001.json', text: rpgMakerDataLayout({ autoplayBgm: false, width: 3, data: [0, 0, 0], events }, true) }
  ];
}

test('the first write-back marks every 显示文字 above itself, and importing the result keeps every ID', () => {
  const files = sampleGame();
  const project = imported(files);
  const fisher = project.lines[1];
  const { plan, edits, changes } = write(project, files, keys(fisher.cueId, 'L0042'));
  assert.deepEqual(plan.rows.map(row => [row.id, row.status]), [['L0043', 'text'], ['L0044', 'text'], ['L0045', 'text'], ['L0042', 'id'], ['L0046', 'text'], ['L0047', 'text']]);
  assert.equal(plan.blocks, 6);
  assert.equal(plan.unmatched, 0);
  assert.deepEqual(edits.map(edit => [edit.marker, edit.change]), [['<line:L0043>', 'insert'], ['<voice:L0044>', 'insert'], ['<line:L0045>', 'insert'], ['<line:L0046>', 'insert'], ['<line:L0047>', 'insert']], 'L0042 is already marked <voice:L0042>');
  assert.deepEqual(changes.map(change => [change.path, change.inserted, change.updated]), [['MyGame/data/Map002.json', 2, 0], ['MyGame/data/Map001.json', 1, 0], ['MyGame/data/CommonEvents.json', 1, 0], ['MyGame/data/Troops.json', 1, 0]]);

  const next = withChanges(files, changes);
  const beach = json(next, 'Map002.json');
  assert.deepEqual(beach.events[2].pages[0].list.slice(0, 2), [{ code: 108, indent: 0, parameters: ['<voice:L0044>'] }, { code: 101, indent: 0, parameters: ['People1', 3, 0, 2] }]);
  const village = json(next, 'Map001.json').events[1].pages[0].list;
  assert.deepEqual(village[0], { code: 108, indent: 0, parameters: ['<line:L0045>'] });
  assert.deepEqual(village.slice(6, 8).map(command => command.code), [108, 101], 'the marked line inside the choice is left as it was');
  assert.equal(village[6].parameters[0], '<voice:L0042>');

  assert.deepEqual(parseRpgMakerProject(next).lines.map(line => line.cueId), project.lines.map(line => line.cueId), 'importing again finds every line by its marker');
  const again = write(project, next, keys(fisher.cueId, 'L0042'));
  assert.deepEqual(again.plan.rows.map(row => row.status), ['id', 'id', 'id', 'id', 'id', 'id']);
  assert.deepEqual(again.changes, [], 'writing back again changes nothing');
  const unvoiced = write(project, next, keys('L0042'));
  assert.deepEqual(unvoiced.edits.map(edit => [edit.marker, edit.change]), [['<line:L0044>', 'update']], 'a line whose voice is not exported any more gets <line:…>, so nothing tries to play a missing file');
});

test('only the places tagged <ReplayLab> are read and written', () => {
  const files = sampleGame({ tags: { beachEvent: true } });
  const all = imported(sampleGame());
  const { plan, changes } = write(all, files);
  assert.deepEqual(plan.scope.maps, ['海边']);
  assert.deepEqual(plan.rows.map(row => row.status), ['text', 'text', 'missing', 'missing', 'missing', 'missing']);
  assert.deepEqual(changes.map(change => change.path), ['MyGame/data/Map002.json']);
});

test('the same words several times: in order when both sides have as many, by the lines around them otherwise, and never by guess', () => {
  const doors = oneMap([['', '门锁着。'], ['伊万', '你好。'], ['', '门锁着。']]);
  const project = imported(doors);
  assert.deepEqual(write(project, doors).plan.rows.map(row => row.status), ['text', 'text', 'text']);

  // A third door after the others in RPG Maker, before writing back: the first door is told by what follows it,
  // the second could be either of the last two.
  const more = oneMap([['', '门锁着。'], ['伊万', '你好。'], ['', '门锁着。'], ['', '门锁着。']]);
  const { plan, edits } = write(project, more);
  assert.deepEqual(plan.rows.map(row => [row.status, row.block?.item ?? null, row.candidates ?? null]), [['context', 1, null], ['text', 2, null], ['ambiguous', null, 2]]);
  assert.equal(edits.length, 2, 'the unsure line is listed, not marked');
  assert.equal(plan.unmatched, 2);

  // The same words by two speakers swapped places in RPG Maker: each keeps its own speaker.
  const both = oneMap([['伊万', '是。'], ['马修', '是。']]);
  const pair = imported(both);
  const swapped = write(pair, oneMap([['马修', '是。'], ['伊万', '是。']])).plan.rows;
  assert.deepEqual(swapped.map(row => [row.character, row.block.item]), [['伊万', 2], ['马修', 1]]);
});

test('a copied event takes a marker of its own; another project\'s marker is only replaced when asked', () => {
  const copied = oneMap([['伊万', '出发吧。'], ['伊万', '出发吧。']], { markers: { 0: '<voice:L0007>', 1: '<voice:L0007>' } });
  const project = imported(copied);
  assert.deepEqual(project.lines.map(line => line.cueId), ['L0007', 'L0008'], 'importing gives the copy an ID of its own');
  const { plan, edits } = write(project, copied, keys('L0007'));
  assert.deepEqual(plan.rows.map(row => [row.id, row.status, row.markedAs ?? null]), [['L0007', 'id', null], ['L0008', 'text', 'L0007']]);
  assert.deepEqual(edits.map(edit => [edit.marker, edit.change]), [['<line:L0008>', 'update']]);

  const other = oneMap([['伊万', '你好。'], ['马修', '再见。'], ['马修', '晚安。']], { markers: { 0: '<voice:EP2_0003>', 2: '<line:EP2_0009>' } });
  const mine = imported(oneMap([['伊万', '你好。'], ['马修', '再见。']]));
  const plain = write(mine, other);
  assert.deepEqual(plain.plan.rows.map(row => [row.status, row.markedAs ?? null]), [['taken', 'EP2_0003'], ['text', null]]);
  assert.deepEqual(plain.plan.stale.map(block => block.marker.id), ['EP2_0009'], 'a marker nothing here matches is reported and left alone');
  assert.deepEqual(plain.edits.map(edit => edit.marker), ['<line:L0002>'], 'another project\'s 显示文字 is not taken over');
  const replaced = write(mine, other, new Set(), { replaceTaken: true });
  assert.deepEqual(replaced.edits.map(edit => [edit.marker, edit.change]), [['<line:L0001>', 'update'], ['<line:L0002>', 'insert']]);
});

test('another Replay Lab project numbering from L0001 in the same game: its markers are not taken as this project\'s', () => {
  // 第一话 was written back already; 第二话 is a project of its own, also numbered from L0001.
  const game = oneMap([['伊万', '你好。'], ['马修', '再见。'], ['伊万', '早上好。'], ['马修', '走吧。']], { markers: { 0: '<voice:L0001>', 1: '<voice:L0002>' } });
  const second = imported(oneMap([['伊万', '早上好。'], ['马修', '走吧。']]));
  assert.deepEqual(second.lines.map(line => line.cueId), ['L0001', 'L0002']);
  const { plan, edits } = write(second, game, keys('L0001', 'L0002'));
  assert.deepEqual(plan.rows.map(row => [row.id, row.status, row.block.item]), [['L0001', 'text', 3], ['L0002', 'text', 4]]);
  assert.deepEqual(plan.suspect.map(block => block.marker.id), ['L0001', 'L0002']);
  assert.deepEqual(edits.map(edit => [edit.block.item, edit.marker, edit.change]), [[3, '<voice:L0001>', 'insert'], [4, '<voice:L0002>', 'insert']], '第一话\'s markers stay as they are');

  // Edited in RPG Maker with nothing else holding the old words: still this project's line, by its ID.
  const edited = oneMap([['伊万', '早安。']], { markers: { 0: '<voice:L0001>' } });
  const own = planRpgMakerSync(imported(oneMap([['伊万', '早上好。']])), scanRpgMakerProject(edited));
  assert.deepEqual(own.rows.map(row => [row.status, row.textDiffers ?? false]), [['id', true]]);
  assert.deepEqual(own.suspect, []);
});

test('a line found by its ID with other words in RPG Maker is flagged; a selection still respects the other lines', () => {
  const files = sampleGame();
  const project = imported(files);
  const marked = withChanges(files, write(project, files).changes);
  const edited = withChanges(marked, sampleGame({ elder: '欢迎来到海边村庄。' }).filter(file => file.path.endsWith('Map001.json')).map(file => {
    const map = JSON.parse(file.text);
    map.events[1].pages[0].list.unshift({ code: 108, indent: 0, parameters: ['<line:L0045>'] });
    return { path: file.path, text: JSON.stringify(map) };
  }));
  const plan = planRpgMakerSync(project, scanRpgMakerProject(edited));
  assert.deepEqual(plan.rows.filter(row => row.textDiffers).map(row => row.id), ['L0045']);

  const twins = oneMap([['伊万', '好的。'], ['伊万', '好的。']]);
  const pair = imported(twins);
  const second = planRpgMakerSync(pair, scanRpgMakerProject(twins), [pair.lines[1]]);
  assert.deepEqual(second.rows.map(row => [row.id, row.block.item]), [['L0002', 2]], 'the selected copy keeps its own place');
});

test('only the changed events are rewritten; everything else in the file stays byte for byte', () => {
  const doors = oneMap([['', '门锁着。'], ['伊万', '你好。'], ['', '门锁着。']]);
  const crlf = doors.map(file => file.path.endsWith('Map001.json') ? { ...file, text: '\uFEFF' + file.text.replace(/\n/g, '\r\n') } : file);
  const project = imported(crlf);
  project.lines[1].cueId = 'L0002';
  const map = crlf.find(file => file.path.endsWith('Map001.json'));
  const marked = applyRpgMakerMarkers(crlf, rpgMakerMarkerEdits(planRpgMakerSync(project, scanRpgMakerProject(crlf), [project.lines[1]]), new Set()))[0];
  assert.ok(marked.text.startsWith('\uFEFF{\r\n'), 'byte order mark and CRLF kept');
  const before = map.text.split('\r\n'), after = marked.text.split('\r\n');
  assert.equal(after.length, before.length);
  assert.deepEqual(after.map((row, n) => row === before[n] ? null : n).filter(n => n !== null), [before.findIndex(row => row.includes('你好。'))], 'one line, the event that changed');
  assert.match(after.find(row => row.includes('你好。')), /^\{"id":2,.*"list":\[\{"code":108,"indent":0,"parameters":\["<line:L0002>"\]\},\{"code":101/);

  const pretty = doors.map(file => file.path.endsWith('Map001.json') ? { ...file, text: JSON.stringify(JSON.parse(file.text), null, 2) } : file);
  const whole = applyRpgMakerMarkers(pretty, rpgMakerMarkerEdits(planRpgMakerSync(project, scanRpgMakerProject(pretty)), new Set()))[0];
  assert.deepEqual(whole.text.split('\n').slice(0, 4), ['{', '"autoplayBgm":false,"width":3,', '"data":[0,0,0],', '"events":['], 'a file laid out another way is written whole, in RPG Maker\'s layout');
  assert.equal(JSON.parse(whole.text).events[3].pages[0].list[0].parameters[0], '<line:L0003>');
});

test('a 显示文字 that moved after it was read is an error, not a guess', () => {
  const files = sampleGame();
  const project = imported(files);
  const edits = rpgMakerMarkerEdits(planRpgMakerSync(project, scanRpgMakerProject(files)), new Set());
  const moved = files.map(file => {
    if (!file.path.endsWith('Map002.json')) return file;
    const map = JSON.parse(file.text);
    map.events[1].pages[0].list.unshift({ code: 230, indent: 0, parameters: [60] });
    return { path: file.path, text: JSON.stringify(map) };
  });
  assert.throws(() => applyRpgMakerMarkers(moved, edits), /Map002\.json 在读取之后变了/);
});

test('readRpgMakerProject still reads what the scanner sees', () => {
  const { project, scope } = readRpgMakerProject(sampleGame({ tags: { innComment: true } }));
  assert.deepEqual(project.lines.map(line => line.text), ['晚安。']);
  assert.deepEqual(scope, { tagged: true, maps: [], commonEvents: ['旅店'], troops: [] });
  const scan = scanRpgMakerProject(sampleGame());
  assert.deepEqual(scan.blocks.map(block => [block.file, block.item, block.path.join('.'), block.index, block.indent, block.speaker, block.marker?.id ?? null]), [
    ['Map002.json', 1, 'events.1.pages.0.list', 0, 0, '', null],
    ['Map002.json', 2, 'events.2.pages.0.list', 0, 0, 'People1-4', null],
    ['Map001.json', 1, 'events.1.pages.0.list', 0, 0, '村长', null],
    ['Map001.json', 1, 'events.1.pages.0.list', 6, 1, 'リード', 'L0042'],
    ['CommonEvents.json', 1, '1.list', 0, 0, 'プリシア', null],
    ['Troops.json', 1, '1.pages.0.list', 0, 0, '史莱姆', null]
  ]);
});
