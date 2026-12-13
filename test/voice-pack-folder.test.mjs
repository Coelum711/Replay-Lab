import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {VoicePackFolders,voicePackTarget,BACKUP_FOLDER} from '../desktop/voice-pack.mjs';
import {WorkspaceFiles} from '../desktop/files.mjs';

async function setup(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'replay-voice-pack-')),packs=new VoicePackFolders(),{token}=await packs.open(root);
  t.after(async()=>{packs.dispose();await fs.rm(root,{recursive:true,force:true});});
  return {root,packs,token};
}
const bytesOf=async file=>[...await fs.readFile(file)];

test('re-exporting updates files in place: the same bytes stay put, a changed take is backed up first',async t=>{
  const {root,packs,token}=await setup(t);
  assert.deepEqual(await packs.write(token,'voice/L0001.ogg',new Uint8Array([1,2,3])),{status:'created',path:'voice/L0001.ogg'});
  assert.deepEqual(await packs.write(token,'voice/L0001.ogg',new Uint8Array([1,2,3])),{status:'unchanged',path:'voice/L0001.ogg'});
  await assert.rejects(fs.access(path.join(root,BACKUP_FOLDER)),'nothing to back up yet');
  const updated=await packs.write(token,'voice/L0001.ogg',new Uint8Array([4,5]));
  assert.equal(updated.status,'updated');
  assert.match(updated.backup,/^\.replaylab-backup\/\d{4}-\d\d-\d\d_\d{6}\/voice\/L0001\.ogg$/);
  assert.deepEqual(await bytesOf(path.join(root,updated.backup)),[1,2,3],'the old take is kept');
  assert.deepEqual(await bytesOf(path.join(root,'voice/L0001.ogg')),[4,5]);
  await packs.write(token,'voice/L0002.ogg',new Uint8Array([7]));
  const second=await packs.write(token,'voice/L0002.ogg',new Uint8Array([8]));
  assert.equal(path.dirname(path.dirname(second.backup)),path.dirname(path.dirname(updated.backup)),'one backup folder per export');
  assert.deepEqual((await packs.list(token,'voice')).map(file=>file.name),['L0001.ogg','L0002.ogg'],'no L0001_2.ogg');
  assert.equal((await packs.write(token,'voice-manifest.csv','a')).status,'created');
  const manifest=await packs.write(token,'voice-manifest.csv','b');
  assert.deepEqual(manifest,{status:'updated',path:'voice-manifest.csv'},'manifests are rebuilt every time, not backed up');
  assert.deepEqual(await packs.list(token,'missing'),[]);
});

test('a voice pack can write only ID-named audio and the two manifests, inside the picked folder',async t=>{
  const {root,packs,token}=await setup(t);
  for(const ok of ['L0001.ogg','voice/ep1/L0001.wav','voice-manifest.json','voice/start_a170b500.ogg','配音/L0001.ogg'])assert.equal(voicePackTarget(ok),ok);
  for(const bad of ['../L0001.ogg','/tmp/L0001.ogg','voice/../../L0001.ogg','C:\\voice\\L0001.ogg','voice/L0001.js','js/plugins.js','L0001.ogg.js','voice/有 空格.ogg','.replaylab-backup/L0001.ogg','voice/.hidden/L0001.ogg','a/b/c/d/e/L0001.ogg','voice/voice-manifest.csv','project.replaylab.json'])
    assert.throws(()=>voicePackTarget(bad),undefined,bad);
  await assert.rejects(packs.write(token,'voice/L0001.ogg',new Uint8Array()),/空/);
  await fs.symlink(os.tmpdir(),path.join(root,'escape'));
  await assert.rejects(packs.write(token,'escape/L0001.ogg',new Uint8Array([1])),/目录外/);
  packs.close(token);
  await assert.rejects(packs.write(token,'L0001.ogg',new Uint8Array([1])),/重新选择/);
});

test('two exports in the same second keep their backups apart',async t=>{
  const {root,packs,token}=await setup(t);
  await packs.write(token,'L0001.ogg',new Uint8Array([1]));
  const first=await packs.write(token,'L0001.ogg',new Uint8Array([2]));
  const other=await packs.open(root);
  const second=await packs.write(other.token,'L0001.ogg',new Uint8Array([3]));
  assert.notEqual(path.dirname(first.backup),path.dirname(second.backup));
  assert.deepEqual(await bytesOf(path.join(root,first.backup)),[1]);
  assert.deepEqual(await bytesOf(path.join(root,second.backup)),[2]);
});

test('backups go into the open project folder; an unknown project id falls back to the picked folder',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'replay-voice-pack-')),projectRoot=await fs.mkdtemp(path.join(os.tmpdir(),'replay-voice-project-'));
  const workspaces=new WorkspaceFiles(),grant=await workspaces.grant(projectRoot),packs=new VoicePackFolders({workspaces});
  t.after(async()=>{packs.dispose();await workspaces.dispose();await fs.rm(root,{recursive:true,force:true});await fs.rm(projectRoot,{recursive:true,force:true});});
  const session=await packs.open(root,{workspaceId:grant.id});
  assert.equal(session.backupIn,'project');
  await packs.write(session.token,'voice/L0001.ogg',new Uint8Array([1]));
  const updated=await packs.write(session.token,'voice/L0001.ogg',new Uint8Array([2]));
  assert.equal(updated.backupIn,'project');
  assert.match(updated.backup,/^exports\/配音备份\/[^/]+\/voice\/L0001\.ogg$/);
  assert.deepEqual(await bytesOf(path.join(projectRoot,updated.backup)),[1]);
  await assert.rejects(fs.access(path.join(root,BACKUP_FOLDER)));
  const stray=await packs.open(root,{workspaceId:'not-a-granted-project'});
  assert.equal(stray.backupIn,'folder');
  assert.match((await packs.write(stray.token,'voice/L0001.ogg',new Uint8Array([3]))).backup,/^\.replaylab-backup\//);
});

test('a folder opened `within` a sub-folder (RPG Maker: audio/voice) takes recordings only there',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'replay-voice-within-')),packs=new VoicePackFolders(),{token}=await packs.open(root,{within:'audio/voice'});
  t.after(async()=>{packs.dispose();await fs.rm(root,{recursive:true,force:true});});
  assert.equal((await packs.write(token,'audio/voice/L0001.ogg',new Uint8Array([1]))).status,'created');
  assert.equal((await packs.write(token,'voice-manifest.json','{}')).status,'created','the manifests still go at the top');
  for(const bad of ['audio/bgm/L0001.ogg','audio/se/L0001.ogg','L0001.ogg','audio/voice/sub/L0001.ogg'])
    await assert.rejects(packs.write(token,bad,new Uint8Array([2])),/配音只能写进 audio\/voice/,bad);
  assert.deepEqual((await packs.list(token,'audio/voice')).map(file=>file.name),['L0001.ogg']);
  await assert.rejects(packs.list(token,'audio/bgm'),/只能看 audio\/voice/);
  await assert.rejects(fs.access(path.join(root,'audio/bgm')));
});
