import {makeId,normalizeReplayProject} from '../dist/index.js';

// Legacy projects have no project ID. Match authored record IDs, never titles
// or speaker names; a renamed draft or a moved copy of its folder still works.
export function isRecoveryWorkspace(recovered,existing){
  if(!existing)return true;
  return ['lines','characters','assets'].some(key=>{
    const ids=new Set((existing[key]||[]).map(item=>item.id).filter(Boolean));
    return (recovered[key]||[]).some(item=>ids.has(item.id));
  });
}

/** Back up the loaded disk manifest before reconnecting a recovered draft. */
export async function backupBeforeRecovery(workspace, recovered, existing) {
  if(!existing)return null;
  if(!isRecoveryWorkspace(recovered,existing))throw new Error('所选目录可能属于另一个工程，无法确认与恢复稿的关联。恢复稿仍保留，请选择原工程目录，或空文件夹另存。');
  await workspace.assertProjectCurrent?.();
  const original=await workspace.read('project.replaylab.json');
  await workspace.assertProjectCurrent?.();
  const path=`backups/before-recovery-${globalThis.crypto?.randomUUID?.()||makeId('snapshot')}.replaylab.json`;
  await workspace.write(path,original,'application/json');
  // Recheck after the backup write; another window may have saved meanwhile.
  await workspace.assertProjectCurrent?.();
  return path;
}

// Key-order-insensitive JSON, so a reloaded manifest compares equal to the in-memory draft.
const canonical=value=>JSON.stringify(value,(key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(k=>[k,item[k]])):item);
const normalized=project=>{try{return normalizeReplayProject(structuredClone(project))}catch{return project}};

/**
 * How reconnecting a recovered draft to its folder should go:
 * - 'empty': the folder has no project yet; the draft is saved there.
 * - 'same': the draft matches the folder; just connect, no backup and no prompt.
 * - 'disk-newer': the folder was saved after the snapshot; open the folder's version.
 * - 'draft-changes': the draft has edits the folder lacks; back up, ask, then save the draft.
 */
export function recoveryPlan(recovered,existing,{snapshotAt=null,diskModifiedAt=null}={}){
  if(!existing)return {kind:'empty'};
  recovered=normalized(recovered);existing=normalized(existing);
  if(canonical(recovered)===canonical(existing))return {kind:'same'};
  if(snapshotAt&&diskModifiedAt&&diskModifiedAt>snapshotAt)return {kind:'disk-newer'};
  const ids=new Set((existing.lines||[]).map(line=>line.id)),draftIds=new Set((recovered.lines||[]).map(line=>line.id));
  const added=(recovered.lines||[]).filter(line=>!ids.has(line.id)).length,removed=(existing.lines||[]).filter(line=>!draftIds.has(line.id)).length;
  const byId=new Map((existing.lines||[]).map(line=>[line.id,canonical(line)]));
  const edited=(recovered.lines||[]).filter(line=>byId.has(line.id)&&byId.get(line.id)!==canonical(line)).length;
  return {kind:'draft-changes',added,removed,edited};
}

/** Last-modified time of the folder's manifest, when the workspace can tell. */
export async function manifestModifiedAt(workspace){
  try{const file=await workspace.read('project.replaylab.json');return typeof file?.lastModified==='number'?file.lastModified:null}catch{return null}
}

export function describeDraftChanges(plan){
  const parts=[];if(plan.edited)parts.push(`改动 ${plan.edited} 句`);if(plan.added)parts.push(`新增 ${plan.added} 句`);if(plan.removed)parts.push(`删除 ${plan.removed} 句`);
  return parts.length?parts.join('、'):'演出、角色或素材设置有改动';
}
