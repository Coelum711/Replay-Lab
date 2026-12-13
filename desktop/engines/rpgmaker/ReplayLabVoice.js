//=============================================================================
// ReplayLabVoice.js
//=============================================================================
// Copyright (c) Replay Lab contributors
// Released under the MIT License, so it can ship inside any game:
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
//=============================================================================
// Written in plain ES5 so that the older NW.js of RPG Maker MV runs it too.

/*:
 * @target MZ
 * @plugindesc 播放 Replay Lab 写回的配音：「显示文字」上面有 <voice:台词ID> 注释时，播放 audio/voice/台词ID.ogg。
 * @author Replay Lab
 * @url https://github.com/Coelum711/Replay-Lab
 *
 * @param volume
 * @text 配音音量（%）
 * @desc 配音的基础音量。玩家在「选项」里调的配音音量会再乘上去。
 * @type number
 * @min 0
 * @max 100
 * @default 100
 *
 * @param stopOnAdvance
 * @text 翻页时停掉配音
 * @desc 停掉：玩家翻到下一页时停掉正在播的配音。播完为止：一直播完（下一句有配音时仍会先停掉上一句）。
 * @type boolean
 * @on 停掉
 * @off 播完为止
 * @default true
 *
 * @param optionName
 * @text 「选项」里的名字
 * @desc 在「选项」里加一项配音音量，显示成这个名字。留空就不加。
 * @type string
 * @default 配音 音量
 *
 * @replaylab-assets
 *
 * @help
 * ReplayLabVoice.js（RPG Maker MZ / MV 通用）
 *
 * Replay Lab「写回 RPG Maker 工程」时，会在每个找到的「显示文字」上面
 * 加一条注释：
 *   <voice:L0042>  这句有配音：显示这句时播放 audio/voice/L0042.ogg
 *   <line:L0042>   这句还没有配音：只是台词 ID，不播放
 * 注释必须紧挨在「显示文字」上面，这个插件只认这两种写法。
 *
 * 用法
 *   在「插件管理」里加上 ReplayLabVoice，状态设为 ON。
 *   这个文件由 Replay Lab 每次写回时更新，不用手动改；改了也会被换掉
 *   （旧文件会先备份）。
 *
 * 播放
 *   玩家翻页时停掉配音（参数里可以改成播完为止）。下一句有配音时，
 *   上一句的配音总会先停掉。回到标题、游戏结束这类停掉所有声音的时候，
 *   配音也会停。
 *   「选项」里多一项配音音量，存在 config 里，和 BGM、SE 音量一样。
 *   找不到配音文件时不播放，不会弹出错误。
 *
 * 脚本
 *   ReplayLabVoice.play("L0042")  播放一句配音
 *   ReplayLabVoice.stop()         停掉配音
 *
 * 部署
 *   配音文件没有被任何事件直接引用。上面的 @requiredAssets 列出了
 *   audio/voice/ 里的文件，让部署时「排除未使用的文件」不把它们删掉。
 *
 * MV
 *   配音只有 .ogg。MV 在手机和 Safari 上改用 .m4a，那里可能放不出声音。
 *
 * 许可：MIT（见文件开头），可以随游戏一起发布。
 */

(function () {
  'use strict';

  var NAME = 'ReplayLabVoice';
  var ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
  var MARKER = /^<(voice|line):([A-Za-z0-9_][A-Za-z0-9_.-]{0,63})>$/;

  var params = PluginManager.parameters(NAME) || {};
  var baseVolume = Number(params.volume);
  if (params.volume === undefined || params.volume === '' || !isFinite(baseVolume)) baseVolume = 100;
  baseVolume = Math.max(0, Math.min(100, baseVolume));
  var stopOnAdvance = String(params.stopOnAdvance) !== 'false';
  var optionName = params.optionName === undefined ? '配音 音量' : String(params.optionName);

  var current = null;

  /** `{ kind, id }` when the command is a Replay Lab marker comment, else null. */
  function markerOf(command) {
    if (!command || command.code !== 108 || !command.parameters) return null;
    var match = MARKER.exec(String(command.parameters[0]).replace(/^\s+|\s+$/g, ''));
    return match ? { kind: match[1], id: match[2] } : null;
  }

  function stop() {
    var voice = current;
    current = null;
    if (!voice) return;
    // MZ frees its Ogg decoder with destroy(), which also stops; MV only has stop().
    if (typeof voice.destroy === 'function') voice.destroy();
    else voice.stop();
  }

  /**
   * MV's WebAudio retries a file that fails to load and, when it keeps failing, shows the load
   * error and stops the game (ResourceHandler). A voice is not worth that: while ours is made,
   * its loader just gives up. MZ has no ResourceHandler and never stops for a WebAudio of its own.
   */
  function withoutRetry(make) {
    if (typeof ResourceHandler === 'undefined' || typeof ResourceHandler.createLoader !== 'function') return make();
    var createLoader = ResourceHandler.createLoader;
    ResourceHandler.createLoader = function (url, retry, resign) {
      return function () { if (typeof resign === 'function') resign(); };
    };
    try { return make(); } finally { ResourceHandler.createLoader = createLoader; }
  }

  function play(id) {
    stop();
    if (typeof id !== 'string' || !ID.test(id) || id.charAt(id.length - 1) === '.') return;
    // A WebAudio of our own: AudioManager does not watch it, so a missing file stays silent
    // instead of stopping the game with a load error. The core adds the extension of
    // encrypted audio itself.
    var voice = withoutRetry(function () { return new WebAudio('audio/voice/' + id + '.ogg'); });
    voice.volume = (ConfigManager.voiceVolume * baseVolume) / 10000;
    voice.play(false, 0);
    current = voice;
  }

  // Show Text: a marker right above it plays the voice. Only when the message is really shown
  // now (not while an earlier one is still open); MV returns false either way, MZ true.
  var _command101 = Game_Interpreter.prototype.command101;
  Game_Interpreter.prototype.command101 = function () {
    var shown = !$gameMessage.isBusy();
    var marker = shown && this._list ? markerOf(this._list[this._index - 1]) : null;
    var result = _command101.apply(this, arguments);
    if (marker && marker.kind === 'voice') play(marker.id);
    return result;
  };

  var _terminateMessage = Window_Message.prototype.terminateMessage;
  Window_Message.prototype.terminateMessage = function () {
    if (stopOnAdvance) stop();
    _terminateMessage.apply(this, arguments);
  };

  var _stopAll = AudioManager.stopAll;
  AudioManager.stopAll = function () {
    stop();
    _stopAll.apply(this, arguments);
  };

  // 配音音量 in the options, saved with the other volumes.
  ConfigManager.voiceVolume = 100;
  var _makeData = ConfigManager.makeData;
  ConfigManager.makeData = function () {
    var config = _makeData.apply(this, arguments);
    config.voiceVolume = this.voiceVolume;
    return config;
  };
  var _applyData = ConfigManager.applyData;
  ConfigManager.applyData = function (config) {
    _applyData.apply(this, arguments);
    this.voiceVolume = this.readVolume(config, 'voiceVolume');
  };

  if (optionName) {
    var _addVolumeOptions = Window_Options.prototype.addVolumeOptions;
    Window_Options.prototype.addVolumeOptions = function () {
      _addVolumeOptions.apply(this, arguments);
      this.addCommand(optionName, 'voiceVolume');
    };
    // MZ sizes the options window by this count; MV fits the window to its commands.
    if (typeof Scene_Options !== 'undefined' && typeof Scene_Options.prototype.maxCommands === 'function') {
      var _maxCommands = Scene_Options.prototype.maxCommands;
      Scene_Options.prototype.maxCommands = function () {
        return _maxCommands.apply(this, arguments) + 1;
      };
    }
  }

  window.ReplayLabVoice = { play: play, stop: stop };
})();
