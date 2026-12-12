import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseRenpyDialogueTab, isRenpyDialogueTab, renpySpeaker, renpyPlainText, unescapeRenpyCell,
  createDefaultImporterRegistry, normalizeReplayProject, reimportScriptPreservingSetup, voiceStatus
} from '../dist/index.js';
import { VoicePackFolders } from '../desktop/voice-pack.mjs';

// Rows as the Ren'Py launcher writes them (renpy/translation/dialogue.py, tab mode without --escape).
const TAB = [
  "Identifier\tCharacter\tDialogue\tFilename\tLine Number\tRen'Py Script",
  "start_a170b500\te\tYou've created a new Ren'Py game.\tgame/script.rpy\t17\te \"[what]\"",
  "start_052f3bd8\te\tOnce you add a story, you can release it!\tgame/script.rpy\t19\te \"[what]\"",
  "<menu caption>\t\tGo left\tgame/script.rpy\t22\t\"[what]\"",
  "start_9e949aac\t\tIt was a dark night.\\nThe wind howled.\tgame/script.rpy\t25\t\"[what]\"",
  "start_9e949aac_1\textend e\t{i}Wait{/i}{w=0.5} for me…\tgame/script.rpy\t26\textend \"[what]\"",
  "chapter2_636ae3f5\t\"Eileen\"\tShe said \\\"hi\\\" C:\\\\temp\tgame/ch2.rpy\t3\t\"Eileen\" \"[what]\"",
  // Ren'Py doubles only the opening brace / bracket: `{{x}` shows `{x}`, `[[x]` shows `[x]`.
  "chapter2_deadbeef\ts\t{rb}漢字{/rb}{rt}かんじ{/rt} and {{braces} and [[brackets] and [player]\tgame/ch2.rpy\t5\ts \"[what]\"",
  "\t\tSome translatable string\tgame/screens.rpy\t10",
  "custom_id\te\tFixed by an id clause.\tgame/ch2.rpy\t9\te \"[what]\" id custom_id",
  ""
].join('\n');

const speakerOf = (project, line) => project.characters.find(character => character.id === line.speakerId)?.name;

test('dialogue.tab rows become lines whose 台词 ID is the Ren\'Py identifier', () => {
  const project = parseRenpyDialogueTab(TAB, 'demo');
  assert.deepEqual(project.lines.map(line => [line.cueId, speakerOf(project, line), line.type, line.text]), [
    ['start_a170b500', 'e', 'dialogue', "You've created a new Ren'Py game."],
    ['start_052f3bd8', 'e', 'dialogue', 'Once you add a story, you can release it!'],
    ['start_9e949aac', '旁白', 'narration', 'It was a dark night.\nThe wind howled.'],
    ['start_9e949aac_1', 'e', 'dialogue', 'Wait for me…'],
    ['chapter2_636ae3f5', 'Eileen', 'dialogue', 'She said "hi" C:\\temp'],
    ['chapter2_deadbeef', 's', 'dialogue', '漢字 and {braces} and [brackets] and [player]'],
    ['custom_id', 'e', 'dialogue', 'Fixed by an id clause.']
  ], 'menu captions and translatable strings are not lines');
  assert.deepEqual(project.lines.map(line => line.sceneTitle || ''), ['start', '', '', '', 'chapter2', '', 'ch2'], 'scenes follow labels, or the file for an id clause');
  assert.equal(project.cueIdsFromSource, 'engine');
  assert.deepEqual(project.characters.find(character => character.name === 'e').aliases, ['e'], 'the Ren\'Py name survives a rename');
  assert.equal(renpySpeaker('extend'), '');
  assert.equal(renpyPlainText('{color=#f00}红{/color}{p}{nw}'), '红');
  assert.equal(unescapeRenpyCell('a\\tb\\\\n'), 'a\tb\\n');
  assert.equal(normalizeReplayProject(project).cueIdsFromSource, undefined);
});

test('a dialogue.tab is recognised by its header, pasted or opened as a .tab file', () => {
  const registry = createDefaultImporterRegistry();
  assert.equal(registry.choose(TAB).id, 'renpy-dialogue');
  assert.equal(registry.choose(TAB, { sourceName: 'dialogue.tab' }).id, 'renpy-dialogue');
  assert.equal(registry.choose('a\tb\tc', { sourceName: 'other.tab' }), undefined);
  assert.equal(isRenpyDialogueTab('\uFEFF' + TAB), true);
});

test('after a line changes in Ren\'Py (new identifier) the re-import keeps its voice and takes the new ID', () => {
  const first = normalizeReplayProject(parseRenpyDialogueTab(TAB));
  const line = first.lines[0];
  first.assets.push({ id: 'v1', kind: 'voice', name: 'v1', metadata: { generated: true, speechText: line.text } });
  line.audioAssetId = 'v1';
  first.lines[1].audioAssetId = 'v1b';
  first.assets.push({ id: 'v1b', kind: 'voice', name: 'v1b', metadata: { generated: true, speechText: first.lines[1].text } });
  first.characters.find(character => character.name === 'e').name = 'Eileen R';
  const edited = TAB.replace("start_a170b500\te\tYou've created a new Ren'Py game.", "start_1234abcd\te\tYou've created a brand new Ren'Py game.");
  const { project, report } = reimportScriptPreservingSetup(first, parseRenpyDialogueTab(edited));
  const changed = project.lines[0];
  assert.equal(changed.cueId, 'start_1234abcd', 'Ren\'Py will look for voice/start_1234abcd.ogg');
  assert.equal(changed.audioAssetId, 'v1');
  assert.equal(voiceStatus(project, changed), 'text-changed');
  assert.deepEqual(report.voiceTextChanged.map(change => change.cueId), ['start_1234abcd']);
  assert.equal(project.lines[1].cueId, 'start_052f3bd8');
  assert.equal(project.lines[1].audioAssetId, 'v1b', 'unchanged lines are found by their identifier');
  assert.equal(speakerOf(project, changed), 'Eileen R', 'the renamed character is found by its Ren\'Py name');
  assert.equal(project.characters.some(character => character.name === 'e'), false);
});

test('a Ren\'Py voice pack goes to game/voice/<identifier> with the manifests next to game/', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'replay-renpy-')), game = path.join(root, 'game'), packs = new VoicePackFolders();
  await fs.mkdir(game);
  let picked = root;
  const previous = { desktop: globalThis.replayDesktop, audio: globalThis.AudioContext };
  globalThis.AudioContext = class { async decodeAudioData() { const samples = new Float32Array(2400).fill(0.1); return { numberOfChannels: 1, sampleRate: 24000, duration: 0.1, getChannelData: () => samples }; } close() { return Promise.resolve(); } };
  globalThis.replayDesktop = { async voicePack(request) { try { const value = request.action === 'choose' ? await packs.open(picked) : request.action === 'write' ? await packs.write(request.token, request.path, request.data) : packs.close(request.token); return { ok: true, value: value ?? null }; } catch (error) { return { ok: false, error: { message: error.message } }; } } };
  t.after(async () => { globalThis.replayDesktop = previous.desktop; globalThis.AudioContext = previous.audio; packs.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  const { exportVoicePack } = await import('../web/voice-pack-export.js');
  const project = normalizeReplayProject(parseRenpyDialogueTab(TAB));
  project.assets.push({ id: 'v', kind: 'voice', name: 'v' });
  project.lines[0].audioAssetId = 'v';
  const resolveAsset = async () => new Blob(['x']);
  const result = await exportVoicePack({ project, resolveAsset, engine: 'renpy' });
  assert.equal(result.folder, 'game/voice');
  assert.equal(result.autoVoice, 'define config.auto_voice = "voice/{id}.ogg"');
  assert.deepEqual(await fs.readdir(path.join(game, 'voice')), ['start_a170b500.ogg']);
  assert.deepEqual((await fs.readdir(root)).sort(), ['game', 'voice-manifest.csv', 'voice-manifest.json'], 'manifests stay out of the shipped game folder');
  assert.equal(result.withoutEngineId, 0);
  picked = game;
  const again = await exportVoicePack({ project, resolveAsset, engine: 'renpy', format: 'wav' });
  assert.equal(again.folder, 'voice', 'picking game/ itself works too');
  assert.equal(again.autoVoice, 'define config.auto_voice = "voice/{id}.wav"');
  assert.deepEqual((await fs.readdir(path.join(game, 'voice'))).sort(), ['start_a170b500.ogg', 'start_a170b500.wav']);
  const ours = normalizeReplayProject(parseRenpyDialogueTab(TAB));
  ours.lines[0].cueId = undefined;
  ours.cueIdNext = 1;
  normalizeReplayProject(ours);
  ours.assets.push({ id: 'v', kind: 'voice', name: 'v' });
  ours.lines[0].audioAssetId = 'v';
  picked = root;
  assert.equal((await exportVoicePack({ project: ours, resolveAsset, engine: 'renpy' })).withoutEngineId, 1, 'a line numbered by Replay Lab is pointed out');
});
