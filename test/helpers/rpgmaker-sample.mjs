import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** A small RPG Maker MZ/MV project's data/ as the editor saves it (only the fields the importer reads). */
const show = (indent, face, faceIndex, name, ...rows) => [{ code: 101, indent, parameters: name === undefined ? [face, faceIndex, 0, 2] : [face, faceIndex, 0, 2, name] }, ...rows.map(row => ({ code: 401, indent, parameters: [row] }))];
const end = indent => ({ code: 0, indent, parameters: [] });
/** `tags`: put <ReplayLab> on the beach map (a marker event), the inn common event (a comment) and/or the village map's note. */
export function sampleGame({ elder = '欢迎来到\\C[2]村庄\\C[0]。', tags = {} } = {}) {
  const files = {
    'MyGame/data/System.json': { gameTitle: '潜鸟之夜', currencyUnit: 'G' },
    'MyGame/data/Actors.json': [null, { id: 1, name: 'リード' }, { id: 2, name: 'プリシア' }],
    'MyGame/data/MapInfos.json': [null, { id: 1, name: '村庄', order: 2, parentId: 0 }, { id: 2, name: '海边', order: 1, parentId: 0 }],
    'MyGame/data/Map001.json': { displayName: '', note: tags.villageNote ? '<replaylab> 只给这里配音' : '', events: [null, { id: 1, name: '村长', pages: [{ list: [
      ...show(0, 'Actor1', 0, '村长', elder, '你身上有 100\\G 吗？'),
      { code: 102, indent: 0, parameters: [['有', '没有'], 1, 0, 2, 0] },
      { code: 402, indent: 0, parameters: [0, '有'] },
      { code: 108, indent: 1, parameters: ['<voice:L0042>'] },
      ...show(1, '', 0, '', '【\\N[1]】', '给你。\\!'),
      end(1), { code: 404, indent: 0, parameters: [] }, end(0)
    ] }] }, null] },
    'MyGame/data/Map002.json': { events: [null,
      { id: 1, name: '海浪', pages: [{ list: [...show(0, '', 0, undefined, '海浪拍打着礁石。'), end(0)] }] },
      { id: 2, name: '渔夫', pages: [{ list: [...show(0, 'People1', 3, undefined, '今天风大。'), end(0)] }] },
      ...(tags.beachEvent ? [{ id: 3, name: '配音标记', note: '<ReplayLab>', pages: [{ list: [end(0)] }] }] : [])] },
    'MyGame/data/CommonEvents.json': [null, { id: 1, name: '旅店', list: [...(tags.innComment ? [{ code: 108, indent: 0, parameters: ['<ReplayLab>'] }] : []), ...show(0, '', 0, '\\N[2]', '晚安。'), end(0)] }],
    'MyGame/data/Troops.json': [null, { id: 1, name: '史莱姆', pages: [{ list: [...show(0, '', 0, '史莱姆', '咕噜。'), end(0)] }] }]
  };
  return Object.entries(files).map(([path, value]) => ({ path, text: JSON.stringify(value) }));
}

/** The files on disk in a new temporary folder, laid out like an RPG Maker project (MyGame/data/… → data/…); removed after the test. */
export async function gameFolder(t, files = sampleGame()) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'replay-rpgmaker-'));
  for (const file of files) {
    const target = path.join(root, file.path.replace(/^[^/]+\//, ''));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file.text);
  }
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
