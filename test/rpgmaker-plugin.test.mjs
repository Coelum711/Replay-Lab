import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { RPGMAKER_PLUGIN, RpgMakerProjects, rpgMakerPluginEnabled, rpgMakerVoicePlugin } from '../desktop/rpgmaker.mjs';
import { gameFolder } from './helpers/rpgmaker-sample.mjs';

const source = await fs.readFile(new URL('../desktop/engines/rpgmaker/ReplayLabVoice.js', import.meta.url), 'utf8');

/**
 * Just enough of RPG Maker to run the plugin. MZ: command101(params) returns true once the message
 * is shown; MV: command101() moves past the text itself and always returns false. Both leave the
 * message busy until Window_Message.terminateMessage clears it.
 */
function runtime({ engine = 'MZ', params = {} } = {}) {
  const audios = [];
  // MV: a WebAudio's loader retries, then shows the load error and stops the game (rpg_core.js).
  const halted = [];
  const ResourceHandler = engine === 'MV' ? {
    createLoader(url, retry, resign) { let tries = 0; return () => { if (tries++ < 3) return retry(); if (resign) resign(); halted.push(url); }; }
  } : undefined;
  function WebAudio(url) {
    this.url = url; this.volume = 1; this.playing = false; this.stopped = false; audios.push(this);
    if (ResourceHandler) this._loader = ResourceHandler.createLoader(url, () => {}, () => { this._hasError = true; });
  }
  WebAudio.prototype.play = function (loop, offset) { this.playing = true; this.loop = loop; this.offset = offset; };
  WebAudio.prototype.stop = function () { this.playing = false; this.stopped = true; };
  if (engine === 'MZ') WebAudio.prototype.destroy = function () { this.stop(); this.destroyed = true; };
  const $gameMessage = { texts: [], isBusy() { return this.texts.length > 0; }, add(text) { this.texts.push(text); }, clear() { this.texts = []; } };
  function Game_Interpreter(list) { this._list = list; this._index = 0; }
  Game_Interpreter.prototype.nextEventCode = function () { const command = this._list[this._index + 1]; return command ? command.code : 0; };
  Game_Interpreter.prototype.currentCommand = function () { return this._list[this._index]; };
  Game_Interpreter.prototype.command101 = engine === 'MZ'
    ? function () { if ($gameMessage.isBusy()) return false; while (this.nextEventCode() === 401) { this._index++; $gameMessage.add(this.currentCommand().parameters[0]); } return true; }
    : function () { if (!$gameMessage.isBusy()) { while (this.nextEventCode() === 401) { this._index++; $gameMessage.add(this.currentCommand().parameters[0]); } this._index++; } return false; };
  function Window_Message() {}
  Window_Message.prototype.terminateMessage = function () { $gameMessage.clear(); };
  const AudioManager = { stopped: 0, stopAll() { this.stopped += 1; } };
  const ConfigManager = {
    bgmVolume: 100,
    makeData() { return { bgmVolume: this.bgmVolume }; },
    applyData(config) { this.bgmVolume = this.readVolume(config, 'bgmVolume'); },
    readVolume(config, name) { return name in config ? Math.max(0, Math.min(100, Number(config[name]))) : 100; }
  };
  function Window_Options() { this.commands = []; }
  Window_Options.prototype.addCommand = function (name, symbol) { this.commands.push([name, symbol]); };
  Window_Options.prototype.addVolumeOptions = function () { this.addCommand('BGM 音量', 'bgmVolume'); };
  function Scene_Options() {}
  if (engine === 'MZ') Scene_Options.prototype.maxCommands = function () { return 7; };
  const window = {};
  vm.runInContext(source, vm.createContext({ window, WebAudio, ...(ResourceHandler ? { ResourceHandler } : {}), $gameMessage, Game_Interpreter, Window_Message, AudioManager, ConfigManager, Window_Options, Scene_Options, PluginManager: { parameters: name => name === 'ReplayLabVoice' ? params : {} } }), { filename: 'ReplayLabVoice.js' });
  const message = new Window_Message();
  /** Shows the 显示文字 at `at` as the interpreter would; returns what command101 returned. */
  const show = (interpreter, at) => { interpreter._index = at; return interpreter.command101(interpreter._list[at].parameters); };
  return { audios, halted, ResourceHandler, window, $gameMessage, Game_Interpreter, AudioManager, ConfigManager, Window_Options, Scene_Options, show, advance: () => message.terminateMessage() };
}

const text = (words, marker) => [
  ...(marker ? [{ code: 108, indent: 0, parameters: [marker] }] : []),
  { code: 101, indent: 0, parameters: ['', 0, 0, 2, ''] },
  { code: 401, indent: 0, parameters: [words] }
];
const list = [...text('一', '<voice:L0001>'), ...text('二', '<line:L0002>'), ...text('三'), ...text('四', ' <voice:E2_0004> '), { code: 0, indent: 0, parameters: [] }];
const at = words => list.findIndex((command, i) => command.code === 101 && list[i + 1].parameters[0] === words);

for (const engine of ['MZ', 'MV']) {
  test(`${engine}: a 显示文字 marked <voice:ID> plays audio/voice/ID.ogg; <line:ID> and unmarked ones play nothing`, () => {
    const rt = runtime({ engine }), interpreter = new rt.Game_Interpreter(list);
    assert.equal(rt.show(interpreter, at('一')), engine === 'MZ');
    assert.deepEqual(rt.audios.map(audio => [audio.url, audio.playing, audio.volume, audio.loop]), [['audio/voice/L0001.ogg', true, 1, false]]);
    rt.advance();
    assert.equal(rt.audios[0].playing, false, 'turning the page stops the voice');
    assert.equal(rt.audios[0].destroyed, engine === 'MZ' ? true : undefined, 'MZ frees its decoder');
    rt.show(interpreter, at('二')); rt.advance();
    rt.show(interpreter, at('三')); rt.advance();
    assert.equal(rt.audios.length, 1, '<line:ID> and no marker: no file is asked for');

    rt.$gameMessage.add('还开着的上一页');
    rt.show(interpreter, at('四'));
    assert.equal(rt.audios.length, 1, 'not while the previous message is still open');
    rt.advance();
    rt.show(interpreter, at('四'));
    assert.equal(rt.audios.at(-1).url, 'audio/voice/E2_0004.ogg');
    rt.AudioManager.stopAll();
    assert.equal(rt.audios.at(-1).playing, false, 'stopping all sounds stops the voice too');
    assert.equal(rt.AudioManager.stopped, 1);
  });
}

test('MV: a voice file that will not load stays silent instead of stopping the game', () => {
  const game = runtime({ engine: 'MV' });
  const createLoader = game.ResourceHandler.createLoader;
  game.window.ReplayLabVoice.play('L0404');
  const [voice] = game.audios;
  for (let i = 0; i < 6; i++) voice._loader();
  assert.deepEqual(game.halted, [], 'no load error screen');
  assert.equal(voice._hasError, true);
  assert.equal(game.ResourceHandler.createLoader, createLoader, 'other audio keeps the usual retries');
  const bgm = new (voice.constructor)('audio/bgm/x.ogg');
  for (let i = 0; i < 4; i++) bgm._loader();
  assert.deepEqual(game.halted, ['audio/bgm/x.ogg']);
});

test('parameters: volume, playing to the end, and no option row', () => {
  const rt = runtime({ params: { volume: '80', stopOnAdvance: 'false', optionName: '' } }), interpreter = new rt.Game_Interpreter(list);
  rt.show(interpreter, at('一'));
  assert.equal(rt.audios[0].volume, 0.8);
  rt.advance();
  assert.equal(rt.audios[0].playing, true, '播完为止');
  rt.ConfigManager.voiceVolume = 50;
  rt.show(interpreter, at('四'));
  assert.equal(rt.audios[0].playing, false, 'the next voice still stops the last one');
  assert.equal(rt.audios[1].volume, 0.4, 'the player\'s 配音音量 times the base volume');
  const options = new rt.Window_Options();
  options.addVolumeOptions();
  assert.deepEqual(options.commands, [['BGM 音量', 'bgmVolume']]);
  assert.equal(rt.Scene_Options.prototype.maxCommands(), 7);
});

test('配音 音量 sits with the other volumes in the options and is saved with them', () => {
  for (const engine of ['MZ', 'MV']) {
    const rt = runtime({ engine }), options = new rt.Window_Options();
    options.addVolumeOptions();
    assert.deepEqual(options.commands, [['BGM 音量', 'bgmVolume'], ['配音 音量', 'voiceVolume']], engine);
    if (engine === 'MZ') assert.equal(rt.Scene_Options.prototype.maxCommands(), 8, 'MZ makes the options window one row taller');
    assert.deepEqual(rt.ConfigManager.makeData(), { bgmVolume: 100, voiceVolume: 100 });
    rt.ConfigManager.applyData({ bgmVolume: 40, voiceVolume: 60 });
    assert.equal(rt.ConfigManager.voiceVolume, 60);
    rt.ConfigManager.applyData({ bgmVolume: 40 });
    assert.equal(rt.ConfigManager.voiceVolume, 100, 'an older config file without it');
  }
});

test('script calls: ReplayLabVoice.play(id) and stop(); anything but an ID is ignored', () => {
  const rt = runtime();
  rt.window.ReplayLabVoice.play('L0009');
  assert.equal(rt.audios[0].url, 'audio/voice/L0009.ogg');
  rt.window.ReplayLabVoice.play('../js/plugins');
  assert.equal(rt.audios.length, 1);
  assert.equal(rt.audios[0].playing, false, 'still stops what was playing');
  rt.window.ReplayLabVoice.play('L0010');
  rt.window.ReplayLabVoice.stop();
  assert.equal(rt.audios[1].playing, false);
});

test('the plugin file: RPG Maker\'s header, the voices listed for deployment, plain ES5', () => {
  const built = rpgMakerVoicePlugin(source, ['L0002', 'L0001', 'L0001', 'bad id', 'L0003.']);
  const header = built.slice(built.indexOf('/*:'), built.indexOf('*/', built.indexOf('/*:')));
  for (const tag of ['@target MZ', '@plugindesc', '@author Replay Lab', '@param volume', '@param stopOnAdvance', '@param optionName', '@help']) assert.ok(header.includes(tag), tag);
  const rows = header.split('\n');
  assert.deepEqual(rows.filter(row => row.startsWith(' * @requiredAssets')), [' * @requiredAssets audio/voice/L0001', ' * @requiredAssets audio/voice/L0002']);
  assert.ok(rows.findIndex(row => row.startsWith(' * @requiredAssets')) < rows.findIndex(row => row.startsWith(' * @help')), 'before the help text, which runs to the end');
  assert.equal(built.includes('@replaylab-assets'), false);
  assert.equal(rpgMakerVoicePlugin(source, []).includes('@requiredAssets audio'), false);
  assert.match(built, /Released under the MIT License/);
  new vm.Script(built);
  const code = built.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const [name, pattern] of [['arrow functions', /=>/], ['template strings', /`/], ['let / const', /\b(let|const)\s/], ['optional chaining', /\?\./], ['?? ', /\?\?/], ['classes', /\bclass\s/], ['spread', /\.\.\./]])
    assert.equal(pattern.test(code), false, `MV's older NW.js: no ${name}`);
});

test('RPG Maker\'s plugin list is only read, to tell whether ReplayLabVoice is on', () => {
  const list = entries => `// Generated by RPG Maker.\n// Do not edit this file directly.\nvar $plugins =\n[\n${entries.map(entry => JSON.stringify(entry)).join(',\n')}\n];\n`;
  assert.equal(rpgMakerPluginEnabled(list([{ name: 'Other', status: true, description: '', parameters: {} }, { name: 'ReplayLabVoice', status: true, description: '', parameters: {} }])), true);
  assert.equal(rpgMakerPluginEnabled(list([{ name: 'ReplayLabVoice', status: false, description: '', parameters: {} }])), false);
  assert.equal(rpgMakerPluginEnabled(list([])), false);
  assert.equal(rpgMakerPluginEnabled('var $plugins = [ broken'), null);
});

test('write-back puts the plugin into js/plugins/ from Replay Lab\'s own copy, listing the voices in audio/voice/', async t => {
  const root = await gameFolder(t);
  const games = new RpgMakerProjects(); t.after(() => games.dispose());
  const { token } = await games.open(root);
  assert.deepEqual(await games.pluginStatus(token), { path: RPGMAKER_PLUGIN, installed: false, enabled: null });
  const first = await games.installPlugin(token);
  assert.deepEqual([first.status, first.installed, first.enabled, first.voices], ['created', true, null, 0]);
  assert.equal(await fs.readFile(path.join(root, RPGMAKER_PLUGIN), 'utf8'), rpgMakerVoicePlugin(source, []));
  await assert.rejects(fs.access(path.join(root, '.replaylab-backup')), 'nothing to back up yet');

  await fs.mkdir(path.join(root, 'audio/voice'), { recursive: true });
  for (const name of ['L0001.ogg', 'L0002.ogg', 'notes.txt']) await fs.writeFile(path.join(root, 'audio/voice', name), 'x');
  await fs.writeFile(path.join(root, 'js/plugins.js'), `var $plugins =\n[\n${JSON.stringify({ name: 'ReplayLabVoice', status: false, description: '', parameters: {} })}\n];\n`);
  const second = await games.installPlugin(token);
  assert.deepEqual([second.status, second.enabled, second.voices], ['updated', false, 2]);
  assert.match(await fs.readFile(path.join(root, RPGMAKER_PLUGIN), 'utf8'), / \* @requiredAssets audio\/voice\/L0001\n \* @requiredAssets audio\/voice\/L0002\n/);
  assert.equal(await fs.readFile(path.join(root, second.backup, RPGMAKER_PLUGIN), 'utf8'), rpgMakerVoicePlugin(source, []), 'the replaced plugin is backed up');
  assert.equal((await games.installPlugin(token)).status, 'unchanged');
  assert.match(await fs.readFile(path.join(root, 'js/plugins.js'), 'utf8'), /"status":false/, 'turning it on is left to the author');
});
