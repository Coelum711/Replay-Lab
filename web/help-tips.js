/**
 * The small circled "i" next to a module: click it and the shortest how-to floats beside it.
 * Not a dialog: nothing behind it is blocked, and a click elsewhere, Esc or the "i" again closes it.
 * Place `<button type="button" class="help-tip" data-help="voice-pack" aria-label="怎么用：配音包">i</button>`
 * anywhere; the guide text lives in HELP below, so it is easy to keep short and in one place.
 */

/** Each guide: a title and a few steps. Keep every step to one short sentence. */
export const HELP = {
  'cue-ids': {
    title: '台词 ID',
    steps: [
      '每句台词有一个固定的 ID（如 L0042），选中一句就能在行尾看到。在这里改字、改裏文，ID 都不会变。',
      '勾上「把台词 ID 写回台本」再按剧情台本解析，ID 会写到台本每行末尾：伊万：你好 #L0042',
      '以后改台本时留着行尾的 ID，再导入时改了字也能对上原来的配音。',
      '搜索框可以直接搜 ID。'
    ]
  },
  reimport: {
    title: '改了台本再导入',
    steps: [
      '只有重新导入台本时才会重新对应句子：行尾带 #ID 的按 ID 找，没带的按文字找。',
      '勾着这一项再导入，只换台本，角色、声音、演出都保留。',
      '只改了几个字的句子沿用原来的配音，标成「文字改过」，导入后会逐句列出来。',
      '三个字以内的短句要一字不差才算同一句。',
      '写了裏文（|||）的句子只看裏文有没有变。'
    ]
  },
  'voice-pack': {
    title: '导出配音包',
    steps: [
      '点「导出配音包…」，选一个文件夹。',
      '配音存成 voice/L0042.ogg，旁边有 CSV 和 JSON 清单，Numbers / Excel 能直接打开。',
      '重 roll 后再导出到同一个文件夹：只更新变了的，旧文件备份在工程的 exports/配音备份/。',
      '状态分已确认、待重录、文字改过、未配音；可以勾选不导出文字改过和待重录的句子。',
      '几个工程（比如第一话、第二话）的配音要放进同一个文件夹时，自己把前缀改成 E1、E2，或各用一个子文件夹；会撞名时导出前会先问你。'
    ]
  },
  'voice-import': {
    title: '按 ID 导回配音',
    steps: [
      '配音演员照着清单录音，文件名用台词 ID，例如 L0042.wav。',
      '点「按 ID 导回配音…」，选他们交回来的文件夹。',
      '先看列表：新配上、替换、找不到 ID、同一 ID 有多个文件；没问题再点「绑定」。',
      '被替换的配音留在这句的「版本」里，可以切回去。'
    ]
  },
  engines: {
    title: '给游戏引擎',
    steps: [
      'Ren\'Py：启动器「提取对话 → Tab 分隔表格」得到 dialogue.tab，导入进来。',
      'Ren\'Py：配好音后选 Ren\'Py 导出，选 Ren\'Py 工程文件夹，再在 options.rpy 加一行 define config.auto_voice = "voice/{id}.ogg"',
      'TyranoScript：选 TyranoScript 导出，选 Tyrano 工程文件夹；再用「其他导出格式 → TyranoScript」导出 .ks。Safari 要选 WAV。',
      'RPG Maker：导入工程、配好音后选 RPG Maker，点「写回 RPG Maker 工程…」，选同一个工程文件夹，看过列表再点「写回」。',
      'RPG Maker：写回前在 RPG Maker 里保存并关闭工程。配音写到 audio/voice/，每句「显示文字」上面加一条注释 <voice:L0042>。'
    ]
  },
  'rpgmaker-import': {
    title: '导入 RPG Maker 工程',
    steps: [
      '选 RPG Maker 的工程文件夹（里面有 data 文件夹的那个），MZ 和 MV 都可以。',
      '地图、公共事件、敌群里的每个「显示文字」变成一句台词，按地图和事件分场景。',
      '只想给几张地图配音：在那些地图的备注里写 <ReplayLab>，或放一个名字、备注或注释带 <ReplayLab> 的事件；一个标记都没有就导入全部。',
      '说话人用名字栏（MZ）或开头一行的【名字】；都没有就按脸图区分，之后可以改名。',
      '在 RPG Maker 里改了台词就再导入一次；勾着「保留角色素材…」时会沿用原来的配音。'
    ]
  },
  'voice-review': {
    title: '审听台',
    steps: [
      '点「从头连续试听」，听到不满意的就勾「重录」，最后点「重录已标记的句子」。',
      '「显示」可以只看待重录、文字改过或偏短的句子。',
      '文字改过：台词改了、配音还是旧的。重 roll 一下，或者觉得能用就点「保留这条」。',
      '「版本」里可以试听、切回以前的版本。'
    ]
  }
};

const STYLE = `
.help-tip{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;min-height:0;margin:0 0 0 5px;padding:0;border:1px solid currentColor;border-radius:50%;background:transparent;color:var(--muted,#98a3bc);font:italic 600 10px/1 Georgia,"Times New Roman",serif;cursor:pointer;vertical-align:middle;opacity:.8}
.help-tip:hover,.help-tip[aria-expanded="true"]{opacity:1;color:var(--text,#edf2ff)}
.help-tip:focus-visible{outline:2px solid var(--accent,#6774e8);outline-offset:1px}
.help-pop{position:fixed;z-index:2147483000;width:max-content;max-width:min(320px,calc(100vw - 16px));padding:10px 12px;border:1px solid var(--line,#30384b);border-radius:10px;background:var(--panel,#181c25);color:var(--text,#edf2ff);box-shadow:0 10px 28px rgba(0,0,0,.4);font:12px/1.55 system-ui,-apple-system,"PingFang SC",sans-serif;text-align:left;white-space:normal}
.help-pop[hidden]{display:none}
.help-pop strong{display:block;margin-bottom:4px;font-size:13px}
.help-pop ol{margin:0;padding-left:18px}
.help-pop li+li{margin-top:3px}
`;

/** Wires every `[data-help]` button in the document (now and later) to its floating guide. */
export function installHelpTips(doc = document) {
  if (doc.__replayHelpTips) return doc.__replayHelpTips;
  const style = doc.createElement('style');
  style.textContent = STYLE;
  doc.head.append(style);
  const panel = doc.createElement('div');
  panel.className = 'help-pop';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.id = 'helpPop';
  panel.hidden = true;
  doc.body.append(panel);
  let current = null;

  const place = ({ closeIfGone = false } = {}) => {
    if (!current) return;
    const view = doc.defaultView, box = current.getBoundingClientRect();
    // Scrolled or folded out of sight: the guide goes with it.
    if (closeIfGone && !box.width && !box.height) { close(); return; }
    const width = panel.offsetWidth || 300, height = panel.offsetHeight || 120, gap = 6;
    const left = Math.max(8, Math.min(box.left, (view?.innerWidth || 1200) - width - 8));
    const below = box.bottom + gap, above = box.top - gap - height;
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(below + height > (view?.innerHeight || 800) - 8 && above > 8 ? above : below)}px`;
  };
  function close() {
    if (!current) return;
    current.setAttribute('aria-expanded', 'false');
    current = null;
    panel.hidden = true;
  }
  function open(button) {
    const guide = HELP[button.dataset.help];
    if (!guide) return;
    if (current) current.setAttribute('aria-expanded', 'false');
    const title = doc.createElement('strong'), list = doc.createElement('ol');
    title.textContent = guide.title;
    for (const step of guide.steps) { const item = doc.createElement('li'); item.textContent = step; list.append(item); }
    panel.replaceChildren(title, list);
    panel.setAttribute('aria-label', `怎么用：${guide.title}`);
    panel.hidden = false;
    current = button;
    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-controls', panel.id);
    place();
  }

  doc.addEventListener('click', event => {
    const button = event.target?.closest?.('[data-help]');
    if (button) {
      // Inside a <label> or <summary> the click must not also tick the box or fold the section.
      event.preventDefault();
      event.stopPropagation();
      if (current === button) close(); else open(button);
      return;
    }
    if (current && !panel.contains(event.target)) close();
  }, true);
  doc.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !current) return;
    const button = current;
    close();
    button.focus?.();
  });
  const follow = () => place({ closeIfGone: true });
  doc.defaultView?.addEventListener('resize', follow);
  doc.addEventListener('scroll', follow, true);
  doc.__replayHelpTips = { open, close, panel, get current() { return current; } };
  return doc.__replayHelpTips;
}
