import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {parseDubScript,dubInstruct,dubFingerprint,dubFileName,mergeDubWavs,encodeWav,decodeWav,ACTING_PRESETS} from '../dist/index.js';

const tone=(seconds,rate=24000)=>{const samples=new Float32Array(Math.round(seconds*rate));for(let i=0;i<samples.length;i++)samples[i]=0.5*Math.sin(i/5);return encodeWav({sampleRate:rate,samples});};

test('dub script rows keep speaker and the same mood tags as the story script',()=>{
  const rows=parseDubScript('亚瑟：你来晚了。\n\n亚瑟[压着火气|明显|最后一个词加重]：我等了你整整一夜。\n只有台词的一行');
  assert.deepEqual(rows[0],{speaker:'亚瑟',text:'你来晚了。'});
  assert.equal(rows[1].speaker,'亚瑟');assert.equal(rows[1].actingPreset,ACTING_PRESETS['压着火气']);
  assert.equal(rows[1].actingStrength,'strong');assert.equal(rows[1].instruct,'最后一个词加重');
  assert.deepEqual(rows[2],{speaker:'',text:'只有台词的一行'});
});

test('dub instruct matches the workbench wording and the fingerprint tracks every audio input',()=>{
  const line={id:'a',speaker:'亚瑟',text:'你好',voiceId:'p1',actingPreset:'warm and gentle',actingStrength:'subtle',instruct:'慢一点',language:'zh'};
  assert.equal(dubInstruct(line),'subtle intensity: warm and gentle. 慢一点');
  assert.equal(dubInstruct({instruct:'  '}),'');
  assert.notEqual(dubFingerprint(line),dubFingerprint({...line,seed:7}));
  assert.equal(dubFingerprint(line),dubFingerprint({...line,speaker:'别人'}),'renaming the speaker does not invalidate audio');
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

test('dub page adds script lines, generates through the emotion bridge and exports',async t=>{
  const dom=new JSDOM(await readFile(new URL('../web/dub.html',import.meta.url),'utf8'),{url:'http://localhost/web/dub.html'}),w=dom.window;
  const keys=['window','document','location','localStorage','Event','CustomEvent'];const previous=new Map(keys.map(k=>[k,globalThis[k]]));
  for(const key of keys)globalThis[key]=w[key];
  const requests=[],exported=[];
  const reply=(status,headers,data)=>({ok:true,value:{status,headers,data}});
  const json=value=>new TextEncoder().encode(JSON.stringify(value));
  w.replayDesktop={platform:'darwin',confirm:()=>true,onCommand(){},cancelFetch(){},
    exportToFolder:async request=>{exported.push(request);return {ok:true,value:{directory:'/tmp/out',written:request.files.map(file=>file.name)}};},
    localFetch:async request=>{
      requests.push(request);const path=new URL(request.url).pathname;
      if(path==='/profiles')return reply(200,[['content-type','application/json']],json([{id:'arthur',name:'亚瑟',voice_type:'cloned'},{id:'preset1',name:'预设',voice_type:'preset'}]));
      if(path==='/health')return reply(200,[['content-type','application/json']],json({service:'replaylab-mlx-clone-bridge',protocol:1,capabilities:{clone_instruct:true,model_sizes:['1.7B']},ready:true,busy:false,voicebox_url:'http://127.0.0.1:17493'}));
      if(path==='/synthesize')return reply(200,[['content-type','audio/wav'],['x-replaylab-profile','arthur'],['x-replaylab-injected','1'],['x-replaylab-duration','1']],tone(1));
      return reply(404,[],new Uint8Array());
    }};
  t.after(()=>{for(const [key,value] of previous)globalThis[key]=value;w.close();});
  await import('../web/dub.js');
  const $=id=>w.document.getElementById(id),settle=()=>new Promise(resolve=>setTimeout(resolve,20));
  await settle();
  assert.match($('dubBridgeState').textContent,/就绪/);
  assert.deepEqual([...$('dubDefaultVoice').options].map(o=>o.value),['','arthur'],'preset voices cannot be cloned by the bridge');
  $('dubDefaultVoice').value='arthur';$('dubDefaultVoice').dispatchEvent(new w.Event('change'));
  $('dubScript').value='亚瑟[温柔]：早上好。\n亚瑟：走吧。';$('dubAddScript').click();
  assert.equal(w.document.querySelectorAll('.dub-line').length,2);
  $('dubGenerateMissing').click();
  for(let i=0;i<50&&w.document.querySelectorAll('.dub-line .dub-status.ok').length<2;i++)await settle();
  const bodies=requests.filter(r=>r.url.endsWith('/synthesize')).map(r=>JSON.parse(r.body));
  assert.equal(bodies.length,2);
  assert.deepEqual({profile:bodies[0].profile_id,model:bodies[0].model_size,instruct:bodies[0].instruct},{profile:'arthur',model:'1.7B',instruct:'natural intensity: warm and gentle'});
  assert.equal(bodies[1].instruct,'');
  assert.match($('dubCount').textContent,/已生成 2/);
  $('dubExportAllMerged').click();await settle();
  assert.equal(exported.at(-1).files.length,1);assert.match(exported.at(-1).files[0].name,/_等2句_合并\.wav$/);
  $('dubSelectAll').click();$('dubExportSelectedEach').click();await settle();
  assert.deepEqual(exported.at(-1).files.map(f=>f.name),['001_亚瑟_早上好.wav','002_亚瑟_走吧.wav']);
  // Editing the emotion marks the take as outdated.
  const preset=w.document.querySelectorAll('.dub-line select')[2];preset.value='';preset.dispatchEvent(new w.Event('change'));
  assert.match(w.document.querySelector('.dub-line .dub-status').textContent,/需重新生成/);
  assert.ok(JSON.parse(w.localStorage.getItem('replaylab.dub.lines')).length===2,'lines persist across windows');
});
