import {DatabaseSync} from 'node:sqlite';
import {config} from 'dotenv';
import path from 'node:path';
import {codexAuthCommandSchema} from '../packages/protocol/src/index.js';
import {NativeProcessInspector,sameProcess} from '../apps/agent/src/processes.js';
import {codexAuthProcesses} from '../apps/agent/src/codex-auth-recovery.js';
config({path:process.env.ENV_FILE??'.env.agent'});
const [id,...extra]=process.argv.slice(2);let db:DatabaseSync|undefined;
try{
 if(extra.length||!codexAuthCommandSchema.shape.id.safeParse(id).success||!process.env.AGENT_DATA_DIR||!path.isAbsolute(process.env.AGENT_DATA_DIR))throw new Error();
 db=new DatabaseSync(path.join(process.env.AGENT_DATA_DIR,'agent.sqlite'),{readOnly:true});db.exec('PRAGMA busy_timeout=5000');
 const row=db.prepare('SELECT value FROM codex_auth_operations WHERE id=?').get(id!) as {value:string}|undefined;if(!row)throw new Error();
 const local=JSON.parse(row.value),observed=await new NativeProcessInspector().list(),candidates=await codexAuthProcesses(observed);
 console.log(JSON.stringify({operationId:id,action:local.progress.command.action,status:local.progress.status,code:local.progress.code,
  recordedProcess:local.identity?{pid:local.identity.pid,identityMatched:observed.some(p=>sameProcess(p,local.identity)),sameBirthStillAlive:observed.some(p=>p.pid===local.identity.pid&&p.createdAt===local.identity.createdAt)}:null,
  candidates:candidates.map(({identity,kind})=>({pid:identity.pid,parentPid:identity.parentPid,kind})),
  next:candidates.length?'Review these processes; never kill all Node/Codex processes blindly.':'Stop Agent before running local recovery with explicit confirmation.'},null,2));
}catch{console.error('AUTH_INSPECTION_FAILED: verify operation UUID, ENV_FILE and existing Agent data directory. No changes performed.');process.exitCode=1;}finally{db?.close();}
