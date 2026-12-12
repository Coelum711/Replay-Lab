import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {IndexedDbProjectRecoveryStore,normalizeReplayProject,parseStoryScriptWithCueIds} from '../dist/index.js';

test('after a re-import the studio lists each reworded line that kept its voice, and a click goes there',async t=>{
  const dom=new JSDOM(await readFile(new URL('../web/studio.html',import.meta.url),'utf8'),{url:'http://localhost/web/studio.html'}),w=dom.window;
  const context=new Proxy({measureText:text=>({width:String(text).length*8}),createLinearGradient:()=>({addColorStop(){}}),createRadialGradient:()=>({addColorStop(){}})}, {get:(target,key)=>key in target?target[key]:()=>{}});
  w.HTMLCanvasElement.prototype.getContext=function(){return context;};
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.HTMLElement.prototype.scrollTo=function(){};
  const globals={window:w,document:w.document,location:w.location,localStorage:w.localStorage,CustomEvent:w.CustomEvent,Event:w.Event,HTMLElement:w.HTMLElement,HTMLInputElement:w.HTMLInputElement,HTMLTextAreaElement:w.HTMLTextAreaElement,HTMLSelectElement:w.HTMLSelectElement,Image:w.Image,requestAnimationFrame:()=>0,cancelAnimationFrame(){},ResizeObserver:class{observe(){}disconnect(){}},IntersectionObserver:class{observe(){}disconnect(){}},getComputedStyle:w.getComputedStyle.bind(w),matchMedia:()=>({matches:false,addEventListener(){}}),confirm:()=>true,CSS:{escape:value=>String(value)}};
  const previous=new Map(Object.keys(globals).map(k=>[k,globalThis[k]]));Object.assign(globalThis,globals);
  w.matchMedia=globals.matchMedia;w.requestAnimationFrame=globals.requestAnimationFrame;w.confirm=()=>true;
  const recovered=normalizeReplayProject(parseStoryScriptWithCueIds('伊万：开始吧。\n伊万：你听过潜鸟吗？\n马修：没有。'));recovered.title='潜鸟';
  recovered.assets.push({id:'voice-1',kind:'voice',name:'伊万',metadata:{generated:true,speechText:'你听过潜鸟吗？'}});
  recovered.lines[1].audioAssetId='voice-1';
  const methods={latest:IndexedDbProjectRecoveryStore.prototype.latest,save:IndexedDbProjectRecoveryStore.prototype.save};
  IndexedDbProjectRecoveryStore.prototype.latest=async()=>({project:recovered,updatedAt:Date.now(),workspaceLabel:null});
  IndexedDbProjectRecoveryStore.prototype.save=async()=>({});
  t.after(async()=>{await new Promise(r=>setTimeout(r,700));Object.assign(IndexedDbProjectRecoveryStore.prototype,methods);for(const [key,value] of previous)globalThis[key]=value;w.close();});
  await import('../web/studio.js');await import('../web/desktop-ui.js');
  const $=id=>w.document.getElementById(id),tick=ms=>new Promise(r=>setTimeout(r,ms));await tick(20);
  $('homeRestoreRecovery').click();await tick(20);
  assert.equal($('reimportChanges').hidden,true);

  $('logInput').value='伊万：开始吧。\n伊万：你听说过潜鸟吗？\n马修：没有。';
  $('parseStory').click();await tick(50);
  assert.match($('importStatus').textContent,/其中 1 句按相似文字对上/);
  assert.equal($('importDetails').open,true,'left open so the list can be checked');
  const items=[...w.document.querySelectorAll('#reimportChanges li button')];
  assert.deepEqual(items.map(item=>item.textContent),['L0002 伊万：你听过潜鸟吗？ → 你听说过潜鸟吗？']);
  items[0].click();await tick(10);
  assert.equal($('textEdit').value,'你听说过潜鸟吗？');
  assert.equal($('inspectorCueId').textContent,'L0002','same line, same ID');

  $('logInput').value='伊万：开始吧。\n伊万：你听说过潜鸟吗？\n马修：没有。\n马修：好。';
  $('parseStory').click();await tick(50);
  assert.equal($('reimportChanges').hidden,true,'nothing reworded this time');
});
