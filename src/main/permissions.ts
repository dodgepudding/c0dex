import path from 'node:path';
import type { ApprovalRequest, PermissionMode } from '../shared/types';

export function permissionSettings(value: unknown) {
  if (!['read-only','workspace-write','danger-full-access'].includes(String(value))) throw new Error('Invalid permission mode');
  const mode = value as PermissionMode;
  return { mode, approvalPolicy: mode === 'danger-full-access' ? 'never' : 'on-request', sandboxPolicy: mode === 'danger-full-access' ? {type:'dangerFullAccess'} : mode === 'read-only' ? {type:'readOnly',networkAccess:false} : {type:'workspaceWrite',writableRoots:[],networkAccess:false,excludeTmpdirEnvVar:false,excludeSlashTmp:false} };
}

export function approvalResponse(request: ApprovalRequest, choice: string, answer?: string): unknown {
  const allowed = choice === 'accept' || choice === 'acceptForSession';
  if (request.method === 'item/permissions/requestApproval') {
    const value = request.params.permissions as Record<string,unknown> | undefined;
    return {permissions:allowed ? Object.fromEntries(Object.entries(value ?? {}).filter(([key,value]) => ['network','fileSystem'].includes(key) && value !== null)) : {},scope:choice === 'acceptForSession' ? 'session' : 'turn'};
  }
  if (request.method === 'execCommandApproval' || request.method === 'applyPatchApproval') return {decision:allowed ? choice === 'acceptForSession' ? 'approved_for_session' : 'approved' : 'abort'};
  if (request.method === 'mcpServer/elicitation/request') return {action:allowed?'accept':'decline',content:answer?{answer}:null};
  if (request.method === 'item/tool/requestUserInput') {
    const questions = request.params.questions as Array<{id:string}> ?? [];
    return {answers:Object.fromEntries(questions.map(q=>[q.id,{answers:[answer ?? '']}]))};
  }
  return {decision:choice};
}

/** User grants command execution or file edits in this chat and directory, not other approval types. */
export class SessionApprovals {
  private grants = new Set<string>();
  private key(request: ApprovalRequest): string | null {
    const p=request.params;
    if (!['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(request.method) || typeof p.threadId !== 'string') return null;
    if (request.method === 'item/fileChange/requestApproval') {
      if (p.grantRoot && (typeof p.grantRoot !== 'string' || !path.isAbsolute(p.grantRoot))) return null;
      return JSON.stringify([p.threadId,request.method,p.grantRoot ? path.resolve(String(p.grantRoot)) : 'workspace']);
    }
    if (typeof p.cwd !== 'string' || !path.isAbsolute(p.cwd)) return null;
    if (p.networkApprovalContext || (p.kind && p.kind !== 'command')) return null;
    return JSON.stringify([p.threadId,request.method,path.resolve(p.cwd)]);
  }
  remember(request: ApprovalRequest): void { const key=this.key(request);if(key)this.grants.add(key); }
  allows(request: ApprovalRequest): boolean { const key=this.key(request);return !!key && this.grants.has(key); }
  clear(threadId?: string): void { if (!threadId) this.grants.clear();else for(const key of this.grants)if(JSON.parse(key)[0]===threadId)this.grants.delete(key); }
}
