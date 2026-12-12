import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

test('Studio writes 台词 IDs back into a pasted script and finds edited lines by them on re-import',async t=>{
  const dom=new JSDOM(await readFile(new URL('../web/studio.html',import.meta.url),'utf8'),{url:'http://localhost/web/studio.html'}),w=dom.window;
  const context=new Proxy({measureText:text=>({width:String(text).length*8}),createLinearGradient:()=>({addColorStop(){}}),createRadialGradient:()=>({addColorStop(){}})}, {get:(target,key)=>key in target?target[key]:()=>{}});
  w.HTMLCanvasElement.prototype.getContext=function(){return context;};
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.HTMLElement.prototype.scrollTo=function(){};
  const globals={window:w,document:w.document,location:w.location,localStorage:w.localStorage,CustomEvent:w.CustomEvent,Event:w.Event,HTMLElement:w.HTMLElement,HTMLInputElement:w.HTMLInputElement,HTMLTextAreaElement:w.HTMLTextAreaElement,HTMLSelectElement:w.HTMLSelectElement,Image:w.Image,requestAnimationFrame:()=>0,cancelAnimationFrame(){},ResizeObserver:class{observe(){}disconnect(){}},IntersectionObserver:class{observe(){}disconnect(){}},getComputedStyle:w.getComputedStyle.bind(w),matchMedia:()=>({matches:false,addEventListener(){}}),confirm:()=>true};
  const previous=new Map(Object.keys(globals).map(k=>[k,globalThis[k]]));Object.assign(globalThis,globals);
  w.matchMedia=globals.matchMedia;w.requestAnimationFrame=globals.requestAnimationFrame;w.confirm=()=>true;
  t.after(async()=>{await new Promise(r=>setTimeout(r,700));for(const [key,value] of previous)globalThis[key]=value;w.close();});
  await import('../web/studio.js');await import('../web/desktop-ui.js');await new Promise(r=>setTimeout(r,0));
  const $=id=>w.document.getElementById(id),tick=ms=>new Promise(r=>setTimeout(r,ms));
  const rowCueIds=()=>[...w.document.querySelectorAll('#scriptView .line-item .cue-id')].map(cell=>cell.textContent);
  const rowTexts=()=>[...w.document.querySelectorAll('#scriptView .line-item .text')].map(cell=>cell.textContent);

  $('homeScript').click();
  $('logInput').value='当前场景：海边\n伊万：你听过潜鸟吗？\n马修：没有。';
  $('writeCueIdsToScript').checked=true;
  $('parseStory').click();await tick(50);
  assert.equal($('logInput').value,'当前场景：海边\n伊万：你听过潜鸟吗？ #L0001\n马修：没有。 #L0002');
  assert.match($('importStatus').textContent,/已把 2 个台词 ID 写回台本/);
  assert.deepEqual(rowCueIds(),['L0001','L0002']);
  assert.equal($('inspectorCueId').textContent,'L0001');

  // The author rewords a line in their script and pastes it back: the ID still finds the line.
  $('logInput').value=$('logInput').value.replace('你听过潜鸟吗？','你听说过潜鸟吗？');
  assert.equal($('preserveSetupOnReimport').checked,true);
  $('parseStory').click();await tick(50);
  assert.match($('importStatus').textContent,/其中 2 句按台词 ID 对上/);
  assert.match($('importStatus').textContent,/台本里的台词 ID 已是最新/);
  assert.deepEqual(rowTexts(),['你听说过潜鸟吗？','没有。']);
  assert.deepEqual(rowCueIds(),['L0001','L0002']);

  // Polishing a line in the app keeps its ID: only a re-import matches lines to IDs again.
  $('textEdit').value='你听说过潜鸟的叫声吗？';$('textEdit').dispatchEvent(new w.Event('input',{bubbles:true}));$('textEdit').dispatchEvent(new w.Event('change',{bubbles:true}));
  $('speechTextEdit').value='潜鸟の声、聞いたことある？';$('speechTextEdit').dispatchEvent(new w.Event('change',{bubbles:true}));await tick(20);
  assert.deepEqual(rowTexts(),['你听说过潜鸟的叫声吗？','没有。']);
  assert.deepEqual(rowCueIds(),['L0001','L0002']);
  assert.equal($('inspectorCueId').textContent,'L0001');

  // A line added in the editor gets the next ID, never a used one.
  $('addLine').click();await tick(20);
  assert.deepEqual(rowCueIds(),['L0001','L0003','L0002']);

  // 配音包 panel: a second episode switches its ID prefix so file names never clash in one game.
  assert.equal($('cueIdPrefix').value,'L');
  $('cueIdPrefix').value='E2';$('applyCueIdPrefix').click();await tick(20);
  assert.deepEqual(rowCueIds(),['E2_0001','E2_0003','E2_0002']);
  assert.equal($('cueIdPrefix').value,'E2_');
  assert.match($('voicePackStatus').textContent,/E2_0001 这样的写法，共 3 句/);
  $('cueIdPrefix').value='第二话';$('applyCueIdPrefix').click();
  assert.match($('voicePackStatus').textContent,/英文字母开头/);
  assert.deepEqual(rowCueIds(),['E2_0001','E2_0003','E2_0002']);

  // The circled i beside a module floats its how-to; inside the checkbox label it does not tick the box.
  const before=$('writeCueIdsToScript').checked;
  w.document.querySelector('[data-help="cue-ids"]').click();
  assert.equal($('helpPop').hidden,false);
  assert.match($('helpPop').textContent,/台词 ID/);
  assert.equal($('writeCueIdsToScript').checked,before);
  w.document.querySelector('[data-help="voice-pack"]').click();
  assert.match($('helpPop').textContent,/导出配音包/);
  w.document.body.click();
  assert.equal($('helpPop').hidden,true);
});
