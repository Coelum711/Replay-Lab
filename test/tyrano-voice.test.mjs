import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeReplayProject, parseStoryScriptWithCueIds, exportTyranoScript } from '../dist/index.js';
import { VoicePackFolders } from '../desktop/voice-pack.mjs';

function voicedProject() {
  const project = normalizeReplayProject(parseStoryScriptWithCueIds('当前场景：海边\n伊万：你听过潜鸟吗？\n马修：没有。\n海浪声很大。\n伊万：走吧。'));
  project.assets.push({ id: 'a1', kind: 'voice', name: 'a1' }, { id: 'a3', kind: 'voice', name: 'a3' });
  project.lines[0].audioAssetId = 'a1';
  project.lines[2].audioAssetId = 'a3';
  return project;
}
const body = ks => ks.split('\n').filter(row => row && !row.startsWith(';') && row !== '[cm]');

test('TyranoScript plays each voiced line by its 台词 ID on buffer 1 and stops it before an unvoiced line', () => {
  const ks = exportTyranoScript(voicedProject());
  assert.deepEqual(body(ks), [
    '[chara_name name="伊万"]', '[playse buf=1 storage="voice/L0001.ogg"]', '你听过潜鸟吗？[p]',
    '[chara_name name="马修"]', '[stopse buf=1]', '没有。[p]',
    '[playse buf=1 storage="voice/L0003.ogg"]', '海浪声很大。[p]',
    '[chara_name name="伊万"]', '[stopse buf=1]', '走吧。[p]'
  ]);
  assert.match(ks, /^; 配音：Replay Lab「配音包」导出到 data\/sound\/voice\/，文件名是台词 ID/m);
});

test('the voice path follows the project\'s 配音包 settings, or explicit options', () => {
  const project = voicedProject();
  project.settings.voicePack = { format: 'wav', folder: 'voice/ep1' };
  assert.match(exportTyranoScript(project), /\[playse buf=1 storage="voice\/ep1\/L0001\.wav"\]/);
  assert.match(exportTyranoScript(project, { voiceFolder: '', voiceFormat: 'ogg' }), /\[playse buf=1 storage="L0001\.ogg"\]/);
  project.settings.voicePack = { folder: '../escape' };
  assert.match(exportTyranoScript(project), /storage="voice\/L0001\.ogg"/, 'an unusable folder setting falls back to voice/');
});

test('a script without recordings exports exactly as before', () => {
  const project = normalizeReplayProject(parseStoryScriptWithCueIds('伊万：你好。\n马修：嗯。'));
  const ks = exportTyranoScript(project);
  assert.doesNotMatch(ks, /playse|stopse|配音/);
  assert.deepEqual(body(ks), ['[chara_name name="伊万"]', '你好。[p]', '[chara_name name="马修"]', '嗯。[p]']);
});

test('a TyranoScript voice pack lands in data/sound/<folder>/, right where the .ks looks', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'replay-tyrano-')), packs = new VoicePackFolders();
  await fs.mkdir(path.join(root, 'data', 'sound'), { recursive: true });
  let picked = root;
  const previous = { desktop: globalThis.replayDesktop, audio: globalThis.AudioContext };
  globalThis.AudioContext = class { async decodeAudioData() { const samples = new Float32Array(2400).fill(0.1); return { numberOfChannels: 1, sampleRate: 24000, duration: 0.1, getChannelData: () => samples }; } close() { return Promise.resolve(); } };
  globalThis.replayDesktop = { async voicePack(request) { try { const value = request.action === 'choose' ? await packs.open(picked) : request.action === 'write' ? await packs.write(request.token, request.path, request.data) : packs.close(request.token); return { ok: true, value: value ?? null }; } catch (error) { return { ok: false, error: { message: error.message } }; } } };
  t.after(async () => { globalThis.replayDesktop = previous.desktop; globalThis.AudioContext = previous.audio; packs.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  const { exportVoicePack, tyranoVoiceFolder } = await import('../web/voice-pack-export.js');
  const project = voicedProject();
  const resolveAsset = async () => new Blob(['x']);
  const result = await exportVoicePack({ project, resolveAsset, engine: 'tyrano', folder: 'voice' });
  assert.equal(result.folder, 'data/sound/voice');
  for (const storage of [...exportTyranoScript(project).matchAll(/storage="([^"]+)"/g)].map(match => match[1])) {
    await fs.access(path.join(root, 'data', 'sound', storage));
  }
  assert.deepEqual((await fs.readdir(root)).sort(), ['data', 'voice-manifest.csv', 'voice-manifest.json']);
  assert.equal(tyranoVoiceFolder({ label: 'sound' }, 'voice'), 'voice', 'picking data/sound itself works');
  assert.equal(tyranoVoiceFolder({ label: 'data' }, 'voice'), 'sound/voice');
  assert.equal(tyranoVoiceFolder({ label: 'MyGame' }, 'voice/ep1'), 'data/sound/voice/ep1');
});
