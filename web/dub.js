// Audio-only dubbing window. A tool of its own: it never opens, reads or writes a Replay Lab
// project. Its lines, characters and every take live in a private store inside the app
// (IndexedDB), and finished audio leaves as exported WAV files.
//
// Internally the lines are kept in the same data model as a project so that Studio's own
// per-line voice panel (versions, re-roll, emotion chips, segments, pitch curve, fine-tune,
// reference re-record) runs here unchanged.
import {desktopCall,isDesktop,serviceFetch} from './desktop-client.js';
import {renderLineTakePanel,queueLineGeneration,voiceQueueState,voiceNotice,clearVoiceNotice,onVoiceQueueChange} from './line-take-panel.js';
import {decodeRecording} from './prosody-audio.js';
import {createProject,createLine,ensureCharacter,normalizeReplayProject,listVoiceTakes,makeId,parseDubScript,dubFileName,mergeDubWavs,encodeWav,
  VoiceboxLocalTtsProvider,VOICEBOX_LOCAL_TTS_ID} from '../dist/index.js';

const $=id=>document.getElementById(id);
const option=(label,value)=>Object.assign(document.createElement('option'),{textContent:label,value});
if(!window.name)window.name='replaylab-dub';
const LANGUAGES=[['auto','自动'],['zh','中文'],['en','英语'],['ja','日语'],['ko','韩语'],['de','德语'],['fr','法语'],['ru','俄语'],['pt','葡萄牙语'],['es','西班牙语'],['it','意大利语']];

// ---- private store: 'state' holds the line list, 'files' holds audio by path ----
function memoryStore(){const maps={state:new Map(),files:new Map()};return {get:async(s,k)=>maps[s].get(k),put:async(s,k,v)=>{maps[s].set(k,v)},delete:async(s,k)=>{maps[s].delete(k)}};}
function idbStore(){
  const db=new Promise((resolve,reject)=>{const request=indexedDB.open('replaylab-dub-desk',1);
    request.onupgradeneeded=()=>{request.result.createObjectStore('state');request.result.createObjectStore('files');};
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  const run=async(name,mode,work)=>{const store=(await db).transaction(name,mode).objectStore(name);
    return new Promise((resolve,reject)=>{const request=work(store);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});};
  return {get:(s,k)=>run(s,'readonly',store=>store.get(k)),put:(s,k,v)=>run(s,'readwrite',store=>store.put(v,k)),delete:(s,k)=>run(s,'readwrite',store=>store.delete(k))};
}
const store=globalThis.indexedDB?idbStore():memoryStore();
const cache=new Map();
/** The minimal workspace the voice panel writes takes through. */
const desk={
  label:'配音窗口',
  async assertProjectCurrent(){},
  async write(path,data,mime){const blob=data instanceof Blob?data:new Blob([data],{type:mime||'audio/wav'});cache.set(path,blob);await store.put('files',path,blob);},
  async read(path){if(cache.has(path))return cache.get(path);const blob=await store.get('files',path);if(blob)cache.set(path,blob);return blob;},
  async exists(path){return !!(await desk.read(path));},
  async saveProject(candidate){await store.put('state','lines',JSON.stringify(candidate));},
  async remove(path){cache.delete(path);await store.delete('files',path);}
};

let project,currentId=null,mergedUrl='',voices=[];
const selected=new Set();
function message(text,kind=''){const box=$('dubMessage');box.textContent=text;box.className=kind==='error'?'error':'muted';}
function save(){store.put('state','lines',JSON.stringify(project)).catch(error=>message(`保存失败：${error.message}`,'error'));}
function freshDesk(){
  const fresh=createProject('配音');
  fresh.settings.ttsProvider=VOICEBOX_LOCAL_TTS_ID;fresh.settings.logLanguage='auto';fresh.settings.speechLanguage='auto';
  return fresh;
}
const voiced=line=>line.type!=='command';
const characterOf=line=>project.characters.find(c=>c.id===line.speakerId);
const speakerName=line=>characterOf(line)?.name||line.sourceSpeaker||'';
const characterVoiceId=character=>character?.speech?.voices?.auto?.voiceId||Object.values(character?.speech?.voices||{})[0]?.voiceId||'';
const resolveAsset=async id=>{const asset=project.assets.find(item=>item.id===id);return asset?.sourcePath?desk.read(asset.sourcePath):null;};
const lineAssets=line=>[...project.assets.filter(asset=>asset.id===line.audioAssetId),...listVoiceTakes(project,line)];

// ---- connection: emotion bridge status and the Voicebox voice list ----
function provider(){
  const read=(key,fallback)=>{try{return localStorage.getItem(`replaylab.${key}`)||fallback}catch{return fallback}};
  return new VoiceboxLocalTtsProvider({baseUrl:read('voiceboxEndpoint','http://127.0.0.1:17493'),bridgeUrl:read('bridgeEndpoint','http://127.0.0.1:17494'),fetchImpl:serviceFetch});
}
async function checkConnection(){
  const chip=$('dubBridgeState'),tts=provider();
  try{const status=await tts.bridgeHealth();chip.textContent=status.ready?(status.busy?'情绪桥：正在生成别的句子':'情绪桥：就绪'):'情绪桥：模型未就绪';chip.className='status '+(status.ready?'ok':'warn');}
  catch{chip.textContent='情绪桥：没开（先运行 START_VOICE_BRIDGE.command）';chip.className='status error';}
  try{voices=await tts.listVoices();}catch{voices=[];message('连不上 Voicebox，读不到声音列表。请先打开 Voicebox。','error');}
  renderCharacters();
}

// ---- rendering ----
function lineState(line){
  const queued=voiceQueueState(line.id);
  if(queued==='running')return ['生成中…','warn'];
  if(queued)return [`排队第 ${queued} 位`,'warn'];
  if(voiceNotice(line.id)==='error')return ['生成失败，点开看原因','error'];
  if(!line.speech?.voice?.voiceId&&!characterVoiceId(characterOf(line)))return ['还没选声音','warn'];
  const asset=project.assets.find(item=>item.id===line.audioAssetId);
  if(!asset)return ['未配音',''];
  const seconds=Number(asset.metadata?.duration),takes=listVoiceTakes(project,line).length;
  return [`已配音${seconds?` · ${seconds.toFixed(1)} 秒`:''}${takes?` · 另有 ${takes} 个旧版本`:''}`,'ok'];
}
function visibleLines(){
  const speaker=$('dubSpeaker').value,query=$('dubSearch').value.trim().toLowerCase(),missing=$('dubOnlyMissing').checked;
  return project.lines.filter(line=>voiced(line)&&(!speaker||line.speakerId===speaker)
    &&(!query||`${speakerName(line)} ${line.text}`.toLowerCase().includes(query))&&(!missing||!line.audioAssetId));
}
function usedCharacters(){const used=new Set(project.lines.filter(voiced).map(line=>line.speakerId));return project.characters.filter(c=>used.has(c.id));}
function renderSpeakers(){
  const select=$('dubSpeaker'),previous=select.value;
  select.replaceChildren(option('全部角色',''),...usedCharacters().map(c=>option(c.name,c.id)));
  select.value=[...select.options].some(o=>o.value===previous)?previous:'';
  $('dubSpeakerNames').replaceChildren(...project.characters.map(c=>option(c.name,c.name)));
}
function renderCharacters(){
  const host=$('dubCharacters'),characters=usedCharacters();
  const missing=characters.filter(c=>!characterVoiceId(c));
  $('dubCharacterSummary').textContent=missing.length?`角色和声音 · ${missing.map(c=>c.name).join('、')} 还没选声音`:`角色和声音 · ${characters.length} 个角色`;
  if(missing.length)$('dubCharacterDetails').open=true;
  host.replaceChildren(...characters.map(character=>{
    const row=document.createElement('div');row.className='dub-character';
    const name=document.createElement('b');name.textContent=character.name;
    const select=document.createElement('select');select.setAttribute('aria-label',`${character.name} 的声音`);
    const current=characterVoiceId(character);
    select.append(option(voices.length?'— 选择声音 —':'— 先打开 Voicebox —',''),...voices.map(voice=>option(voice.metadata?.voice_type==='preset'?`${voice.label}（预设，情绪桥不能用）`:voice.label,voice.id)));
    if(current&&!voices.some(voice=>voice.id===current))select.append(option(`（当前）${current}`,current));
    select.value=current;
    select.onchange=()=>{
      const slots=character.speech?.voices||{},previous=slots.auto||Object.values(slots)[0]||{};
      // One 'auto' slot serves every language; the emotion bridge is the default way to voice it.
      character.speech={...character.speech,voices:select.value?{auto:{mode:'experimental-clone-instruct',modelSize:'1.7B',...previous,provider:VOICEBOX_LOCAL_TTS_ID,voiceId:select.value}}:{}};
      save();renderCharacters();renderList();if(currentId)renderPanel();
    };
    row.append(name,select);return row;
  }));
}
function renderList(){
  const list=$('dubLines'),lines=visibleLines();
  list.replaceChildren(...lines.map(line=>{
    const item=document.createElement('div');item.className='dub-item'+(line.id===currentId?' current':'');item.dataset.lineId=line.id;
    const check=document.createElement('input');check.type='checkbox';check.checked=selected.has(line.id);check.setAttribute('aria-label','选择这句');
    check.onclick=event=>event.stopPropagation();
    check.onchange=()=>{if(check.checked)selected.add(line.id);else selected.delete(line.id);updateCount();};
    const num=document.createElement('span');num.className='num';num.textContent=String(project.lines.indexOf(line)+1);
    const body=document.createElement('div'),who=document.createElement('div'),what=document.createElement('div'),state=document.createElement('div');
    who.className='who';who.textContent=speakerName(line);what.className='what';what.textContent=line.text||'（空白，点开写台词）';
    const [text,kind]=lineState(line);state.className='state '+kind;state.textContent=text;
    body.append(who,what,state);item.append(check,num,body);
    item.onclick=()=>{currentId=line.id;clearVoiceNotice(line.id);renderList();renderPanel();};
    return item;
  }));
  if(!lines.length){const empty=document.createElement('div');empty.className='muted';empty.style.padding='12px';empty.textContent=project.lines.length?'没有符合条件的台词。':'还没有台词。在上面贴几句，或者点「＋ 加一句空白的」。';list.append(empty);}
  updateCount();
}
function updateCount(){
  const lines=visibleLines();
  for(const id of [...selected])if(!project.lines.some(line=>line.id===id))selected.delete(id);
  $('dubCount').textContent=`${lines.length} 句 · 选中 ${selected.size}`;
  $('dubSelectAll').checked=!!lines.length&&lines.every(line=>selected.has(line.id));
}
function panelHooks(line){
  return {clearAudio(){},
    onEdit(){save();renderList();},
    onChanged(saveNow){if(saveNow)save();renderList();if(currentId===line.id)renderPanel();}};
}
function renderPanel(){
  const panel=$('dubPanel');panel.replaceChildren();
  const line=project.lines.find(item=>item.id===currentId);
  if(!line){const hint=document.createElement('div');hint.className='muted';hint.textContent='在左边点一句。这里是完整的配音面板：生成 / 重 roll、版本、表演指令、语气、分段表演、语调曲线、参考重录。';panel.append(hint);return;}
  const index=project.lines.indexOf(line);
  const head=document.createElement('div');head.className='dub-head';
  const title=document.createElement('div');title.className='title';title.textContent=`第 ${index+1} 句`;
  const fields=document.createElement('div');fields.className='row';
  const speakerLabel=document.createElement('label');speakerLabel.textContent='角色';
  const speaker=document.createElement('input');speaker.value=speakerName(line);speaker.setAttribute('list','dubSpeakerNames');speaker.dataset.dubSpeaker='1';
  speaker.onchange=()=>{const name=speaker.value.trim()||'旁白',character=ensureCharacter(project,name);line.speakerId=character.id;line.sourceSpeaker=name;save();renderAll();};
  speakerLabel.append(speaker);
  const languageLabel=document.createElement('label');languageLabel.textContent='这句的朗读语言';
  const language=document.createElement('select');language.append(option('跟随默认',''),...LANGUAGES.filter(([value])=>value!=='auto').map(([value,label])=>option(label,value)));
  language.value=line.speech?.languageOverride||'';
  language.onchange=()=>{
    line.speech??={};
    // The text is already in this language: reading it, not translating it.
    if(language.value){line.speech.languageOverride=language.value;line.speech.sourceLanguage=language.value;}
    else{delete line.speech.languageOverride;delete line.speech.sourceLanguage;}
    save();renderPanel();
  };
  languageLabel.append(language);
  const tools=document.createElement('div');tools.className='row';
  const button=(text,handler,className='small')=>{const b=document.createElement('button');b.type='button';b.className=className;b.textContent=text;b.onclick=handler;return b;};
  tools.append(button('↑ 上移',()=>move(line,-1)),button('↓ 下移',()=>move(line,1)),button('复制这句',()=>duplicate(line)),button('删除这句',()=>removeLines([line]),'small danger'));
  fields.append(speakerLabel,languageLabel,tools);
  const textLabel=document.createElement('label');textLabel.textContent='台词';
  const text=document.createElement('textarea');text.value=line.text;text.rows=2;text.dataset.dubText='1';
  text.onchange=()=>{line.text=text.value;save();renderList();renderPanel();};
  textLabel.append(text);
  head.append(title,fields,textLabel);panel.append(head);
  renderLineTakePanel(panel,{project,line,workspace:desk,resolveAsset,character:characterOf(line),...panelHooks(line)});
}
function renderAll(){renderSpeakers();renderCharacters();renderList();renderPanel();}

// ---- editing the list ----
function addRows(rows){
  let last=null;
  for(const row of rows){
    const line=createLine(project,row.speaker||'旁白',row.text||'');
    const acting={...(row.actingPreset?{actingPreset:row.actingPreset}:{}),...(row.actingStrength?{actingStrength:row.actingStrength}:{}),...(row.instruct?{instruct:row.instruct}:{}),...(Number.isInteger(row.seed)?{seed:row.seed}:{})};
    if(Object.keys(acting).length)line.speech={...(line.speech||{}),acting:{actingPreset:'',...acting}};
    if(row.voiceId)line.speech={...(line.speech||{}),voice:{voiceId:row.voiceId}};
    if(row.language&&row.language!=='auto')line.speech={...(line.speech||{}),languageOverride:row.language,sourceLanguage:row.language};
    project.lines.push(line);last=line;
  }
  save();
  if(last&&!currentId)currentId=last.id;
  renderAll();
  return last;
}
function move(line,step){
  const at=project.lines.indexOf(line),to=at+step;if(to<0||to>=project.lines.length)return;
  [project.lines[at],project.lines[to]]=[project.lines[to],project.lines[at]];save();renderAll();
}
function duplicate(line){
  const copy=structuredClone(line);copy.id=makeId('line');delete copy.audioAssetId;
  project.lines.splice(project.lines.indexOf(line)+1,0,copy);currentId=copy.id;save();renderAll();
}
function removeLines(lines){
  if(!lines.length){message('先勾选要删除的句子。','error');return;}
  if(lines.some(line=>voiceQueueState(line.id))){message('有句子正在生成或排队，等它完成再删。','error');return;}
  const audio=lines.reduce((sum,line)=>sum+lineAssets(line).length,0);
  if(!window.confirm(lines.length===1?`删除第 ${project.lines.indexOf(lines[0])+1} 句${audio?`和它的 ${audio} 个配音版本`:''}？删除后找不回来。`:`删除选中的 ${lines.length} 句${audio?`和它们的 ${audio} 个配音版本`:''}？删除后找不回来。`))return;
  for(const line of lines){
    for(const asset of lineAssets(line)){project.assets.splice(project.assets.indexOf(asset),1);if(asset.sourcePath)void desk.remove(asset.sourcePath);}
    project.lines.splice(project.lines.indexOf(line),1);selected.delete(line.id);if(currentId===line.id)currentId=null;
  }
  save();renderAll();message(`已删除 ${lines.length} 句。`);
}

// ---- generating and exporting ----
async function wavBytes(line){
  const source=await resolveAsset(line.audioAssetId);
  if(!source)throw new Error(`第 ${project.lines.indexOf(line)+1} 句的音频读不出来。`);
  const bytes=source instanceof Uint8Array?source:source instanceof ArrayBuffer?new Uint8Array(source):new Uint8Array(await source.arrayBuffer());
  if(bytes.length>12&&String.fromCharCode(...bytes.slice(0,4))==='RIFF'&&String.fromCharCode(...bytes.slice(8,12))==='WAVE')return bytes;
  const decoded=await decodeRecording(source instanceof Blob?source:new Blob([bytes])),samples=new Float32Array(decoded.channels[0].length);
  for(const channel of decoded.channels)for(let i=0;i<samples.length;i++)samples[i]+=channel[i]/decoded.channels.length;
  return encodeWav({sampleRate:decoded.sampleRate,samples});
}
function chosen(ids){
  const lines=project.lines.filter(line=>voiced(line)&&ids.has(line.id));
  if(!lines.length){message('没有选中句子。','error');return null;}
  const missing=lines.filter(line=>!line.audioAssetId);
  if(missing.length){message(`第 ${missing.map(line=>project.lines.indexOf(line)+1).join('、')} 句还没配音。`,'error');return null;}
  return lines;
}
function gap(){const value=Number($('dubGap').value);return Number.isFinite(value)?Math.max(0,Math.min(5,value)):0.6;}
async function exportLines(ids,merged){
  const lines=chosen(ids);if(!lines)return;
  try{
    message('正在准备音频…');
    const audio=[];for(const line of lines)audio.push(await wavBytes(line));
    const name=line=>dubFileName(project.lines.indexOf(line),{speaker:speakerName(line),text:line.text});
    const files=merged&&lines.length>1
      ?[{name:`${name(lines[0]).replace(/\.wav$/,'')}_等${lines.length}句_合并.wav`,data:mergeDubWavs(audio,gap())}]
      :lines.map((line,i)=>({name:name(line),data:audio[i]}));
    if(isDesktop){
      const result=await desktopCall('exportToFolder',{title:'选择配音导出到的文件夹',files});
      if(!result){message('已取消导出。');return;}
      message(`已导出 ${result.written.length} 个文件到 ${result.directory}`);return;
    }
    for(const file of files){
      const url=URL.createObjectURL(new Blob([file.data],{type:'audio/wav'})),link=Object.assign(document.createElement('a'),{href:url,download:file.name});
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
    }
    message(`已下载 ${files.length} 个文件。`);
  }catch(error){message(`导出失败：${error.message}`,'error');}
}
async function previewMerged(){
  const lines=chosen(selected);if(!lines)return;
  try{
    const audio=[];for(const line of lines)audio.push(await wavBytes(line));
    if(mergedUrl)URL.revokeObjectURL(mergedUrl);
    mergedUrl=URL.createObjectURL(new Blob([mergeDubWavs(audio,gap())],{type:'audio/wav'}));
    const player=$('dubMergedAudio');player.hidden=false;player.src=mergedUrl;player.play?.()?.catch?.(()=>{});
    message(`合并试听：${lines.length} 句，句间停顿 ${gap()} 秒。`);
  }catch(error){message(error.message,'error');}
}
function generateMissing(){
  const lines=project.lines.filter(line=>voiced(line)&&selected.has(line.id)&&!line.audioAssetId);
  if(!lines.length){message(selected.size?'选中的句子都已经有配音了。要换版本，点开那句按「重 roll」。':'先在左边勾选句子。','error');return;}
  const empty=lines.filter(line=>!line.text.trim()),voiceless=lines.filter(line=>!line.speech?.voice?.voiceId&&!characterVoiceId(characterOf(line)));
  if(empty.length){message(`第 ${empty.map(line=>project.lines.indexOf(line)+1).join('、')} 句还没写台词。`,'error');return;}
  if(voiceless.length){$('dubCharacterDetails').open=true;message(`${[...new Set(voiceless.map(speakerName))].join('、')} 还没选声音：在「角色和声音」里选一个。`,'error');return;}
  let queued=0;
  for(const line of lines)if(queueLineGeneration({project,line,workspace:desk,...panelHooks(line)}))queued++;
  message(`已排队 ${queued} 句，会一句一句生成。`);
}

// ---- wiring ----
$('dubLanguage').append(...LANGUAGES.map(([value,label])=>option(label,value)));
$('dubLanguage').onchange=()=>{project.settings.logLanguage=project.settings.speechLanguage=$('dubLanguage').value;save();renderPanel();};
$('dubAddScript').onclick=()=>{
  const rows=parseDubScript($('dubScript').value);
  if(!rows.length){message('没有可加入的台词。','error');return;}
  addRows(rows);$('dubScript').value='';message(`已加入 ${rows.length} 句。`);
};
$('dubAddLine').onclick=()=>{
  const lastSpeaker=[...project.lines].reverse().find(voiced);
  const line=addRows([{speaker:lastSpeaker?speakerName(lastSpeaker):'旁白',text:''}]);
  currentId=line.id;renderList();renderPanel();document.querySelector('[data-dub-text]')?.focus();
};
$('dubCheck').onclick=()=>void checkConnection();
$('dubSpeaker').onchange=renderList;$('dubSearch').oninput=renderList;$('dubOnlyMissing').onchange=renderList;
$('dubSelectAll').onchange=event=>{for(const line of visibleLines()){if(event.target.checked)selected.add(line.id);else selected.delete(line.id);}renderList();};
$('dubGenerateMissing').onclick=generateMissing;
$('dubPreviewMerged').onclick=()=>void previewMerged();
$('dubExportSelectedEach').onclick=()=>void exportLines(selected,false);
$('dubExportSelectedMerged').onclick=()=>void exportLines(selected,true);
$('dubExportAllEach').onclick=()=>void exportLines(new Set(project.lines.map(line=>line.id)),false);
$('dubExportAllMerged').onclick=()=>void exportLines(new Set(project.lines.map(line=>line.id)),true);
$('dubDeleteSelected').onclick=()=>removeLines(project.lines.filter(line=>selected.has(line.id)));
try{const saved=localStorage.getItem('replaylab.dub.gap');if(saved!==null&&Number(saved)>=0&&Number(saved)<=5)$('dubGap').value=saved;}catch{}
$('dubGap').onchange=()=>{$('dubGap').value=String(gap());try{localStorage.setItem('replaylab.dub.gap',String(gap()))}catch{}};
onVoiceQueueChange(()=>renderList());
window.addEventListener('focus',()=>void checkConnection());
window.addEventListener('beforeunload',event=>{if(project?.lines.some(line=>voiceQueueState(line.id))){event.preventDefault();event.returnValue='';}});

// ---- start ----
const saved=await store.get('state','lines').catch(()=>null);
project=saved?normalizeReplayProject(JSON.parse(saved)):freshDesk();
$('dubLanguage').value=project.settings.speechLanguage||'auto';
// Lines typed into the very first version of this window (kept in localStorage).
try{
  const legacy=JSON.parse(localStorage.getItem('replaylab.dub.lines')||'[]');
  if(Array.isArray(legacy)&&legacy.some(row=>row?.text?.trim())){addRows(legacy.filter(row=>row?.text?.trim()));localStorage.removeItem('replaylab.dub.lines');}
}catch{}
renderAll();
window.__replayLabMarkBootReady?.();
void checkConnection();
