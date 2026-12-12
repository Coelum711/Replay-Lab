import { cueIdKey, isValidCueId } from '../core/cue-ids.js';
import { createLine, createProject } from '../core/project.js';
import type { ReplayProject } from '../core/types.js';

/**
 * RPG Maker MZ / MV projects. Every 显示文字 (event command 101 and the 401 text lines after it) in
 * the maps, common events and troops of `data/` becomes a line, in editor order: maps by the editor's
 * map tree, events by id, pages in order, then common events and troops. A 显示文字 Replay Lab marked
 * earlier (a comment `<voice:L0042>` or `<line:L0042>` right above it) keeps that 台词 ID.
 */

export interface RpgMakerFile {
  /** Path inside the picked folder, e.g. `data/Map001.json` (only the file name is used). */
  path: string;
  text: string;
}

interface Command { code: number; indent?: number; parameters?: unknown[] }

/** The comment Replay Lab writes above a 显示文字: `<voice:L0042>` (has a recording) or `<line:L0042>`. */
export const RPGMAKER_MARKER = /^<(voice|line):([A-Za-z0-9_][A-Za-z0-9_.-]{0,63})>$/;

export function rpgMakerMarker(command: Command | null | undefined): { kind: 'voice' | 'line'; id: string } | null {
  if (!command || command.code !== 108) return null;
  const match = RPGMAKER_MARKER.exec(String(command.parameters?.[0] ?? '').trim());
  return match ? { kind: match[1] as 'voice' | 'line', id: match[2]! } : null;
}

export interface RpgMakerTextContext { actors?: readonly string[]; currency?: string }

/** Escape codes → the words a player reads: actor names and the currency unit filled in; colours, icons, waits, variables and plugin codes dropped. */
export function rpgMakerPlainText(text: string, context: RpgMakerTextContext = {}): string {
  return String(text ?? '')
    .replace(/\\\\/g, '\u0000')
    .replace(/\\N\[(\d+)\]/gi, (_, n: string) => context.actors?.[Number(n)] ?? '')
    .replace(/\\G/gi, context.currency ?? '')
    .replace(/\\[A-Za-z]+(?:\[[^\]]*\])?/g, '')
    .replace(/\\[{}$.|!><^]/g, '')
    .replace(/\u0000/g, '\\')
    .trim();
}

/** Who speaks a 显示文字: MZ's name box; else a first line that is only `【名字】` or `\N[n]`; else the face; else the narrator. */
function speakerOf(parameters: readonly unknown[], rows: string[], context: RpgMakerTextContext): { speaker: string; rows: string[] } {
  const named = rpgMakerPlainText(String(parameters[4] ?? ''), context);
  if (named) return { speaker: named, rows };
  const first = (rows[0] ?? '').trim();
  const bracketed = /^【([^【】]+)】$/.exec(first)?.[1];
  const nameLine = bracketed !== undefined ? rpgMakerPlainText(bracketed, context) : /^\\N\[\d+\]$/i.test(first) ? rpgMakerPlainText(first, context) : null;
  if (nameLine && rows.length > 1) return { speaker: nameLine.trim(), rows: rows.slice(1) };
  const face = String(parameters[0] ?? '').trim();
  return { speaker: face ? `${face}-${Number(parameters[1] ?? 0) + 1}` : '', rows };
}

function parse(text: string | undefined): unknown {
  if (!text) return null;
  try { return JSON.parse(text.replace(/^﻿/, '')); } catch { return null; }
}

const listOf = (value: unknown): Command[] => Array.isArray(value) ? value.filter((item): item is Command => !!item && typeof item === 'object' && typeof (item as Command).code === 'number') : [];

export function parseRpgMakerProject(files: readonly RpgMakerFile[], title = 'RPG Maker'): ReplayProject {
  const byName = new Map(files.map(file => [file.path.split('/').pop()!.toLowerCase(), file.text]));
  const parsed = new Map<string, unknown>();
  const data = (name: string) => {
    const key = name.toLowerCase();
    if (!parsed.has(key)) parsed.set(key, parse(byName.get(key)));
    return parsed.get(key);
  };
  const system = data('System.json') as { gameTitle?: string; currencyUnit?: string } | null;
  const actorList = data('Actors.json');
  const actors = (Array.isArray(actorList) ? actorList as Array<{ name?: string } | null> : []).map(actor => actor?.name ?? '');
  const context: RpgMakerTextContext = { actors, currency: system?.currencyUnit ?? '' };
  const project = createProject(system?.gameTitle?.trim() || title);
  const seen = new Set<string>();
  let place = '';

  const visit = (list: Command[], where: string) => {
    for (let i = 0; i < list.length; i += 1) {
      const command = list[i]!;
      if (command.code !== 101) continue;
      const rows: string[] = [];
      for (let j = i + 1; j < list.length && list[j]!.code === 401; j += 1) rows.push(String(list[j]!.parameters?.[0] ?? ''));
      const { speaker, rows: body } = speakerOf(command.parameters ?? [], rows, context);
      const text = body.map(row => rpgMakerPlainText(row, context)).join('\n').trim();
      if (!text) continue;
      const line = createLine(project, speaker || '旁白', text, speaker ? 'dialogue' : 'narration');
      const marker = rpgMakerMarker(list[i - 1]);
      if (marker && isValidCueId(marker.id) && !seen.has(cueIdKey(marker.id))) { seen.add(cueIdKey(marker.id)); line.cueId = marker.id; }
      if (where !== place) { line.sceneTitle = where; place = where; }
      project.lines.push(line);
    }
  };

  const infoList = data('MapInfos.json');
  const infos = (Array.isArray(infoList) ? infoList as Array<{ id?: number; name?: string; order?: number } | null> : []).filter((info): info is { id: number; name?: string; order?: number } => !!info && Number.isInteger(info.id));
  const mapIds = infos.length
    ? [...infos].sort((a, b) => (a.order ?? a.id) - (b.order ?? b.id)).map(info => info.id)
    : [...byName.keys()].map(name => /^map(\d{3,})\.json$/.exec(name)?.[1]).filter(Boolean).map(Number).sort((a, b) => a - b);
  for (const id of mapIds) {
    const map = data(`Map${String(id).padStart(3, '0')}.json`) as { displayName?: string; events?: Array<{ id?: number; name?: string; pages?: Array<{ list?: unknown }> } | null> } | null;
    if (!map) continue;
    const mapName = infos.find(info => info.id === id)?.name || map.displayName || `Map${String(id).padStart(3, '0')}`;
    for (const event of map.events ?? []) {
      if (!event) continue;
      for (const page of event.pages ?? []) visit(listOf(page?.list), `${mapName} · ${event.name || `EV${String(event.id ?? 0).padStart(3, '0')}`}`);
    }
  }
  for (const event of (data('CommonEvents.json') as Array<{ name?: string; list?: unknown } | null> | null) ?? []) {
    if (event) visit(listOf(event.list), `公共事件 · ${event.name || '未命名'}`);
  }
  for (const troop of (data('Troops.json') as Array<{ name?: string; pages?: Array<{ list?: unknown }> } | null> | null) ?? []) {
    if (!troop) continue;
    for (const page of troop.pages ?? []) visit(listOf(page?.list), `敌群 · ${troop.name || '未命名'}`);
  }

  // A character keeps its RPG Maker name as an alias, so a later import still finds it after a rename.
  for (const character of project.characters) {
    if (character.name !== '旁白' && !(character.aliases ?? []).includes(character.name)) character.aliases = [...(character.aliases ?? []), character.name];
  }
  if (seen.size) project.cueIdsFromSource = true;
  return project;
}

/** File names worth reading from a picked RPG Maker folder. */
export function isRpgMakerDataFile(path: string): boolean {
  const name = path.split('/').pop() ?? '';
  return /^(System|Actors|MapInfos|CommonEvents|Troops|Map\d{3,})\.json$/i.test(name);
}
