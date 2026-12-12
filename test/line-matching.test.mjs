import test from 'node:test';
import assert from 'node:assert/strict';
import { matchText, allowedEdits, editDistanceWithin, lineLikeness, pairMutualBest, longestOrderedRun } from '../dist/index.js';

test('lines are compared by their words: tags, punctuation, spaces and case do not count', () => {
  assert.equal(matchText('{抖}你好啊！{/抖}'), '你好啊');
  assert.equal(matchText('Hello, World…'), 'helloworld');
  assert.equal(matchText('……！？'), '');
  assert.equal(matchText('ＡＢＣ　１２'), 'abc12', 'full-width forms fold to the same letters');
});

test('a line may differ by at most a quarter of its characters, so short lines must match exactly', () => {
  const like = (a, b) => lineLikeness(matchText(a), matchText(b)) > 0;
  assert.equal(like('好啊', '是的'), false);
  assert.equal(like('好啊', '好的'), false, 'two characters: no edits allowed');
  assert.equal(like('嗯', '啊'), false);
  assert.equal(like('你听过潜鸟吗？', '你听说过潜鸟吗？'), true);
  assert.equal(like('我知道了', '我知道啦'), true);
  assert.equal(like('我知道了', '我不知道'), false);
  assert.equal(like('你先走吧', '你先别走'), false);
  assert.equal(like('我觉得可行', '我觉得不可行'), true, 'the blind spot: edit distance cannot see meaning, so these get flagged 文字改过');
  assert.equal(like('old wording', 'new wording'), false);
  assert.equal(lineLikeness('好啊', '好啊'), 0, 'identical lines are for the exact passes, never guessed here');
  assert.equal(allowedEdits('一二三四五六七八', '一'), 2);
  assert.equal(editDistanceWithin('abcdef', 'abcxyz', 2), Infinity, 'gives up as soon as the limit is passed');
  assert.equal(editDistanceWithin('', 'ab', 1), Infinity);
  assert.equal(editDistanceWithin('kitten', 'sitting', 3), 3);
});

test('a pair only counts when each side is the other\'s single best candidate, and pairs never cross', () => {
  assert.deepEqual(pairMutualBest([{ incoming: 0, existing: 0, score: 0.8 }, { incoming: 0, existing: 1, score: 0.8 }]), [], 'a tie means not sure');
  assert.deepEqual(pairMutualBest([{ incoming: 0, existing: 5, score: 0.9 }, { incoming: 1, existing: 5, score: 0.9 }]), [], 'two lines wanting the same old line');
  assert.deepEqual(pairMutualBest([{ incoming: 0, existing: 0, score: 0.9 }, { incoming: 0, existing: 1, score: 0.7 }, { incoming: 1, existing: 1, score: 0.8 }]).map(p => [p.incoming, p.existing]), [[0, 0], [1, 1]]);
  assert.deepEqual(pairMutualBest([{ incoming: 0, existing: 1, score: 0.9 }, { incoming: 1, existing: 0, score: 0.9 }]).map(p => [p.incoming, p.existing]).length, 1, 'crossing pairs are cut back to an ordered run');
  assert.deepEqual(longestOrderedRun([{ incoming: 0, existing: 3 }, { incoming: 1, existing: 1 }, { incoming: 2, existing: 2 }, { incoming: 3, existing: 4 }]).map(p => p.existing), [1, 2, 4]);
});
