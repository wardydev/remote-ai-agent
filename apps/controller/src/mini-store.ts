import { createCipheriv,createDecipheriv,randomBytes,createHash } from 'node:crypto';
import type { Pool,RowDataPacket } from 'mysql2/promise';
import type { MiniPacket,MiniCommand } from '@remote/protocol';
export type MiniSession={id:string;projectId:string;agentId?:string;createdAt:number;updatedAt:number;cursor:number;terminalStatus?:string;title?:string;archived?:boolean};
export type MiniDeletion={id:string;sessionId:string;agentId:string;projectId:string;status:'pending'|'cleaning'|'succeeded'|'failed';sequence:number;artifacts:string[]};
export interface MiniStore {
  terminalState?(id:string,status:string,sequence:number):Promise<void>;
  deletion?(id:string):Promise<MiniDeletion|undefined>;
  deleting?(sessionId:string):Promise<MiniDeletion|undefined>;
  beginDeletion?(session:MiniSession,id:string):Promise<void>;
  failDeletion?(id:string):Promise<void>;
  completeDeletion?(id:string,sequence:number):Promise<string[]>;
  finishDeletion?(id:string):Promise<void>;
  archiveReceipt?(sessionId:string,commandId:string):Promise<void>;
  metadata?(id:string,patch:{title?:string;archived?:boolean}):Promise<void>;
  sessions():Promise<MiniSession[]>;
  session(id:string):Promise<MiniSession|undefined>;
  create(id:string,projectId:string,agentId?:string):Promise<void>;
  command(command:MiniCommand):Promise<{fresh:boolean;status:string}>;
  commandStatus(id:string,status:string):Promise<void>;
  packet(packet:MiniPacket):Promise<number>;
  packets(id:string,after:number):Promise<MiniPacket[]>;
  event(id:string,eventId:string):Promise<MiniPacket[]>;
}
export class MiniCipher {
  private readonly key:Buffer;
  constructor(hex:string){if(!/^[a-fA-F0-9]{64}$/.test(hex))throw new Error('MINI_DATA_KEY_REQUIRED');this.key=Buffer.from(hex,'hex');}
  seal(value:unknown):string{const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,nonce);return Buffer.concat([nonce,cipher.update(JSON.stringify(value)),cipher.final(),cipher.getAuthTag()]).toString('base64');}
  open(value:string):any{const bytes=Buffer.from(value,'base64'),decipher=createDecipheriv('aes-256-gcm',this.key,bytes.subarray(0,12));decipher.setAuthTag(bytes.subarray(-16));return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString());}
}
export class MySqlMiniStore implements MiniStore {
  readonly cipher:MiniCipher;
  constructor(readonly pool:Pool,private readonly actor:string,private readonly agent:string,key:string){this.cipher=new MiniCipher(key);}
  async deletion(id:string):Promise<MiniDeletion|undefined>{const[rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_mini_deletions WHERE id=? AND actor_id=?',[id,this.actor]);const r=rows[0];return r?{id:r.id,sessionId:r.session_id,agentId:r.agent_id,projectId:r.project_id,status:r.status,sequence:Number(r.sequence),artifacts:JSON.parse(r.artifacts_json)}:undefined;}
  async deleting(sessionId:string):Promise<MiniDeletion|undefined>{const[rows]=await this.pool.execute<RowDataPacket[]>("SELECT id FROM raa_mini_deletions WHERE session_id=? AND actor_id=? AND status<>'failed' ORDER BY created_at DESC LIMIT 1",[sessionId,this.actor]);return rows[0]?this.deletion(rows[0].id):undefined;}
  async beginDeletion(session:MiniSession,id:string):Promise<void>{
    const c=await this.pool.getConnection();try{await c.beginTransaction();const[rows]=await c.execute<RowDataPacket[]>('SELECT id FROM raa_mini_sessions WHERE id=? AND actor_id=? FOR UPDATE',[session.id,this.actor]);if(!rows[0])throw new Error('UNKNOWN_SESSION');
      const[active]=await c.execute<RowDataPacket[]>("SELECT id FROM raa_mini_deletions WHERE session_id=? AND actor_id=? AND status<>'failed' LIMIT 1",[session.id,this.actor]);if(active[0]&&active[0].id!==id)throw new Error('SESSION_DELETE_PENDING');
      await c.execute('INSERT IGNORE INTO raa_mini_deletions VALUES(?,?,?,?,?,?,?,?,?,?)',[id,session.id,this.actor,session.agentId??this.agent,session.projectId,'pending',0,'[]',Date.now(),Date.now()]);await c.commit();
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
  async failDeletion(id:string){await this.pool.execute("UPDATE raa_mini_deletions SET status='failed',updated_at=? WHERE id=? AND actor_id=? AND status='pending'",[Date.now(),id,this.actor]);}
  async completeDeletion(id:string,sequence:number):Promise<string[]>{
    const c=await this.pool.getConnection();try{await c.beginTransaction();const[rows]=await c.execute<RowDataPacket[]>('SELECT * FROM raa_mini_deletions WHERE id=? AND actor_id=? FOR UPDATE',[id,this.actor]);const row=rows[0];if(!row||row.status==='failed')throw new Error('DELETE_RECEIPT_MISMATCH');
      if(row.status==='pending'){
        const[commands]=await c.execute<RowDataPacket[]>("SELECT c.id FROM raa_mini_commands c JOIN raa_mini_sessions s ON s.id=c.session_id WHERE c.id=? AND c.session_id=? AND c.action='delete' AND s.actor_id=? AND s.agent_id=? FOR UPDATE",[id,row.session_id,this.actor,row.agent_id]);if(!commands[0])throw new Error('DELETE_RECEIPT_MISMATCH');
        const[artifacts]=await c.execute<RowDataPacket[]>('SELECT id FROM raa_mini_artifacts WHERE session_id=?',[row.session_id]);row.artifacts_json=JSON.stringify(artifacts.map(r=>r.id));
        for(const table of ['raa_mini_packets','raa_mini_commands','raa_mini_artifacts'])await c.execute(`DELETE FROM ${table} WHERE session_id=?`,[row.session_id]);
        await c.execute('DELETE FROM raa_mini_sessions WHERE id=? AND actor_id=?',[row.session_id,this.actor]);
        await c.execute("UPDATE raa_mini_deletions SET status='cleaning',sequence=?,artifacts_json=?,updated_at=? WHERE id=? AND actor_id=?",[sequence,row.artifacts_json,Date.now(),id,this.actor]);
      }else if(Number(row.sequence)!==sequence)throw new Error('DELETE_RECEIPT_MISMATCH');
      await c.commit();return JSON.parse(row.artifacts_json);
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
  async finishDeletion(id:string){await this.pool.execute("UPDATE raa_mini_deletions SET status='succeeded',artifacts_json='[]',updated_at=? WHERE id=? AND actor_id=? AND status='cleaning'",[Date.now(),id,this.actor]);}
  async terminalState(id:string,status:string,sequence:number){if(!['terminal_ready','closed','archived','exited','interrupted'].includes(status))return;await this.pool.execute('UPDATE raa_mini_sessions SET terminal_status=?,terminal_sequence=? WHERE id=? AND actor_id=? AND terminal_sequence<?',[status,sequence,id,this.actor,sequence]);}
  async sessions():Promise<MiniSession[]>{const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_mini_sessions WHERE actor_id=? ORDER BY archived ASC,updated_at DESC LIMIT 500',[this.actor]);return rows.map(row=>this.decode(row));}
  private decode(row:RowDataPacket):MiniSession{return{id:row.id,projectId:row.project_id,agentId:row.agent_id,createdAt:Number(row.created_at),updatedAt:Number(row.updated_at),cursor:Number(row.cursor_sequence),terminalStatus:row.terminal_status,title:row.title??undefined,archived:!!row.archived};}
  async session(id:string):Promise<MiniSession|undefined>{const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_mini_sessions WHERE id=? AND actor_id=?',[id,this.actor]);return rows[0]?this.decode(rows[0]):undefined;}
  async create(id:string,projectId:string,agentId=this.agent):Promise<void>{if(await this.deleting(id))throw new Error('SESSION_DELETED');if((await this.sessions()).filter(s=>!s.archived).length>=80)throw new Error('SESSION_LIMIT');await this.pool.execute('INSERT INTO raa_mini_sessions(id,actor_id,agent_id,project_id,created_at,updated_at) VALUES(?,?,?,?,?,?)',[id,this.actor,agentId,projectId,Date.now(),Date.now()]);}
  async archiveReceipt(sessionId:string,commandId:string):Promise<void>{
    const c=await this.pool.getConnection();try{await c.beginTransaction();
      const [rows]=await c.execute<RowDataPacket[]>('SELECT c.status FROM raa_mini_commands c JOIN raa_mini_sessions s ON s.id=c.session_id WHERE c.id=? AND c.session_id=? AND c.action=? AND s.actor_id=? FOR UPDATE',[commandId,sessionId,'archive',this.actor]);
      if(rows[0]&&rows[0].status!=='accepted'){await c.execute('UPDATE raa_mini_sessions SET archived=TRUE,updated_at=? WHERE id=? AND actor_id=?',[Date.now(),sessionId,this.actor]);await c.execute("UPDATE raa_mini_commands SET status='accepted' WHERE id=? AND session_id=?",[commandId,sessionId]);}
      await c.commit();
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
  async metadata(id:string,patch:{title?:string;archived?:boolean}):Promise<void>{
    if(patch.title!==undefined)await this.pool.execute('UPDATE raa_mini_sessions SET title=?,updated_at=? WHERE id=? AND actor_id=?',[patch.title,Date.now(),id,this.actor]);
    if(patch.archived!==undefined)await this.pool.execute('UPDATE raa_mini_sessions SET archived=?,updated_at=? WHERE id=? AND actor_id=?',[patch.archived,Date.now(),id,this.actor]);
  }
  async command(command:MiniCommand):Promise<{fresh:boolean;status:string}>{
    const fingerprint=createHash('sha256').update(JSON.stringify(command)).digest('hex');
    const [result]=await this.pool.execute<any>("INSERT IGNORE INTO raa_mini_commands(id,session_id,fingerprint,action,status,created_at) VALUES(?,?,?,?,'dispatching',?)",[command.id,command.sessionId,fingerprint,command.action,Date.now()]);
    const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT fingerprint,status FROM raa_mini_commands WHERE id=? AND session_id=?',[command.id,command.sessionId]);
    if(rows[0]?.fingerprint!==fingerprint)throw new Error('COMMAND_ID_CONFLICT');return{fresh:result.affectedRows===1,status:rows[0]!.status};
  }
  async commandStatus(id:string,status:string):Promise<void>{await this.pool.execute('UPDATE raa_mini_commands SET status=? WHERE id=?',[status,id]);}
  async packet(packet:MiniPacket):Promise<number>{
    if(!await this.session(packet.sessionId))throw new Error('UNKNOWN_SESSION');
    const c=await this.pool.getConnection();try{
      await c.beginTransaction();const [sessions]=await c.execute<RowDataPacket[]>('SELECT cursor_sequence FROM raa_mini_sessions WHERE id=? FOR UPDATE',[packet.sessionId]);
      let cursor=Number(sessions[0]!.cursor_sequence);
      await c.execute('INSERT IGNORE INTO raa_mini_packets VALUES(?,?,?,?,?)',[packet.sessionId,packet.sequence,packet.eventId,this.cipher.seal(packet),Date.now()]);
      const [rows]=await c.execute<RowDataPacket[]>('SELECT sequence FROM raa_mini_packets WHERE session_id=? AND sequence>? ORDER BY sequence LIMIT 512',[packet.sessionId,cursor]);
      for(const row of rows){if(Number(row.sequence)!==cursor+1)break;cursor++;}
      await c.execute('UPDATE raa_mini_sessions SET cursor_sequence=?,updated_at=? WHERE id=?',[cursor,Date.now(),packet.sessionId]);await c.commit();return cursor;
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
  async packets(id:string,after:number):Promise<MiniPacket[]>{const s=await this.session(id);if(!s)return[];const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT encrypted_body FROM raa_mini_packets WHERE session_id=? AND sequence>? AND sequence<=? ORDER BY sequence LIMIT 128',[id,after,s.cursor]);return rows.map(row=>this.cipher.open(row.encrypted_body));}
  async event(id:string,eventId:string):Promise<MiniPacket[]>{if(!await this.session(id))return[];const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT encrypted_body FROM raa_mini_packets WHERE session_id=? AND event_id=? ORDER BY sequence',[id,eventId]);return rows.map(row=>this.cipher.open(row.encrypted_body));}
  async artifactMetadata(parts:MiniPacket[],metadata:unknown):Promise<void>{
    const body=Buffer.from(JSON.stringify({kind:'artifact',data:metadata})).toString('base64');
    if(body.length>5600)throw new Error('ARTIFACT_METADATA_TOO_LARGE');
    const c=await this.pool.getConnection();try{await c.beginTransaction();for(const [i,packet]of parts.entries())await c.execute('UPDATE raa_mini_packets SET encrypted_body=? WHERE session_id=? AND sequence=?',[this.cipher.seal({...packet,body:i===0?body:''}),packet.sessionId,packet.sequence]);await c.commit();}catch(error){await c.rollback();throw error;}finally{c.release();}
  }
}
