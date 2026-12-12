import test from 'node:test';
import assert from 'node:assert/strict';
import { removeStageActorForward } from '../dist/editor/stage.js';

const row = (speakerId, stageIds, extra = {}) => ({ type: 'dialogue', speakerId, stageMode: 'custom', stageIds: [...stageIds], stagePositions: Object.fromEntries(stageIds.map(id => [id, 'auto'])), stageTransforms: {}, ...extra });

test('removing an actor also clears them from the following hand-arranged rows', () => {
  const lines = [row('a', ['a', 'b', 'c']), row('a', ['a', 'b', 'c']), row('c', ['a', 'b', 'c']), row('a', ['a', 'b'])];
  assert.equal(removeStageActorForward(lines, 0, 'b'), 3);
  assert.deepEqual(lines.map(l => l.stageIds), [['a', 'b', 'c'], ['a', 'c'], ['a', 'c'], ['a']]);
  assert.equal('b' in lines[1].stagePositions, false);
});

test('stops when the actor speaks, is brought in, or a new scene starts', () => {
  const speaks = [row('a', ['a', 'b']), row('a', ['a', 'b']), row('b', ['a', 'b']), row('a', ['a', 'b'])];
  assert.equal(removeStageActorForward(speaks, 0, 'b'), 1);
  assert.deepEqual(speaks[3].stageIds, ['a', 'b']);
  const scene = [row('a', ['a', 'b']), row('a', ['a', 'b'], { sceneTitle: '新场景' })];
  assert.equal(removeStageActorForward(scene, 0, 'b'), 0);
  const enter = [row('a', ['a', 'b']), row('a', ['a', 'b'], { scene: { enterIds: ['b'] } })];
  assert.equal(removeStageActorForward(enter, 0, 'b'), 0);
});

test('automatic rows are skipped and a row without the actor ends the stretch', () => {
  const lines = [row('a', ['a', 'b']), { type: 'dialogue', speakerId: 'a', stageMode: 'auto' }, row('a', ['a']), row('a', ['a', 'b'])];
  assert.equal(removeStageActorForward(lines, 0, 'b'), 0);
  assert.deepEqual(lines[3].stageIds, ['a', 'b']);
});
