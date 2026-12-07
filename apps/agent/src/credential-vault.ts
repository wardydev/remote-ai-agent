import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { credentialMetadataSchema, credentialRequestSchema, type CredentialRequest, type CredentialResult } from '@remote/protocol';
import { secureDiagnosticDirectory } from './private-diagnostics.js';

export class CredentialVault {
  private ready?:Promise<void>;
  private key?:Buffer;
  private chain:Promise<unknown>=Promise.resolve();
  readonly directory:string;
  constructor(directory:string,private readonly remember?:(cookie:string)=>void){this.directory=path.join(directory,'service-credentials');}
  private async initialize(){
    if(!this.ready)this.ready=(async()=>{mkdirSync(this.directory,{recursive:true,mode:0o700});await secureDiagnosticDirectory(this.directory);
      const keyFile=path.join(this.directory,'vault.key');if(!existsSync(keyFile))writeFileSync(keyFile,randomBytes(32),{mode:0o600,flag:'wx'});
      this.key=readFileSync(keyFile);if(this.key.length!==32)throw new Error('VAULT_UNAVAILABLE');})();
    return this.ready;
  }
  private file(project:string,id:string){credentialMetadataSchema.shape.id.parse(id);credentialMetadataSchema.shape.projectId.parse(project);return path.join(this.directory,createHash('sha256').update(JSON.stringify([project,id])).digest('hex')+'.json');}
  async get(project:string,id:string,version:string,origin:string):Promise<string>{
    await this.initialize();const record=JSON.parse(readFileSync(this.file(project,id),'utf8'));
    const meta=credentialMetadataSchema.parse(record.metadata);if(meta.origin!==origin||meta.version!==version||meta.projectId!==project||meta.id!==id||Date.parse(meta.expiresAt)<=Date.now())throw new Error('CREDENTIAL_UNAVAILABLE');
    const decipher=createDecipheriv('aes-256-gcm',this.key!,Buffer.from(record.iv,'base64'));decipher.setAAD(Buffer.from(JSON.stringify(meta)));decipher.setAuthTag(Buffer.from(record.tag,'base64'));
    const cookie=Buffer.concat([decipher.update(Buffer.from(record.data,'base64')),decipher.final()]).toString('utf8');this.remember?.(cookie);return cookie;
  }
  async primeSecrets():Promise<void>{
    if(!existsSync(this.directory))return;await this.initialize();
    for(const name of readdirSync(this.directory).filter(name=>name.endsWith('.json')).slice(0,100)){
      const metadata=credentialMetadataSchema.parse(JSON.parse(readFileSync(path.join(this.directory,name),'utf8')).metadata);
      if(Date.parse(metadata.expiresAt)>Date.now())await this.get(metadata.projectId,metadata.id,metadata.version,metadata.origin);
    }
  }
  handle(request:CredentialRequest):Promise<CredentialResult>{
    const run=this.chain.then(()=>this.perform(request));this.chain=run.catch(()=>{});return run;
  }
  private async perform(raw:CredentialRequest):Promise<CredentialResult>{
    const request=credentialRequestSchema.parse(raw);await this.initialize();
    if(request.action==='put'){
      if(!request.cookie||!request.origin||!request.credentialId||!request.expiresAt||Date.parse(request.expiresAt)<=Date.now()||Date.parse(request.expiresAt)>Date.now()+30*86400000)throw new Error('INVALID_CREDENTIAL');
      const names=readdirSync(this.directory).filter(name=>name.endsWith('.json'));if(!existsSync(this.file(request.projectId,request.credentialId))&&(names.length>=100||names.filter(name=>{try{return JSON.parse(readFileSync(path.join(this.directory,name),'utf8')).metadata?.projectId===request.projectId;}catch{return false;}}).length>=20))throw new Error('VAULT_LIMIT');
      const metadata=credentialMetadataSchema.parse({id:request.credentialId,projectId:request.projectId,version:randomUUID(),origin:request.origin,expiresAt:request.expiresAt});
      const iv=randomBytes(12);const cipher=createCipheriv('aes-256-gcm',this.key!,iv);cipher.setAAD(Buffer.from(JSON.stringify(metadata)));
      this.remember?.(request.cookie);
      const data=Buffer.concat([cipher.update(request.cookie,'utf8'),cipher.final()]);const file=this.file(request.projectId,request.credentialId);const temporary=file+'.'+randomUUID()+'.tmp';
      writeFileSync(temporary,JSON.stringify({metadata,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')}),{mode:0o600,flag:'wx'});renameSync(temporary,file);
    }else if(request.action==='delete'){
      if(!request.credentialId)throw new Error('INVALID_CREDENTIAL');const file=this.file(request.projectId,request.credentialId);if(existsSync(file))unlinkSync(file);
    }
    const credentials=[];
    for(const name of readdirSync(this.directory).filter(name=>name.endsWith('.json')).slice(0,100)){
      try{const meta=credentialMetadataSchema.parse(JSON.parse(readFileSync(path.join(this.directory,name),'utf8')).metadata);if(meta.projectId===request.projectId)credentials.push(meta);}catch{}
    }
    if(credentials.length>20)throw new Error('VAULT_LIMIT');return {id:request.id,ok:true,code:'OK',credentials};
  }
}
