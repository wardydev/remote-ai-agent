import {createCipheriv,createDecipheriv,createHash,createPublicKey,diffieHellman,generateKeyPairSync,randomBytes,randomUUID,type KeyObject} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {z} from 'zod';
import {codexAuthTransferBundleSchema,type CodexAuthTransferBundle} from '@remote/protocol';
import {AuthRpcError} from './codex-auth-rpc.js';
import {secureDiagnosticDirectory} from './private-diagnostics.js';

const token=z.string().min(1).max(16000);
const cacheSchema=z.object({auth_mode:z.literal('chatgpt').optional(),OPENAI_API_KEY:z.null().optional(),
 tokens:z.object({id_token:token,access_token:token,refresh_token:token,account_id:z.string().min(1).max(300),
  oauth_provenance:z.object({issuer:z.string().min(1).max(2048),client_id:z.string().min(1).max(1024)}).strict().nullable().optional(),
  login_owner_id:z.string().min(1).max(1024).nullable().optional()}).strict(),last_refresh:z.string().max(64).optional()}).strict();
function parseCache(input:unknown){const result=cacheSchema.safeParse(input);if(!result.success)throw new AuthRpcError('CACHE_FORMAT_UNSUPPORTED');return result.data;}
const payloadSchema=z.object({cache:cacheSchema,identity:z.string().min(1).max(1000)}).strict();
export function transferIdentity(raw:unknown):string{
 const value=z.object({account:z.object({type:z.literal('chatgpt'),email:z.string().nullable().optional()}),userId:z.string().nullable().optional(),workspaceRouting:z.object({chatgptAccountId:z.string()}).nullable().optional()}).safeParse(raw);
 if(!value.success)throw new AuthRpcError('IDENTITY_UNAVAILABLE');
 const identifier=value.data.userId??value.data.account.email?.trim().toLowerCase();
 if(!identifier)throw new AuthRpcError('IDENTITY_UNAVAILABLE');
 return JSON.stringify([identifier,value.data.workspaceRouting?.chatgptAccountId??null]);
}
export function transferKeys(){const pair=generateKeyPairSync('x25519');return {privateKey:pair.privateKey,publicKey:pair.publicKey.export({format:'der',type:'spki'}).toString('base64')};}
function secret(privateKey:KeyObject,publicKey:string){const key=createPublicKey({key:Buffer.from(publicKey,'base64'),format:'der',type:'spki'});if(key.asymmetricKeyType!=='x25519')throw new AuthRpcError('TRANSFER_CRYPTO_FAILED');return createHash('sha256').update(diffieHellman({privateKey,publicKey:key})).digest();}
function aad(bundle:Omit<CodexAuthTransferBundle,'data'|'tag'>){return Buffer.from(JSON.stringify([bundle.groupId,bundle.sourceAgentId,bundle.targetAgentId,bundle.sourceOperationId,bundle.operationId,bundle.expiresAt,bundle.publicKey,bundle.iv]));}
export function sealTransfer(context:Omit<CodexAuthTransferBundle,'publicKey'|'iv'|'tag'|'data'>,recipientKey:string,cache:unknown,identity:string):CodexAuthTransferBundle{
 const safe=parseCache(cache);const payload=payloadSchema.safeParse({cache:safe,identity});if(!payload.success)throw new AuthRpcError('IDENTITY_UNAVAILABLE');
 // Reject oversized wire data before encryption; never send an invalid frame.
 const clear=Buffer.from(JSON.stringify(payload.data));let key:Buffer|undefined;
 try{
  if(4*Math.ceil(clear.length/3)>12000)throw new AuthRpcError('TRANSFER_TOO_LARGE');
  const pair=transferKeys();key=secret(pair.privateKey,recipientKey);const iv=randomBytes(12);
  const header={...context,publicKey:pair.publicKey,iv:iv.toString('base64')},cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(aad(header));
  const data=Buffer.concat([cipher.update(clear),cipher.final()]);return codexAuthTransferBundleSchema.parse({...header,tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')});
 }catch(error){throw error instanceof AuthRpcError?error:new AuthRpcError('TRANSFER_CRYPTO_FAILED');}finally{clear.fill(0);key?.fill(0);}
}
export function openTransfer(input:CodexAuthTransferBundle,privateKey:KeyObject){
 try{const bundle=codexAuthTransferBundleSchema.parse(input);if(Date.parse(bundle.expiresAt)<=Date.now())throw new AuthRpcError('TRANSFER_EXPIRED');
  const key=secret(privateKey,bundle.publicKey);try{const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(bundle.iv,'base64'));decipher.setAAD(aad(bundle));decipher.setAuthTag(Buffer.from(bundle.tag,'base64'));
   const clear=Buffer.concat([decipher.update(Buffer.from(bundle.data,'base64')),decipher.final()]);try{
    let decoded:unknown;try{decoded=JSON.parse(clear.toString('utf8'));}catch{throw new AuthRpcError('CACHE_FORMAT_UNSUPPORTED');}
    const payload=payloadSchema.safeParse(decoded);if(!payload.success)throw new AuthRpcError('CACHE_FORMAT_UNSUPPORTED');return payload.data;
   }finally{clear.fill(0);}
  }finally{key.fill(0);}
 }catch(error){throw error instanceof AuthRpcError?error:new AuthRpcError('TRANSFER_CRYPTO_FAILED');}
}

export class CodexAuthCache{
 readonly home:string;readonly file:string;
 constructor(home=process.env.CODEX_HOME??path.join(os.homedir(),'.codex')){this.home=path.resolve(home);this.file=path.join(this.home,'auth.json');}
 private bytes():Buffer|undefined{if(!existsSync(this.file))return;const stat=lstatSync(this.file);if(!stat.isFile()||stat.isSymbolicLink())throw new AuthRpcError('CACHE_READ_FAILED');if(stat.size>32000)throw new AuthRpcError('TRANSFER_TOO_LARGE');return readFileSync(this.file);}
 read(){let bytes:Buffer|undefined;try{bytes=this.bytes();if(!bytes)throw new AuthRpcError('CACHE_READ_FAILED');let raw:unknown;try{raw=JSON.parse(bytes.toString('utf8'));}catch{throw new AuthRpcError('CACHE_FORMAT_UNSUPPORTED');}return parseCache(raw);}catch(error){throw error instanceof AuthRpcError?error:new AuthRpcError('CACHE_READ_FAILED');}finally{bytes?.fill(0);}}
 async replace(cache:unknown):Promise<()=>Promise<void>>{
  const safe=parseCache(cache);let previous:Buffer|undefined;try{previous=this.bytes();}catch(error){throw error instanceof AuthRpcError?error:new AuthRpcError('CACHE_READ_FAILED');}const content=Buffer.from(JSON.stringify(safe));try{await this.write(content);}catch{previous?.fill(0);content.fill(0);throw new AuthRpcError('CACHE_WRITE_FAILED');}
  // Roll back only our own installation; never overwrite a concurrent refresh.
  return async()=>{try{if(!this.bytes()?.equals(content))throw new AuthRpcError('IDENTITY_CHANGED');if(previous)await this.write(previous);else unlinkSync(this.file);}finally{previous?.fill(0);content.fill(0);}};
 }
 private async write(content:Buffer){
  mkdirSync(this.home,{recursive:true,mode:0o700});const directory=path.join(this.home,'.arkad-auth-transfer');mkdirSync(directory,{recursive:true,mode:0o700});
  if(lstatSync(directory).isSymbolicLink())throw new AuthRpcError('CREDENTIAL_STORE');await secureDiagnosticDirectory(directory);
  const temporary=path.join(directory,randomUUID()+'.tmp');try{writeFileSync(temporary,content,{mode:0o600,flag:'wx'});renameSync(temporary,this.file);}finally{if(existsSync(temporary))unlinkSync(temporary);}
 }
}
