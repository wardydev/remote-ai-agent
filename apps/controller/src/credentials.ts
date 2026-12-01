import { randomUUID } from 'node:crypto';
import { credentialRequestSchema, type CredentialRequest, type CredentialResult } from '@remote/protocol';
import type { TaskService } from './tasks.js';
export class CredentialService {
  private readonly pending=new Map<string,{projectId:string;resolve:(result:CredentialResult)=>void;reject:()=>void;timer:ReturnType<typeof setTimeout>}>();
  constructor(private readonly tasks:TaskService,private readonly actorId:string,private readonly send:(id:string,message:object)=>boolean){}
  async request(input:Omit<CredentialRequest,'actorId'>):Promise<CredentialResult>{
    if(!this.tasks.capability('service.testing')||this.pending.size>=8)throw new Error('WORKFLOW_UNAVAILABLE');
    const payload=credentialRequestSchema.parse({...input,actorId:this.actorId});
    const registry=await this.tasks.store.scripts(this.tasks.agentId);if(!registry?.projects.some(project=>project.id===payload.projectId))throw new Error('UNKNOWN_PROJECT');
    if(this.pending.has(payload.id))throw new Error('REQUEST_CONFLICT');
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(payload.id);reject(new Error('CREDENTIAL_OUTCOME_UNKNOWN'));},10000);
      this.pending.set(payload.id,{projectId:payload.projectId,resolve,reject:()=>reject(new Error('CREDENTIAL_OUTCOME_UNKNOWN')),timer});
      if(!this.send(this.tasks.agentId,{version:1,messageId:randomUUID(),agentId:this.tasks.agentId,timestamp:new Date().toISOString(),type:'credential.request',payload})){
        clearTimeout(timer);this.pending.delete(payload.id);reject(new Error('AGENT_OFFLINE'));
      }
    });
  }
  result(value:CredentialResult):void{const pending=this.pending.get(value.id);if(!pending||value.credentials.some(item=>item.projectId!==pending.projectId))return;clearTimeout(pending.timer);this.pending.delete(value.id);pending.resolve(value);}
  close(){for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject();}this.pending.clear();}
}
