import { cueIdKey, isValidCueId } from '../core/cue-ids.js';
import { createLine, createProject } from '../core/project.js';
import type { ReplayProject } from '../core/types.js';
import type { ReplayImporter } from './types.js';

/**
 * Ren'Py launcher「提取对话」→「Tab 分隔表格」: dialogue.tab. Ren'Py (renpy/translation/dialogue.py)
 * writes the header `Identifier  Character  Dialogue  Filename  Line Number  Ren'Py Script` and one
 * row per say statement. The identifier is what `config.auto_voice = "voice/{id}.ogg"` plays by, so
 * it becomes the line's 台词 ID; Character is the speaker's variable (`e`; empty for the narrator;
 * `extend e` for extend). Menu captions (`<menu caption>`) and translatable strings (no identifier)
 * are not lines and are skipped. Without --escape the launcher writes `\\`, `\t`, `\n` for backslash,
 * tab and newline; with it also `\"` and the other C escapes.
 */
const HEADER = ['Identifier', 'Character', 'Dialogue'];

export function isRenpyDialogueTab(input: string): boolean {
  const first = input.replace(/^﻿/, '').split(/\r?\n/, 1)[0] ?? '';
  return first.split('\t').slice(0, 3).join('\t') === HEADER.join('\t');
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', "'": "'", '\\': '\\', a: '', b: '', f: '', v: '' };

export function unescapeRenpyCell(value: string): string {
  return value.replace(/\\(.)/g, (_, char: string) => ESCAPES[char] ?? char);
}

/** Ren'Py text tags off (`{i}`, `{w=0.5}`, `{color=…}`, ruby readings), `{{` / `[[` back to plain braces. */
export function renpyPlainText(text: string): string {
  return text
    .replace(/\{rt\}[\s\S]*?\{\/rt\}/g, '')
    .replace(/\{\{/g, '\u0000B').replace(/\[\[/g, '\u0000S')
    .replace(/\{[^{}]*\}/g, '')
    .replace(/\u0000B/g, '{').replace(/\u0000S/g, '[')
    .trim();
}

/** The speaker variable of a row: `extend e` continues `e`; a quoted name loses its quotes; '' is the narrator. */
export function renpySpeaker(who: string): string {
  let name = who.trim();
  if (name === 'extend') return '';
  const extend = /^extend\s+(.+)$/.exec(name);
  if (extend) name = extend[1]!.trim();
  const quoted = /^(['"])(.*)\1$/.exec(name);
  return quoted ? quoted[2]!.trim() : name;
}

/** The label a line belongs to (from `start_a170b500` / `start_a170b500_1`), else the file name. */
function sceneOf(id: string, file = ''): string {
  const label = /^(.+)_[0-9a-f]{8}(?:_\d+)?$/.exec(id)?.[1];
  return label ?? file.split(/[\\/]/).pop()?.replace(/\.rpy$/i, '') ?? '';
}

export function parseRenpyDialogueTab(input: string, title = "Ren'Py dialogue"): ReplayProject {
  const project = createProject(title);
  const seen = new Set<string>();
  let scene = '';
  input.replace(/^﻿/, '').split(/\r?\n/).forEach((row, index) => {
    if (!row.trim() || (index === 0 && isRenpyDialogueTab(row))) return;
    const cells = row.split('\t');
    const id = (cells[0] ?? '').trim();
    if (!id || id === '<menu caption>') return;
    const text = renpyPlainText(unescapeRenpyCell(cells[2] ?? ''));
    if (!text) return;
    const who = renpySpeaker(unescapeRenpyCell(cells[1] ?? ''));
    const line = createLine(project, who || '旁白', text, who ? 'dialogue' : 'narration');
    if (isValidCueId(id) && !seen.has(cueIdKey(id))) { seen.add(cueIdKey(id)); line.cueId = id; }
    const place = sceneOf(id, cells[3]);
    if (place && place !== scene) { line.sceneTitle = place; scene = place; }
    project.lines.push(line);
  });
  // Characters arrive named by their Ren'Py variable (`e`). Keep that name as an alias, so a later
  // dialogue.tab still finds the character after it is renamed in Replay Lab (`e` → `Eileen`).
  for (const character of project.characters) {
    if (character.name !== '旁白' && !(character.aliases ?? []).includes(character.name)) character.aliases = [...(character.aliases ?? []), character.name];
  }
  if (seen.size) project.cueIdsFromSource = 'engine';
  return project;
}

export const RenpyDialogueImporter: ReplayImporter = {
  id: 'renpy-dialogue',
  label: "Ren'Py 提取的对话（dialogue.tab）",
  extensions: ['.tab'],
  sniff: input => isRenpyDialogueTab(input) ? 0.99 : 0,
  parse: (input, context) => parseRenpyDialogueTab(input, context?.title ?? context?.sourceName ?? "Ren'Py dialogue")
};
