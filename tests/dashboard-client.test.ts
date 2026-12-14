import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe,expect,it,vi } from 'vitest';

// A small DOM fixture exercises client rendering/events without pretending to be
// a visual browser test. No real service, script process or model is contacted.
class DomNode {
  children: DomNode[]=[];attrs:Record<string,string>={};parent?:DomNode;hidden=false;checked=false;selected=false;disabled=false;valueOverride?:string;
  text='';onclick?:()=>unknown;onsubmit?:(event:unknown)=>unknown;onchange?:()=>unknown;
  constructor(readonly tagName:string,readonly doc:any){}
  append(...items:any[]){for(const item of items.flat(Infinity)){if(item===null||item===undefined)continue;const child=item instanceof DomNode?item:this.doc.createTextNode(String(item));child.parent=this;this.children.push(child);}}
  prepend(...items:any[]){const before=[...this.children];this.children=[];this.append(...items,...before);}
  replaceChildren(...items:any[]){this.children.forEach(child=>child.parent=undefined);this.children=[];this.text='';this.append(...items);}
  setAttribute(key:string,value:string){this.attrs[key]=value;if(key==='value')this.valueOverride=value;if(['checked','selected','disabled','hidden'].includes(key))(this as any)[key]=true;}
  get value():string{return this.valueOverride??(this.tagName==='SELECT'?(this.options.find(node=>node.selected)??this.options[0])?.value??'':this.attrs.value??'');}
  set value(value:string){this.valueOverride=value;}
  get options(){return this.children.filter(node=>node.tagName==='OPTION');}
  get childNodes(){return this.children;}
  get textContent():string{return this.text+this.children.map(node=>node.textContent).join('');}
  set textContent(value:string){this.children=[];this.text=String(value);}
  get isConnected(){return this.doc.body.contains(this);}
  classList={add:(_name:string)=>{},remove:(_name:string)=>{}};
  contains(node:DomNode):boolean{return this===node||this.children.some(child=>child.contains(node));}
  focus(){this.doc.activeElement=this;}
  reportValidity(){return true;}
  querySelectorAll(selector:string):DomNode[]{const all:DomNode[]=[];const visit=(node:DomNode)=>{for(const child of node.children){all.push(child);visit(child);}};visit(this);if(selector==='input:checked')return all.filter(node=>node.tagName==='INPUT'&&node.checked);return all.filter(node=>node.tagName===selector.toUpperCase());}
  querySelector(selector:string){return this.querySelectorAll(selector)[0]??null;}
}
async function fixture(codexAuth?:any,codexAccounts?:any){
 const doc:any={hidden:false,addEventListener:()=>{}};doc.body=new DomNode('BODY',doc);doc.activeElement=doc.body;
 doc.createElement=(tag:string)=>new DomNode(tag.toUpperCase(),doc);doc.createElementNS=(_ns:string,tag:string)=>doc.createElement(tag);doc.createTextNode=(text:string)=>{const node=new DomNode('#TEXT',doc);node.text=text;return node;};
 doc.getElementById=(id:string)=>{let found:DomNode|undefined;const walk=(node:DomNode)=>{if(node.attrs.id===id)found=node;else node.children.forEach(walk);};walk(doc.body);return found??null;};
 const html=readFileSync(new URL('../apps/controller/ui/index.html',import.meta.url),'utf8');for(const match of html.matchAll(/<(\w+)[^>]*\bid="([^"]+)"/g)){const node=doc.createElement(match[1]!);node.setAttribute('id',match[2]!);doc.body.append(node);}
 doc.getElementById('login-form').append(doc.createElement('button'));
 const snapshot={agentId:'rdp-01',agents:[{id:'rdp-01',online:true,lastSeenAt:Date.now(),metrics:{hostname:'Fixture',platform:'win32',release:'test',totalMemoryBytes:100,freeMemoryBytes:50,uptimeSeconds:500}}],registry:{configRevision:'a'.repeat(64),projects:[{id:'bot-check',name:'<img src=x onerror=evil()>',runtimes:['node'],scripts:[{id:'api',role:'api',type:'long-running'},{id:'check-service',name:'Check service',role:'worker',runtime:'node',entrypoint:'check-service.mjs',managedByDashboard:true,enabled:true}]}]},registryWritable:true,telemetry:[],tasks:[],changes:[],serverTime:new Date().toISOString()};
 const auth=codexAuth??{enabled:false};Object.assign(snapshot,{codexAuth:auth,codexAccounts});
 const writes:Array<{path:string;body:any}>=[];const fetch=vi.fn(async(path:string,options:any={})=>{let body:any;if(path.endsWith('/session'))body={authenticated:true};else if(path.endsWith('/state'))body=snapshot;else if(path.endsWith('/codex/accounts'))body=codexAccounts??{enabled:false};else if(path.endsWith('/codex/groups')){writes.push({path,body:JSON.parse(options.body)});body={status:'preparing'};}else if(path.endsWith('/codex/auth')){if(options.method==='POST'){writes.push({path,body:JSON.parse(options.body)});body={status:'pending'};}else body=auth;}else if(path.endsWith('/registry')){writes.push({path,body:JSON.parse(options.body)});body={status:'pending',request:JSON.parse(options.body)};}else throw new Error('Unexpected endpoint '+path);return{ok:true,json:async()=>body};});
 const events:Record<string,()=>void>={};const location={hash:''};
 const context=vm.createContext({document:doc,Node:DomNode,fetch,location,window:{addEventListener:(name:string,handler:()=>void)=>events[name]=handler},crypto:globalThis.crypto,console,setInterval:()=>1,setTimeout:()=>1,clearTimeout:()=>{}});
 vm.runInContext(readFileSync(new URL('../apps/controller/ui/app.js',import.meta.url),'utf8'),context);
 await new Promise(resolve=>setImmediate(resolve));
 const nodes=()=>{const all:DomNode[]=[];const walk=(node:DomNode)=>{all.push(node);node.children.forEach(walk);};walk(doc.body);return all;};
 return{doc,snapshot,writes,nodes,navigate:(name:string)=>{location.hash='#'+name;events.hashchange!();}};
}
describe('dashboard client DOM fixtures',()=>{
 it('renders every section with live data and keeps untrusted names as plain text',async()=>{
  const f=await fixture();expect(f.doc.getElementById('main').textContent).toContain('Semua proses, satu kendali.');
  for(const name of ['agents','projects','scripts','tasks','overview']){f.navigate(name);expect(f.doc.getElementById('breadcrumb-page').textContent).toBe(name[0]!.toUpperCase()+name.slice(1));}
  expect(f.doc.getElementById('main').textContent).toContain('<img src=x onerror=evil()>');expect(f.nodes().some(node=>node.tagName==='IMG')).toBe(false);
 });
 it('submits a registry definition from the form without executing a script',async()=>{
  const f=await fixture();f.nodes().find(node=>node.tagName==='BUTTON'&&node.textContent.includes('Tambah script'))!.onclick!();
  const input=(placeholder:string)=>f.nodes().find(node=>node.attrs.placeholder===placeholder)!;
  input('Check service tertentu').value='New service';input('check-service').value='new-service';input('check-service.php').value='new-service.mjs';
  const form=f.nodes().find(node=>node.tagName==='FORM'&&node.onsubmit&&node!==f.doc.getElementById('login-form'))!;await form.onsubmit!({preventDefault:()=>{}});
  expect(f.writes).toHaveLength(1);expect(f.writes[0]!.path).toBe('/dashboard/api/registry');expect(f.writes[0]!.body.definition).toMatchObject({id:'new-service',runtime:'node',entrypoint:'new-service.mjs',enabled:true});
  expect(f.writes[0]!.body.baseRevision).toBe('a'.repeat(64));expect(f.doc.getElementById('overlay').hidden).toBe(true);
 });
});


describe('Codex account dashboard fixtures',()=>{
 it('requires a concrete confirmation before switching accounts',async()=>{
  const f=await fixture({enabled:true,available:true,agentOnline:true,agentSupported:true,busy:false,operations:[],state:{status:'signed_in',readiness:'ready',accountMasked:'a***@b***.com',plan:'plus'}});
  f.navigate('codex'); expect(f.doc.getElementById('main').textContent).toContain('a***@b***.com');
  await f.nodes().find(node=>node.tagName==='BUTTON'&&node.textContent==='Ganti akun')!.onclick!();
  expect(f.writes).toHaveLength(0);expect(f.doc.getElementById('panel').textContent).toContain('akun lama tidak dipulihkan otomatis');
  await f.nodes().find(node=>node.tagName==='BUTTON'&&node.textContent==='Ya, ganti akun')!.onclick!();
  expect(f.writes).toHaveLength(1);expect(f.writes[0]!.body).toMatchObject({action:'switch',confirmed:true});
 });
 it('renders an official device link only for a live matching challenge, then removes it on navigation',async()=>{
  const id='operation-test';const expiresAt=new Date(Date.now()+60000).toISOString();
  const f=await fixture({enabled:true,available:true,agentOnline:true,agentSupported:true,busy:true,operations:[{command:{id,action:'connect',expiresAt},status:'waiting_user',createdAt:Date.now()}],challenge:{operationId:id,verificationUrl:'https://auth.openai.com/codex/device',userCode:'TEST-CODE',expiresAt}});
  f.navigate('codex');expect(f.doc.getElementById('main').textContent).toContain('TEST-CODE');
  const link=f.nodes().find(node=>node.tagName==='A'&&node.attrs.href==='https://auth.openai.com/codex/device');expect(link?.attrs.rel).toBe('noopener noreferrer');
  f.navigate('overview');expect(f.doc.getElementById('main').textContent).not.toContain('TEST-CODE');
 });
});

describe('shared account dashboard controls',()=>{
 const auth={enabled:true,available:true,agentOnline:true,agentSupported:true,busy:false,operations:[],state:{status:'signed_in',accountMasked:'a***@b***.com'}};
 const accounts=()=>({enabled:true,agents:['rdp-01','vps-01'].map(agentId=>({...auth,agentId,transferSupported:true})),groups:[] as any[]});
 it('shows both Agents and submits one confirmed group operation from the chosen source',async()=>{
  const f=await fixture(auth,accounts());f.navigate('codex');const main=f.doc.getElementById('main').textContent;expect(main).toContain('Satu login untuk semua Agent');expect(main).toContain('rdp-01');expect(main).toContain('vps-01');
  await f.nodes().find(n=>n.tagName==='BUTTON'&&n.textContent==='Ganti akun semua Agent')!.onclick!();expect(f.writes).toHaveLength(0);expect(f.doc.getElementById('panel').textContent).toContain('vps-01 → rdp-01');
  await f.nodes().find(n=>n.tagName==='BUTTON'&&n.textContent==='Ya, terapkan')!.onclick!();expect(f.writes).toHaveLength(1);expect(f.writes[0]!.body).toMatchObject({sourceAgentId:'vps-01',targetAgentIds:['rdp-01'],confirmed:true,mode:'switch'});
 });
 it.each(['CACHE_READ_FAILED','CACHE_FORMAT_UNSUPPORTED','TRANSFER_TOO_LARGE','TRANSFER_CRYPTO_FAILED'])('offers sharing again after %s without suggesting the source login failed',async code=>{
  const data=accounts();data.groups.push({id:'group',sourceAgentId:'rdp-01',sourceStatus:'failed',sourceCode:code,status:'failed',createdAt:Date.now(),targets:[{agentId:'vps-01',status:'cancelled'}]});
  const f=await fixture(auth,data);f.navigate('codex');const text=f.doc.getElementById('main').textContent;expect(text).toContain('Operasi sumber:');expect(text).not.toContain('Login sumber:');
  await f.nodes().find(n=>n.tagName==='BUTTON'&&n.textContent==='Terapkan akun sumber ke Agent yang gagal')!.onclick!();
  await f.nodes().find(n=>n.tagName==='BUTTON'&&n.textContent==='Ya, terapkan')!.onclick!();expect(f.writes[0]!.body).toMatchObject({sourceAgentId:'rdp-01',targetAgentIds:['vps-01'],mode:'share'});
 });
 it('shows one live source challenge, suppresses cancelled codes, and offers retry for partial results',async()=>{
  const data=accounts(),expiresAt=new Date(Date.now()+60000).toISOString();const group={id:'group',sourceAgentId:'vps-01',sourceOperationId:'source-op',sourceStarted:true,sourceStatus:'waiting_user',status:'waiting_user',createdAt:Date.now(),cancelRequested:false,targets:[{agentId:'rdp-01',status:'preparing'}]};data.groups.push(group);
  Object.assign(data.agents[1]!,{challenge:{operationId:'source-op',expiresAt,userCode:'123456',verificationUrl:'https://auth.openai.com/codex/device'}});
  const f=await fixture(auth,data);f.navigate('codex');expect(f.doc.getElementById('main').textContent).toContain('123456');expect(f.nodes().find(n=>n.tagName==='BUTTON'&&n.textContent==='Ganti akun semua Agent')?.disabled).toBe(true);
  group.cancelRequested=true;f.navigate('codex');expect(f.doc.getElementById('main').textContent).not.toContain('123456');
  Object.assign(group,{status:'partial',sourceStatus:'succeeded'});group.targets[0]!.status='failed';f.navigate('codex');expect(f.doc.getElementById('main').textContent).toContain('Berhasil sebagian');expect(f.nodes().some(n=>n.tagName==='BUTTON'&&n.textContent==='Terapkan akun sumber ke Agent yang gagal')).toBe(true);
 });
});
