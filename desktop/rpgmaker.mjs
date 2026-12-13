import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {WorkspaceFiles} from './files.mjs';
import {BACKUP_FOLDER,stamp,safeName} from './voice-pack.mjs';

/**
 * 写回 RPG Maker: reads the data/ of an RPG Maker MZ / MV project the author picked and writes back
 * only the files that hold events (maps, common events, troops); never System.json, plugins or
 * anything else, and in them nothing but Replay Lab's marker comments. A write must be valid JSON
 * that differs from the file only in those comments, and is checked against the file as read, so a
 * save by RPG Maker (or anything else) in between stops it; the old file is first copied into the
 * open Replay Lab project (exports/RPG Maker 备份/<time>_<game>/data/), outside the game, or without
 * one into .replaylab-backup/<time>/data/ in the game folder (where voice-pack backups go too).
 * The one other file it writes is the playback plugin js/plugins/ReplayLabVoice.js, built here
 * from Replay Lab's own copy (desktop/engines/rpgmaker/), never from what the window sends.
 */
export const RPGMAKER_BACKUP_FOLDER='exports/RPG Maker 备份';
export const RPGMAKER_PLUGIN='js/plugins/ReplayLabVoice.js';
const PLUGIN_TEMPLATE=new URL('./engines/rpgmaker/ReplayLabVoice.js',import.meta.url);
const VOICE_ID=/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const READABLE=/^(System|Actors|MapInfos|CommonEvents|Troops|Map\d{3,})\.json$/i;
const WRITABLE=/^(CommonEvents|Troops|Map\d{3,})\.json$/i;
const MAX_FILE=64*1024*1024,MAX_TOTAL=512*1024*1024;
const sha256=data=>createHash('sha256').update(data).digest('hex');
// Trimmed like the scanner (src/importers/rpgmaker.ts) and the plugin do, so `<voice:L0002> ` counts too.
const MARKER=/^<(voice|line):[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}>$/;
const isMarker=item=>!!item&&typeof item==='object'&&item.code===108&&Array.isArray(item.parameters)&&item.parameters.length===1&&MARKER.test(String(item.parameters[0]).trim());

/**
 * True when two parsed data files differ only in Replay Lab's marker comments (`<voice:ID>` /
 * `<line:ID>` added, changed or dropped), so a write can never touch the game's events otherwise.
 */
export function onlyMarkersDiffer(before,after){
  if(Array.isArray(before)||Array.isArray(after)){
    if(!Array.isArray(before)||!Array.isArray(after))return false;
    const a=before.filter(item=>!isMarker(item)),b=after.filter(item=>!isMarker(item));
    return a.length===b.length&&a.every((item,i)=>onlyMarkersDiffer(item,b[i]));
  }
  if(before&&after&&typeof before==='object'&&typeof after==='object'){
    const keys=Object.keys(before);
    return keys.length===Object.keys(after).length&&keys.every(key=>Object.hasOwn(after,key)&&onlyMarkersDiffer(before[key],after[key]));
  }
  return before===after;
}

/**
 * The plugin with every voice in audio/voice/ listed as `@requiredAssets`, so deploying with
 * 「排除未使用的文件」 keeps them although no event names them.
 */
export function rpgMakerVoicePlugin(template,ids=[]){
  const assets=[...new Set(ids)].filter(id=>VOICE_ID.test(id)&&!id.endsWith('.')).sort().map(id=>` * @requiredAssets audio/voice/${id}`);
  const eol=template.includes('\r\n')?'\r\n':'\n';
  return template.replace(/^ \* @replaylab-assets\r?\n/m,assets.length?assets.join(eol)+eol:'');
}

/** Whether RPG Maker's plugin list (js/plugins.js, only read) has ReplayLabVoice, and on: true / false / null when there is no such list. */
export function rpgMakerPluginEnabled(pluginsJs){
  const text=String(pluginsJs??''),start=text.indexOf('['),end=text.lastIndexOf(']');
  if(start<0||end<start)return null;
  try{
    const list=JSON.parse(text.slice(start,end+1));
    const entry=Array.isArray(list)?list.find(item=>item&&item.name==='ReplayLabVoice'):null;
    return entry?entry.status===true:false;
  }catch{return null;}
}

export class RpgMakerProjects{
  files=new WorkspaceFiles();sessions=new Map();
  /** `workspaces`: the app's project-folder broker, so backups can go into the open project. */
  constructor({workspaces=null}={}){this.workspaces=workspaces;}
  async open(directory,{workspaceId=null}={}){
    const grant=await this.files.grant(directory);
    let isGame=false;
    try{isGame=await this.files.exists(grant.id,'data/System.json');}catch{}
    if(!isGame){this.files.roots.delete(grant.id);throw Error('这个文件夹里没有 data/System.json：请选 RPG Maker 的工程文件夹（里面有 data 文件夹的那个）');}
    let project=null;
    if(workspaceId&&this.workspaces){try{this.workspaces.root(String(workspaceId));project=String(workspaceId);}catch{}}
    const token=randomUUID();
    this.sessions.set(token,{id:grant.id,label:grant.label,path:grant.path,project,backup:null});
    return {token,label:grant.label,path:grant.path,backupIn:project?'project':'folder'};
  }
  session(token){const session=this.sessions.get(token);if(!session)throw Error('RPG Maker 工程已关闭，请重新选择');return session;}
  /** The data files Replay Lab reads, each with a hash to write against later. */
  async read(token){
    const session=this.session(token),directory=await this.files.resolve(session.id,'data'),out=[];
    let total=0;
    for(const entry of await fs.readdir(directory,{withFileTypes:true})){
      if(!entry.isFile()||!READABLE.test(entry.name))continue;
      const size=(await fs.stat(path.join(directory,entry.name))).size;
      if(size>MAX_FILE)throw Error(`${entry.name} 超过 64 MB，读不了`);
      if((total+=size)>MAX_TOTAL)throw Error('data 文件夹超过 512 MB，读不了');
      const data=await this.files.read(session.id,`data/${entry.name}`);
      out.push({name:entry.name,text:Buffer.from(data).toString('utf8'),hash:sha256(data)});
    }
    return out.sort((a,b)=>a.name.localeCompare(b.name));
  }
  /**
   * Writes changed data files `[{name,text,expected}]`, `expected` being the hash read() gave. All
   * are checked before any is written: one file changed since it was read stops the whole write.
   */
  async write(token,list){
    const session=this.session(token);
    if(!Array.isArray(list)||!list.length||list.length>5000)throw Error('没有要写回的文件');
    const checked=[],seen=new Set();
    for(const item of list){
      const name=String(item?.name??'');
      if(!WRITABLE.test(name))throw Error(`只能写回地图、公共事件和敌群的数据文件：${name}`);
      if(seen.has(name.toLowerCase()))throw Error(`${name} 重复了`);
      seen.add(name.toLowerCase());
      const text=String(item.text??''),bytes=Buffer.from(text,'utf8');
      if(!bytes.length||bytes.length>MAX_FILE)throw Error(`${name} 是空的或太大，没有写回`);
      let next;
      try{next=JSON.parse(text.replace(/^\uFEFF/,''));}catch{throw Error(`${name} 不是有效的 JSON，没有写回`);}
      const relative=`data/${name}`;
      if(!await this.files.exists(session.id,relative))throw Error(`data 文件夹里没有 ${name}`);
      const current=await this.files.read(session.id,relative);
      if(sha256(current)!==item.expected){
        const error=Error(`${name} 在读取之后被改过（RPG Maker 还开着这个工程？）。先在 RPG Maker 里保存并关闭工程，再写回一次；这次什么都没改。`);
        error.code='rpgmaker-data-changed';throw error;
      }
      let previous=null;
      try{previous=JSON.parse(Buffer.from(current).toString('utf8').replace(/^\uFEFF/,''));}catch{}
      if(!onlyMarkersDiffer(previous,next))throw Error(`${name} 里除了 <voice:…> / <line:…> 注释还有别的改动，没有写回`);
      checked.push({name,relative,bytes});
    }
    const written=[];
    for(const file of checked){
      await this.backUp(session,file.relative);
      await this.files.write(session.id,file.relative,file.bytes);
      written.push({name:file.name,hash:sha256(file.bytes)});
    }
    return {written,backup:session.backup.folder,backupIn:session.project?'project':'folder'};
  }
  /** The plugin as it is now: whether the file is there and whether RPG Maker's plugin list has it on. */
  async pluginStatus(token){
    const session=this.session(token);
    const installed=await this.files.exists(session.id,RPGMAKER_PLUGIN);
    const list=await this.files.exists(session.id,'js/plugins.js')?Buffer.from(await this.files.read(session.id,'js/plugins.js')).toString('utf8'):null;
    return {path:RPGMAKER_PLUGIN,installed,enabled:list===null?null:rpgMakerPluginEnabled(list)};
  }
  /**
   * Puts the playback plugin into js/plugins/ (built from Replay Lab's copy, listing the voices now
   * in audio/voice/), updating it in place; RPG Maker's own plugin list is left to the author.
   */
  async installPlugin(token){
    const session=this.session(token),ids=[];
    if(await this.files.exists(session.id,'audio/voice')){
      for(const entry of await fs.readdir(await this.files.resolve(session.id,'audio/voice'),{withFileTypes:true}))
        if(entry.isFile()&&/\.ogg$/i.test(entry.name))ids.push(entry.name.slice(0,-4));
    }
    const bytes=Buffer.from(rpgMakerVoicePlugin(await fs.readFile(PLUGIN_TEMPLATE,'utf8'),ids),'utf8');
    let status='created';
    if(await this.files.exists(session.id,RPGMAKER_PLUGIN)){
      if(Buffer.compare(Buffer.from(await this.files.read(session.id,RPGMAKER_PLUGIN)),bytes)===0)status='unchanged';
      else{status='updated';await this.backUp(session,RPGMAKER_PLUGIN);}
    }
    if(status!=='unchanged')await this.files.write(session.id,RPGMAKER_PLUGIN,bytes);
    return {...await this.pluginStatus(token),status,voices:new Set(ids.filter(id=>VOICE_ID.test(id))).size,...(session.backup&&status==='updated'?{backup:session.backup.folder,backupIn:session.project?'project':'folder'}:{})};
  }
  /**
   * Copies a file of the game into this session's backup folder before it is replaced: one folder
   * per write-back, and a file already copied in it keeps the version from before Replay Lab touched it.
   */
  async backUp(session,relative){
    session.backup??=await this.claimBackup(session);
    const to=await session.backup.files.resolve(session.backup.id,`${session.backup.folder}/${relative}`,{createParents:true});
    // Copy, not move: the old file stays in place until the new one is completely written.
    try{await fs.copyFile(await this.files.resolve(session.id,relative),to,fs.constants.COPYFILE_EXCL);}
    catch(error){if(error.code!=='EEXIST')throw error;}
  }
  /** A new backup folder, claimed with mkdir so two write-backs in the same second do not mix. */
  async claimBackup(session){
    const store=session.project
      ?{files:this.workspaces,id:session.project,folder:RPGMAKER_BACKUP_FOLDER,name:`${stamp()}_${safeName(session.label)}`}
      :{files:this.files,id:session.id,folder:BACKUP_FOLDER,name:stamp()};
    const root=path.dirname(await store.files.resolve(store.id,`${store.folder}/claim`,{createParents:true}));
    for(let n=1;;n++){
      const name=n===1?store.name:`${store.name}_${n}`;
      try{await fs.mkdir(path.join(root,name));return {files:store.files,id:store.id,folder:`${store.folder}/${name}`};}
      catch(error){if(error.code!=='EEXIST')throw error;}
    }
  }
  close(token){const session=this.sessions.get(token);if(!session)return;this.sessions.delete(token);this.files.roots.delete(session.id);}
  dispose(){for(const token of [...this.sessions.keys()])this.close(token);}
}
