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
 */
export const RPGMAKER_BACKUP_FOLDER='exports/RPG Maker 备份';
const READABLE=/^(System|Actors|MapInfos|CommonEvents|Troops|Map\d{3,})\.json$/i;
const WRITABLE=/^(CommonEvents|Troops|Map\d{3,})\.json$/i;
const MAX_FILE=64*1024*1024,MAX_TOTAL=512*1024*1024;
const sha256=data=>createHash('sha256').update(data).digest('hex');
const MARKER=/^<(voice|line):[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}>$/;
const isMarker=item=>!!item&&typeof item==='object'&&item.code===108&&Array.isArray(item.parameters)&&item.parameters.length===1&&MARKER.test(String(item.parameters[0]));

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
    this.sessions.set(token,{id:grant.id,label:grant.label,path:grant.path,project});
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
    const backup=await this.claimBackup(session),written=[];
    for(const file of checked){
      const to=await backup.files.resolve(backup.id,`${backup.folder}/data/${file.name}`,{createParents:true});
      // Copy, not move: the old file stays in place until the new one is completely written.
      await fs.copyFile(await this.files.resolve(session.id,file.relative),to,fs.constants.COPYFILE_EXCL);
      await this.files.write(session.id,file.relative,file.bytes);
      written.push({name:file.name,hash:sha256(file.bytes)});
    }
    return {written,backup:backup.folder,backupIn:session.project?'project':'folder'};
  }
  /** One backup folder per write, claimed with mkdir so two writes in the same second do not mix. */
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
