import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryProjectWorkspace,TextImporter,WorkspaceConflictError} from '../dist/index.js';
import {backupBeforeRecovery} from '../web/recovery-workspace.js';

test('recovery retains an exact disk backup and refuses concurrent changes',async()=>{
  const ws=new MemoryProjectWorkspace(),draft=TextImporter.parse('Arthur: Recovered dialogue.');
  const older=structuredClone(draft);older.lines[0].text='Old dialogue.';
  await ws.saveProject(older);
  const raw=await (await ws.read('project.replaylab.json')).text(),loaded=await ws.loadProject();
  const path=await backupBeforeRecovery(ws,draft,loaded);
  assert.equal(await (await ws.read(path)).text(),raw);
  const write=ws.write.bind(ws);
  ws.write=async(path,...args)=>{await write(path,...args);if(path.startsWith('backups/'))await write('project.replaylab.json',JSON.stringify({...older,title:'Saved in another window'}));};
  await assert.rejects(backupBeforeRecovery(ws,draft,loaded),WorkspaceConflictError);
  assert.match(await (await ws.read('project.replaylab.json')).text(),/Saved in another window/);
  await assert.rejects(ws.saveProject(draft),WorkspaceConflictError);
});

test('reconnecting another project does not write a backup or modify either project',async()=>{
  const ws=new MemoryProjectWorkspace(),draft=TextImporter.parse('Arthur: Draft.'),other=TextImporter.parse('Other: Keep me.');
  await ws.saveProject(other);
  await assert.rejects(backupBeforeRecovery(ws,draft,await ws.loadProject()),/另一个工程/);
  assert.equal((await ws.list()).length,1);assert.equal((await ws.loadProject()).lines[0].text,'Keep me.');
  const empty=new MemoryProjectWorkspace();assert.equal(await backupBeforeRecovery(empty,draft,null),null);assert.equal((await empty.list()).length,0);
});

test('recoveryPlan skips backup when the draft matches the folder or the folder is newer',async()=>{
  const {recoveryPlan,describeDraftChanges}=await import('../web/recovery-workspace.js');
  const ws=new MemoryProjectWorkspace(),draft=TextImporter.parse('Arthur: Same.\nAlfred: Also same.');
  await ws.saveProject(draft);
  const loaded=await ws.loadProject();
  assert.equal(recoveryPlan(structuredClone(draft),loaded).kind,'same');
  assert.equal(recoveryPlan(draft,null).kind,'empty');
  const edited=structuredClone(draft);edited.lines[0].text='Changed.';
  assert.equal(recoveryPlan(edited,loaded,{snapshotAt:1000,diskModifiedAt:2000}).kind,'disk-newer');
  const plan=recoveryPlan(edited,loaded,{snapshotAt:3000,diskModifiedAt:2000});
  assert.equal(plan.kind,'draft-changes');assert.equal(plan.edited,1);assert.equal(plan.added,0);
  assert.match(describeDraftChanges(plan),/改动 1 句/);
  assert.equal(recoveryPlan(edited,loaded).kind,'draft-changes');
  assert.equal((await ws.list()).length,1);
});

test('recoveryPlan ignores key order differences from a reloaded manifest',async()=>{
  const {recoveryPlan}=await import('../web/recovery-workspace.js');
  const draft=TextImporter.parse('Arthur: Hello.');
  const shuffled=Object.fromEntries(Object.entries(structuredClone(draft)).reverse());
  assert.equal(recoveryPlan(draft,shuffled).kind,'same');
});
