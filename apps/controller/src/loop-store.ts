import{randomUUID}from'node:crypto';import type{Pool,RowDataPacket}from'mysql2/promise';
export interface LoopRun{id:string;actor:string;agent:string;project:string;status:string;answer?:string;pendingTaskId?:string}
export interface LoopStore{
 begin(actor:string,agent:string,project:string,key:string,id?:string):Promise<{run:LoopRun;fresh:boolean}>;
 step(id:string,index:number,tool:string,args:unknown,result?:unknown):Promise<void>;
 finish(id:string,status:string,answer:string,pendingTaskId?:string):Promise<void>;
 pending(actor:string,agent:string,project:string):Promise<string|undefined>;
 detail?(id:string,actor:string,agent:string):Promise<string|undefined>;
 recover(agent:string,actor:string):Promise<void>;
}
export class MySqlLoopStore implements LoopStore{
 constructor(private pool:Pool){}
 async begin(actor:string,agent:string,project:string,key:string,id=randomUUID()){const now=Date.now();await this.pool.execute('INSERT IGNORE INTO raa_agent_runs(id,actor_id,agent_id,project_id,request_key,status,created_at,updated_at) VALUES(?,?,?,?,?,\'running\',?,?)',[id,actor,agent,project,key,now,now]);const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_agent_runs WHERE request_key=? AND actor_id=? AND agent_id=? AND project_id=?',[key,actor,agent,project]);const row=rows[0];if(!row)throw new Error('RUN_UNAVAILABLE');return{fresh:row.id===id,run:{id:row.id,actor,agent,project,status:row.status,answer:row.answer??undefined,pendingTaskId:row.pending_task_id??undefined}};}
 async step(id:string,index:number,tool:string,args:unknown,result?:unknown){if(result===undefined)await this.pool.execute('INSERT INTO raa_agent_steps VALUES(?,?,?,\'started\',?,NULL,?,?)',[id,index,tool,JSON.stringify(args),Date.now(),Date.now()]);else await this.pool.execute('UPDATE raa_agent_steps SET status=\'finished\',result_json=?,updated_at=? WHERE run_id=? AND step_number=?',[JSON.stringify(result),Date.now(),id,index]);}
 async finish(id:string,status:string,answer:string,pendingTaskId?:string){await this.pool.execute('UPDATE raa_agent_runs SET status=?,answer=?,pending_task_id=?,updated_at=? WHERE id=?',[status,answer,pendingTaskId??null,Date.now(),id]);}
 async pending(actor:string,agent:string,project:string){const [rows]=await this.pool.execute<RowDataPacket[]>("SELECT r.pending_task_id FROM raa_agent_runs r JOIN raa_tasks t ON t.id=r.pending_task_id WHERE r.actor_id=? AND r.agent_id=? AND r.project_id=? AND r.status='awaiting_approval' AND r.created_at>? AND t.status='awaiting_approval' AND t.expires_at>? GROUP BY r.pending_task_id ORDER BY MAX(r.created_at) DESC LIMIT 2",[actor,agent,project,Date.now()-600000,Date.now()]);const ids=[...new Set(rows.map(row=>row.pending_task_id as string))];return ids.length>1?'ambiguous':ids[0];}
 async detail(id:string,actor:string,agent:string){const [runs]=await this.pool.execute<RowDataPacket[]>('SELECT project_id,status FROM raa_agent_runs WHERE id=? AND actor_id=? AND agent_id=?',[id,actor,agent]);if(!runs[0])return;const [steps]=await this.pool.execute<RowDataPacket[]>('SELECT step_number,tool_name,status,result_json FROM raa_agent_steps WHERE run_id=? ORDER BY step_number',[id]);return ('Project: '+runs[0].project_id+'\nRun ID: '+id+'\nRun: '+runs[0].status+'\n'+steps.map(row=>row.step_number+'. '+row.tool_name+': '+row.status+'\n'+JSON.stringify(row.result_json??'').slice(0,400)).join('\n')).slice(0,3500);}
 async recover(agent:string,actor:string){await this.pool.execute("UPDATE raa_agent_runs SET status='interrupted',answer='Dad, pemeriksaan terputus saat Controller berhenti. Tidak dilanjutkan otomatis; periksa Detail/task sebelum mencoba lagi.',updated_at=? WHERE status='running' AND agent_id=? AND actor_id=?",[Date.now(),agent,actor]);}
}
