import { createHmac, timingSafeEqual, randomBytes, createHash } from 'node:crypto';

export function verifyMiniInitData(input:string,token:string,owner:string,now=Date.now()):boolean {
  if(input.length>8192)return false;
  const fields=new URLSearchParams(input);
  if(new Set([...fields.keys()]).size!==[...fields.keys()].length)return false;
  const hash=fields.get('hash');if(!hash||!/^[a-f0-9]{64}$/.test(hash))return false;
  const auth=Number(fields.get('auth_date'))*1000;
  if(!auth||auth>now+30000||now-auth>300000)return false;
  let user:unknown;try{user=JSON.parse(fields.get('user')??'');}catch{return false;}
  if(!user||typeof user!=='object'||!('id'in user)||String(user.id)!==owner)return false;
  // Telegram HMAC validation includes every field except hash (signature is retained).
  const original=new URLSearchParams(input);original.delete('hash');
  const data=[...original.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>`${key}=${value}`).join('\n');
  const secret=createHmac('sha256','WebAppData').update(token).digest();
  return timingSafeEqual(createHmac('sha256',secret).update(data).digest(),Buffer.from(hash,'hex'));
}
export class MiniTokens {
  private readonly entries=new Map<string,number>();
  issue():string {
    for(const [key,expires]of this.entries)if(expires<Date.now())this.entries.delete(key);
    if(this.entries.size>=32)this.entries.delete(this.entries.keys().next().value!);
    const token=randomBytes(32).toString('base64url');this.entries.set(this.hash(token),Date.now()+3600000);return token;
  }
  private hash(value:string):string{return createHash('sha256').update(value).digest('hex');}
  valid(value:string|undefined):boolean{return !!value&&value.length<128&&(this.entries.get(this.hash(value))??0)>Date.now();}
  revoke(value:string):void{this.entries.delete(this.hash(value));}
}
