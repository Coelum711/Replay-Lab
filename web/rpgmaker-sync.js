/**
 * 写回 RPG Maker (desktop app): the author picks the RPG Maker project once; Replay Lab reads its
 * data/, finds each line's 显示文字 (src/editor/rpgmaker-sync.ts) and shows what would change.
 * Only after the author confirms are the voices written to audio/voice/<台词 ID>.ogg (in place, like
 * any voice pack) and a comment `<voice:ID>` / `<line:ID>` put above each 显示文字 found; the main
 * process backs up every data file it changes and refuses to write one RPG Maker saved meanwhile.
 * Last, the playback plugin js/plugins/ReplayLabVoice.js is put in or updated; turning it on in
 * RPG Maker's 插件管理 is left to the author.
 */
import { applyRpgMakerMarkers, cueIdKey, desktopResult, planRpgMakerSync, rpgMakerMarkerEdits, scanRpgMakerProject, voicePackClash, voicePackEntries } from '../dist/index.js';
import { closeVoiceFolder, describeVoiceTally, listVoiceFiles, readVoiceManifest } from './voice-folder.js';
import { RPGMAKER_VOICE_FOLDER, exportVoicePack } from './voice-pack-export.js';

const call = (desktop, request) => desktopResult(desktop.rpgMaker(request));

export const RPGMAKER_SYNC_LABELS = { id: '按 ID', text: '按文字', context: '按前后句', taken: '已标着别的 ID', ambiguous: '分不清', missing: '没找到' };

/**
 * IDs (cueIdKey) of the found lines that will have a voice in audio/voice/ once exported: the ones
 * exported now, and the ones whose file is there already (a line left out as 待重录 keeps playing
 * its old take rather than going silent).
 */
function expectedVoices(project, plan, skipStatuses, present) {
  const found = new Set(plan.rows.filter(row => row.block).map(row => row.lineId));
  const entries = voicePackEntries(project, { format: 'ogg', folder: RPGMAKER_VOICE_FOLDER }, project.lines.filter(line => found.has(line.id)));
  return new Set([...entries.filter(entry => entry.file && !skipStatuses.includes(entry.status)).map(entry => cueIdKey(entry.id)), ...present]);
}

/** IDs (cueIdKey) of the .ogg files now in the game's audio/voice/. */
async function presentVoices(opened, desktop) {
  if (!opened.voice) return new Set();
  const names = (await listVoiceFiles(opened.voice, RPGMAKER_VOICE_FOLDER, desktop)).map(file => file.name);
  return new Set(names.filter(name => /\.ogg$/i.test(name)).map(name => cueIdKey(name.slice(0, -4))));
}

/**
 * Picks the RPG Maker project and plans the write-back; nothing is written. Null when the author
 * cancels. The result goes to writeRpgMakerSync, or to closeRpgMakerSync to drop it.
 */
export async function prepareRpgMakerSync({ project, lines, skipStatuses = [], workspaceId = null, desktop = globalThis.replayDesktop }) {
  if (!desktop?.rpgMaker) throw new Error('写回 RPG Maker 工程要在 Replay Lab 桌面版里用');
  const opened = await call(desktop, { action: 'choose', workspaceId });
  if (!opened) return null;
  try {
    const files = await call(desktop, { action: 'read', token: opened.token });
    const data = files.map(file => ({ path: `data/${file.name}`, text: file.text }));
    const plan = planRpgMakerSync(project, scanRpgMakerProject(data), lines);
    const plugin = await call(desktop, { action: 'plugin-status', token: opened.token });
    const present = await presentVoices(opened, desktop);
    // Another project's voice pack in the game (its voice-manifest.json): told in the preview already.
    const manifest = opened.voice ? await readVoiceManifest(opened.voice, desktop) : null;
    // Every ID counts, voiced or not yet: a line voiced later would take the other project's file.
    const clash = voicePackClash(project, project.lines.filter(line => line.cueId).map(line => ({ file: `${RPGMAKER_VOICE_FOLDER}/${line.cueId}.ogg` })), manifest);
    return { opened, files, data, plan, plugin, project, skipStatuses, clash, voiced: expectedVoices(project, plan, skipStatuses, present) };
  } catch (error) {
    await closeRpgMakerSync({ opened }, desktop);
    throw error;
  }
}

export async function closeRpgMakerSync(pending, desktop = globalThis.replayDesktop) {
  const opened = pending?.opened;
  if (!opened || !desktop?.rpgMaker) return;
  await call(desktop, { action: 'close', token: opened.token }).catch(() => {});
  if (opened.voice) await closeVoiceFolder(opened.voice, desktop);
}

const count = (rows, status) => rows.filter(row => row.status === status).length;
const who = row => `${row.character}：${row.text.replace(/\s+/g, ' ')}`;

/** The preview: a few short paragraphs and one row per line that changes or needs a look. */
export function describeRpgMakerPlan(pending, { replaceTaken = false } = {}) {
  const { plan } = pending, rows = plan.rows;
  const edits = rpgMakerMarkerEdits(plan, pending.voiced, { replaceTaken });
  const found = rows.filter(row => row.block && (row.status !== 'taken' || replaceTaken)).length;
  const taken = count(rows, 'taken'), ambiguous = count(rows, 'ambiguous'), missing = count(rows, 'missing');
  const inserted = edits.filter(edit => edit.change === 'insert').length, updated = edits.length - inserted;
  const voiced = rows.filter(row => row.block && (row.status !== 'taken' || replaceTaken) && pending.voiced.has(cueIdKey(row.id))).length;
  const how = ['id', 'text', 'context'].map(status => count(rows, status) && `${RPGMAKER_SYNC_LABELS[status]} ${count(rows, status)}`).filter(Boolean);
  const title = plan.title ? `《${plan.title}》` : '这个 RPG Maker 工程';
  const paragraphs = [];
  const suspect = plan.suspect?.length ?? 0, clash = pending.clash;
  if (suspect || clash) {
    const other = clash?.otherProject ? `另一个 Replay Lab 工程《${clash.otherProject}》` : '另一个 Replay Lab 工程';
    const why = [clash && `${RPGMAKER_VOICE_FOLDER}/ 里有它的配音，和这里的台词 ID 同名（比如 ${clash.files[0]}）`, suspect && `${suspect} 处标记的 ID 和这里一样、文字却对不上`].filter(Boolean).join('；');
    paragraphs.push(`这个游戏里好像还有${other}写回的台词：${why}。两个工程用同一个台词 ID 前缀的话，配音文件会互相盖掉。先在「台词 ID 前缀」给这个工程换一个（比如 E2），再写回。${suspect ? '对不上的标记这次不按 ID 认，也不会改。' : ''}`);
  }
  const change = [inserted && `加标记 ${inserted} 句`, updated && `改标记 ${updated} 句`].filter(Boolean).join('、');
  const ready = found - edits.length;
  paragraphs.push(found
    ? `在${title}里找到 ${found} / ${rows.length} 句（${how.join('，')}${replaceTaken && taken ? `，换掉别的 ID ${taken}` : ''}）。${change ? `写回会${change}${ready ? `，其余 ${ready} 句已经标好` : ''}` : '标记都已经是最新的'}。${voiced ? `有配音的 ${voiced} 句标 <voice:ID>，配音写到 ${RPGMAKER_VOICE_FOLDER}/。` : '这些句子还没有配音，只标 <line:ID>。'}`
    : `在${title}里一句都没找到。`);
  const skipped = [taken && !replaceTaken && `已经标着别的 ID ${taken} 句`, ambiguous && `一样的文字有好几处、分不清 ${ambiguous} 句`, missing && `RPG Maker 里没找到 ${missing} 句`].filter(Boolean);
  if (skipped.length) paragraphs.push(`不会写：${skipped.join('，')}。${ambiguous || missing ? '在 RPG Maker 里改过台词的话，先重新导入一次 RPG Maker 工程，再写回。' : ''}`);
  const differs = rows.filter(row => row.textDiffers).length;
  if (differs) paragraphs.push(`有 ${differs} 句按 ID 找到了，但 RPG Maker 里的文字和这里不一样；重新导入一次就能看到哪些配音要重录。`);
  if (plan.scope.tagged) paragraphs.push(`只看了标了 <ReplayLab> 的地方：${[...plan.scope.maps, ...plan.scope.commonEvents, ...plan.scope.troops].join('、') || '（没有）'}。`);
  const others = [plan.unmatched && `还有 ${plan.unmatched} 句「显示文字」不在这个工程里`, plan.stale.length && `${plan.stale.length} 个标记不是这个工程的`].filter(Boolean);
  if (others.length) paragraphs.push(`RPG Maker 里${others.join('，')}，都不动。`);
  if (found && pending.plugin) paragraphs.push(pending.plugin.installed
    ? `播放配音的插件 ${pending.plugin.path} 会一起更新${pending.plugin.enabled === false ? '；它在「插件管理」里还没打开，设为 ON 才会播放' : ''}。`
    : `还会放进播放配音的插件 ${pending.plugin.path}；写完在 RPG Maker 的「插件管理」里加上它、设为 ON。`);
  paragraphs.push('写回前先在 RPG Maker 里保存并关闭这个工程，写完再打开：开着工程时 RPG Maker 一保存，就会把标记盖掉。要改的 data 文件会先备份。');

  const byBlock = new Map(edits.map(edit => [edit.block, edit]));
  const order = { taken: 0, ambiguous: 1, missing: 2 };
  const items = rows
    .map(row => {
      const edit = row.block ? byBlock.get(row.block) : null;
      const where = row.block ? ` → ${row.block.scene}` : '';
      if (row.status === 'taken' && !replaceTaken) return { rank: 0, row, text: `${RPGMAKER_SYNC_LABELS.taken} ${row.markedAs}  ${row.id} ${who(row)}${where}` };
      if (row.status === 'ambiguous') return { rank: 1, row, text: `${RPGMAKER_SYNC_LABELS.ambiguous}（${row.candidates} 处）  ${row.id} ${who(row)}` };
      if (row.status === 'missing') return { rank: 2, row, text: `${RPGMAKER_SYNC_LABELS.missing}  ${row.id} ${who(row)}` };
      if (!edit) return row.textDiffers ? { rank: 3, row, text: `文字不一样  ${row.id} ${who(row)}${where}` } : null;
      const before = row.block.marker ? `（原来 <${row.block.marker.kind}:${row.block.marker.id}>）` : '';
      return { rank: 4, row, text: `${edit.change === 'insert' ? '加' : '改成'} ${edit.marker}${before}${row.textDiffers ? ' · 文字不一样' : ''}  ${who(row)}${where}` };
    })
    .filter(Boolean)
    .sort((a, b) => a.rank - b.rank || (order[a.row.status] ?? 9) - (order[b.row.status] ?? 9) || a.row.row - b.row.row)
    .map(item => item.text);
  return { paragraphs, items, found, taken, edits: edits.length };
}

/**
 * Writes what the preview showed: first the voices of the found lines into audio/voice/, then the
 * markers, `<voice:ID>` only for lines whose file is now in the game. Returns `{ cancelled }` (the
 * folder holds another project's voice pack and the author said no) or a summary.
 */
export async function writeRpgMakerSync({ pending, resolveAsset, replaceTaken = false, onProgress, confirmOverwrite, desktop = globalThis.replayDesktop }) {
  const { opened, project, plan } = pending;
  try {
    const found = new Set(plan.rows.filter(row => row.block && (row.status !== 'taken' || replaceTaken)).map(row => row.lineId));
    const lines = project.lines.filter(line => found.has(line.id));
    // Listed before the export, which closes the voice folder when it is done.
    const present = await presentVoices(opened, desktop);
    let voices = null;
    if (lines.length) {
      voices = await exportVoicePack({ project, lines, resolveAsset, engine: 'rpgmaker', format: 'ogg', skipStatuses: pending.skipStatuses, target: opened.voice, onProgress, confirmOverwrite });
      if (voices.cancelled) return { cancelled: true, clash: voices.clash };
    }
    // Exported now, or already there from an earlier write-back (left out this time, e.g. as 待重录).
    const voiced = new Set([...(voices?.entries ?? []).filter(entry => entry.file).map(entry => cueIdKey(entry.id)), ...present]);
    const edits = rpgMakerMarkerEdits(plan, voiced, { replaceTaken });
    const changes = applyRpgMakerMarkers(pending.data, edits);
    let written = { written: [], backup: null, backupIn: null };
    if (changes.length) {
      onProgress?.('正在写回 RPG Maker 的 data…');
      const hashes = new Map(pending.files.map(file => [`data/${file.name}`, file.hash]));
      written = await call(desktop, { action: 'write', token: opened.token, files: changes.map(change => ({ name: change.path.split('/').pop(), text: change.text, expected: hashes.get(change.path) })) });
    }
    const plugin = found.size ? await call(desktop, { action: 'install-plugin', token: opened.token }) : null;
    return {
      directory: opened.path,
      voices,
      inserted: changes.reduce((sum, change) => sum + change.inserted, 0),
      updated: changes.reduce((sum, change) => sum + change.updated, 0),
      voicedMarkers: edits.filter(edit => edit.marker.startsWith('<voice:')).length,
      files: written.written.map(file => file.name),
      backup: written.backup ?? plugin?.backup ?? null,
      backupIn: written.backupIn ?? plugin?.backupIn ?? null,
      plugin
    };
  } finally {
    await closeRpgMakerSync(pending, desktop);
  }
}

/** `已写回 …：加标记 4 句……` */
export function describeRpgMakerResult(result) {
  const where = result.backupIn === 'project' ? `工程文件夹的 ${result.backup}` : ` RPG Maker 工程的 ${result.backup}`;
  const data = result.files.length
    ? `${[result.inserted && `加标记 ${result.inserted} 句`, result.updated && `改标记 ${result.updated} 句`].filter(Boolean).join('、')}（改了 ${result.files.length > 3 ? `${result.files.slice(0, 3).join('、')} 等 ${result.files.length} 个文件` : result.files.join('、')}，旧文件备份在${where}）`
    : '标记都已经是最新的，data 没改';
  const pack = result.voices;
  const voices = !pack ? ''
    : pack.tally.written.length || pack.skipped.length ? `配音（${RPGMAKER_VOICE_FOLDER}/）：${describeVoiceTally(pack.tally)}${pack.skipped.length ? `；没导出：${pack.skipped.join('、')}` : ''}。`
    : `还没有配音；voice-manifest.csv / .json 列了这 ${pack.entries.length} 句和它们的台词 ID，可以拿去录音。`;
  const plugin = result.plugin;
  const installed = !plugin ? '' : plugin.status === 'created' ? `插件放进了 ${plugin.path}` : plugin.status === 'updated' ? `插件 ${plugin.path} 更新了` : `插件 ${plugin.path} 没变`;
  const play = plugin?.enabled ? '，在「插件管理」里已经是 ON，游戏里有配音的句子会播放。' : `${installed ? '。' : ''}在 RPG Maker 的「插件管理」里加上 ReplayLabVoice、设为 ON，游戏里才会播放。`;
  return `已写回 ${result.directory}：${data}。${voices}${installed}${play}`;
}
