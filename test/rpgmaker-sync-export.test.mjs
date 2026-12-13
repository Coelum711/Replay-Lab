import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeReplayProject, parseRpgMakerProject, readRpgMakerProject } from '../dist/index.js';
import { VoicePackFolders } from '../desktop/voice-pack.mjs';
import { RpgMakerProjects } from '../desktop/rpgmaker.mjs';
import { gameFolder, sampleGame } from './helpers/rpgmaker-sample.mjs';

const RATE = 24000;

// A take is described by JSON in its "file"; the stand-in decoder turns it into a sine tone.
function installDecoder(t) {
  const previous = globalThis.AudioContext;
  globalThis.AudioContext = class {
    async decodeAudioData(buffer) {
      const take = JSON.parse(new TextDecoder().decode(buffer));
      const samples = new Float32Array(Math.round(take.seconds * RATE));
      for (let i = 0; i < samples.length; i++) samples[i] = 0.2 * Math.sin(2 * Math.PI * take.hz * i / RATE);
      return { numberOfChannels: 1, sampleRate: RATE, duration: take.seconds, getChannelData: () => samples };
    }
    close() { return Promise.resolve(); }
  };
  t.after(() => { globalThis.AudioContext = previous; });
}

// The desktop bridge wired to the real main-process writers, answering like main.cjs's handle().
function installDesktop(t, root) {
  const packs = new VoicePackFolders(), games = new RpgMakerProjects(), previous = globalThis.replayDesktop;
  const answer = run => async request => {
    try { return { ok: true, value: await run(request) ?? null }; } catch (error) { return { ok: false, error: { message: error.message, code: error.code } }; }
  };
  globalThis.replayDesktop = {
    voicePack: answer(request => {
      if (request.action === 'write') return packs.write(request.token, request.path, request.data);
      if (request.action === 'read-manifest') return packs.readManifest(request.token);
      if (request.action === 'list') return packs.list(request.token, request.folder);
      if (request.action === 'close') return packs.close(request.token);
      throw new Error(request.action);
    }),
    rpgMaker: answer(async request => {
      if (request.action === 'choose') { const opened = await games.open(root); return { ...opened, voice: await packs.open(opened.path, { within: 'audio/voice' }) }; }
      if (request.action === 'read') return games.read(request.token);
      if (request.action === 'write') return games.write(request.token, request.files);
      if (request.action === 'plugin-status') return games.pluginStatus(request.token);
      if (request.action === 'install-plugin') return games.installPlugin(request.token);
      if (request.action === 'close') return games.close(request.token);
      throw new Error(request.action);
    })
  };
  t.after(() => { globalThis.replayDesktop = previous; packs.dispose(); games.dispose(); });
}

const voice = (project, line, take) => {
  const id = `voice-${line.cueId}`;
  project.assets.push({ id, kind: 'voice', name: id, metadata: { generated: true, speechText: line.text } });
  line.audioAssetId = id;
  return [id, take];
};
const readJson = async (root, name) => JSON.parse(await fs.readFile(path.join(root, 'data', name), 'utf8'));
const markerAbove = (list, text) => {
  let show = list.findIndex(command => command.code === 401 && command.parameters[0] === text);
  while (show > 0 && list[show].code !== 101) show -= 1;
  return list[show - 1]?.code === 108 ? list[show - 1].parameters[0] : null;
};

test('写回 RPG Maker: preview first, then voices into audio/voice/ and a marker above every 显示文字 found', async t => {
  installDecoder(t);
  const root = await gameFolder(t);
  installDesktop(t, root);
  const { prepareRpgMakerSync, writeRpgMakerSync, describeRpgMakerPlan, describeRpgMakerResult } = await import('../web/rpgmaker-sync.js');
  const project = normalizeReplayProject(parseRpgMakerProject(sampleGame()));
  const [fisher, reed] = [project.lines[1], project.lines[3]];
  const takes = Object.fromEntries([voice(project, fisher, { hz: 220, seconds: 0.4 }), voice(project, reed, { hz: 330, seconds: 0.3 })]);
  const resolveAsset = async id => new Blob([JSON.stringify(takes[id])]);

  const pending = await prepareRpgMakerSync({ project });
  const view = describeRpgMakerPlan(pending);
  assert.equal(view.paragraphs[0], '在《潜鸟之夜》里找到 6 / 6 句（按 ID 1，按文字 5）。写回会加标记 5 句，其余 1 句已经标好。有配音的 2 句标 <voice:ID>，配音写到 audio/voice/。');
  assert.match(view.paragraphs.at(-1), /写回前先在 RPG Maker 里保存并关闭这个工程/);
  assert.equal(view.paragraphs.at(-2), '还会放进播放配音的插件 js/plugins/ReplayLabVoice.js；写完在 RPG Maker 的「插件管理」里加上它、设为 ON。');
  assert.deepEqual(view.items, [
    '加 <line:L0043>  旁白：海浪拍打着礁石。 → 海边 · 海浪',
    '加 <voice:L0044>  People1-4：今天风大。 → 海边 · 渔夫',
    '加 <line:L0045>  村长：欢迎来到村庄。 你身上有 100G 吗？ → 村庄 · 村长',
    '加 <line:L0046>  プリシア：晚安。 → 公共事件 · 旅店',
    '加 <line:L0047>  史莱姆：咕噜。 → 敌群 · 史莱姆'
  ]);
  assert.deepEqual(await fs.readdir(root), ['data'], 'the preview writes nothing');

  const result = await writeRpgMakerSync({ pending, resolveAsset });
  assert.deepEqual((await fs.readdir(path.join(root, 'audio/voice'))).sort(), ['L0042.ogg', 'L0044.ogg']);
  assert.equal((await fs.readFile(path.join(root, 'audio/voice/L0044.ogg'))).toString('ascii', 0, 4), 'OggS');
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'voice-manifest.json'), 'utf8'));
  assert.deepEqual(manifest.lines.map(line => [line.id, line.file]), [['L0043', ''], ['L0044', 'audio/voice/L0044.ogg'], ['L0045', ''], ['L0042', 'audio/voice/L0042.ogg'], ['L0046', ''], ['L0047', '']]);
  const beach = (await readJson(root, 'Map002.json')).events;
  assert.equal(markerAbove(beach[1].pages[0].list, '海浪拍打着礁石。'), '<line:L0043>');
  assert.equal(markerAbove(beach[2].pages[0].list, '今天风大。'), '<voice:L0044>');
  assert.equal(markerAbove((await readJson(root, 'Map001.json')).events[1].pages[0].list, '给你。\\!'), '<voice:L0042>');
  assert.equal(markerAbove((await readJson(root, 'CommonEvents.json'))[1].list, '晚安。'), '<line:L0046>');
  assert.deepEqual(result.files, ['Map002.json', 'Map001.json', 'CommonEvents.json', 'Troops.json']);
  assert.equal(await fs.readFile(path.join(root, result.backup, 'data/Map002.json'), 'utf8'), sampleGame().find(file => file.path.endsWith('Map002.json')).text, 'the data as it was is backed up');
  assert.match(describeRpgMakerResult(result), /^已写回 .+：加标记 5 句（改了 Map002\.json、Map001\.json、CommonEvents\.json 等 4 个文件，旧文件备份在 RPG Maker 工程的 \.replaylab-backup\/[\d_-]+）。配音（audio\/voice\/）：新写入 2。插件放进了 js\/plugins\/ReplayLabVoice\.js。在 RPG Maker 的「插件管理」里加上 ReplayLabVoice、设为 ON，游戏里才会播放。$/);
  const plugin = await fs.readFile(path.join(root, 'js/plugins/ReplayLabVoice.js'), 'utf8');
  assert.deepEqual(plugin.split('\n').filter(row => row.startsWith(' * @requiredAssets')), [' * @requiredAssets audio/voice/L0042', ' * @requiredAssets audio/voice/L0044'], 'deploying with 排除未使用的文件 keeps the voices');
  const files = await Promise.all(sampleGame().map(async file => ({ path: file.path, text: await fs.readFile(path.join(root, file.path.replace(/^[^/]+\//, '')), 'utf8') })));
  assert.deepEqual(readRpgMakerProject(files).project.lines.map(line => line.cueId), project.lines.map(line => line.cueId), 'importing the game again finds every line by its marker');

  // A take marked 待重录 and left out of the export: its old file is still in the game, so its marker stays <voice:…>.
  fisher.metadata = { ...(fisher.metadata ?? {}), voiceReview: 'redo' };
  const again = await prepareRpgMakerSync({ project, skipStatuses: ['text-changed', 'redo'] });
  assert.equal(describeRpgMakerPlan(again).paragraphs[0], '在《潜鸟之夜》里找到 6 / 6 句（按 ID 6）。标记都已经是最新的。有配音的 2 句标 <voice:ID>，配音写到 audio/voice/。');
  const second = await writeRpgMakerSync({ pending: again, resolveAsset });
  assert.match(describeRpgMakerResult(second), /标记都已经是最新的，data 没改.*没导出：L0044（待重录）。/);
  assert.equal(markerAbove((await readJson(root, 'Map002.json')).events[2].pages[0].list, '今天风大。'), '<voice:L0044>');

  // RPG Maker saves the map after Replay Lab read it: nothing in data/ is overwritten.
  // (The take is dropped and its file deleted, so the marker has to change back to <line:…>.)
  delete fisher.metadata.voiceReview;
  fisher.audioAssetId = null;
  await fs.rm(path.join(root, 'audio/voice/L0044.ogg'));
  const third = await prepareRpgMakerSync({ project });
  assert.match(describeRpgMakerPlan(third).paragraphs[0], /写回会改标记 1 句/);
  const saved = (await fs.readFile(path.join(root, 'data/Map002.json'), 'utf8')).replace('今天风大。', '今天风真大。');
  await fs.writeFile(path.join(root, 'data/Map002.json'), saved);
  await assert.rejects(writeRpgMakerSync({ pending: third, resolveAsset }), /Map002\.json 在读取之后被改过（RPG Maker 还开着这个工程？）/);
  assert.equal(await fs.readFile(path.join(root, 'data/Map002.json'), 'utf8'), saved);
});

test('a project without the desktop app or without a game folder is told so', async t => {
  const { prepareRpgMakerSync } = await import('../web/rpgmaker-sync.js');
  const previous = globalThis.replayDesktop;
  t.after(() => { globalThis.replayDesktop = previous; });
  globalThis.replayDesktop = undefined;
  await assert.rejects(prepareRpgMakerSync({ project: normalizeReplayProject(parseRpgMakerProject(sampleGame())) }), /要在 Replay Lab 桌面版里用/);
  const root = await gameFolder(t, []);
  installDesktop(t, root);
  await assert.rejects(prepareRpgMakerSync({ project: normalizeReplayProject(parseRpgMakerProject(sampleGame())) }), /没有 data\/System\.json/);
});

test('the preview says so when the game already has another Replay Lab project\'s lines', async t => {
  const root = await gameFolder(t);
  installDesktop(t, root);
  const { prepareRpgMakerSync, describeRpgMakerPlan, closeRpgMakerSync } = await import('../web/rpgmaker-sync.js');
  const project = normalizeReplayProject(parseRpgMakerProject(sampleGame()));
  await fs.writeFile(path.join(root, 'voice-manifest.json'), JSON.stringify({ project: '第一话', idScope: 'other-scope', lines: [{ id: 'L0044', file: 'audio/voice/L0044.ogg' }] }));
  const pending = await prepareRpgMakerSync({ project });
  t.after(() => closeRpgMakerSync(pending));
  assert.equal(describeRpgMakerPlan(pending).paragraphs[0], '这个游戏里好像还有另一个 Replay Lab 工程《第一话》写回的台词：audio/voice/ 里有它的配音，和这里的台词 ID 同名（比如 audio/voice/L0044.ogg）。两个工程用同一个台词 ID 前缀的话，配音文件会互相盖掉。先在「台词 ID 前缀」给这个工程换一个（比如 E2），再写回。');
});
