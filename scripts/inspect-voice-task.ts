import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import type { RowDataPacket } from 'mysql2/promise';
import { scriptTaskSchema } from '../packages/protocol/src/index.js';
import { createDatabase } from '../apps/controller/src/database.js';
loadEnv({path:process.env.ENV_FILE??fileURLToPath(new URL('../.env',import.meta.url))});
const [id,...extra]=process.argv.slice(2);
if(!scriptTaskSchema.shape.id.safeParse(id).success||extra.length||!process.env.TELEGRAM_OWNER_ID||!process.env.AGENT_ID){console.error('Usage: pnpm voice:inspect <task-uuid>. Read-only; requires Controller .env and MySQL access.');process.exit(1);}
const pool=createDatabase();
try{
 const [rows]=await pool.execute<RowDataPacket[]>('SELECT id,agent_id,action,status,sequence,payload_json,result_json,created_at,updated_at,expires_at FROM raa_tasks WHERE id=? AND actor_id=? AND agent_id=?',[id!,process.env.TELEGRAM_OWNER_ID,process.env.AGENT_ID]);
 const row=rows[0];if(!row)throw new Error('NOT_FOUND');
 const decode=(value:unknown):any=>typeof value==='string'?JSON.parse(value):value;
 const payload=decode(row.payload_json),result=decode(row.result_json);
 const [events]=await pool.execute<RowDataPacket[]>('SELECT sequence,status,created_at FROM raa_task_events WHERE task_id=? ORDER BY sequence LIMIT 50',[id!]);
 const [agents]=await pool.execute<RowDataPacket[]>('SELECT last_seen_at,config_revision FROM raa_agents WHERE id=?',[row.agent_id]);
 const safeWord=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)?value:undefined;
 const date=(value:unknown)=>Number.isFinite(Number(value))?new Date(Number(value)).toISOString():null;
 console.log(JSON.stringify({taskId:row.id,agentId:row.agent_id,target:{projectId:safeWord(payload?.projectId),scriptId:safeWord(payload?.scriptId)},action:safeWord(row.action),status:safeWord(row.status),source:payload?.inputSource==='voice'?'voice':'text/dashboard',sequence:Number(row.sequence),createdAt:date(row.created_at),updatedAt:date(row.updated_at),expiresAt:date(row.expires_at),lastAgentHeartbeat:date(agents[0]?.last_seen_at),registryMatches:payload?.configRevision===agents[0]?.config_revision,agentEvents:events.map(event=>({sequence:Number(event.sequence),status:safeWord(event.status),at:date(event.created_at)})),resultCode:safeWord(result?.code)??null,diagnostic:row.status==='unknown'&&Number(row.sequence)===0?'NO_AGENT_EVENT':row.status==='unknown'?'AGENT_RESULT_UNCERTAIN':'TASK_STATE_AVAILABLE'},null,2));
 console.log('No retry, process action or database mutation performed. Transcript, prompts, credentials and raw logs omitted.');
}catch(error){const code=error&&typeof error==='object'&&'code'in error?String(error.code):error instanceof Error&&error.message==='NOT_FOUND'?'NOT_FOUND':'INSPECTION_FAILED';console.error('Task inspection failed ('+(/^[A-Z_]+$/.test(code)?code:'INSPECTION_FAILED')+'). Raw database errors omitted.');process.exitCode=1;}
finally{await pool.end();}
