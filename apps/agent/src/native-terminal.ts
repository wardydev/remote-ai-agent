import * as pty from 'node-pty';
import os from 'node:os';
import path from 'node:path';
import {realpath} from 'node:fs/promises';
import {NativeProcessInspector,sameProcess,descendants,type ProcessInspector} from './processes.js';
import type {ProcessIdentity} from './ledger.js';

export interface TerminalProcess {
 start(onData:(data:Buffer)=>void,onExit:()=>void,onIdentity:(identity:ProcessIdentity)=>void):Promise<void>;
 write(data:string):void;
 resize(cols:number,rows:number):void;
 close():Promise<void>;
}
// Keep the user's CLI environment, including proxy and toolchain settings. Agent
// service credentials belong only to the Agent, never to an interactive child.
export function terminalEnvironment(environment:NodeJS.ProcessEnv=process.env):Record<string,string>{
 const owned=/^(AGENT_|CONTROLLER_|TELEGRAM_|MYSQL_|DASHBOARD_|MINI_APP_|REMOTE_|SCRIPT_|CODEX_AUTH_|CODEX_USAGE_|CODEX_ANALYSIS_|BACKEND_MCP_|WORKSPACE_|CLOUDPANEL_|LOG_LEVEL$)/i;
 const result=Object.fromEntries(Object.entries(environment).filter(([key,value])=>value!==undefined&&!owned.test(key))) as Record<string,string>;
 result.CODEX_HOME=path.resolve(environment.CODEX_HOME??path.join(os.homedir(),'.codex'));
 result.TERM=environment.TERM&&environment.TERM!=='dumb'?environment.TERM:'xterm-256color';result.COLORTERM=environment.COLORTERM||'truecolor';
 return result;
}
export function terminalShell(platform:NodeJS.Platform=process.platform,environment:NodeJS.ProcessEnv=process.env){
 const executable=environment.REMOTE_TERMINAL_SHELL||(platform==='win32'?path.win32.join(environment.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'):environment.SHELL||'/bin/bash');
 if(!(platform==='win32'?path.win32:path).isAbsolute(executable))throw new Error('TERMINAL_SHELL_ABSOLUTE_REQUIRED');
 return {executable,args:platform==='win32'?['-NoLogo']:['-l']};
}
/** Local PTY, no Codex App Server, model, sandbox overrides or prompt injection. */
export class NativeTerminal implements TerminalProcess{
 private terminal?:pty.IPty;
 private identity?:ProcessIdentity;
 private ended=false;private closing=false;
 constructor(private readonly cwd:string,private readonly inspector:ProcessInspector=new NativeProcessInspector(),private readonly environment:NodeJS.ProcessEnv=process.env){}
 async start(onData:(data:Buffer)=>void,onExit:()=>void,onIdentity:(identity:ProcessIdentity)=>void):Promise<void>{
  const shell=terminalShell(process.platform,this.environment);let expected:string;
  try{expected=await realpath(shell.executable);}catch{throw new Error('TERMINAL_SHELL_UNAVAILABLE');}
  try{this.terminal=pty.spawn(shell.executable,shell.args,{name:'xterm-256color',cwd:this.cwd,env:terminalEnvironment(this.environment),cols:100,rows:30});}
  catch{throw new Error('TERMINAL_PTY_UNAVAILABLE');}
  this.terminal.onData(data=>onData(Buffer.from(data,'utf8')));
  this.terminal.onExit(()=>{this.ended=true;onExit();});
  for(let attempt=0;attempt<20&&!this.ended;attempt++){
   const list=await this.inspector.list();const identity=list.find(value=>value.pid===this.terminal!.pid);
   // The PTY PID can briefly belong to spawn-helper before exec on macOS.
   // Journal only the configured shell's verified executable identity.
   if(identity&&sameProcess(identity,{...identity,executable:expected})){this.identity=identity;onIdentity(identity);return;}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error('TERMINAL_IDENTITY_UNVERIFIED');
 }
 write(data:string){if(this.closing||this.ended||!this.terminal)throw new Error('TERMINAL_NOT_OPEN');this.terminal.write(data);}
 resize(cols:number,rows:number){if(this.closing||this.ended||!this.terminal)throw new Error('TERMINAL_NOT_OPEN');this.terminal.resize(cols,rows);}
 async close():Promise<void>{
  if(!this.terminal)return;this.closing=true;
  const list=await this.inspector.list();
  if(!this.identity){if(!this.ended)this.terminal.kill();throw new Error('PROCESS_CLEANUP_UNVERIFIED');}
  const sameBirth=list.find(value=>value.pid===this.identity!.pid&&value.createdAt===this.identity!.createdAt);
  if(sameBirth&&!sameProcess(sameBirth,this.identity))throw new Error('PROCESS_CLEANUP_UNVERIFIED');
  const captured=descendants(this.identity,list);
  if(list.some(value=>sameProcess(value,this.identity!))){this.terminal.kill();await new Promise(resolve=>setTimeout(resolve,150));}
  if(list.some(value=>sameProcess(value,this.identity!))||captured.length){
   try{await this.inspector.stopTree(this.identity,captured);}
   catch{
    // Interactive shells may ignore TERM. Escalate only captured, still matching
    // process identities after an explicit close; never kill by process name.
    const observed=await this.inspector.list();
    if(process.platform!=='win32')for(const target of [...captured].reverse().concat(this.identity))if(observed.some(value=>sameProcess(value,target))){try{process.kill(target.pid,'SIGKILL');}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}}
    await this.inspector.stopTree(this.identity,captured);
   }
  }
  this.terminal=undefined;this.ended=true;
 }
}
