import test from 'node:test';
import assert from 'node:assert/strict';
import { StoryScriptImporter, parseDirectorCommand, formatDirectorCommand, compilePerformance, createLine, syncDirectorCommandLine, blockerAt } from '../dist/index.js';
import { portraitLookStyle, drawWeather, drawHologramScanlines } from '../dist/renderers/stage-fx.js';
import { readFileSync } from 'node:fs';

const project = () => StoryScriptImporter.parse('亚瑟：一\n王耀：二\n亚瑟：三', { title: 't' });
function withCommands(p, at, texts) {
  const lines = texts.map(text => { const line = createLine(p, 'Director', text, 'command'); syncDirectorCommandLine(p, line); return line; });
  p.lines.splice(at, 0, ...lines);
  return p;
}

test('weather, blocker, monologue, location and look parse and round-trip', () => {
  const p = project();
  const parse = text => parseDirectorCommand(p, text);
  assert.equal(parse('/weather 雨 强').command.value, 'rain 1');
  assert.equal(parse('/天气 雪').command.value, 'snow 0.7');
  assert.equal(parse('/weather 无').command.value, 'none');
  assert.match(parse('/weather 冰雹').error, /可用/);
  assert.deepEqual(parse('/blocker 黑 0.5 1').command, { kind: 'blocker', value: '#000000 0.5', duration: 1 });
  assert.deepEqual(parse('/blocker 无 0.8').command, { kind: 'blocker', value: 'none 0', duration: 0.8 });
  assert.match(parse('/blocker 黑 2').error, /blocker/);
  assert.equal(parse('/monologue').command.value, 'on');
  assert.equal(parse('/独白 关').command.value, 'off');
  assert.deepEqual(parse('/location 旧城区 "深夜 23:40" 3').command, { kind: 'location', value: '旧城区', target: '深夜 23:40', duration: 3 });
  assert.equal(parse('/look 亚瑟 剪影').command.value, 'silhouette');
  assert.match(parse('/look 亚瑟 透明').error, /未知外观/);
  for (const text of ['/weather 雨 1', '/blocker #000000 0.5 1', '/blocker 无 0.8', '/monologue 关', '/location 旧城区 "深夜 23:40" 3', '/look 亚瑟 全息']) {
    const command = parse(text).command;
    assert.deepEqual(parse(formatDirectorCommand(p, command)).command, command, text);
  }
});

test('held effects carry across following lines until changed', () => {
  const p = withCommands(project(), 0, ['/weather 雪', '/look 亚瑟 剪影', '/monologue 开', '/location 雪山 "清晨" 3']);
  withCommands(p, 6, ['/weather 无', '/look 亚瑟 正常', '/monologue 关']);
  const perf = compilePerformance(p);
  const text = perf.lines.filter(line => line.type !== 'command');
  assert.equal(text[0].weather.kind, 'snow');
  assert.equal(text[1].weather.since, text[0].weather.since, 'particles keep flowing instead of restarting');
  assert.equal(text[0].looks[p.characters.find(c => c.name === '亚瑟').id], 'silhouette');
  assert.equal(text[0].monologue, true);
  assert.ok(text[0].locations?.length, 'place caption overlaps the first line');
  assert.equal(text[2].weather, undefined);
  assert.equal(text[2].looks, undefined);
  assert.equal(text[2].monologue, undefined);
});

test('blocker fades in, holds, then fades out and is dropped', () => {
  const p = withCommands(project(), 0, ['/blocker 黑 1 1']);
  withCommands(p, 2, ['/blocker 无 0.5']);
  const perf = compilePerformance(p);
  const [fadeIn, first, fadeOut, second] = perf.lines;
  assert.equal(fadeIn.duration, 1, 'the fade pauses the script like /flash');
  assert.equal(blockerAt(fadeIn.blocker, fadeIn.start).alpha, 0);
  assert.equal(blockerAt(first.blocker, first.start).alpha, 1);
  assert.equal(fadeOut.duration, 0.5);
  assert.ok(blockerAt(fadeOut.blocker, fadeOut.start + 0.25).alpha < 1);
  assert.equal(second.blocker, undefined);
});

test('portrait looks map to canvas filters', () => {
  assert.equal(portraitLookStyle('silhouette', 0).filter, 'brightness(0)');
  assert.match(portraitLookStyle('hologram', 1).filter, /hue-rotate/);
  assert.equal(portraitLookStyle(undefined, 0), null);
});

/** A canvas stand-in that records every drawing call, so two renders can be compared. */
function recordingContext() {
  const calls = [];
  const gradient = { addColorStop: (...args) => calls.push(['stop', ...args]) };
  const target = { calls, globalAlpha: 1, globalCompositeOperation: 'source-over' };
  return new Proxy(target, {
    get(obj, key) {
      if (key in obj) return obj[key];
      if (key === 'createRadialGradient' || key === 'createLinearGradient') return (...args) => { calls.push([key, ...args]); return gradient; };
      return (...args) => calls.push([key, ...args]);
    },
    set(obj, key, value) { obj[key] = value; calls.push(['set', key, value === gradient ? 'gradient' : value]); return true; }
  });
}

test('weather particles are a pure function of time, so preview and export match', () => {
  for (const kind of ['rain', 'snow', 'blizzard', 'embers', 'dust', 'stars', 'smoke']) {
    const weather = { kind, intensity: 0.8, since: 2 };
    const a = recordingContext(), b = recordingContext(), later = recordingContext();
    drawWeather(a, weather, 5.25, 1280, 720);
    drawWeather(b, weather, 5.25, 1280, 720);
    drawWeather(later, weather, 5.5, 1280, 720);
    assert.ok(a.calls.length > 10, `${kind} draws something`);
    assert.deepEqual(a.calls, b.calls, `${kind} renders the same frame twice`);
    assert.notDeepEqual(a.calls, later.calls, `${kind} moves over time`);
  }
  const before = recordingContext();
  drawWeather(before, { kind: 'rain', intensity: 1, since: 3 }, 2, 1280, 720);
  assert.equal(before.calls.filter(call => call[0] === 'stroke').length, 0, 'nothing before the weather starts');
});

test('hologram scanlines only paint over the figure', () => {
  const ctx = recordingContext();
  drawHologramScanlines(ctx, 1, 1280, 720);
  assert.ok(ctx.calls.some(call => call[0] === 'set' && call[1] === 'globalCompositeOperation' && call[2] === 'source-atop'));
  assert.ok(ctx.calls.filter(call => call[0] === 'fillRect').length > 100);
});

test('animation workbench and studio know the new commands', () => {
  const workbench = readFileSync(new URL('../web/animation-workbench.js', import.meta.url), 'utf8');
  const studio = readFileSync(new URL('../web/studio.html', import.meta.url), 'utf8');
  for (const [kind, label] of [['weather', '天气'], ['blocker', '遮罩'], ['monologue', '独白'], ['location', '地点'], ['look', '外观']]) {
    assert.match(workbench, new RegExp(`${kind}: '${label}'`));
    assert.match(studio, new RegExp(`data-insert-command="${kind}" title="[^"]+">${label}<`));
  }
});
