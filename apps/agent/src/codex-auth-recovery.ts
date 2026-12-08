import {readFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import type {ProcessIdentity} from './ledger.js';
/** Inspect only Codex/Node candidates. Raw argv never leaves this helper. */
export async function codexAuthProcesses(rows:ProcessIdentity[],platform=process.platform,argv=(pid:number)=>readFile(`/proc/${pid}/cmdline`).then(bytes=>bytes.toString().split('\0'))){
 const result:Array<{identity:ProcessIdentity;kind:'app-server'|'npm-launcher'|'unverified'}>=[];
 for(const identity of rows){
  const name=path.basename(identity.executable).replace(/ \(deleted\)$/,'').toLowerCase();if(!/^(codex(?:\.exe)?|node(?:\.exe)?)$/.test(name))continue;
  if(platform!=='linux'){if(name.startsWith('codex'))result.push({identity,kind:'unverified'});continue;}
  try{const args=await argv(identity.pid);
   if(name.startsWith('codex')&&args.includes('app-server'))result.push({identity,kind:'app-server'});
   else if(name.startsWith('node')){
    let entry=args[1]??'';try{if(path.isAbsolute(entry))entry=await realpath(entry);}catch{/* Deleted launchers still need review. */}
    if(/[\\/]@openai[\\/]codex[\\/]bin[\\/]codex\.[cm]?js$/.test(entry))result.push({identity,kind:'npm-launcher'});
    else if(args.includes('app-server')&&/^codex(?:\.[cm]?js)?$/i.test(path.basename(entry)))result.push({identity,kind:'unverified'});
   }
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT'&&(error as NodeJS.ErrnoException).code!=='ESRCH')result.push({identity,kind:'unverified'});}
 }
 return result;
}
