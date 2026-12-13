import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as core from '../dist/index.js';
import {VoicePackFolders} from '../desktop/voice-pack.mjs';
import {WorkspaceFiles} from '../desktop/files.mjs';

const { normalizeReplayProject, parseStoryScriptWithCueIds } = core;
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

// The desktop bridge, wired to the real main-process writer on a temp folder and answering the
// way main.cjs's handle() does ({ ok, value } / { ok: false, error }).
async function installDesktop(t, { workspaces = null } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'replay-voice-export-')), packs = new VoicePackFolders({ workspaces }), previous = globalThis.replayDesktop;
  const run = request => {
    if (request.action === 'choose') return packs.open(root, { workspaceId: request.workspaceId });
    if (request.action === 'write') return packs.write(request.token, request.path, request.data);
    if (request.action === 'list') return packs.list(request.token, request.folder);
    if (request.action === 'close') return packs.close(request.token);
    throw new Error(request.action);
  };
  globalThis.replayDesktop = {
    async voicePack(request) {
      try { return { ok: true, value: await run(request) ?? null }; } catch (error) { return { ok: false, error: { message: error.message } }; }
    }
  };
  t.after(async () => { globalThis.replayDesktop = previous; packs.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  return root;
}

function project() {
  const p = normalizeReplayProject(parseStoryScriptWithCueIds('伊万：你听过潜鸟吗？\n马修：没有，说说看。\n海浪声很大。'));
  p.assets.push(
    { id: 'v1', kind: 'voice', name: 'ivan', metadata: { generated: true, speechText: '你听过潜鸟吗？' } },
    { id: 'v2', kind: 'voice', name: 'matthew', metadata: { generated: true, speechText: '没有。' } }
  );
  p.lines[0].audioAssetId = 'v1';
  p.lines[1].audioAssetId = 'v2';
  return p;
}

test('a voice pack lands in the folder by ID, and exporting again only touches what changed', async t => {
  installDecoder(t);
  const root = await installDesktop(t);
  const { exportVoicePack } = await import('../web/voice-pack-export.js');
  const takes = { v1: { hz: 220, seconds: 0.5 }, v2: { hz: 330, seconds: 0.25 } };
  const resolveAsset = async id => new Blob([JSON.stringify(takes[id])]);
  const p = project();

  const first = await exportVoicePack({ project: p, resolveAsset, format: 'ogg', folder: 'voice' });
  assert.equal(first.directory, await fs.realpath(root));
  assert.deepEqual([first.tally.created, first.tally.updated, first.tally.unchanged], [2, 0, 0]);
  assert.deepEqual((await fs.readdir(path.join(root, 'voice'))).sort(), ['L0001.ogg', 'L0002.ogg']);
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'voice-manifest.json'), 'utf8'));
  assert.deepEqual(manifest.lines.map(line => [line.id, line.file, line.statusLabel]), [['L0001', 'voice/L0001.ogg', '已确认'], ['L0002', 'voice/L0002.ogg', '文字改过'], ['L0003', '', '未配音']]);
  assert.match(manifest.lines[0].version, /^[0-9a-f]{8}$/);
  assert.equal(manifest.lines[0].duration, 0.5);
  assert.equal(manifest.lines[2].version, '');
  const csv = await fs.readFile(path.join(root, 'voice-manifest.csv'), 'utf8');
  assert.match(csv, /"L0003","","旁白","海浪声很大。","","auto","","","","未配音",""\r\n/, 'unvoiced lines are listed for whoever records them');
  assert.deepEqual(first.statuses, { confirmed: 1, 'text-changed': 1, unvoiced: 1 });

  const again = await exportVoicePack({ project: p, resolveAsset, format: 'ogg', folder: 'voice' });
  assert.deepEqual([again.tally.created, again.tally.updated, again.tally.unchanged], [0, 0, 2], 'nothing changed, nothing rewritten');
  await assert.rejects(fs.access(path.join(root, '.replaylab-backup')));

  const before = await fs.readFile(path.join(root, 'voice/L0001.ogg'));
  takes.v1 = { hz: 440, seconds: 0.75 };
  const rerolled = await exportVoicePack({ project: p, resolveAsset, format: 'ogg', folder: 'voice' });
  assert.deepEqual([rerolled.tally.created, rerolled.tally.updated, rerolled.tally.unchanged], [0, 1, 1]);
  assert.deepEqual(await fs.readFile(path.join(root, rerolled.tally.backup, 'voice/L0001.ogg')), before, 'the replaced take is in the backup folder');
  assert.notDeepEqual(await fs.readFile(path.join(root, 'voice/L0001.ogg')), before);
  assert.equal((await fs.readdir(path.join(root, 'voice'))).length, 2, 'still one file per ID');
  const updated = JSON.parse(await fs.readFile(path.join(root, 'voice-manifest.json'), 'utf8'));
  assert.notEqual(updated.lines[0].version, manifest.lines[0].version);
  assert.equal(updated.lines[0].duration, 0.75);

  const careful = await exportVoicePack({ project: p, resolveAsset, format: 'ogg', folder: 'voice', skipStatuses: ['text-changed', 'redo'] });
  assert.deepEqual(careful.skipped, ['L0002（文字改过）']);
  const listed = JSON.parse(await fs.readFile(path.join(root, 'voice-manifest.json'), 'utf8'));
  assert.equal(listed.lines[1].file, '', 'left out of the audio but still listed');
});

test('with a project folder open, replaced takes are backed up there, not inside the game', async t => {
  installDecoder(t);
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'replay-voice-project-')), workspaces = new WorkspaceFiles(), grant = await workspaces.grant(projectRoot);
  t.after(async () => { await workspaces.dispose(); await fs.rm(projectRoot, { recursive: true, force: true }); });
  const root = await installDesktop(t, { workspaces });
  const { exportVoicePack } = await import('../web/voice-pack-export.js');
  const { describeVoiceTally } = await import('../web/voice-folder.js');
  const p = project(), takes = { v1: { hz: 220, seconds: 0.5 }, v2: { hz: 330, seconds: 0.25 } };
  const resolveAsset = async id => new Blob([JSON.stringify(takes[id])]);
  await exportVoicePack({ project: p, resolveAsset, workspaceId: grant.id });
  const before = await fs.readFile(path.join(root, 'voice/L0002.ogg'));
  takes.v2 = { hz: 550, seconds: 0.25 };
  const result = await exportVoicePack({ project: p, resolveAsset, workspaceId: grant.id });
  assert.equal(result.tally.backupIn, 'project');
  assert.match(result.tally.backup, /^exports\/配音备份\/\d{4}-\d\d-\d\d_\d{6}_replay-voice-export-\w+$/);
  assert.deepEqual(await fs.readFile(path.join(projectRoot, result.tally.backup, 'voice/L0002.ogg')), before);
  await assert.rejects(fs.access(path.join(root, '.replaylab-backup')), 'nothing extra inside the game folder');
  assert.match(describeVoiceTally(result.tally), /更新 1（旧文件先备份到工程文件夹的 exports\/配音备份\//);
});

test('a take that cannot be read is named in the summary and left out of the manifest', async t => {
  installDecoder(t);
  await installDesktop(t);
  const { exportVoicePack } = await import('../web/voice-pack-export.js');
  const p = project();
  const result = await exportVoicePack({ project: p, resolveAsset: async () => new Blob(['not json']) });
  assert.equal(result.tally.created, 0);
  assert.equal(result.skipped.length, 2, 'both voiced lines are named in the summary');
  assert.equal(result.entries.every(entry => entry.file === ''), true, 'the manifest does not point at files that were not written');
});

test('WAV packs are 16-bit PCM and can sit right in the picked folder', async t => {
  installDecoder(t);
  const root = await installDesktop(t);
  const { exportVoicePack } = await import('../web/voice-pack-export.js');
  const p = project();
  const result = await exportVoicePack({ project: p, lines: [p.lines[0]], resolveAsset: async () => new Blob([JSON.stringify({ hz: 220, seconds: 0.5 })]), format: 'wav', folder: '' });
  assert.deepEqual(result.tally.written, ['L0001.wav']);
  const wav = await fs.readFile(path.join(root, 'L0001.wav'));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt16LE(20), 1, 'PCM');
  assert.equal(wav.readUInt16LE(34), 16, '16-bit');
  assert.equal(wav.readUInt32LE(40), 0.5 * RATE * 2);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'voice-manifest.json'), 'utf8')).lines.length, 1, 'a selection lists only those lines');
});

test('RPG Maker export writes L0001.ogg into audio/se and updates it in place', async t => {
  installDecoder(t);
  const root = await installDesktop(t);
  const { exportLinesForRpgMaker } = await import('../web/rpgmaker-export.js');
  const p = project();
  const resolveAsset = async id => new Blob([JSON.stringify({ hz: id === 'v1' ? 220 : 330, seconds: 0.25 })]);
  const first = await exportLinesForRpgMaker({ project: p, lines: p.lines, resolveAsset });
  assert.deepEqual(first.written, ['L0001.ogg', 'L0002.ogg']);
  assert.deepEqual(first.skipped, ['第 3 行没有配音']);
  assert.deepEqual((await fs.readdir(root)).sort(), ['L0001.ogg', 'L0002.ogg'], 'no manifest in the SE folder');
  const asked = [];
  const confirmOverwrite = clash => { asked.push(clash.files); return false; };
  const again = await exportLinesForRpgMaker({ project: p, lines: p.lines, resolveAsset, confirmOverwrite });
  assert.equal(again.tally.unchanged, 2);
  assert.deepEqual(asked, [], 'the same takes again: nothing to ask');

  // Another project's L0001.ogg (or an older take) is in the folder: asked first, and a no writes nothing.
  await fs.writeFile(path.join(root, 'L0001.ogg'), 'someone else');
  const refused = await exportLinesForRpgMaker({ project: p, lines: p.lines, resolveAsset, confirmOverwrite });
  assert.deepEqual(asked, [['L0001.ogg']]);
  assert.equal(refused.cancelled, true);
  assert.equal(await fs.readFile(path.join(root, 'L0001.ogg'), 'utf8'), 'someone else');
});

test('voice packs carry 剪切音频 cut points when this build has them', { skip: typeof core.resolveVoiceTrim !== 'function' && 'needs the audio-trim change' }, async t => {
  installDecoder(t);
  const root = await installDesktop(t);
  const { exportVoicePack } = await import('../web/voice-pack-export.js');
  const p = project();
  p.assets[0].metadata.contentRevision = 'take_1';
  p.lines[0].voiceTrim = { start: 0.25, end: 0.75, revision: 'take_1' };
  await exportVoicePack({ project: p, lines: [p.lines[0]], resolveAsset: async () => new Blob([JSON.stringify({ hz: 220, seconds: 1 })]), format: 'wav', folder: '' });
  const wav = await fs.readFile(path.join(root, 'L0001.wav'));
  assert.ok(Math.abs(wav.readUInt32LE(40) / 2 / RATE - 0.5) < 0.02, 'the game gets the cut take');
});
