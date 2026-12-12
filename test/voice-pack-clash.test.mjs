import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeReplayProject, parseStoryScriptWithCueIds, createProject, reimportScriptPreservingSetup, voicePackEntries, voicePackClash } from '../dist/index.js';
import { VoicePackFolders } from '../desktop/voice-pack.mjs';

const episode = (title, script) => { const p = normalizeReplayProject(parseStoryScriptWithCueIds(script)); p.title = title; return p; };

test('each project gets its own ID scope, stable for the same file and kept through re-imports', () => {
  const one = episode('第一话', '伊万：你好。\n马修：嗯。'), two = episode('第二话', '伊万：又见面了。\n马修：嗯。');
  assert.match(one.cueIdScope, /^p[0-9a-z]+$/);
  assert.notEqual(one.cueIdScope, two.cueIdScope, 'both start at L0001, but they are different lines');
  const raw = JSON.parse(JSON.stringify(one));
  delete raw.cueIdScope;
  assert.equal(normalizeReplayProject(structuredClone(raw)).cueIdScope, normalizeReplayProject(structuredClone(raw)).cueIdScope, 'opening the same file twice: same scope');
  assert.equal(reimportScriptPreservingSetup(one, parseStoryScriptWithCueIds('伊万：你好！')).project.cueIdScope, one.cueIdScope);
  assert.equal(normalizeReplayProject(createProject('空')).cueIdScope, undefined, 'given once there are lines');
});

test('a clash is another project\'s pack with files this export would replace', () => {
  const one = episode('第一话', '伊万：你好。\n马修：嗯。'), two = episode('第二话', '伊万：又见面了。\n马修：嗯。');
  const manifestOf = (project, folder) => ({ project: project.title, idScope: project.cueIdScope, lines: voicePackEntries(project, { format: 'ogg', folder }).map(entry => ({ id: entry.id, file: `${folder}/${entry.id}.ogg` })) });
  two.assets.push({ id: 'v', kind: 'voice', name: 'v' });
  for (const line of two.lines) line.audioAssetId = 'v';
  const entries = voicePackEntries(two, { format: 'ogg', folder: 'voice' });
  assert.deepEqual(voicePackClash(two, entries, manifestOf(one, 'voice')), { otherProject: '第一话', files: ['voice/L0001.ogg', 'voice/L0002.ogg'] });
  assert.equal(voicePackClash(two, voicePackEntries(two, { format: 'ogg', folder: 'voice' }, []), manifestOf(one, 'voice')), null, 'nothing exported, nothing replaced');
  assert.equal(voicePackClash(two, entries, manifestOf(two, 'voice')), null, 'its own pack: just an update');
  assert.equal(voicePackClash(two, entries, manifestOf(one, 'voice/ep1')), null, 'another sub-folder: nothing replaced');
  assert.equal(voicePackClash(two, entries, null), null);
  assert.equal(voicePackClash(two, entries, 'not a manifest'), null);
  const older = { project: '第一话', lines: [{ id: 'L0001', file: 'voice/L0001.ogg' }] };
  assert.deepEqual(voicePackClash(two, entries, older)?.files, ['voice/L0001.ogg'], 'a manifest from before the scope: the title decides');
  assert.equal(voicePackClash(two, entries, { ...older, project: '第二话' }), null);
});

test('exporting 第二话 into 第一话\'s folder asks first; no leaves everything as it was', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'replay-clash-')), packs = new VoicePackFolders();
  const previous = { desktop: globalThis.replayDesktop, audio: globalThis.AudioContext };
  globalThis.AudioContext = class { async decodeAudioData(buffer) { const hz = JSON.parse(new TextDecoder().decode(buffer)).hz, samples = new Float32Array(2400); for (let i = 0; i < samples.length; i++) samples[i] = 0.2 * Math.sin(2 * Math.PI * hz * i / 24000); return { numberOfChannels: 1, sampleRate: 24000, duration: 0.1, getChannelData: () => samples }; } close() { return Promise.resolve(); } };
  globalThis.replayDesktop = { async voicePack(request) { try { const value = request.action === 'choose' ? await packs.open(root) : request.action === 'write' ? await packs.write(request.token, request.path, request.data) : request.action === 'read-manifest' ? await packs.readManifest(request.token) : packs.close(request.token); return { ok: true, value: value ?? null }; } catch (error) { return { ok: false, error: { message: error.message } }; } } };
  t.after(async () => { globalThis.replayDesktop = previous.desktop; globalThis.AudioContext = previous.audio; packs.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  const { exportVoicePack } = await import('../web/voice-pack-export.js');
  const voiced = (project, hz) => { project.assets.push({ id: 'v', kind: 'voice', name: 'v' }); project.lines[0].audioAssetId = 'v'; return { project, resolveAsset: async () => new Blob([JSON.stringify({ hz })]) }; };
  const one = voiced(episode('第一话', '伊万：你好。'), 220), two = voiced(episode('第二话', '伊万：又见面了。'), 440);
  const asked = [];
  const ask = answer => clash => { asked.push(clash); return answer; };

  await exportVoicePack({ ...one, confirmOverwrite: ask(true) });
  assert.equal(asked.length, 0, 'an empty folder: nothing to ask');
  const original = await fs.readFile(path.join(root, 'voice/L0001.ogg'));

  const declined = await exportVoicePack({ ...two, confirmOverwrite: ask(false) });
  assert.equal(declined.cancelled, true);
  assert.deepEqual(asked.at(-1), { otherProject: '第一话', files: ['voice/L0001.ogg'] });
  assert.deepEqual(await fs.readFile(path.join(root, 'voice/L0001.ogg')), original, '第一话 keeps its voice');
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'voice-manifest.json'), 'utf8')).project, '第一话');

  const accepted = await exportVoicePack({ ...two, confirmOverwrite: ask(true) });
  assert.equal(accepted.tally.updated, 1);
  assert.deepEqual(await fs.readFile(path.join(root, accepted.tally.backup, 'voice/L0001.ogg')), original, 'the replaced file is backed up');
  const count = asked.length;
  await exportVoicePack({ ...two, confirmOverwrite: ask(true) });
  assert.equal(asked.length, count, 'the folder is now 第二话\'s own pack: no question');
  await exportVoicePack({ ...one, folder: 'voice/ep1', confirmOverwrite: ask(true) });
  assert.equal(asked.length, count, 'a sub-folder of its own never clashes');
});
