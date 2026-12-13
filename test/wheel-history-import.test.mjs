import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createProject, wheelEventFromHistoryRecord, appendWheelHistoryToProject } from '../dist/index.js';

// Export of the 恋综大逃杀 simulator (2026-09-08), trimmed to what the importer reads.
// Its history is Day 1's 一日情侣 as six draws the simulator migrated from its old
// version: titles "A → B", detail "一日情侣", and no aId / bId / eventId.
const archive = JSON.parse(await readFile(new URL('./fixtures/wheel-archive-legacy-draws.json', import.meta.url), 'utf8'));
const idOf = name => archive.chars.find(c => c.name === name).id;
const day1Pairs = [['费里西安诺', '阿尔弗雷德'], ['基尔伯特', '弗朗西斯'], ['亚瑟', '马修'], ['罗维诺', '王耀'], ['路德维西', '伊万'], ['本田菊', '安东尼奥']];

// The same day as the current simulator records a 批量分组 round.
const day1Grouping = {
  id: 'grouping-day1', type: 'grouping', timestamp: '2026-09-09T12:00:00.000Z', group: '主线', day: 1, round: 1,
  eventId: archive.events[0].id, title: '一日情侣：6 组',
  detail: day1Pairs.map((pair, i) => `第${i + 1}组：${pair.join(' × ')}`).join('；'), note: '',
  groups: day1Pairs.map(pair => pair.map(idOf)), bench: []
};

test('old-version draws find A, B and the event by name', () => {
  const project = createProject('wheel');
  const summary = appendWheelHistoryToProject(project, archive);
  assert.deepEqual([summary.imported, summary.skipped], [6, 0]);
  assert.deepEqual(project.lines.map(line => line.wheel.steps.map(s => s.resultLabel)), day1Pairs, 'oldest first, every pair found');
  const first = project.lines[0].wheel;
  assert.deepEqual(first.steps.map(s => s.resultId), [idOf('费里西安诺'), idOf('阿尔弗雷德')]);
  assert.deepEqual(first.steps.map(s => s.title), ['一日情侣 · A位', '一日情侣 · B位'], 'the event comes from the name in detail');
  assert.equal(first.steps[0].options.length, 12);
  assert.equal(first.steps[1].options.length, 11);
  assert.ok(!first.steps[1].options.some(o => o.id === idOf('费里西安诺')), 'B is drawn from everyone but A');
  assert.equal(first.metadata.idsFromTitle, true);
});

test('a draw whose names are not in chars is skipped, not guessed', () => {
  const unknown = { ...archive.history[0], id: 'unknown', title: '? → ?' };
  assert.equal(wheelEventFromHistoryRecord(archive, unknown), null);
});

test('a grouping round is one line that draws each person from those not yet placed', () => {
  const wheel = wheelEventFromHistoryRecord(archive, day1Grouping);
  assert.equal(wheel.mode, 'history');
  assert.deepEqual(wheel.steps.map(s => s.resultLabel), day1Pairs.flat().slice(0, 10), 'group order; the last pair is what is left');
  assert.deepEqual(wheel.steps.map(s => s.options.length), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  const placed = [];
  for (const step of wheel.steps) {
    assert.ok(step.options.every(o => !placed.includes(o.id)), 'nobody already placed is on the wheel');
    assert.ok(step.options.every(o => o.weight === 1), 'the simulator shuffles with equal odds');
    placed.push(step.resultId);
  }
  assert.equal(wheel.steps[0].title, '一日情侣 · 第 1 组');
  assert.equal(wheel.steps[1].title, '一日情侣 · 费里西安诺 的搭档');
  assert.equal(wheel.steps.at(-1).note, '剩下的 本田菊、安东尼奥 自动进入第 6 组');
  assert.deepEqual(wheel.metadata.groups, day1Grouping.groups);
  assert.deepEqual(wheel.metadata.bench, []);

  const project = createProject('wheel');
  const summary = appendWheelHistoryToProject(project, { ...archive, history: [day1Grouping] });
  assert.equal(summary.imported, 1);
  assert.equal(project.lines[0].text, '一日情侣：6 组：费里西安诺 × 阿尔弗雷德；基尔伯特 × 弗朗西斯；亚瑟 × 马修；罗维诺 × 王耀；路德维西 × 伊万；本田菊 × 安东尼奥');
  assert.equal(project.lines[0].wheel.source.recordType, 'grouping');
});

test('a grouping with a bench spins until only the benched are left; the dead and the deleted keep their seats', () => {
  const id = name => `id-${name}`;
  const roster = ['甲', '乙', '丙', '丁', '戊', '己', '庚'].map(name => ({ id: id(name), name, status: '存活' }));
  // Since the draw, 丙 died and 丁 was deleted from the roster.
  const later = { chars: roster.filter(c => c.name !== '丁').map(c => c.name === '丙' ? { ...c, status: '死亡' } : c), events: [], history: [] };
  const record = {
    id: 'grouping-trios', type: 'grouping', timestamp: '2026-09-10T12:00:00.000Z', group: '主线', day: 2, round: 1,
    eventId: 'deleted-event', title: '三人行：2 组',
    detail: '第1组：乙 × 甲 × 丙；第2组：丁 × 戊 × 己；轮空：庚', note: '',
    groups: [[id('乙'), id('甲'), id('丙')], [id('丁'), id('戊'), id('己')]], bench: [id('庚')]
  };
  const wheel = wheelEventFromHistoryRecord(later, record);
  assert.deepEqual(wheel.steps.map(s => s.resultLabel), ['乙', '甲', '丙', '丁', '戊', '己']);
  assert.deepEqual(wheel.steps.map(s => s.options.length), [7, 6, 5, 4, 3, 2]);
  assert.ok(wheel.steps[0].options.some(o => o.id === id('丙')), 'the pool is who took part then, not who is alive now');
  assert.equal(wheel.steps[3].options.find(o => o.id === id('丁')).label, '丁', 'a deleted character keeps the name from detail');
  assert.deepEqual(wheel.steps.slice(0, 3).map(s => s.title), ['三人行 · 第 1 组 · 第 1 人', '三人行 · 第 1 组 · 第 2 人', '三人行 · 第 1 组 · 第 3 人']);
  assert.equal(wheel.steps.at(-1).note, '剩下的 庚 轮空');
  assert.equal(wheel.metadata.summary, '乙 × 甲 × 丙；丁 × 戊 × 己；轮空：庚');

  // Replay快照版 traces the shuffle with its pools; when the trace matches the groups, its pools are used.
  const order = ['乙', '甲', '丙', '丁', '戊', '己', '庚'].map(id);
  const drawSteps = order.map((resultId, i) => ({
    phase: 'shuffle-order', resultId, withoutReplacement: true,
    candidates: order.slice(i).map(candidate => ({ id: candidate, label: candidate, weight: candidate === id('庚') ? 2 : 1 }))
  }));
  const traced = wheelEventFromHistoryRecord(later, { ...record, wheelSnapshot: { version: 1, kind: 'party-people', sourceSlot: 'grouping', drawSteps } });
  assert.equal(traced.steps[0].options.find(o => o.id === id('庚')).weight, 2);
  assert.equal(traced.steps[0].options.find(o => o.id === id('甲')).label, '甲', 'names still come from the roster');
  const mismatched = drawSteps.map((draw, i) => i === 0 ? { ...draw, resultId: id('甲') } : draw);
  const rebuilt = wheelEventFromHistoryRecord(later, { ...record, wheelSnapshot: { drawSteps: mismatched } });
  assert.ok(rebuilt.steps[0].options.every(o => o.weight === 1), 'a trace that disagrees with the groups is ignored');
});

test('暗盘 round-robin records never reach the video', () => {
  const secret = {
    id: 'rr-1', type: 'roundrobin', timestamp: '2026-09-09T13:00:00.000Z', group: '主线', day: 1, round: 2,
    eventId: 'secret', title: '暗盘：2 人已抽', detail: '甲 → 乙；乙 → 甲', note: '',
    results: [{ actorId: 'id-甲', targetId: 'id-乙' }, { actorId: 'id-乙', targetId: 'id-甲' }]
  };
  assert.equal(wheelEventFromHistoryRecord(archive, secret), null);
  const project = createProject('wheel');
  const summary = appendWheelHistoryToProject(project, { ...archive, history: [day1Grouping, secret] });
  assert.deepEqual([summary.imported, summary.skipped], [1, 1]);
  assert.ok(!project.lines.some(line => line.text.includes('暗盘')));
});
