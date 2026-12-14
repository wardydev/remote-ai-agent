import {DatabaseSync} from 'node:sqlite';
import {config} from 'dotenv';
import path from 'node:path';
import {miniAckSchema} from '../packages/protocol/src/index.js';
config({path:process.env.ENV_FILE??'.env.agent'});
const [id,...extra]=process.argv.slice(2);let db:DatabaseSync|undefined;
try{
 if(extra.length||!miniAckSchema.shape.sessionId.safeParse(id).success||!process.env.AGENT_DATA_DIR||!path.isAbsolute(process.env.AGENT_DATA_DIR))throw new Error();
 db=new DatabaseSync(path.join(process.env.AGENT_DATA_DIR,'agent.sqlite'),{readOnly:true});db.exec('PRAGMA busy_timeout=5000');
 const row=db.prepare('SELECT value FROM workflow_records WHERE id=?').get('mini:'+id) as {value:string}|undefined;
 if(!row)throw new Error();const session=JSON.parse(row.value);
 console.log(JSON.stringify({sessionId:id,agentId:process.env.AGENT_ID,projectId:session.projectId,status:session.status,threadRetained:!!session.threadId,retainedPackets:session.outbox?.length??0,
  deliveryHold:session.deliveryHold?{code:session.deliveryHold.code,sequence:session.deliveryHold.sequence}:null,
  next:'No changes performed. Verify Controller database and session ownership before restoring history. Do not delete the Agent journal.'},null,2));
}catch{console.error('MINI_INSPECTION_FAILED: verify session UUID, ENV_FILE and existing Agent data directory. No changes performed.');process.exitCode=1;}finally{db?.close();}
