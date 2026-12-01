import path from 'node:path';
import { config as loadEnv } from 'dotenv';
import { ExecutionLedger } from '../apps/agent/src/ledger.js';
import { NativeProcessInspector,sameProcess } from '../apps/agent/src/processes.js';
loadEnv({path:process.env.ENV_FILE??'.env.agent'});
const [id,confirmation,...extra]=process.argv.slice(2);
if(!id||!/^[a-f0-9-]{36}$/i.test(id)||confirmation!=='--confirm-outcome-reviewed'||extra.length||!process.env.AGENT_DATA_DIR||!path.isAbsolute(process.env.AGENT_DATA_DIR)){
 console.error('Usage: pnpm workflow:resolve <task-id> --confirm-outcome-reviewed. Stop Agent; review service effects/partial worktree and confirm all task helpers stopped first.');process.exit(1);
}
let ledger:ExecutionLedger|undefined;
try{ledger=new ExecutionLedger(path.join(process.env.AGENT_DATA_DIR,'agent.sqlite'));const job=ledger.analysisJob(id);const identities=[...(job?.identity?[job.identity]:[]),...(job?.children??[])];
 if(identities.length&&(await new NativeProcessInspector().list()).some(value=>identities.some(identity=>sameProcess(value,identity))))throw new Error('HELPER_ALIVE');ledger.resolveWorkflow(id);console.log('Workflow outcome reviewed and closed as failed with local audit. Restart Agent to deliver result. No worker stopped, no task retried, no effects rolled back.');}
catch{console.error('Recovery refused. Check Agent lease, recorded helper processes, task status and local outcome review. Raw error omitted.');process.exitCode=1;}finally{ledger?.close();}
