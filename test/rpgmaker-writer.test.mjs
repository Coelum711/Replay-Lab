import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {RpgMakerProjects,onlyMarkersDiffer} from '../desktop/rpgmaker.mjs';
import {WorkspaceFiles} from '../desktop/files.mjs';
import {gameFolder} from './helpers/rpgmaker-sample.mjs';

/** The file with a marker comment put above its first 显示文字 (the first list of the first map event, common event or troop). */
function marked(text,marker='<line:L0001>'){
  const data=JSON.parse(text),first=Array.isArray(data)?data.find(Boolean):data.events.find(Boolean);
  (first.pages?first.pages[0].list:first.list).unshift({code:108,indent:0,parameters:[marker]});
  return JSON.stringify(data);
}

test('opens only an RPG Maker project folder and reads just its data files, each with a hash',async t=>{
  const root=await gameFolder(t);
  await fs.writeFile(path.join(root,'data/Animations.json'),'[]');
  await fs.mkdir(path.join(root,'js'));await fs.writeFile(path.join(root,'js/plugins.js'),'var $plugins=[];');
  const games=new RpgMakerProjects();t.after(()=>games.dispose());
  await assert.rejects(games.open(path.join(root,'data')),/没有 data\/System\.json：请选 RPG Maker 的工程文件夹/);
  const opened=await games.open(root);
  assert.equal(opened.path,await fs.realpath(root));
  assert.equal(opened.backupIn,'folder');
  const files=await games.read(opened.token);
  assert.deepEqual(files.map(file=>file.name),['Actors.json','CommonEvents.json','Map001.json','Map002.json','MapInfos.json','System.json','Troops.json']);
  assert.match(files[0].hash,/^[0-9a-f]{64}$/);
  assert.equal(JSON.parse(files.find(file=>file.name==='System.json').text).gameTitle,'潜鸟之夜');
  games.close(opened.token);
  await assert.rejects(games.read(opened.token),/RPG Maker 工程已关闭/);
});

test('writes only event data that is valid JSON and unchanged since it was read, backing up the old file first',async t=>{
  const root=await gameFolder(t);
  const games=new RpgMakerProjects();t.after(()=>games.dispose());
  const {token}=await games.open(root);
  const files=await games.read(token),hash=name=>files.find(file=>file.name===name).hash;
  const original=name=>fs.readFile(path.join(root,'data',name),'utf8');
  const beach=await original('Map002.json'),village=await original('Map001.json');

  for(const name of ['System.json','Actors.json','MapInfos.json','plugins.js','../Map001.json','data/Map001.json','Map1.json'])
    await assert.rejects(games.write(token,[{name,text:'{}',expected:'x'}]),/只能写回地图、公共事件和敌群的数据文件/,name);
  await assert.rejects(games.write(token,[{name:'Map002.json',text:'{"events":[',expected:hash('Map002.json')}]),/Map002\.json 不是有效的 JSON，没有写回/);
  await assert.rejects(games.write(token,[{name:'Map009.json',text:'{}',expected:'x'}]),/data 文件夹里没有 Map009\.json/,'only files that are there are rewritten');

  // RPG Maker saved Map001 after it was read: nothing is written, not even the file that was fine.
  await fs.writeFile(path.join(root,'data/Map001.json'),village.replace('村长','老村长'));
  const changed=await games.write(token,[{name:'Map002.json',text:marked(beach),expected:hash('Map002.json')},{name:'Map001.json',text:marked(village),expected:hash('Map001.json')}]).catch(error=>error);
  assert.equal(changed.code,'rpgmaker-data-changed');
  assert.match(changed.message,/Map001\.json 在读取之后被改过（RPG Maker 还开着这个工程？）/);
  assert.equal(await original('Map002.json'),beach);
  await assert.rejects(fs.access(path.join(root,'.replaylab-backup')));

  // Only Replay Lab's comments may change: not the words, not an event, not someone else's comment.
  for(const text of [beach.replace('海浪拍打着礁石。','海浪拍打着礁石！'),marked(beach,'<voice:L0001> 备注'),marked(beach).replace('"People1"','"People2"'),JSON.stringify({...JSON.parse(beach),events:[null]})])
    await assert.rejects(games.write(token,[{name:'Map002.json',text,expected:hash('Map002.json')}]),/Map002\.json 里除了 <voice:…> \/ <line:…> 注释还有别的改动，没有写回/);
  const next=marked(beach);
  const result=await games.write(token,[{name:'Map002.json',text:next,expected:hash('Map002.json')}]);
  assert.match(result.backup,/^\.replaylab-backup\/\d{4}-\d\d-\d\d_\d{6}$/);
  assert.equal(result.backupIn,'folder');
  assert.deepEqual(result.written.map(file=>file.name),['Map002.json']);
  assert.equal(await original('Map002.json'),next);
  assert.equal(await fs.readFile(path.join(root,result.backup,'data/Map002.json'),'utf8'),beach,'the file as it was is kept');
  await assert.rejects(games.write(token,[{name:'Map002.json',text:beach,expected:hash('Map002.json')}]),/Map002\.json 在读取之后被改过/,'the hash read before our own write is stale too');
  const again=await games.write(token,[{name:'Map002.json',text:beach,expected:result.written[0].hash}]);
  assert.equal(again.backup,result.backup,'one backup folder per write-back');
  assert.equal(await fs.readFile(path.join(root,result.backup,'data/Map002.json'),'utf8'),beach,'it keeps each file as it was before Replay Lab touched it');
});

test('a marker comment is the only thing a write may add, change or drop',()=>{
  const list=[{code:101,indent:0,parameters:['',0,0,2]},{code:401,indent:0,parameters:['你好。']}];
  const withMarker=marker=>[{code:108,indent:0,parameters:[marker]},...list];
  assert.equal(onlyMarkersDiffer({events:[null,{list}]},{events:[null,{list:withMarker('<voice:L0001>')}]}),true);
  assert.equal(onlyMarkersDiffer({events:[null,{list:withMarker('<voice:L0001>')}]},{events:[null,{list:withMarker('<line:E2_0001>')}]}),true);
  assert.equal(onlyMarkersDiffer({events:[null,{list:withMarker('<voice:L0001>')}]},{events:[null,{list}]}),true);
  assert.equal(onlyMarkersDiffer({events:[null,{list:withMarker('<voice:L0002> ')}]},{events:[null,{list:withMarker('<voice:L0001>')}]}),true,'a marker typed with a space after it is still a marker');
  assert.equal(onlyMarkersDiffer({list},{list:withMarker('<voice:L0001>').concat({code:355,indent:0,parameters:['alert(1)']})}),false,'no script slipped in');
  assert.equal(onlyMarkersDiffer({list},{list:[{code:108,indent:0,parameters:['<ReplayLab>']},...list]}),false,'only <voice:…> / <line:…> comments');
  assert.equal(onlyMarkersDiffer({a:1,b:[1,2]},{a:1,b:[1,2],c:0}),false);
  assert.equal(onlyMarkersDiffer({a:1},{a:'1'}),false);
  assert.equal(onlyMarkersDiffer(null,{}),false);
});

test('with a Replay Lab project open, the backups go there, outside the game',async t=>{
  const root=await gameFolder(t),projectRoot=await fs.mkdtemp(path.join(os.tmpdir(),'replay-rpgmaker-project-'));
  const workspaces=new WorkspaceFiles(),grant=await workspaces.grant(projectRoot);
  t.after(async()=>{await workspaces.dispose();await fs.rm(projectRoot,{recursive:true,force:true});});
  const games=new RpgMakerProjects({workspaces});t.after(()=>games.dispose());
  const opened=await games.open(root,{workspaceId:grant.id});
  assert.equal(opened.backupIn,'project');
  const files=await games.read(opened.token),troops=files.find(file=>file.name==='Troops.json');
  const result=await games.write(opened.token,[{name:'Troops.json',text:marked(troops.text,'<voice:L0047>'),expected:troops.hash}]);
  assert.match(result.backup,/^exports\/RPG Maker 备份\/\d{4}-\d\d-\d\d_\d{6}_replay-rpgmaker-\w+$/);
  assert.equal(await fs.readFile(path.join(projectRoot,result.backup,'data/Troops.json'),'utf8'),troops.text);
  await assert.rejects(fs.access(path.join(root,'.replaylab-backup')),'nothing extra inside the game folder');
});
