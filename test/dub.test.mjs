import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {parseDubScript,dubFileName,mergeDubWavs,encodeWav,decodeWav,ACTING_PRESETS} from '../dist/index.js';

const tone=(seconds,rate=24000)=>{const samples=new Float32Array(Math.round(seconds*rate));for(let i=0;i<samples.length;i++)samples[i]=0.5*Math.sin(i/5);return encodeWav({sampleRate:rate,samples});};

test('dub script rows keep speaker and the same mood tags as the story script',()=>{
  const rows=parseDubScript('亚瑟：你来晚了。\n\n亚瑟[压着火气|明显|最后一个词加重]：我等了你整整一夜。\n只有台词的一行');
  assert.deepEqual(rows[0],{speaker:'亚瑟',text:'你来晚了。'});
  assert.equal(rows[1].speaker,'亚瑟');assert.equal(rows[1].actingPreset,ACTING_PRESETS['压着火气']);
  assert.equal(rows[1].actingStrength,'strong');assert.equal(rows[1].instruct,'最后一个词加重');
  assert.deepEqual(rows[2],{speaker:'',text:'只有台词的一行'});
});

test('dub file names are numbered and stripped of punctuation',()=>{
  assert.equal(dubFileName(2,{speaker:'亚瑟',text:'你/好? 世界'}),'003_亚瑟_你好_世界.wav');
  assert.equal(dubFileName(0,{speaker:'',text:''}),'001.wav');
});

test('merging trims each take and inserts the requested pause',()=>{
  const pad=new Float32Array(24000*0.5),voiced=decodeWav(tone(1)).samples,padded=new Float32Array(pad.length*2+voiced.length);padded.set(voiced,pad.length);
  const a=encodeWav({sampleRate:24000,samples:padded}),b=tone(1,48000);
  const merged=decodeWav(mergeDubWavs([a,b],0.5));
  assert.equal(merged.sampleRate,24000);
  const seconds=merged.samples.length/24000;
  assert.ok(seconds>2.4&&seconds<2.7,`expected ~2.5 s, got ${seconds}`);
  assert.throws(()=>mergeDubWavs([]),/没有可合并/);
});

test('dub window is its own tool: lines, voices and takes stay inside it, with the full voice panel and WAV export',async t=>{
  const dom=new JSDOM(await readFile(new URL('../web/dub.html',import.meta.url),'utf8'),{url:'http://localhost/web/dub.html'}),w=dom.window;
  const keys=['window','document','location','localStorage','Event','CustomEvent'];const previous=new Map(keys.map(k=>[k,globalThis[k]]));
  for(const key of keys)globalThis[key]=w[key];
  const exported=[],requests=[];
  const reply=(status,headers,data)=>({ok:true,value:{status,headers,data}});
  const json=value=>new TextEncoder().encode(JSON.stringify(value));
  w.replayDesktop={platform:'darwin',confirm:()=>true,onCommand(){},cancelFetch(){},
    workspace:async()=>{throw new Error('the dubbing window must never touch a project folder');},
    exportToFolder:async request=>{exported.push(request);return {ok:true,value:{directory:'/tmp/out',written:request.files.map(file=>file.name)}};},
    localFetch:async request=>{
      requests.push(request);const path=new URL(request.url).pathname;
      if(path==='/profiles')return reply(200,[['content-type','application/json']],json([{id:'v',name:'亚瑟',voice_type:'cloned'},{id:'p',name:'预设',voice_type:'preset'}]));
      if(path==='/health')return reply(200,[['content-type','application/json']],json({service:'replaylab-mlx-clone-bridge',protocol:1,capabilities:{clone_instruct:true,model_sizes:['1.7B']},ready:true,busy:false,voicebox_url:'http://127.0.0.1:17493'}));
      if(path==='/synthesize')return reply(200,[['content-type','audio/wav'],['x-replaylab-profile','v'],['x-replaylab-injected','1'],['x-replaylab-duration','1']],tone(1));
      return reply(404,[],new Uint8Array());
    }};
  t.after(()=>{for(const [key,value] of previous)globalThis[key]=value;w.close();});
  await import('../web/dub.js');
  const $=id=>w.document.getElementById(id),settle=()=>new Promise(resolve=>setTimeout(resolve,20));
  for(let i=0;i<50&&!/就绪/.test($('dubBridgeState').textContent);i++)await settle();
  assert.match($('dubBridgeState').textContent,/就绪/);
  assert.equal(w.__connectReplayLabHost,undefined,'no link to the Studio project');
  $('dubScript').value='亚瑟[温柔]：早上好。\n亚瑟：走吧。';$('dubAddScript').click();
  const items=()=>[...w.document.querySelectorAll('.dub-item')];
  assert.equal(items().length,2);
  assert.match(items()[0].textContent,/还没选声音/);
  const voice=w.document.querySelector('.dub-character select');
  assert.deepEqual([...voice.options].map(o=>o.value),['','v','p']);
  voice.value='v';voice.dispatchEvent(new w.Event('change'));
  assert.match(items()[0].textContent,/未配音/);
  items()[1].click();
  const panel=$('dubPanel').textContent;
  for(const part of ['分段表演','语调曲线','按曲线重录','参考当前版本重录','表演指令'])assert.ok(panel.includes(part),`same voice panel as Studio: ${part}`);
  assert.ok(!panel.includes('BGM'),'no stage or music controls');
  $('dubSelectAll').click();$('dubGenerateMissing').click();
  for(let i=0;i<100&&!items().every(item=>/已配音/.test(item.textContent));i++)await settle();
  assert.ok(items().every(item=>/已配音/.test(item.textContent)),items().map(i=>i.textContent).join(' | '));
  const bodies=requests.filter(r=>r.url.endsWith('/synthesize')).map(r=>JSON.parse(r.body));
  assert.deepEqual(bodies.map(b=>[b.profile_id,b.model_size]),[['v','1.7B'],['v','1.7B']],'voiced through the emotion bridge by default');
  assert.match(bodies[0].instruct,/warm and gentle/);
  $('dubExportAllMerged').click();for(let i=0;i<50&&!exported.length;i++)await settle();
  assert.ok(exported.length,$('dubMessage').textContent);
  assert.match(exported.at(-1).files[0].name,/^001_亚瑟_早上好_等2句_合并\.wav$/);
  $('dubExportSelectedEach').click();for(let i=0;i<50&&exported.length<2;i++)await settle();
  assert.deepEqual(exported.at(-1).files.map(f=>f.name),['001_亚瑟_早上好.wav','002_亚瑟_走吧.wav']);
  // Re-roll keeps the old take as a version.
  items()[0].click();$('dubPanel').querySelector('[data-line-roll]').click();
  for(let i=0;i<100&&!/旧版本/.test(items()[0].textContent);i++)await settle();
  assert.match(items()[0].textContent,/另有 1 个旧版本/);
  $('dubDeleteSelected').click();
  assert.equal(items().length,0);
});
