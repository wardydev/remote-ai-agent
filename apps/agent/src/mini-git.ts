import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath, lstat } from 'node:fs/promises';
import path from 'node:path';
const exec = promisify(execFile);
export async function git(cwd: string, args: string[]): Promise<string> {
  return (await exec('git',args,{ cwd, shell: false, windowsHide: true, timeout: 10000, maxBuffer: 2_097_152, env: {...process.env,GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0'} })).stdout.trim();
}
export type GitReview = { id: string; operation: 'commit'|'push'; files: string[]; fileHashes:Record<string,string>; fileBlobs:Record<string,string>; message: string; branch: string; head: string; remote?: string; remoteUrl?:string; snapshot: string; expiresAt: number; diff: string };
export function safeGitFile(file: string): boolean {
  return file.trim()===file && !file.startsWith('-') && !path.isAbsolute(file) && !file.split(/[\\/]/).some(part => part==='..'||part==='.git'||part==='.arkad-artifacts'||/^\.env(?:\.|$)/i.test(part)||/^(?:credential|cookies?|auth)(?:[.-]|$)/i.test(part)) && !/[\x00-\x1f\x7f]/.test(file);
}
export async function gitSnapshot(cwd: string): Promise<string> {
  const status = await git(cwd,['status','--porcelain=v1','-z','--untracked-files=all']);
  const untracked = await git(cwd,['ls-files','--others','--exclude-standard','-z']);
  const hash = createHash('sha256').update(await git(cwd,['rev-parse','HEAD'])).update(status).update(await git(cwd,['diff','--binary','HEAD','--']));
  for (const file of untracked.split('\0').filter(Boolean).sort()) {
    if (!safeGitFile(file)) throw new Error('UNTRACKED_PRIVATE_FILE');
    const target = path.resolve(cwd,file); const real = await realpath(target);
    if (!real.startsWith(cwd+path.sep) || (await lstat(target)).isSymbolicLink() || (await lstat(target)).size>1_048_576) throw new Error('UNSUPPORTED_GIT_FILE');
    hash.update(file).update(await readFile(real));
  }
  return hash.digest('hex');
}
export async function prepareGit(cwd: string, operation: 'commit'|'push', files: string[], message: string): Promise<GitReview> {
  if (await git(cwd,['rev-parse','--show-toplevel']) !== cwd) throw new Error('WORKSPACE_MUST_BE_GIT_ROOT');
  const branch = await git(cwd,['symbolic-ref','--short','HEAD']);
  const head = await git(cwd,['rev-parse','HEAD']);
  const fileHashes:Record<string,string>={},fileBlobs:Record<string,string>={};
  if (operation==='commit') {
    if (!files.length || files.some(file=>!safeGitFile(file)) || !message.trim()) throw new Error('SELECT_FILES_AND_MESSAGE');
    if (await git(cwd,['diff','--cached','--name-only'])) throw new Error('INDEX_ALREADY_STAGED');
    for (const file of files) {
      const full=path.resolve(cwd,file); const real=await realpath(full);
      if (!real.startsWith(cwd+path.sep) || (await lstat(full)).isSymbolicLink()) throw new Error('UNSUPPORTED_GIT_FILE');
      const bytes=await readFile(real);if(bytes.length>1_048_576)throw new Error('UNSUPPORTED_GIT_FILE');
      fileHashes[file]=createHash('sha256').update(bytes).digest('hex');
      fileBlobs[file]=await git(cwd,['hash-object',`--path=${file}`,'--',file]);
    }
  } else {
    if (await git(cwd,['status','--porcelain'])) throw new Error('PUSH_REQUIRES_CLEAN_WORKTREE');
  }
  let remote: string|undefined,remoteUrl:string|undefined;
  if(operation==='push') {
    const name=await git(cwd,['config',`branch.${branch}.remote`]);
    const url=await git(cwd,['remote','get-url',name]);
    if (!name || name==='.' || /[\r\n\0]/.test(name) || /https?:\/\/[^/]*@/.test(url)) throw new Error('REMOTE_REVIEW_REQUIRED');
    const merge=await git(cwd,['config',`branch.${branch}.merge`]);
    if(merge!==`refs/heads/${branch}`)throw new Error('UPSTREAM_BRANCH_MISMATCH');
    remote=name;remoteUrl=url;
  }
  return {id:randomUUID(),operation,files,fileHashes,fileBlobs,message,branch,head,remote,remoteUrl,snapshot:await gitSnapshot(cwd),expiresAt:Date.now()+300000,
    diff:operation==='commit'?(await git(cwd,['diff','--',...files])).slice(0,16000):await git(cwd,['log','--oneline','@{upstream}..HEAD'])};
}
export function gitInstruction(review: GitReview): string {
  // JSON strings describe data to Codex, never interpolated into a shell invocation.
  return review.operation==='commit'
    ? `Commit only these reviewed files: ${JSON.stringify(review.files)}. Commit message: ${JSON.stringify(review.message)}. Stage only these files. Do not modify files, include other files, amend, push or force anything. Before staging verify each file SHA-256 equals this reviewed map: ${JSON.stringify(review.fileHashes)}. Before committing check branch=${JSON.stringify(review.branch)}, HEAD=${review.head}, and no unrelated staged files. If anything differs stop. Report the actual resulting commit hash.`
    : `Push only existing HEAD ${review.head} from branch ${JSON.stringify(review.branch)} to configured remote ${JSON.stringify(review.remote)} on the same branch. Verify the remote URL still equals ${JSON.stringify(review.remoteUrl)} before pushing. Do not edit, commit, rebase, force push or change remotes. If local HEAD/branch differs stop. Report the actual remote result.`;
}
