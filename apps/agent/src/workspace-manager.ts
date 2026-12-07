import {ManagedProcesses} from './managed-process.js';
import {BackendDocuments,BACKEND_DOWNLOAD_BYTES} from './backend-documents.js';
import {spawn} from 'node:child_process';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {mkdir,realpath,lstat,readFile,writeFile,rename,access,chown} from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {workspaceRequestSchema,workspaceActionSchema,redactText,type WorkspaceRequest,type WorkspaceResult,type WorkspaceAction,type BackendProfile} from '@remote/protocol';
import type {ScriptRegistry} from './script-registry.js';
import type {ExecutionLedger} from './ledger.js';
import type {CredentialVault} from './credential-vault.js';

type Journal=Pick<ExecutionLedger,'workflow'>;
type Profile=BackendProfile&{version:string;navigation:Array<{path:string;description:string}>};
type Review={id:string;operation:WorkspaceAction;expiresAt:number;revision:string};
export type CommandRunner=(executable:string,args:string[],options?:{cwd?:string;stdin?:string;timeout?:number;limit?:number;limitCode?:string;exitCodes?:Record<number,string>})=>Promise<string>;
/** No shell interpolation. Never return raw stderr, which may contain credential data. */
export const runCommand:CommandRunner=(executable,args,options={})=>new Promise((resolve,reject)=>{
 const child=spawn(executable,args,{cwd:options.cwd,env:{...process.env,GIT_TERMINAL_PROMPT:'0'},shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
 const chunks:Buffer[]=[];let outputBytes=0,failed=false,stderr='';const fail=(code:string)=>{if(failed)return;failed=true;clearTimeout(timer);child.kill();reject(new Error(code));};
 const timer=setTimeout(()=>fail('OPERATION_TIMEOUT_NO_RETRY'),options.timeout??30000);timer.unref();
 child.on('error',()=>{clearTimeout(timer);fail('EXECUTABLE_UNAVAILABLE');});child.stdin.on('error',()=>{});child.stderr.on('data',(chunk:Buffer)=>{if(executable==='git')stderr=(stderr+chunk.toString()).slice(-8192);});
 child.stdout.on('data',(b:Buffer)=>{if(failed)return;outputBytes+=b.length;if(outputBytes>(options.limit??262144)){fail(options.limitCode??'RESPONSE_TOO_LARGE');return;}chunks.push(b);});
 child.on('close',code=>{clearTimeout(timer);if(!failed){if(code===0)resolve(Buffer.concat(chunks,outputBytes).toString());else{const gitCode=executable!=='git'?undefined:/permission denied|authentication failed|could not read username|publickey/i.test(stderr)?'GIT_AUTH_FAILED':/repository.*not found/i.test(stderr)?'GIT_REPOSITORY_NOT_FOUND':/pathspec|remote branch.*not found|invalid reference/i.test(stderr)?'GIT_BRANCH_NOT_FOUND':/could not resolve|unable to access|connection.*(?:failed|timed out)/i.test(stderr)?'GIT_NETWORK_FAILED':undefined;reject(new Error((code!==null?options.exitCodes?.[code]:undefined)??gitCode??'PROCESS_FAILED'));}}});child.stdin.end(options.stdin);
});
const within=(root:string,file:string)=>{const rel=path.relative(root,file);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));};
export function backendUrl(origin:string,relative:string):string {
 if(!relative.startsWith('/')||relative.startsWith('//')||relative.includes('\\')||/[\r\n\0]/.test(relative))throw new Error('BACKEND_PATH_DENIED');
 const url=new URL(relative,origin);if(url.origin!==origin||url.username||url.password||url.hash)throw new Error('BACKEND_PATH_DENIED');return url.href;
}
function safeCode(error:unknown){return error instanceof Error&&/^[A-Z0-9_]{1,80}$/.test(error.message)?error.message:'WORKSPACE_OPERATION_FAILED';}
export class WorkspaceManager {
 private chain=Promise.resolve();
 private progress?:(stage:string)=>void;
 private readonly documents=new BackendDocuments();
 changed?:()=>void;
 processes?:ManagedProcesses;
 constructor(readonly registry:ScriptRegistry,private ledger:Journal,private vault:CredentialVault,readonly root:string,private options:{cloudpanel?:boolean;clpctl?:string;run?:CommandRunner;allowedRoots?:string[];platform?:string;homeRoot?:string}={}){}
 private run:CommandRunner=(exe,args,opts)=> (this.options.run??runCommand)(exe,args,opts);
 private profiles(projectId:string):Profile[]{if(!this.registry.project(projectId))throw new Error('UNKNOWN_PROJECT');return this.ledger.workflow('backends:'+projectId)??[];}
 private saveProfiles(projectId:string,profiles:Profile[]){this.ledger.workflow('backends:'+projectId,profiles);}
 describe(projectId:string){return this.profiles(projectId).map(({version,...profile})=>({...profile,expired:Date.parse(profile.expiresAt)<=Date.now()}));}
 private async allowed(file:string):Promise<string>{
  const canonical=await realpath(file),root=await realpath(this.root);const sites:string[]=this.ledger.workflow('workspace:site-roots')??[];const extras=await Promise.all((this.options.allowedRoots??[]).map(p=>realpath(p)));
  if(![root,...sites,...extras].some(base=>within(base,canonical)))throw new Error('WORKSPACE_PATH_DENIED');
  if(!(await lstat(canonical)).isDirectory())throw new Error('WORKSPACE_NOT_DIRECTORY');return canonical;
 }
 async execute(raw:WorkspaceRequest,onProgress?:(stage:string)=>void):Promise<WorkspaceResult>{
  const request=workspaceRequestSchema.parse(raw);if(request.expiresAt<Date.now()||request.expiresAt>Date.now()+300000)return{id:request.id,ok:false,code:'REQUEST_EXPIRED'};
  // Serialize mutations and record before effects. Interrupted operations are never retried.
  const work=this.chain.then(async()=>{
   const key='workspace:request:'+request.id,old=this.ledger.workflow(key),fingerprint=createHash('sha256').update(JSON.stringify(request)).digest('hex');if(old&&old.fingerprint!==fingerprint)return{id:request.id,ok:false,code:'REQUEST_ID_CONFLICT'};if(old)return old.status==='finished'?old.result:{id:request.id,ok:false,code:'OPERATION_INTERRUPTED_NO_RETRY'};
   this.ledger.workflow(key,{status:'started',fingerprint,action:request.operation.action,at:Date.now()});
   this.progress=stage=>{try{onProgress?.(stage);}catch{/* Progress transport must not abort an authorized operation. */}};this.progress('preparing');
   let result:WorkspaceResult;
   try{result={id:request.id,ok:true,code:'OK',data:await this.perform(request.operation)};if(Buffer.byteLength(JSON.stringify(result))>13000)result={id:request.id,ok:false,code:'RESPONSE_TOO_LARGE'};}catch(error){result={id:request.id,ok:false,code:safeCode(error)};}
   this.progress=undefined;
   // Store no cookie, environment content or raw response in the audit receipt.
   const sensitive=['backend.request','backend.read','backend.list'].includes(request.operation.action);
   this.ledger.workflow(key,{status:'finished',fingerprint,result:sensitive?{...result,data:undefined,code:result.ok?'READ_COMPLETED_REPEAT_WITH_NEW_ID':result.code}:result,at:Date.now()});return result;
  });this.chain=work.then(()=>{},()=>{});return work;
 }
 private review(operation:WorkspaceAction){const review:Review={id:randomUUID(),operation,expiresAt:Date.now()+300000,revision:this.registry.snapshot.configRevision};this.ledger.workflow('workspace:review:'+review.id,review);return{reviewId:review.id,expiresAt:review.expiresAt,operation};}
 private takeReview(id:string,action:string):Review{const key='workspace:review:'+id,review=this.ledger.workflow(key) as Review|undefined;if(!review||review.expiresAt<Date.now()||review.operation.action!==action)throw new Error('REVIEW_EXPIRED');if(review.revision!==this.registry.snapshot.configRevision)throw new Error('REGISTRY_CHANGED');this.ledger.workflow(key,null);return review;}
 private github(location:string){if(!/^(?:https:\/\/github\.com\/|git@github\.com:)[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(location))throw new Error('GITHUB_URL_REQUIRED');return location;}
 private async destination(project:Extract<WorkspaceAction,{action:'project.plan'}>['project']){
  await mkdir(this.root,{recursive:true,mode:0o700});
  if(project.source==='folder')return this.allowed(project.location);
  this.github(project.location);const root=await realpath(this.root);
  if(!project.destination)return path.join(root,project.id);
  const target=path.resolve(project.destination),parent=await this.allowed(path.dirname(target));if(path.join(parent,path.basename(target))!==target)throw new Error('WORKSPACE_PATH_DENIED');return target;
 }
 private async perform(operation:WorkspaceAction):Promise<unknown>{
  if(operation.action.startsWith('process.')){
   if(!this.processes)throw new Error('MANAGED_PROCESSES_UNAVAILABLE');
   if(operation.action==='process.plan')return this.processes.plan(operation.projectId,operation);
   if(operation.action==='process.start')return this.processes.start(operation.projectId,operation.reviewId);
   if(operation.action==='process.stop')return this.processes.stop(operation.projectId,operation.name);
   if(operation.action==='process.logs')return this.processes.logs(operation.projectId,operation.name);
   if(operation.action==='process.status')return operation.name?this.processes.status(operation.projectId,operation.name):this.processes.list(operation.projectId);
  }
  if(operation.action==='status')return{root:this.root,cloudpanel:this.options.cloudpanel??false,projects:this.registry.snapshot.projects};
  if(operation.action==='project.plan'){
   if(this.registry.project(operation.project.id))throw new Error('PROJECT_EXISTS');if(operation.project.branch?.includes('..'))throw new Error('INVALID_BRANCH');const destination=await this.destination(operation.project);
   if(operation.project.source==='github'){try{await access(destination);throw new Error('DESTINATION_EXISTS');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
   return{...this.review(operation),destination,steps:operation.project.source==='github'?['clone repository (no dependency scripts)','register workspace','inspect runtime with Codex','review environment/install/build/start separately']:['register existing folder','inspect runtime with Codex']};
  }
  if(operation.action==='project.apply'){
   const review=this.takeReview(operation.reviewId,'project.plan'),op=review.operation as Extract<WorkspaceAction,{action:'project.plan'}>,project=op.project;
   if(this.registry.project(project.id))throw new Error('PROJECT_EXISTS');const destination=await this.destination(project);
   if(project.source==='github'){
    this.progress?.('cloning');const partial=destination+'.partial-'+randomUUID();await this.run('git',['clone','--',this.github(project.location),partial],{timeout:120000});
    if(project.branch){this.progress?.('checking_out');if(project.branch.includes('..')||project.branch.startsWith('-'))throw new Error('INVALID_BRANCH');await this.run('git',['-C',partial,'checkout',project.branch],{timeout:30000});}
    try{await access(destination);throw new Error('DESTINATION_EXISTS');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const sites:Array<{root:string;user:string}>=this.ledger.workflow('workspace:site-owners')??[];const site=sites.find(s=>within(s.root,destination));if(site)await this.run('chown',['-R','--',`${site.user}:${site.user}`,partial]);
    await rename(partial,destination);
   }
   this.progress?.('registering');this.registry.registerProject({id:project.id,name:project.name,path:destination});this.changed?.();
   let runtime='unknown';try{const pkg=JSON.parse(await readFile(path.join(destination,'package.json'),'utf8'));runtime='node';return{projectId:project.id,path:destination,codeReady:true,runtimeReady:false,runtime,scripts:Object.keys(pkg.scripts??{})};}catch{}
   try{await access(path.join(destination,'composer.json'));runtime='php';}catch{}
   return{projectId:project.id,path:destination,codeReady:true,runtimeReady:false,runtime};
  }
  if(operation.action==='environment.put'){
   const project=this.registry.project(operation.projectId);if(!project)throw new Error('UNKNOWN_PROJECT');
   const file=path.join(project.path,'.env');
   const tracked=await this.run('git',['ls-files','--','.env'],{cwd:project.path});if(tracked.trim())throw new Error('ENV_TRACKED_BY_GIT');
   const ignored=await this.run('git',['check-ignore','--','.env'],{cwd:project.path}).catch(()=> '');if(!ignored.trim())throw new Error('ENV_MUST_BE_GITIGNORED');
   try{const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink())throw new Error('ENV_PATH_DENIED');if(!operation.replace)throw new Error('ENV_EXISTS');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
   const temp=file+'.'+randomUUID()+'.tmp';await writeFile(temp,operation.content,{mode:0o600,flag:'wx'});await rename(temp,file);if(process.platform!=='win32'){const owner=await lstat(project.path);await chown(file,owner.uid,owner.gid);}return{saved:true};
  }
  if(operation.action==='backend.list')return this.describe(operation.projectId);
  if(operation.action==='backend.put'){
   const profiles=this.profiles(operation.projectId),p=operation.profile;backendUrl(p.origin,p.entryPath);
   if(profiles.some(v=>v.id!==p.id&&v.credentialId===p.credentialId))throw new Error('CREDENTIAL_REFERENCE_IN_USE');
   const old=profiles.find(v=>v.id===p.id);if(profiles.length>=20&&!old)throw new Error('BACKEND_LIMIT');
   if(Date.parse(p.expiresAt)>Date.now()+30*86400000)throw new Error('CREDENTIAL_EXPIRY_TOO_LONG');
   const result=await this.vault.handle({id:randomUUID(),actorId:'1',action:'put',projectId:operation.projectId,credentialId:p.credentialId,origin:p.origin,cookie:operation.cookie,expiresAt:p.expiresAt});
   const metadata=result.credentials.find(c=>c.id===p.credentialId);if(!metadata)throw new Error('CREDENTIAL_UNAVAILABLE');
   this.saveProfiles(operation.projectId,[...profiles.filter(v=>v.id!==p.id),{...p,version:metadata.version,navigation:old?.origin===p.origin?old.navigation:[]}]);this.documents.invalidate(operation.projectId,p.id);return{saved:true};
  }
  if(operation.action==='backend.delete'){
   const profiles=this.profiles(operation.projectId),profile=profiles.find(p=>p.id===operation.connectionId);if(!profile)throw new Error('BACKEND_NOT_FOUND');
   this.saveProfiles(operation.projectId,profiles.filter(p=>p.id!==profile.id));this.documents.invalidate(operation.projectId,profile.id);if(!profiles.some(p=>p.id!==profile.id&&p.credentialId===profile.credentialId))await this.vault.handle({id:randomUUID(),actorId:'1',action:'delete',projectId:operation.projectId,credentialId:profile.credentialId});return{deleted:true};
  }
  if(operation.action==='backend.read'){
   const profile=this.profiles(operation.projectId).find(p=>p.id===operation.connectionId);if(!profile)throw new Error('BACKEND_NOT_FOUND');if(Date.parse(profile.expiresAt)<=Date.now())throw new Error('CREDENTIAL_UNAVAILABLE');
   return this.documents.read(operation.projectId,profile.id,profile.version,operation);
  }
  if(operation.action==='backend.remember'||operation.action==='backend.request'){
   const profiles=this.profiles(operation.projectId),profile=profiles.find(p=>p.id===operation.connectionId);if(!profile)throw new Error('BACKEND_NOT_FOUND');const url=backendUrl(profile.origin,operation.path);
   if(operation.action==='backend.remember'){profile.navigation=[...profile.navigation.filter(p=>p.path!==operation.path),{path:operation.path,description:operation.description}].slice(-30);this.saveProfiles(operation.projectId,profiles);return{saved:true};}
   const cookie=await this.vault.get(operation.projectId,profile.credentialId,profile.version,profile.origin);
   // Secret headers enter curl through stdin, never process arguments or a shell.
   const quote=(s:string)=>s.replace(/\\/g,'\\\\').replace(/"/g,'\\"');
   const config=`url = "${quote(url)}"\nheader = "Cookie: ${quote(cookie)}"\n`;
   const output=await this.run('curl',['--disable','--config','-','--silent','--show-error','--proto','=https','--max-time','20','--max-filesize',String(BACKEND_DOWNLOAD_BYTES),...(operation.method==='HEAD'?['--head']:[]),'--write-out','\n__KIDS_REDIRECT__%{redirect_url}\n__KIDS_HTTP__%{http_code}'],{stdin:config,timeout:25000,limit:BACKEND_DOWNLOAD_BYTES+4096,limitCode:'BACKEND_DOWNLOAD_TOO_LARGE',exitCodes:{63:'BACKEND_DOWNLOAD_TOO_LARGE',28:'BACKEND_REQUEST_TIMEOUT'}});
   const marker=output.lastIndexOf('\n__KIDS_HTTP__'),status=Number(output.slice(marker+'\n__KIDS_HTTP__'.length));if(marker<0)throw new Error('HTTP_RESPONSE_INVALID');
   const redirectMarker=output.lastIndexOf('\n__KIDS_REDIRECT__',marker),redirect=redirectMarker>=0?output.slice(redirectMarker+'\n__KIDS_REDIRECT__'.length,marker):'';
   let location:unknown;try{const target=new URL(redirect);location=target.origin===profile.origin?{path:redactText(target.pathname+target.search),sameOrigin:true}:{origin:target.origin,sameOrigin:false};}catch{}
   const redact=(value:string)=>{for(const secret of [cookie,...cookie.split(';').map(v=>v.slice(v.indexOf('=')+1).trim())].filter(v=>v.length>=4))for(const variant of [secret,encodeURIComponent(secret),Buffer.from(secret).toString('base64')])value=value.split(variant).join('[REDACTED]');return redactText(value);};
   const body=redact(output.slice(0,redirectMarker>=0?redirectMarker:marker).replace(/^set-cookie:.*$/gmi,'Set-Cookie: [REDACTED]'));
   const document=this.documents.put({projectId:operation.projectId,connectionId:profile.id,version:profile.version,url,status,body,redact});
   const challenge=/cf-chl-|challenge-platform|just a moment[\s\S]{0,1000}cloudflare|enable javascript and cookies/i.test(body);
   return{...document,...(location?{location}:{}),...(challenge?{accessIssue:{code:'BACKEND_CHALLENGE',guidance:'This response is a browser challenge, not service data. Do not retry the same request unchanged. Follow Dad’s requested local file/ID alternative, or report that this route needs another authorized access method.'}}:{})};
  }
  if(operation.action==='site.plan'){
   if(!this.options.cloudpanel||(this.options.platform??process.platform)!=='linux')throw new Error('CLOUDPANEL_UNAVAILABLE');
   const s={...operation.site,version:operation.site.version??(operation.site.runtime==='php'?'8.4':'22')};
   if(['node','proxy'].includes(s.runtime)&&!s.port){for(let port=4100;port<6100;port++){const free=await new Promise<boolean>(resolve=>{const server=net.createServer();server.once('error',()=>resolve(false));server.listen(port,'127.0.0.1',()=>server.close(()=>resolve(true)));});if(free){s.port=port;break;}}if(!s.port)throw new Error('NO_FREE_APP_PORT');}
   await this.run(this.options.clpctl??'/usr/bin/clpctl',['--version']);
   return{...this.review({...operation,site:s}),documentRoot:path.join(this.options.homeRoot??'/home',s.siteUser,'htdocs',s.domain),steps:['check port','create CloudPanel site','register private access to site root','issue HTTPS certificate (DNS must be ready)','clone/register project and install/build/start separately']};
  }
  if(operation.action==='site.apply'){
   const {operation:review}=this.takeReview(operation.reviewId,'site.plan'),s=(review as Extract<WorkspaceAction,{action:'site.plan'}>).site;
   if(!this.options.cloudpanel||(this.options.platform??process.platform)!=='linux')throw new Error('CLOUDPANEL_UNAVAILABLE');
   if(s.port)await new Promise<void>((resolve,reject)=>{const server=net.createServer();server.once('error',()=>reject(new Error('PORT_IN_USE')));server.listen(s.port,'127.0.0.1',()=>server.close(()=>resolve()));});
   const cli=this.options.clpctl??'/usr/bin/clpctl',password=randomBytes(32).toString('base64url'),type={node:'nodejs',php:'php',static:'static',proxy:'reverse-proxy'}[s.runtime];
   const args=[`site:add:${type}`,`--domainName=${s.domain}`,`--siteUser=${s.siteUser}`,`--siteUserPassword=${password}`];
   if(s.runtime==='node')args.push(`--nodejsVersion=${s.version}`,`--appPort=${s.port}`);
   if(s.runtime==='php')args.push(`--phpVersion=${s.version}`,'--vhostTemplate=Generic');
   if(s.runtime==='proxy')args.push(`--reverseProxyUrl=http://127.0.0.1:${s.port}`);
   this.progress?.('creating_site');await this.run(cli,args,{timeout:120000});
   const documentRoot=await realpath(path.join(this.options.homeRoot??'/home',s.siteUser,'htdocs',s.domain)),roots:string[]=this.ledger.workflow('workspace:site-roots')??[];this.ledger.workflow('workspace:site-roots',[...new Set([...roots,documentRoot])]);const owners:Array<{root:string;user:string}>=this.ledger.workflow('workspace:site-owners')??[];this.ledger.workflow('workspace:site-owners',[...owners,{root:documentRoot,user:s.siteUser}]);
   this.progress?.('issuing_certificate');let httpsReady=false;try{await this.run(cli,['lets-encrypt:install:certificate',`--domainName=${s.domain}`],{timeout:120000});httpsReady=true;}catch{/* Site exists; never repeat site creation because certificate failed. */}
   return{domain:s.domain,documentRoot,siteUser:s.siteUser,siteCreated:true,httpsReady,runtimeReady:false,next:'Register this existing folder or clone into a new subdirectory. Run app as the CloudPanel site user and review document root before publishing.'};
  }
 }
}
