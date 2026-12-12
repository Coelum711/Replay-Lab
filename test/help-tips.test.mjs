import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const studioHtml = await readFile(new URL('../web/studio.html', import.meta.url), 'utf8');
const voiceHtml = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');

test('every circled i has a short guide, and every guide has its i', async () => {
  const { HELP } = await import('../web/help-tips.js');
  const used = new Set([...(studioHtml + voiceHtml).matchAll(/data-help="([^"]+)"/g)].map(match => match[1]));
  assert.deepEqual([...used].sort(), Object.keys(HELP).sort());
  for (const [key, guide] of Object.entries(HELP)) {
    assert.ok(guide.title && guide.steps.length >= 2 && guide.steps.length <= 5, key);
    for (const step of guide.steps) assert.ok(step.length <= 100, `${key}: keep it short — ${step}`);
  }
  assert.equal((studioHtml.match(/class="help-tip"/g) || []).length, new Set([...studioHtml.matchAll(/data-help="([^"]+)"/g)].map(match => match[1])).size, 'one i per guide in Studio');
});

test('the guide floats beside its i, never blocks the page, and closes on a second click, outside click or Esc', async () => {
  const dom = new JSDOM(`<!doctype html><body>
    <label><input id="box" type="checkbox"><span>把台词 ID 写回台本<button type="button" class="help-tip" data-help="cue-ids" aria-label="怎么用：台词 ID">i</button></span></label>
    <div class="row"><strong>配音包</strong><button type="button" class="help-tip" data-help="voice-pack" aria-label="怎么用：配音包">i</button></div>
    <p id="elsewhere">别处</p></body>`);
  const { document: doc, KeyboardEvent, MouseEvent } = dom.window;
  const { installHelpTips } = await import('../web/help-tips.js');
  const tips = installHelpTips(doc);
  assert.equal(installHelpTips(doc), tips, 'installing twice is harmless');
  const [cue, pack] = doc.querySelectorAll('[data-help]'), panel = doc.getElementById('helpPop');
  assert.equal(panel.hidden, true);
  cue.click();
  assert.equal(panel.hidden, false);
  assert.equal(panel.getAttribute('aria-modal'), 'false');
  assert.equal(panel.querySelector('strong').textContent, '台词 ID');
  assert.ok(panel.querySelectorAll('li').length >= 2);
  assert.equal(cue.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.getElementById('box').checked, false, 'the i inside a label does not tick the box');
  pack.click();
  assert.equal(panel.querySelector('strong').textContent, '导出配音包', 'another i switches the guide');
  assert.equal(cue.getAttribute('aria-expanded'), 'false');
  pack.click();
  assert.equal(panel.hidden, true, 'the same i closes it');
  pack.click();
  panel.querySelector('li').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  assert.equal(panel.hidden, false, 'clicking inside the guide keeps it open (e.g. to select text)');
  doc.getElementById('elsewhere').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  assert.equal(panel.hidden, true, 'a click elsewhere closes it');
  cue.click();
  doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(panel.hidden, true);
  assert.equal(doc.activeElement, cue, 'Esc returns focus to the i');
});
