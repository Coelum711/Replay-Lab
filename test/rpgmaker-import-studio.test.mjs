import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {sampleGame} from './helpers/rpgmaker-sample.mjs';

test('导入 RPG Maker 工程 reads only data/ from the picked game folder',async t=>{
  const dom=new JSDOM(await readFile(new URL('../web/studio.html',import.meta.url),'utf8'),{url:'http://localhost/web/studio.html'}),w=dom.window;
  const context=new Proxy({measureText:text=>({width:String(text).length*8}),createLinearGradient:()=>({addColorStop(){}}),createRadialGradient:()=>({addColorStop(){}})}, {get:(target,key)=>key in target?target[key]:()=>{}});
  w.HTMLCanvasElement.prototype.getContext=function(){return context;};
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.HTMLElement.prototype.scrollTo=function(){};
  const globals={window:w,document:w.document,location:w.location,localStorage:w.localStorage,CustomEvent:w.CustomEvent,Event:w.Event,HTMLElement:w.HTMLElement,HTMLInputElement:w.HTMLInputElement,HTMLTextAreaElement:w.HTMLTextAreaElement,HTMLSelectElement:w.HTMLSelectElement,Image:w.Image,requestAnimationFrame:()=>0,cancelAnimationFrame(){},ResizeObserver:class{observe(){}disconnect(){}},IntersectionObserver:class{observe(){}disconnect(){}},getComputedStyle:w.getComputedStyle.bind(w),matchMedia:()=>({matches:false,addEventListener(){}}),confirm:()=>true,CSS:{escape:value=>String(value)}};
  const previous=new Map(Object.keys(globals).map(k=>[k,globalThis[k]]));Object.assign(globalThis,globals);
  w.matchMedia=globals.matchMedia;w.requestAnimationFrame=globals.requestAnimationFrame;w.confirm=()=>true;
  t.after(async()=>{await new Promise(r=>setTimeout(r,700));for(const [key,value] of previous)globalThis[key]=value;w.close();});
  await import('../web/studio.js');await import('../web/desktop-ui.js');
  const $=id=>w.document.getElementById(id),tick=ms=>new Promise(r=>setTimeout(r,ms));await tick(20);
  const file=(path,text)=>{const f=new w.File([text],path.split('/').pop());Object.defineProperty(f,'webkitRelativePath',{value:path});return f};
  const pick=files=>{Object.defineProperty($('rpgMakerFolder'),'files',{configurable:true,value:files});$('rpgMakerFolder').dispatchEvent(new w.Event('change'))};
  $('homeScript').click();

  pick([file('Other/readme.txt','hi')]);await tick(30);
  assert.match($('importStatus').textContent,/没找到 RPG Maker 的 data 文件夹/);

  pick([...sampleGame().map(item=>file(item.path,item.text)),file('MyGame/js/plugins.js','var $plugins=[];'),file('MyGame/img/System.json','{"broken":')]);await tick(50);
  assert.match($('importStatus').textContent,/RPG Maker 工程：6 句/);
  const texts=[...w.document.querySelectorAll('#scriptView .line-item .text')].map(cell=>cell.textContent);
  assert.deepEqual(texts,['海浪拍打着礁石。','今天风大。','欢迎来到村庄。\n你身上有 100G 吗？','给你。','晚安。','咕噜。']);
  assert.equal([...w.document.querySelectorAll('#scriptView .line-item .cue-id')][3].textContent,'L0042','the line marked <voice:L0042> keeps its ID');
  assert.match($('importStatus').textContent,/没有 <ReplayLab> 标记，导入了全部/);

  $('preserveSetupOnReimport').checked=false;
  pick(sampleGame({tags:{beachEvent:true}}).map(item=>file(item.path,item.text)));await tick(50);
  assert.match($('importStatus').textContent,/只导入了标了 <ReplayLab> 的 1 张地图（海边）/);
  assert.deepEqual([...w.document.querySelectorAll('#scriptView .line-item .text')].map(cell=>cell.textContent),['海浪拍打着礁石。','今天风大。']);
});
