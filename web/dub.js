// Audio-only dubbing desk: lines -> emotion bridge -> WAV, no project or stage involved.
import {serviceFetch,desktopCall,isDesktop} from './desktop-client.js';
import {VoiceboxLocalTtsProvider,ACTING_PRESETS,speechTextForGenericTts,parseDubScript,dubInstruct,dubFingerprint,dubFileName,mergeDubWavs} from '../dist/index.js';

const $=id=>document.getElementById(id);
if(!window.name)window.name='replaylab-dub';
const LANGUAGES=[['auto','自动'],['zh','中文'],['en','英语'],['ja','日语'],['ko','韩语'],['de','德语'],['fr','法语'],['ru','俄语'],['pt','葡萄牙语'],['es','西班牙语'],['it','意大利语']];
const STRENGTHS=[['subtle','轻微'],['natural','自然'],['strong','明显']];
const LINES_KEY='replaylab.dub.lines',SETTINGS_KEY='replaylab.dub.settings';

const load=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))??fallback}catch{return fallback}};
let lines=(load(LINES_KEY,[])||[]).filter(line=>line&&typeof line.id==='string');
const settings={defaultVoice:'',defaultLanguage:'auto',gap:0.6,speakerVoices:{},...load(SETTINGS_KEY,{})};
const takes=new Map(); // id -> {fingerprint,bytes,url,duration}
const runtime=new Map(); // id -> {status,error}
const selected=new Set();
let voices=[],controller=null,mergedUrl='';

const saveLines=()=>{try{localStorage.setItem(LINES_KEY,JSON.stringify(lines))}catch{}};
const saveSettings=()=>{try{localStorage.setItem(SETTINGS_KEY,JSON.stringify(settings))}catch{}};
const newId=()=>crypto.randomUUID?.()||`dub-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const objectUrl=bytes=>URL.createObjectURL?URL.createObjectURL(new Blob([bytes],{type:'audio/wav'})):'';
const dropUrl=url=>{if(url&&URL.revokeObjectURL)URL.revokeObjectURL(url)};
function message(text,kind=''){const box=$('dubMessage');box.textContent=text;box.className=kind==='bad'?'dub-error':'muted';}

// Takes survive closing the window: generation on the 1.7B model is slow.
const takeStore=(()=>{
  if(!globalThis.indexedDB)return {async get(){},async put(){},async delete(){}};
  let opened;
  const db=()=>opened??=new Promise((resolve,reject)=>{const request=indexedDB.open('replaylab-dub',1);request.onupgradeneeded=()=>request.result.createObjectStore('takes');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  const run=async(mode,work)=>{const store=(await db()).transaction('takes',mode).objectStore('takes');return new Promise((resolve,reject)=>{const request=work(store);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});};
  return {get:id=>run('readonly',s=>s.get(id)).catch(()=>undefined),put:(id,value)=>run('readwrite',s=>s.put(value,id)).catch(()=>undefined),delete:id=>run('readwrite',s=>s.delete(id)).catch(()=>undefined)};
})();
function setTake(id,take){dropUrl(takes.get(id)?.url);if(take)takes.set(id,{...take,url:objectUrl(take.bytes)});else takes.delete(id);}

for(const id of ['voiceboxEndpoint','bridgeEndpoint']){try{const saved=localStorage.getItem(`replaylab.${id}`);if(saved)$(id).value=saved}catch{}}
function provider(){
  const baseUrl=$('voiceboxEndpoint').value.trim()||'http://127.0.0.1:17493',bridgeUrl=$('bridgeEndpoint').value.trim()||'http://127.0.0.1:17494';
  for(const [id,value] of [['voiceboxEndpoint',baseUrl],['bridgeEndpoint',bridgeUrl]]){try{localStorage.setItem(`replaylab.${id}`,value)}catch{}}
  return new VoiceboxLocalTtsProvider({baseUrl,bridgeUrl,fetchImpl:serviceFetch});
}

function option(value,label,current){const item=document.createElement('option');item.value=value;item.textContent=label;if(value===current)item.selected=true;return item;}
function voiceOptions(select,current,empty){
  select.replaceChildren(option('',empty,current));
  for(const voice of voices)select.append(option(voice.id,voice.label,current));
  if(current&&!voices.some(voice=>voice.id===current))select.append(option(current,`（未读取到）${current}`,current));
  select.value=current||'';
}
function fillDefaults(){
  voiceOptions($('dubDefaultVoice'),settings.defaultVoice,'— 选择声音 —');
  $('dubDefaultLanguage').replaceChildren(...LANGUAGES.map(([value,label])=>option(value,label,settings.defaultLanguage)));
  $('dubGap').value=String(settings.gap);
}

async function checkBridge(){
  const state=$('dubBridgeState'),detail=$('dubBridgeDetail'),tts=provider();
  state.textContent='检查中…';state.className='dub-status';
  try{
    const status=await tts.bridgeHealth();
    state.textContent=status.ready?(status.busy?'情绪桥在忙（正在生成别的句子）':'情绪桥就绪'):'情绪桥未就绪';
    state.className='dub-status '+(status.ready?'ok':'warn');
    if(!status.ready)detail.textContent='情绪桥已连上，但运行环境或 1.7B 模型缓存没准备好。请打开桥状态页检查；不会自动下载。';
  }catch(error){state.textContent='情绪桥连不上';state.className='dub-status bad';detail.textContent=error.message;}
  try{
    // The bridge clones from reference samples, so preset voices cannot be used here.
    voices=(await tts.listVoices()).filter(voice=>voice.metadata?.voice_type!=='preset');
    if(!voices.length)message('Voicebox 里还没有可用的克隆声音（需要有参考样本的 Profile）。','bad');
  }catch(error){message(error.message,'bad');}
  fillDefaults();render();
}

function patch(line,changes){
  Object.assign(line,changes);
  for(const [key,value] of Object.entries(changes))if(value===undefined||value==='')delete line[key];
  saveLines();refreshRow(line);
}
function addLines(rows){
  for(const row of rows)lines.push({id:newId(),speaker:row.speaker||'',text:row.text||'',
    voiceId:(row.speaker&&settings.speakerVoices[row.speaker])||settings.defaultVoice||undefined,
    language:settings.defaultLanguage||'auto',actingPreset:row.actingPreset||'',actingStrength:row.actingStrength||'natural',
    ...(row.instruct?{instruct:row.instruct}:{})});
  saveLines();render();
}

function lineState(line){
  const job=runtime.get(line.id),take=takes.get(line.id);
  if(job?.status==='running')return ['生成中…','warn'];
  if(job?.status==='queued')return ['排队中','warn'];
  if(job?.status==='error')return ['失败','bad'];
  if(!take)return ['未生成',''];
  if(take.fingerprint!==dubFingerprint(line))return ['设置已改，需重新生成','warn'];
  return [`已生成 · ${take.duration?take.duration.toFixed(1)+' 秒':''}`,'ok'];
}
function refreshRow(line){
  const row=[...document.querySelectorAll('[data-line-id]')].find(item=>item.dataset.lineId===line.id);if(!row)return;
  const [text,kind]=lineState(line),status=row.querySelector('.dub-status');status.textContent=text;status.className='dub-status '+kind;
  const take=takes.get(line.id),audio=row.querySelector('audio');
  audio.hidden=!take;if(take&&audio.dataset.url!==take.url){audio.src=take.url;audio.dataset.url=take.url;}
  row.querySelector('[data-action="export"]').disabled=!take;
  row.querySelector('[data-action="generate"]').textContent=take?'重新生成':'生成';
  row.querySelector('[data-action="generate"]').disabled=!!controller;
  const error=runtime.get(line.id)?.error;row.querySelector('.dub-error').textContent=error||'';
  row.classList.toggle('selected',selected.has(line.id));
}
function field(labelText,control,className=''){const label=document.createElement('label');if(className)label.className=className;label.append(labelText,control);return label;}
function rowFor(line,index){
  const row=document.createElement('article');row.className='dub-line';row.dataset.lineId=line.id;
  const num=document.createElement('div');num.className='num';
  const check=document.createElement('input');check.type='checkbox';check.checked=selected.has(line.id);check.setAttribute('aria-label',`选择第 ${index+1} 句`);
  check.onchange=()=>{if(check.checked)selected.add(line.id);else selected.delete(line.id);refreshRow(line);updateCount();};
  num.append(check,String(index+1));
  const body=document.createElement('div'),fields=document.createElement('div');fields.className='dub-fields';
  const speaker=document.createElement('input');speaker.value=line.speaker||'';speaker.placeholder='角色（可空）';
  speaker.oninput=()=>patch(line,{speaker:speaker.value.trim()});
  const voice=document.createElement('select');voiceOptions(voice,line.voiceId,'— 选择声音 —');
  voice.onchange=()=>{patch(line,{voiceId:voice.value||undefined});if(line.speaker&&voice.value){settings.speakerVoices[line.speaker]=voice.value;saveSettings();}};
  const language=document.createElement('select');language.append(...LANGUAGES.map(([value,label])=>option(value,label,line.language||'auto')));
  language.onchange=()=>patch(line,{language:language.value});
  const preset=document.createElement('select');preset.append(option('','无',line.actingPreset||''),...Object.entries(ACTING_PRESETS).map(([name,value])=>option(value,name,line.actingPreset||'')));
  if(line.actingPreset&&!Object.values(ACTING_PRESETS).includes(line.actingPreset))preset.append(option(line.actingPreset,line.actingPreset,line.actingPreset));
  preset.onchange=()=>patch(line,{actingPreset:preset.value});
  const strength=document.createElement('select');strength.append(...STRENGTHS.map(([value,label])=>option(value,label,line.actingStrength||'natural')));
  strength.onchange=()=>patch(line,{actingStrength:strength.value});
  const seed=document.createElement('input');seed.type='number';seed.min='0';seed.max='4294967295';seed.step='1';seed.placeholder='随机';seed.value=Number.isInteger(line.seed)?String(line.seed):'';
  seed.oninput=()=>{const value=Number(seed.value);patch(line,{seed:seed.value!==''&&Number.isInteger(value)&&value>=0&&value<=4294967295?value:undefined});};
  const text=document.createElement('textarea');text.rows=2;text.value=line.text||'';text.placeholder='台词';
  text.oninput=()=>patch(line,{text:text.value});
  const instruct=document.createElement('input');instruct.value=line.instruct||'';instruct.placeholder='例如：前半句克制，最后两个词加重；不要喊叫。';
  instruct.oninput=()=>patch(line,{instruct:instruct.value.trim()||undefined});
  fields.append(field('角色',speaker),field('声音（参考音）',voice),field('语言',language),field('情绪基调',preset),field('情绪强度',strength),field('Seed',seed),
    field('台词',text,'wide'),field('补充表演指令（不要把台词写进这里）',instruct,'wide'));
  const actions=document.createElement('div');actions.className='dub-actions';
  const button=(label,action,handler,extra='')=>{const b=document.createElement('button');b.type='button';b.className='small '+extra;b.textContent=label;b.dataset.action=action;b.onclick=handler;return b;};
  const status=document.createElement('span');status.className='dub-status';
  const audio=document.createElement('audio');audio.controls=true;audio.preload='none';audio.hidden=true;
  actions.append(button('生成','generate',()=>generate([line.id])),status,audio,
    button('导出','export',()=>exportLines([line.id],false)),
    button('↑','up',()=>move(line.id,-1)),button('↓','down',()=>move(line.id,1)),
    button('复制','copy',()=>{const copy={...line,id:newId()};lines.splice(lines.indexOf(line)+1,0,copy);saveLines();render();}),
    button('删除','delete',()=>remove(line.id),'danger'));
  const error=document.createElement('div');error.className='dub-error';
  body.append(fields,actions,error);row.append(num,body);
  return row;
}
function render(){
  for(const id of [...selected])if(!lines.some(line=>line.id===id))selected.delete(id);
  $('dubLines').replaceChildren(...lines.map(rowFor));
  for(const line of lines)refreshRow(line);
  if(!lines.length){const empty=document.createElement('div');empty.className='card muted';empty.textContent='还没有台词。点“＋ 加一句”，或在上面贴一段剧本。';$('dubLines').append(empty);}
  updateCount();
}
function updateCount(){
  const done=lines.filter(line=>takes.get(line.id)?.fingerprint===dubFingerprint(line)).length;
  $('dubCount').textContent=`${lines.length} 句 · 已生成 ${done} · 选中 ${selected.size}`;
  $('dubSelectAll').checked=!!lines.length&&selected.size===lines.length;
  const busy=!!controller;
  for(const id of ['dubGenerateSelected','dubGenerateMissing','dubAddScript'])$(id).disabled=busy;
  $('dubStop').hidden=!busy;
}
function move(id,step){
  const at=lines.findIndex(line=>line.id===id),to=at+step;if(at<0||to<0||to>=lines.length)return;
  [lines[at],lines[to]]=[lines[to],lines[at]];saveLines();render();
}
function remove(id){
  const line=lines.find(item=>item.id===id);if(!line)return;
  if(takes.has(id)&&!window.confirm(`删除第 ${lines.indexOf(line)+1} 句和它已生成的音频？`))return;
  lines=lines.filter(item=>item.id!==id);selected.delete(id);setTake(id,null);void takeStore.delete(id);runtime.delete(id);saveLines();render();
}

async function generate(ids){
  if(controller)return;
  const queue=lines.filter(line=>ids.includes(line.id));
  const blocked=queue.filter(line=>!line.text?.trim()||!line.voiceId);
  for(const line of blocked)runtime.set(line.id,{status:'error',error:!line.text?.trim()?'台词是空的。':'还没选声音（参考音）。'});
  const ready=queue.filter(line=>!blocked.includes(line));
  if(!ready.length){render();message(blocked.length?'选中的句子缺少台词或声音。':'没有要生成的句子。','bad');return;}
  controller=new AbortController();const signal=controller.signal,tts=provider();
  for(const line of ready)runtime.set(line.id,{status:'queued'});
  render();
  let done=0,failed=0;
  for(const line of ready){
    if(signal.aborted){runtime.delete(line.id);refreshRow(line);continue;}
    runtime.set(line.id,{status:'running'});refreshRow(line);
    message(`正在生成第 ${lines.indexOf(line)+1} 句（${done+failed+1} / ${ready.length}）…`);
    const fingerprint=dubFingerprint(line);
    try{
      const result=await tts.synthesize({signal,text:speechTextForGenericTts(line.text.trim()),voiceId:line.voiceId,
        language:line.language&&line.language!=='auto'?line.language:undefined,instruct:dubInstruct(line)||undefined,
        seed:Number.isInteger(line.seed)?line.seed:undefined,modelSize:'1.7B',experimentalCloneInstruct:true});
      const bytes=result.audio instanceof Uint8Array?result.audio:new Uint8Array(result.audio instanceof ArrayBuffer?result.audio:await result.audio.arrayBuffer());
      const take={fingerprint,bytes,duration:result.duration};
      setTake(line.id,take);void takeStore.put(line.id,take);runtime.delete(line.id);done++;
    }catch(error){
      if(signal.aborted)runtime.delete(line.id);else{runtime.set(line.id,{status:'error',error:error.message});failed++;}
    }
    refreshRow(line);updateCount();
  }
  const stopped=signal.aborted;controller=null;render();
  message(stopped?`已停止。完成 ${done} 句。`:`完成 ${done} 句${failed?`，失败 ${failed} 句（看每句下方的原因）`:''}。`,failed?'bad':'');
}

// Collects takes in list order; refuses missing ones and asks before using outdated ones.
function collect(ids){
  const chosen=lines.filter(line=>ids.includes(line.id));
  if(!chosen.length){message('没有选中句子。','bad');return null;}
  const missing=chosen.filter(line=>!takes.has(line.id));
  if(missing.length){message(`第 ${missing.map(line=>lines.indexOf(line)+1).join('、')} 句还没生成。`,'bad');return null;}
  const stale=chosen.filter(line=>takes.get(line.id).fingerprint!==dubFingerprint(line));
  if(stale.length&&!window.confirm(`第 ${stale.map(line=>lines.indexOf(line)+1).join('、')} 句的设置改过但没重新生成，仍使用旧音频吗？`))return null;
  return chosen;
}
function gap(){const value=Number($('dubGap').value);return Number.isFinite(value)?Math.max(0,Math.min(5,value)):0.6;}
async function exportLines(ids,merged){
  const chosen=collect(ids);if(!chosen)return;
  let files;
  try{
    files=merged&&chosen.length>1
      ?[{name:`${dubFileName(lines.indexOf(chosen[0]),chosen[0]).replace(/\.wav$/,'')}_等${chosen.length}句_合并.wav`,data:mergeDubWavs(chosen.map(line=>takes.get(line.id).bytes),gap())}]
      :chosen.map(line=>({name:dubFileName(lines.indexOf(line),line),data:takes.get(line.id).bytes}));
  }catch(error){message(error.message,'bad');return;}
  try{
    if(isDesktop){
      const result=await desktopCall('exportToFolder',{title:'选择配音导出到的文件夹',files});
      if(!result){message('已取消导出。');return;}
      message(`已导出 ${result.written.length} 个文件到 ${result.directory}：${result.written.join('、')}`);
      return;
    }
    for(const file of files){
      const url=objectUrl(file.data),link=Object.assign(document.createElement('a'),{href:url,download:file.name});
      document.body.append(link);link.click();link.remove();setTimeout(()=>dropUrl(url),5000);
    }
    message(`已下载 ${files.length} 个文件。`);
  }catch(error){message(`导出失败：${error.message}`,'bad');}
}
function previewMerged(){
  const chosen=collect([...selected]);if(!chosen)return;
  try{
    const bytes=mergeDubWavs(chosen.map(line=>takes.get(line.id).bytes),gap());
    dropUrl(mergedUrl);mergedUrl=objectUrl(bytes);const audio=$('dubMergedAudio');audio.hidden=false;audio.src=mergedUrl;void audio.play?.()?.catch?.(()=>{});
    message(`合并试听：${chosen.length} 句，句间停顿 ${gap()} 秒。`);
  }catch(error){message(error.message,'bad');}
}

$('dubCheck').onclick=()=>void checkBridge();
$('dubDefaultVoice').onchange=event=>{settings.defaultVoice=event.target.value;saveSettings();};
$('dubDefaultLanguage').onchange=event=>{settings.defaultLanguage=event.target.value;saveSettings();};
$('dubGap').onchange=()=>{settings.gap=gap();$('dubGap').value=String(settings.gap);saveSettings();};
$('dubAddLine').onclick=()=>addLines([{speaker:'',text:''}]);
$('dubAddScript').onclick=()=>{
  const rows=parseDubScript($('dubScript').value);
  if(!rows.length){message('剧本里没有可用的行。','bad');return;}
  addLines(rows);$('dubScript').value='';message(`已加入 ${rows.length} 句。`);
};
$('dubSelectAll').onchange=event=>{selected.clear();if(event.target.checked)for(const line of lines)selected.add(line.id);render();};
$('dubGenerateSelected').onclick=()=>{if(!selected.size){message('先勾选要生成的句子。','bad');return;}void generate([...selected]);};
$('dubGenerateMissing').onclick=()=>void generate(lines.filter(line=>takes.get(line.id)?.fingerprint!==dubFingerprint(line)).map(line=>line.id));
$('dubStop').onclick=()=>controller?.abort();
$('dubPreviewMerged').onclick=previewMerged;
$('dubExportSelectedEach').onclick=()=>void exportLines([...selected],false);
$('dubExportSelectedMerged').onclick=()=>void exportLines([...selected],true);
$('dubExportAllEach').onclick=()=>void exportLines(lines.map(line=>line.id),false);
$('dubExportAllMerged').onclick=()=>void exportLines(lines.map(line=>line.id),true);
window.addEventListener('beforeunload',event=>{if(controller){event.preventDefault();event.returnValue='';}});

fillDefaults();render();
window.__replayLabMarkBootReady?.();
for(const line of lines){const take=await takeStore.get(line.id);if(take?.bytes){setTake(line.id,take);refreshRow(line);}}
updateCount();
void checkBridge();
