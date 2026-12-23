import {createHash,randomBytes} from 'node:crypto';
import type {Pool,RowDataPacket} from 'mysql2/promise';
const COOKIE='__Secure-kids_mini',TTL=7*86400000;
/** Opaque, revocable renewal cookie. Only its hash is persisted on the server. */
export class MiniLogins{
 private readonly memory=new Map<string,number>();
 constructor(private readonly actor:string,private readonly pool?:Pool){}
 private hash(value:string){return createHash('sha256').update(value).digest('hex');}
 read(header:string|undefined):string|undefined{const values=(header??'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(COOKIE+'='));if(values.length!==1)return;const value=values[0]!.slice(COOKIE.length+1);return /^[A-Za-z0-9_-]{43}$/.test(value)?value:undefined;}
 cookie(value:string,clear=false){return `${COOKIE}=${value}; Path=/mini-api; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${clear?0:TTL/1000}`;}
 async issue(){const token=randomBytes(32).toString('base64url'),hash=this.hash(token),now=Date.now();
  if(this.pool){await this.pool.execute('DELETE FROM raa_mini_logins WHERE expires_at<=?',[now]);await this.pool.execute('INSERT INTO raa_mini_logins VALUES(?,?,?,?)',[hash,this.actor,now+TTL,now]);}
  else{for(const[key,expiry]of this.memory)if(expiry<=now)this.memory.delete(key);if(this.memory.size>=64)this.memory.delete(this.memory.keys().next().value!);this.memory.set(hash,now+TTL);}return token;
 }
 async valid(token:string|undefined){if(!token)return false;const hash=this.hash(token),now=Date.now();if(!this.pool)return(this.memory.get(hash)??0)>now;
  const[rows]=await this.pool.execute<RowDataPacket[]>('SELECT token_hash FROM raa_mini_logins WHERE token_hash=? AND actor_id=? AND expires_at>?',[hash,this.actor,now]);return !!rows[0];
 }
 async revoke(token:string|undefined){if(!token)return;const hash=this.hash(token);if(this.pool)await this.pool.execute('DELETE FROM raa_mini_logins WHERE token_hash=? AND actor_id=?',[hash,this.actor]);else this.memory.delete(hash);}
}
