import { createCipheriv,createDecipheriv,randomBytes,createHash } from 'node:crypto';
import type { Pool,RowDataPacket } from 'mysql2/promise';
import type { MiniPacket,MiniCommand } from '@remote/protocol';
export type MiniSession={id:string;projectId:string;agentId?:string;createdAt:number;updatedAt:number;cursor:number};
export interface MiniStore {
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
  async sessions():Promise<MiniSession[]>{const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_mini_sessions WHERE actor_id=? ORDER BY updated_at DESC LIMIT 80',[this.actor]);return rows.map(row=>this.decode(row));}
  private decode(row:RowDataPacket):MiniSession{return{id:row.id,projectId:row.project_id,agentId:row.agent_id,createdAt:Number(row.created_at),updatedAt:Number(row.updated_at),cursor:Number(row.cursor_sequence)};}
  async session(id:string):Promise<MiniSession|undefined>{const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_mini_sessions WHERE id=? AND actor_id=?',[id,this.actor]);return rows[0]?this.decode(rows[0]):undefined;}
  async create(id:string,projectId:string,agentId=this.agent):Promise<void>{if((await this.sessions()).length>=80)throw new Error('SESSION_LIMIT');await this.pool.execute('INSERT INTO raa_mini_sessions(id,actor_id,agent_id,project_id,created_at,updated_at) VALUES(?,?,?,?,?,?)',[id,this.actor,agentId,projectId,Date.now(),Date.now()]);}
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
