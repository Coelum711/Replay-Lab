# Replay Lab

**把跑团 Log / 剧情台本，变成一集有配音、有演出的视觉小说式回放视频。**
完全在自己的电脑上运行：不需要 API 额度，素材和声音不离开本机。

*A local, text-first TRPG replay studio: turn a session log or script into a voiced, staged visual-novel style video, with a director's workbench for AI voice takes.*

![舞台演出效果一览：漫符、文字特效、说话跳动、圆形与百叶窗转场、回忆与夜晚滤镜、章节卡](docs/images/staging-effects.jpg)

## 它和别的工具有什么不同

舞台演出（对话框、转场、滤镜）这些，Ren'Py、Naninovel、RplGen 都做得很好，Replay Lab 只求够用。它真正想解决的是另外两件事：

- **AI 配音导演台。** 不是"点一下生成、不满意重来"，而是像录音棚收 take：每句保留历史版本、排队重 roll、生成完小红点提醒、整场连续审听、标记重录。每句可以单独写表演提示、选声音、选生成方式；还能把一句"念对了"的版本存成参考声音，让别的句子照着那个感觉念。
- **表里双语。** 屏幕显示一种语言、角色念另一种（例如字幕中文、配音日语），两条轨各自修改；中间可以用本地 LLM 翻译，也可以一键复制给任意 AI 网页再粘贴回来。

## 功能

| 方面 | 内容 |
|---|---|
| 台本 | 导入跑团 Log、RplGen RGL、纯文本台本；`角色[情绪\|强度\|补充]：表文 \|\|\| 裏文` 一行写清情绪和朗读文本 |
| 舞台 | 自动上场与站位、说话人焦点与跳动、2D / 2.5D、镜头、立绘图层与口型、转盘 / 骰子 / HP 条 |
| 导演指令 | 在台本里插 `/指令`，左侧有快捷按钮（见下表） |
| 配音 | 本地 [Voicebox](https://github.com/jamiepine/voicebox)（Qwen3-TTS 声音克隆）；可选「情绪桥」让克隆声音听从语气提示 |
| 单句精修 | 版本历史、重 roll 队列、语气快捷菜单、角色设定 / 本句状态提示词、一个角色多个声音、分段表演、语调曲线、参考句 |
| 音频 | BGM / 环境声 / 音效分轨、自动闪避、交叉淡化、打字音 |
| 导出 | 视频导出、可交互网页播放器、TyranoScript / YMM 等格式 |

### 导演指令速查

| 指令 | 例子 | 说明 |
|---|---|---|
| 震动 | `/shake 强 2 随机` | 轻/中/强或像素数，固定或随机节奏，可跨好几句 |
| 闪屏 | `/flash white 0.3` | 黑 / 白 / 红或 `#颜色` |
| 漫符 | `/emote 亚瑟 怒 1.6` | 怒 汗 惊 问 惊问 省略 心 音符 闪 黑线 冒气 灵光 |
| 转场 | `/transition 圆开 1.2` | 切 淡入 溶解 左擦 右擦 上擦 下擦 圆开 圆收 百叶窗 碎点 |
| 滤镜 | `/filter 回忆` | 回忆 夜晚 黄昏 黑白 梦境 暗角 危险；`/filter 无` 关闭 |
| 章节卡 | `/card 第一话 "副标题" 3` | 全屏卡片，会停顿 |
| 其他 | `/bg` `/bgm` `/sfx` `/enter` `/dismiss` `/move` `/expression` `/camera` `/wait` | 背景、音乐、上下场、表情、镜头、停顿 |

台词里还可以加局部文字特效：`{抖}撒手啊{/抖}`、`{大}死眉毛{/大}`，以及 波 小 跳 彩 红 蓝 金 绿 灰。配音和翻译会自动忽略这些标记。

### 单句配音精修

在「施工台 → 朗读 → 重 roll、版本与提示词」：

- **分段表演**：按标点把一句切成几段，每段单独选语气、速度（变速不变调）和段后停顿，分别生成再拼接。适合"前半句平静、后半句爆发"。
- **语调曲线**：9 个点的音高起伏；可以只在本地弯曲现有版本的音高，也可以让情绪桥照着重录。
- **参考句**：把念对的一句存成参考声音，别的句子选用它，普通克隆会模仿它的语气；也可以设为角色默认声音。

### 台词 ID

每句台词（导演指令除外）都有一个固定的 ID，例如 `L0042`，导出的配音和游戏引擎靠它找到这一句。第一次打开或导入时按剧本顺序编号；之后插句、改字、移动、重新导入都不会变，删掉的句子的 ID 也不会再给别的句子。剧本列表的选中行和「当前台词」旁边会显示 ID，搜索框也能搜 ID。

剧情台本里，ID 写在行尾：

```
伊万[生气|强]：你听过潜鸟吗？ ||| 潜鸟、聞いたことある？ #L0042
```

在「导入 / 开始」里勾选「把台词 ID 写回台本」，按剧情台本解析后会把 ID 补到每句的行尾；连上工程文件夹时，还会另存一份 `exports/台本_带ID.txt`。以后改了台本再导入，带 ID 的句子即使改了字，也能对上原来的配音和演出；同一个 ID 换了角色，就只保留 ID。没写 ID 的台本按文字找回原来的句子，见下面的「改台本再导入」。

### Ren'Py

1. 在 Ren'Py 启动器里点「提取对话」，选「Tab 分隔表格（dialogue.tab）」，工程文件夹里会生成 `dialogue.tab`。
2. 在 Replay Lab 的「导入 / 开始」里导入这个文件，或者把内容粘贴进去，点「自动识别并解析」。每句的台词 ID 就是 Ren'Py 的 identifier（比如 `start_a170b500`）。角色名是 Ren'Py 里的变量名（比如 `e`），可以改成正式名字，以后再导入也认得。菜单选项和界面文字不会导入。
3. 配好音后，在「发布 → 配音包」的「给哪个引擎」里选 Ren'Py，导出时选 Ren'Py 的工程文件夹（里面有 `game` 文件夹的那个）。配音写到 `game/voice/<identifier>.ogg`，清单放在 `game` 旁边，不会被打包进游戏。
4. 在 Ren'Py 里加一行，比如放进 `options.rpy`：

```
define config.auto_voice = "voice/{id}.ogg"
```

以后在 Ren'Py 里改了台本，再提取、再导入时：改过字的句子在 Ren'Py 里会换一个新的 identifier。Replay Lab 会按相似的文字找回原来的配音，换成新 ID，并标成"文字改过"；再导出一次配音包，就会写成新的文件名。旧文件名的文件不会被删除。想让某一句的 ID 固定不变，可以在 Ren'Py 台本里给它加 `id` 子句。

### TyranoScript

「其他导出格式 → TyranoScript」导出的 `.ks` 里，有配音的句子会在文字前加一行 `[playse buf=1 storage="voice/L0042.ogg"]`，文件名就是台词 ID。没配音的句子如果跟在有配音的句子后面，前面会先加一行 `[stopse buf=1]`，因为点击翻页不会停掉正在播的声音。配音用 1 号缓冲区，不会和用 0 号的音效互相打断。

配音文件这样放进去：在「发布 → 配音包」的「给哪个引擎」里选 TyranoScript，导出时选 Tyrano 的工程文件夹（里面有 `data` 文件夹的那个），配音会写到 `data/sound/voice/`，和 `.ks` 里的路径一致。改了「放进子文件夹」或格式，`.ks` 也会用同样的路径。

Safari 放不了 `.ogg`（Tyrano 在 Safari 里会改找同名的 `.m4a`）。要在 Safari 或 iPhone 上玩，导出配音包时选 WAV。

### 改台本再导入

勾着「重新导入时保留角色素材 / 声音 / 模板」再导入台本时，按下面的顺序找回原来的句子。找到的句子保留配音、语气、曲线、表情和站位：

1. 行尾写了台词 ID 的，按 ID 找。
2. 显示文字一字不差的。
3. 有裏文的句子，裏文一字不差的。表文怎么改都行，配音照旧算"已确认"。
4. 只差标点或空格的。
5. 前后两句都没改、夹在中间的同一个角色的相似句。最多只能差四分之一的字，所以三个字以内的短句必须一字不差。两句都像同一句旧台词时，哪句都不认。

靠第 4、5 步找回、念的字又变了的句子，配音照旧保留，但状态是"文字改过"。导入后会逐句列出"原文 → 新文"，点一下就跳到那句。在「声音」窗口的审听台选"只看文字改过"，可以逐句试听、重录，或者点"保留这条"。台本里新写的裏文会生效，以前会被工程里旧的裏文盖掉。

### 配音包（给游戏引擎）

「发布 → 配音包」把每句配音按台词 ID 存成 `voice/L0042.ogg`（或 16 位 `.wav`），旁边放 `voice-manifest.csv` 和 `voice-manifest.json`，列出 ID、场景、角色、表文、裏文、朗读语言、语气、当前版本、时长、状态。没配音的句子也在清单里，方便照着清单录音。

- **状态**：已确认、待重录（审听时标了重录）、文字改过（这条配音是按旧台词生成的）、未配音。可以勾选不导出"文字改过"和"待重录"的句子，它们仍然留在清单里。
- **当前版本**：导出文件内容的短哈希，换了配音才会变。
- **再次导出到同一个文件夹**：按 ID 原地更新。内容没变的文件不动；变了的，先把旧文件复制到工程文件夹的 `exports/配音备份/<时间>_<文件夹名>/`，再换成新的，不会再出现 `_2` 文件。备份放在工程里而不是游戏文件夹里，免得被打包进游戏。没连工程文件夹时，备份放在所选文件夹的 `.replaylab-backup/` 里（访达默认隐藏，按 ⌘⇧. 显示），发布游戏前记得删掉。
- **几集放进同一个游戏**：在这里把台词 ID 前缀改成 `E1`、`E2`（得到 `E1_0042`），文件名就不会撞，编号不变。
- **RPG Maker**：「导出选中句给 RPG Maker」也改成按台词 ID 命名（`L0042.ogg`），同样原地更新，不另附清单。
- **按 ID 导回配音**：真人配音照着清单录好、文件名用台词 ID（`L0042.wav`）交回来，点「按 ID 导回配音…」选那个文件夹，会先列出每个文件会怎样：新配上、替换原来的配音、找不到这个 ID、同一个 ID 有多个文件（跳过），确认后才绑定。被替换的配音留在这句的历史版本里，可以切回去。备份文件夹和隐藏文件夹里的文件不看。文件夹里如果有导出时的 `voice-manifest.json`，没改过的导出文件会跳过；而且如果台本在录音后又改了，这句会显示"文字改过"。

## 安装（Mac，Apple Silicon）

1. 到 [Releases](https://github.com/Coelum711/Replay-Lab/releases) 下载 `Replay-Lab-…-Mac-arm64.zip`，解压后把 `Replay Lab.app` 拖进「应用程序」。
2. 这个版本没有 Apple 开发者签名。第一次打开如果被拦，在「系统设置 → 隐私与安全性」里点「仍要打开」；或者在终端运行：
   ```bash
   xattr -dr com.apple.quarantine "/Applications/Replay Lab.app"
   ```
3. 配音需要另外安装 [Voicebox](https://github.com/jamiepine/voicebox)，在里面为角色建好声音（上传几秒到几十秒的干净录音），Replay Lab 默认连接 `http://127.0.0.1:17493`。详见 [`VOICEBOX_LOCAL.md`](VOICEBOX_LOCAL.md)。
4. 可选：想让克隆声音听从「生气」「拖长尾音」这类提示，安装情绪桥（运行 `INSTALL_VOICE_BRIDGE.command`，需要约 9 GB 模型）。详见 [`VOICE_BRIDGE_CN.md`](VOICE_BRIDGE_CN.md)。

> 提示：Voicebox 与情绪桥同时用 1.7B 模型时，显存吃紧的电脑可能会让 Voicebox 崩溃。批量生成时建议先跑完情绪桥的句子，再跑普通克隆的句子。

### 从源码运行

需要 Node.js 20 以上。

```bash
npm install
npm run build
npm run desktop
```

测试：`npm test`。打包 Mac 应用：`npm run package:mac`。

## 文档

- 桌面版使用说明：[`DESKTOP_README_CN.md`](DESKTOP_README_CN.md)
- 实际制作流程：[`HUMAN_WORKFLOW_0.57_CN.md`](HUMAN_WORKFLOW_0.57_CN.md)
- 摄像机与施工台：[`CAMERA_WORKBENCH_0.57_CN.md`](CAMERA_WORKBENCH_0.57_CN.md)
- 语调曲线：[`PROSODY_0.56_CN.md`](PROSODY_0.56_CN.md)
- 音频工作台：[`AUDIO_WORKBENCH.md`](AUDIO_WORKBENCH.md)
- 灯光、滤镜与遮罩图层：[`LIGHTING_FILTERS_MASKS.md`](LIGHTING_FILTERS_MASKS.md)
- 2.5D 舞台：[`2_5D_STAGE.md`](2_5D_STAGE.md)；可交互对象：[`CUSTOM_OBJECT_INTERACTION.md`](CUSTOM_OBJECT_INTERACTION.md)
- 更多专题见 [`docs/`](docs/)；历代版本说明与测试记录见 [`docs/history/`](docs/history/)

## 关于二创与 AI 配音

Replay Lab 只是工具，不附带任何角色、立绘或声音。用别人的作品或声音做二创时，请遵守原作与发布平台的规则，并在发布时标明使用了 AI 生成的配音。

## 许可证

[GPL-3.0](LICENSE)。部分功能移植自 [TRPG-Replay-Generator / RplGen](https://github.com/DanDDXuanX/TRPG-Replay-Generator)（GPL-3.0），其他第三方组件及其许可证见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 与 [`licenses/`](licenses/)。
