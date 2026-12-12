import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {IndexedDbProjectRecoveryStore,normalizeReplayProject,parseStoryScriptWithCueIds} from '../dist/index.js';

test('按 ID 导回配音 lists what each file would do and binds only after confirming',async t=>{
  const dom=new JSDOM(await readFile(new URL('../web/studio.html',import.meta.url),'utf8'),{url:'http://localhost/web/studio.html'}),w=dom.window;
  const context=new Proxy({measureText:text=>({width:String(text).length*8}),createLinearGradient:()=>({addColorStop(){}}),createRadialGradient:()=>({addColorStop(){}})}, {get:(target,key)=>key in target?target[key]:()=>{}});
  w.HTMLCanvasElement.prototype.getContext=function(){return context;};
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.HTMLElement.prototype.scrollTo=function(){};
  const globals={window:w,document:w.document,location:w.location,localStorage:w.localStorage,CustomEvent:w.CustomEvent,Event:w.Event,HTMLElement:w.HTMLElement,HTMLInputElement:w.HTMLInputElement,HTMLTextAreaElement:w.HTMLTextAreaElement,HTMLSelectElement:w.HTMLSelectElement,Image:w.Image,requestAnimationFrame:()=>0,cancelAnimationFrame(){},ResizeObserver:class{observe(){}disconnect(){}},IntersectionObserver:class{observe(){}disconnect(){}},getComputedStyle:w.getComputedStyle.bind(w),matchMedia:()=>({matches:false,addEventListener(){}}),confirm:()=>true,CSS:{escape:value=>String(value)}};
  const previous=new Map(Object.keys(globals).map(k=>[k,globalThis[k]]));Object.assign(globalThis,globals);
  w.matchMedia=globals.matchMedia;w.requestAnimationFrame=globals.requestAnimationFrame;w.confirm=()=>true;
  const recovered=normalizeReplayProject(parseStoryScriptWithCueIds('伊万：你听过潜鸟吗？\n马修：没有。\n伊万：走吧。'));recovered.title='回填';
  recovered.assets.push({id:'ai-1',kind:'voice',name:'ai',sourcePath:'assets/voice/generated/a.wav',metadata:{generated:true,speechText:'你听过潜鸟吗？'}});
  recovered.lines[0].audioAssetId='ai-1';
  const methods={latest:IndexedDbProjectRecoveryStore.prototype.latest,save:IndexedDbProjectRecoveryStore.prototype.save};
  IndexedDbProjectRecoveryStore.prototype.latest=async()=>({project:recovered,updatedAt:Date.now(),workspaceLabel:null});
  IndexedDbProjectRecoveryStore.prototype.save=async()=>({});
  t.after(async()=>{await new Promise(r=>setTimeout(r,700));Object.assign(IndexedDbProjectRecoveryStore.prototype,methods);for(const [key,value] of previous)globalThis[key]=value;w.close();});
  await import('../web/studio.js');await import('../web/desktop-ui.js');
  const $=id=>w.document.getElementById(id),tick=ms=>new Promise(r=>setTimeout(r,ms));await tick(20);
  $('homeRestoreRecovery').click();await tick(20);

  const file=(path,bytes=[1,2,3])=>{const f=new w.File([new Uint8Array(bytes)],path.split('/').pop());Object.defineProperty(f,'webkitRelativePath',{value:`回填/${path}`});return f};
  const input=$('voiceImportFiles');
  Object.defineProperty(input,'files',{configurable:true,value:[file('L0001.wav'),file('voice/L0002.wav'),file('L0042.wav'),file('说明.txt'),file('.replaylab-backup/x/L0003.wav')]});
  input.dispatchEvent(new w.Event('change'));await tick(30);
  assert.equal($('voiceImportPreview').hidden,false);
  assert.match($('voiceImportSummary').textContent,/将新配上 1 句，替换 1 句/);
  assert.match($('voiceImportSummary').textContent,/找不到这个 ID 1 个/);
  assert.match($('voiceImportSummary').textContent,/有 2 个文件不是音频或在备份/);
  assert.deepEqual([...w.document.querySelectorAll('#voiceImportList li')].map(item=>item.textContent),['替换 L0001 伊万：你听过潜鸟吗？ ← L0001.wav','新配上 L0002 马修：没有。 ← voice/L0002.wav','找不到这个 ID L0042 ← L0042.wav']);
  assert.equal($('confirmVoiceImport').textContent,'绑定 2 句');

  $('cancelVoiceImport').click();
  assert.equal($('voiceImportPreview').hidden,true,'nothing is bound without confirming');
  input.dispatchEvent(new w.Event('change'));await tick(30);
  $('confirmVoiceImport').click();await tick(50);
  assert.match($('voicePackStatus').textContent,/已导回 2 句：新配上 1，替换 1（原来的配音在历史版本里）/);
  assert.equal($('voiceImportPreview').hidden,true);
  input.dispatchEvent(new w.Event('change'));await tick(30);
  assert.match($('voiceImportSummary').textContent,/将新配上 0 句，替换 2 句/,'both lines now have a voice');
});
