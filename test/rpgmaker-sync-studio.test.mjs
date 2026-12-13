import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {IndexedDbProjectRecoveryStore,normalizeReplayProject,parseRpgMakerProject} from '../dist/index.js';
import {VoicePackFolders} from '../desktop/voice-pack.mjs';
import {RpgMakerProjects} from '../desktop/rpgmaker.mjs';
import {gameFolder,sampleGame} from './helpers/rpgmaker-sample.mjs';

test('配音包 → RPG Maker: the button reads the game and shows what would change; 写回 writes, 取消 leaves it alone',async t=>{
  const dom=new JSDOM(await readFile(new URL('../web/studio.html',import.meta.url),'utf8'),{url:'http://localhost/web/studio.html'}),w=dom.window;
  const context=new Proxy({measureText:text=>({width:String(text).length*8}),createLinearGradient:()=>({addColorStop(){}}),createRadialGradient:()=>({addColorStop(){}})}, {get:(target,key)=>key in target?target[key]:()=>{}});
  w.HTMLCanvasElement.prototype.getContext=function(){return context;};
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.HTMLElement.prototype.scrollTo=function(){};
  const globals={window:w,document:w.document,location:w.location,localStorage:w.localStorage,CustomEvent:w.CustomEvent,Event:w.Event,HTMLElement:w.HTMLElement,HTMLInputElement:w.HTMLInputElement,HTMLTextAreaElement:w.HTMLTextAreaElement,HTMLSelectElement:w.HTMLSelectElement,Image:w.Image,requestAnimationFrame:()=>0,cancelAnimationFrame(){},ResizeObserver:class{observe(){}disconnect(){}},IntersectionObserver:class{observe(){}disconnect(){}},getComputedStyle:w.getComputedStyle.bind(w),matchMedia:()=>({matches:false,addEventListener(){}}),confirm:()=>true,CSS:{escape:value=>String(value)}};
  const previous=new Map(Object.keys(globals).map(k=>[k,globalThis[k]]));Object.assign(globalThis,globals);
  w.matchMedia=globals.matchMedia;w.requestAnimationFrame=globals.requestAnimationFrame;w.confirm=()=>true;
  const recovered=normalizeReplayProject(parseRpgMakerProject(sampleGame()));
  const methods={latest:IndexedDbProjectRecoveryStore.prototype.latest,save:IndexedDbProjectRecoveryStore.prototype.save};
  IndexedDbProjectRecoveryStore.prototype.latest=async()=>({project:recovered,updatedAt:Date.now(),workspaceLabel:null});
  IndexedDbProjectRecoveryStore.prototype.save=async()=>({});

  // The desktop bridge, wired to the real main-process writers on a game folder in a temp directory.
  const root=await gameFolder(t),packs=new VoicePackFolders(),games=new RpgMakerProjects(),bridge=globalThis.replayDesktop;
  const answer=run=>async request=>{try{return {ok:true,value:await run(request)??null};}catch(error){return {ok:false,error:{message:error.message,code:error.code}};}};
  const asked=[];
  globalThis.replayDesktop={
    voicePack:answer(request=>request.action==='write'?packs.write(request.token,request.path,request.data):request.action==='read-manifest'?packs.readManifest(request.token):request.action==='list'?packs.list(request.token,request.folder):packs.close(request.token)),
    rpgMaker:answer(async request=>{
      if(request.action==='choose'){asked.push(request);const opened=await games.open(root);return {...opened,voice:await packs.open(opened.path,{within:'audio/voice'})};}
      return request.action==='read'?games.read(request.token):request.action==='write'?games.write(request.token,request.files):request.action==='plugin-status'?games.pluginStatus(request.token):request.action==='install-plugin'?games.installPlugin(request.token):games.close(request.token);
    })
  };
  t.after(async()=>{await new Promise(r=>setTimeout(r,700));globalThis.replayDesktop=bridge;packs.dispose();games.dispose();Object.assign(IndexedDbProjectRecoveryStore.prototype,methods);for(const [key,value] of previous)globalThis[key]=value;w.close();});
  await import('../web/studio.js');await import('../web/desktop-ui.js');
  const $=id=>w.document.getElementById(id),tick=ms=>new Promise(r=>setTimeout(r,ms));await tick(20);
  $('homeRestoreRecovery').click();await tick(20);

  $('voicePackFormat').value='wav';
  $('voicePackEngine').value='rpgmaker';$('voicePackEngine').dispatchEvent(new w.Event('change'));
  assert.equal($('voicePackFormat').value,'ogg','RPG Maker plays only Ogg');
  assert.equal($('voicePackFormat').disabled,true);
  assert.equal($('voicePackFolder').disabled,true,'always audio/voice/');
  assert.equal($('exportVoicePack').textContent,'写回 RPG Maker 工程…');

  $('exportVoicePack').click();await tick(80);
  assert.equal(asked.length,1);
  assert.equal($('rpgMakerSyncPreview').hidden,false);
  const summary=[...$('rpgMakerSyncSummary').children].map(item=>item.textContent);
  assert.equal(summary[0],'在《潜鸟之夜》里找到 6 / 6 句（按 ID 1，按文字 5）。写回会加标记 5 句、改标记 1 句。这些句子还没有配音，只标 <line:ID>。');
  assert.match(summary.at(-1),/写回前先在 RPG Maker 里保存并关闭这个工程/);
  assert.equal($('rpgMakerReplaceTakenRow').hidden,true,'nothing here belongs to another project');
  const items=[...w.document.querySelectorAll('#rpgMakerSyncList li')].map(item=>item.textContent);
  assert.equal(items.length,6);
  assert.equal(items[3],'改成 <line:L0042>（原来 <voice:L0042>）  リード：给你。 → 村庄 · 村长','the line has no voice here, so the game must not look for one');

  $('cancelRpgMakerSync').click();await tick(20);
  assert.equal($('rpgMakerSyncPreview').hidden,true);
  assert.equal($('voicePackStatus').textContent,'已取消写回，RPG Maker 工程没改');
  assert.deepEqual(await fs.readdir(root),['data'],'nothing written');

  $('exportVoicePack').click();await tick(80);
  $('confirmRpgMakerSync').click();
  // Encoding, writing and the plugin take a while under a busy test run: wait for the result, not a fixed time.
  for(let waited=0;!/^已写回|失败/.test($('voicePackStatus').textContent)&&waited<5000;waited+=50)await tick(50);
  assert.equal($('rpgMakerSyncPreview').hidden,true);
  assert.match($('voicePackStatus').textContent,/^已写回 .+：加标记 5 句、改标记 1 句（改了 Map002\.json、Map001\.json、CommonEvents\.json 等 4 个文件，旧文件备份在 RPG Maker 工程的 \.replaylab-backup\/[\d_-]+）。还没有配音；voice-manifest\.csv \/ \.json 列了这 6 句和它们的台词 ID，可以拿去录音。插件放进了 js\/plugins\/ReplayLabVoice\.js。在 RPG Maker 的「插件管理」里加上 ReplayLabVoice、设为 ON，游戏里才会播放。$/);
  const beach=JSON.parse(await fs.readFile(path.join(root,'data/Map002.json'),'utf8'));
  assert.deepEqual(beach.events[1].pages[0].list[0],{code:108,indent:0,parameters:['<line:L0043>']});
  assert.equal($('exportVoicePack').disabled,false);

  $('voicePackEngine').value='';$('voicePackEngine').dispatchEvent(new w.Event('change'));
  assert.equal($('voicePackFormat').disabled,false);
  assert.equal($('voicePackFormat').value,'wav','the format chosen before comes back');
  assert.equal($('exportVoicePack').textContent,'导出配音包…');
});
