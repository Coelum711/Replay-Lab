import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {WorkspaceFiles,relativeParts} from './files.mjs';

/**
 * Writes a voice pack into a folder the author picked (a game's game/, audio/se, data/sound …).
 * Files are named by 台词 ID and updated in place: an identical file is left alone, a changed one
 * is first copied away and then replaced atomically. The copy goes into the open Replay Lab
 * project (exports/配音备份/<time>_<folder>/), outside the game, because engines package most of
 * what sits in their folders (Ren'Py skips dot-names only at the project's top level); without an
 * open project it falls back to .replaylab-backup/<time>/ in the picked folder.
 * Only voice audio and the two manifest files can be written, and nothing outside the picked
 * folder; the renderer never gets general file access to it.
 */
export const BACKUP_FOLDER='.replaylab-backup';
export const PROJECT_BACKUP_FOLDER='exports/配音备份';
export const VOICE_MANIFESTS=new Set(['voice-manifest.csv','voice-manifest.json']);
const AUDIO=/\.(ogg|wav)$/i;
const STEM=/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const FOLDER=/^[^.\\/:*?"<>|\u0000-\u001f][^\\/:*?"<>|\u0000-\u001f]{0,63}$/;
const MAX_FILE=200*1024*1024;

function folderParts(value){
  const parts=relativeParts(String(value||''));
  if(parts.length>4)throw Error('子文件夹最多四层');
  for(const part of parts)if(!FOLDER.test(part))throw Error(`不能用作文件夹名：${part}`);
  return parts;
}

/** Normalised path inside the picked folder, or an error for anything a voice pack may not write. */
export function voicePackTarget(relative){
  const parts=relativeParts(String(relative||''));
  const name=parts.at(-1);
  if(!name)throw Error('文件名不能为空');
  if(parts.length===1&&VOICE_MANIFESTS.has(name))return name;
  folderParts(parts.slice(0,-1).join('/'));
  const ext=path.extname(name),stem=name.slice(0,-ext.length);
  if(!AUDIO.test(name)||!STEM.test(stem)||stem.endsWith('.'))throw Error(`只能写台词 ID 命名的 .ogg / .wav：${name}`);
  return parts.join('/');
}

/** Backup folder names: `2026-12-12_153000`. */
export function stamp(date=new Date()){
  const two=n=>String(n).padStart(2,'0');
  return `${date.getFullYear()}-${two(date.getMonth()+1)}-${two(date.getDate())}_${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

export const safeName=value=>String(value||'').replace(/[\\/:*?"<>|\u0000-\u001f]+/g,'_').replace(/^\.+/,'').slice(0,40)||'folder';

export class VoicePackFolders{
  files=new WorkspaceFiles();sessions=new Map();
  /** `workspaces`: the app's project-folder broker, so backups can go into the open project. */
  constructor({workspaces=null}={}){this.workspaces=workspaces;}
  /**
   * `within`: a sub-folder (e.g. audio/voice for RPG Maker) that recordings must go into; the
   * manifests still go at the top. Without it, recordings may go into any sub-folder.
   */
  async open(directory,{workspaceId=null,within=''}={}){
    const grant=await this.files.grant(directory),token=randomUUID();
    let project=null;
    if(workspaceId&&this.workspaces){try{this.workspaces.root(String(workspaceId));project=String(workspaceId);}catch{}}
    this.sessions.set(token,{id:grant.id,label:grant.label,path:grant.path,backup:null,project,within:folderParts(within).join('/')});
    return {token,label:grant.label,path:grant.path,backupIn:project?'project':'folder'};
  }
  session(token){const session=this.sessions.get(token);if(!session)throw Error('导出文件夹已关闭，请重新选择');return session;}
  /** Audio files directly inside a sub-folder (not recursive), e.g. to see what a re-export will replace. */
  async list(token,folder=''){
    const session=this.session(token),relative=folderParts(folder).join('/');
    if(session.within&&relative!==session.within)throw Error(`只能看 ${session.within} 里的配音`);
    if(relative&&!await this.files.exists(session.id,relative))return [];
    const directory=await this.files.resolve(session.id,relative),out=[];
    for(const entry of await fs.readdir(directory,{withFileTypes:true})){
      if(!entry.isFile()||!AUDIO.test(entry.name))continue;
      out.push({name:entry.name,size:(await fs.stat(path.join(directory,entry.name))).size});
    }
    return out.sort((a,b)=>a.name.localeCompare(b.name));
  }
  /** The pack's voice-manifest.json already in the folder (text), or null; to notice another project's pack. */
  async readManifest(token){
    const session=this.session(token);
    if(!await this.files.exists(session.id,'voice-manifest.json'))return null;
    const data=await this.files.read(session.id,'voice-manifest.json');
    if(data.byteLength>20*1024*1024)return null;
    return Buffer.from(data).toString('utf8');
  }
  /** Writes one file; returns created / updated (with the backup path) / unchanged. */
  async write(token,relative,data){
    const session=this.session(token),target=voicePackTarget(relative);
    if(session.within&&!VOICE_MANIFESTS.has(target)&&path.posix.dirname(target)!==session.within)throw Error(`配音只能写进 ${session.within}：${target}`);
    const bytes=typeof data==='string'?Buffer.from(data):Buffer.from(data??[]);
    if(!bytes.length)throw Error('导出文件是空的');
    if(bytes.length>MAX_FILE)throw Error('单个文件超过 200 MB');
    let backup=null;
    const existed=await this.files.exists(session.id,target);
    if(existed){
      const current=await this.files.read(session.id,target);
      if(Buffer.compare(Buffer.from(current),bytes)===0)return {status:'unchanged',path:target};
    }
    // The manifests are rebuilt on every export, so only recordings are worth keeping.
    if(existed&&!VOICE_MANIFESTS.has(target)){
      const store=session.project?{files:this.workspaces,id:session.project,folder:PROJECT_BACKUP_FOLDER,name:`${stamp()}_${safeName(session.label)}`}:{files:this.files,id:session.id,folder:BACKUP_FOLDER,name:stamp()};
      if(!session.backup){
        // One backup folder per export, claimed with mkdir so a second export in the same second gets its own.
        const root=path.dirname(await store.files.resolve(store.id,`${store.folder}/claim`,{createParents:true}));
        for(let n=1;!session.backup;n++){
          const name=n===1?store.name:`${store.name}_${n}`;
          try{await fs.mkdir(path.join(root,name));session.backup=`${store.folder}/${name}`;}catch(error){if(error.code!=='EEXIST')throw error;}
        }
      }
      backup=`${session.backup}/${target}`;
      const from=await this.files.resolve(session.id,target),to=await store.files.resolve(store.id,backup,{createParents:true});
      // Copy, not move: the old file stays in place until the new one is completely written.
      await fs.copyFile(from,to,fs.constants.COPYFILE_EXCL);
    }
    await this.files.write(session.id,target,bytes);
    return {status:existed?'updated':'created',path:target,...(backup?{backup,backupIn:session.project?'project':'folder'}:{})};
  }
  close(token){const session=this.sessions.get(token);if(!session)return;this.sessions.delete(token);this.files.roots.delete(session.id);}
  dispose(){for(const token of [...this.sessions.keys()])this.close(token);}
}
