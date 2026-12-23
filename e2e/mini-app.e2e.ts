import{test,expect,type Page}from'@playwright/test';
import{randomUUID}from'node:crypto';
async function setup(page:Page,{history=false,multiAgent=false,resumeFailure=false,blockedWorkspace=false,archiveFailure=false,terminalBlocked=false,deleteFailure=false,entry=''}={}){
 const sessions=new Map<string,any>(),packets=new Map<string,any[]>(),commands:any[]=[],streams:any[]=[],approvals=new Map<string,string>(),operations=new Map<string,any>(),deletions=new Map<string,any>(),accounts=new Map<string,any>();
 let failedResume=false,blocked=blockedWorkspace||terminalBlocked;
 const initial={id:randomUUID(),projectId:'poc',createdAt:Date.now(),updatedAt:Date.now()};sessions.set(initial.id,initial);
 const projects=multiAgent?[{id:'demo',name:'RDP project',agentId:'rdp-01',online:true},{id:'demo',name:'VPS project',agentId:'vps-01',online:true}]:[{id:'poc',name:'Dummy worker only'},{id:'bot-check',name:'Bot check service API'}];
 await page.addInitScript(()=>{(window as any).Telegram={WebApp:{initData:'synthetic-owner-session',ready(){},expand(){},setHeaderColor(){},setBackgroundColor(){},_events:{}as Record<string,()=>void>,onEvent(name:string,callback:()=>void){this._events[name]=callback;},requestFullscreen(){this.isFullscreen=true;this._events.fullscreenChanged?.();},isFullscreen:false}};});
 await page.route('https://telegram.org/**',route=>route.abort());
 function event(id:string,kind:string,data:any){const list=packets.get(id)||[];list.push({sessionId:id,sequence:list.length+1,eventId:randomUUID(),part:0,parts:1,body:Buffer.from(JSON.stringify({kind,data})).toString('base64')});packets.set(id,list);}
 if(resumeFailure){event(initial.id,'user',{text:'Pertanyaan lama Dad'});event(initial.id,'native',{method:'item/completed',params:{item:{type:'agentMessage',text:'Jawaban lama Codex'}}});}
 await page.route('**/mini-api/**',async route=>{
  const url=new URL(route.request().url()),body=route.request().postDataJSON();
  if(url.pathname.endsWith('/auth/renew'))return route.fulfill({status:401,json:{code:'TELEGRAM_REOPEN_REQUIRED'}});
  if(url.pathname.includes('/deletions/'))return route.fulfill({json:deletions.get(url.pathname.split('/').at(-1)!)||{status:'pending'}});
  if(url.pathname.endsWith('/auth'))return route.fulfill({json:{token:'fake-owner-token-for-ui-test'}});
  if(url.pathname.endsWith('/state'))return route.fulfill({json:{agentId:multiAgent?'rdp-01':undefined,agents:multiAgent?[{id:'rdp-01',online:true,capabilities:['mini.remote']},{id:'vps-01',online:true,capabilities:['mini.remote','workspace.manage']}]:[],online:true,terminalFlowControl:true,projects,sessions:[...sessions.values()]}});
  if(url.pathname.includes('/account/')){
   const agentId=url.pathname.split('/account/')[1]!.split('/')[0]!;
   if(url.pathname.endsWith('/check')){commands.push({action:'account-check',agentId});accounts.set(agentId,{busy:true,operations:[{status:'preparing'}]});return route.fulfill({json:{status:'pending'}});}
   return route.fulfill({json:accounts.get(agentId)||{busy:false,state:{status:'signed_in'}}});
  }
  if(url.pathname.endsWith('/workspace/operations')){
   commands.push(body);operations.set(body.id,{id:body.id,agentId:body.agentId,status:'running',stage:'cloning',polls:0});return route.fulfill({json:operations.get(body.id)});
  }
  if(url.pathname.includes('/workspace/operations/')){
   const row=operations.get(url.pathname.split('/').at(-1)!);if(!row)return route.fulfill({status:404,json:{code:'WORKSPACE_OPERATION_NOT_FOUND'}});
   row.polls++;if(row.polls>=2){if(!projects.some(p=>p.id==='second'))projects.push({id:'second',name:'Second',agentId:row.agentId,online:true}as any);Object.assign(row,{status:'completed',result:{ok:true,code:'OK',data:{projectId:'second',path:'/private/second',codeReady:true,runtimeReady:false}}});}return route.fulfill({json:row});
  }
  if(url.pathname.endsWith('/workspace')){
   commands.push(body);if(body.operation.action==='project.plan')return route.fulfill({json:{id:randomUUID(),ok:true,code:'OK',data:{reviewId:randomUUID(),expiresAt:Date.now()+300000,destination:'/private/second',steps:['clone','register']}}});
   if(body.operation.action==='project.apply'){projects.push({id:'second',name:'Second',agentId:body.agentId,online:true}as any);return route.fulfill({json:{id:randomUUID(),ok:true,code:'OK',data:{projectId:'second',codeReady:true,runtimeReady:false}}});}
   if(body.operation.action==='backend.list')return route.fulfill({json:{id:randomUUID(),ok:true,code:'OK',data:[]}});
   return route.fulfill({json:{id:randomUUID(),ok:true,code:'OK',data:{saved:true}}});
  }
  if(url.pathname.includes('/sessions/')){const row=sessions.get(url.pathname.split('/').at(-1)!);if(body.title)row.title=body.title;if(body.restore)row.archived=false;return route.fulfill({json:{ok:true}});}
  if(url.pathname.endsWith('/command')){
   commands.push(body);if(body.action==='delete'){if(deleteFailure)return route.fulfill({status:409,json:{code:'AGENT_OFFLINE_NO_RETRY'}});deletions.set(body.id,{id:body.id,sessionId:body.sessionId,status:'succeeded'});sessions.delete(body.sessionId);return route.fulfill({json:{status:'dispatched',id:body.id}});}if(body.action==='archive'&&archiveFailure)return route.fulfill({status:409,json:{code:'AGENT_OFFLINE_NO_RETRY'}});if(body.action==='open'){
    if(!sessions.has(body.sessionId))sessions.set(body.sessionId,{id:body.sessionId,projectId:body.projectId,agentId:body.agentId,createdAt:Date.now(),updatedAt:Date.now()});
    if(resumeFailure&&!failedResume&&body.surface!=='terminal'){failedResume=true;event(body.sessionId,'error',{code:'CODEX_RPC_FAILED',commandId:body.id,diagnostic:{method:'thread/resume',reason:'POLICY_OR_PERMISSION',rpcCode:-32000}});return route.fulfill({json:{id:body.id,status:'dispatched'}});}
    event(body.sessionId,'state',{status:'ready',cwd:body.projectId==='bot-check'?'C:\\work\\bot-check-service-api':'C:\\work\\dummy-worker'});event(body.sessionId,'command',{id:body.id,status:'accepted',action:'open'});
   }
   if(['terminal.close','close','archive'].includes(body.action)){if(body.action==='close')blocked=false;if(body.action==='archive')sessions.get(body.sessionId).archived=true;if(body.action==='terminal.close'){event(body.sessionId,'terminal.state',{status:'closed'});for(const stream of streams)if(stream.sessionId===body.sessionId&&!stream.closed)stream.end();}event(body.sessionId,'command',{id:body.id,status:'accepted',action:body.action});}
   if(body.action==='turn'){
    if(blocked){event(body.sessionId,'error',{code:'WORKSPACE_IN_USE',commandId:body.id,blockers:[{sessionId:initial.id,projectId:'poc',status:'terminal_open'}]});return route.fulfill({json:{id:body.id,status:'dispatched'}});}
    event(body.sessionId,'user',{text:body.text,mode:body.mode});event(body.sessionId,'native',{method:'turn/started',params:{turn:{id:'test-turn'}}});
    if(body.mode==='code'){const id=randomUUID();approvals.set(id,body.sessionId);event(body.sessionId,'approval',{id,method:'item/commandExecution/requestApproval',details:{command:'node --check app.js'},expiresAt:Date.now()+60000});}
    else{event(body.sessionId,'native',{method:'item/completed',params:{item:{id:'answer',type:'agentMessage',text:'Struktur project diperiksa tanpa mengubah file.'}}});event(body.sessionId,'native',{method:'turn/completed',params:{turn:{id:'test-turn',status:'completed'}}});}
   }
   if(body.action==='approval'&&body.accept&&approvals.get(body.approvalId)===body.sessionId){approvals.delete(body.approvalId);event(body.sessionId,'approval.resolved',{id:body.approvalId,accept:true});event(body.sessionId,'native',{method:'turn/diff/updated',params:{turnId:'test-turn',diff:'- return 1;\n+ return 2;'}});event(body.sessionId,'native',{method:'item/completed',params:{item:{id:'code-answer',type:'agentMessage',text:'Perubahan minor dan pemeriksaan syntax selesai.'}}});event(body.sessionId,'native',{method:'turn/completed',params:{turn:{id:'test-turn',status:'completed'}}});}
   return route.fulfill({json:{id:body.id,status:'dispatched'}});
  }
  if(url.pathname.includes('/events/')){const id=url.pathname.split('/').at(-1)!;return route.fulfill({json:{packets:(packets.get(id)||[]).filter(p=>p.sequence>Number(url.searchParams.get('after')||0)),online:true}});}
  return route.fulfill({json:{ok:true}});
 });
 await page.routeWebSocket('**/mini-api/terminal',ws=>{
  const stream={disconnect:()=>ws.close({code:1008,reason:'test disconnected'}),end:()=>ws.send(JSON.stringify({type:'state',sessionId:stream.sessionId,status:'closed'})),messages:[]as any[],sessionId:'',closed:false,outputSequence:0,flowControl:false};streams.push(stream);
  const output=(text:string)=>ws.send(JSON.stringify({type:'output',sessionId:stream.sessionId,...(stream.flowControl?{sequence:++stream.outputSequence}:{}),data:Buffer.from(text).toString('base64')}));
  ws.onMessage(message=>{
   const value=JSON.parse(message.toString());stream.messages.push(value);
   if(value.type==='auth'){
    stream.sessionId=value.sessionId;stream.flowControl=value.flowControl===true;if(terminalBlocked&&blocked&&stream.sessionId!==initial.id){event(stream.sessionId,'error',{code:'WORKSPACE_IN_USE',blockers:[{sessionId:initial.id,projectId:'poc',status:'terminal_open'}]});ws.send(JSON.stringify({type:'error',code:'WORKSPACE_IN_USE',sessionId:stream.sessionId}));return;}const project=sessions.get(value.sessionId).projectId;
    ws.send(JSON.stringify({type:'state',sessionId:value.sessionId,status:history?'replaying':'ready',reset:true,cwd:project==='bot-check'?'C:\\work\\bot-check-service-api':'C:\\work\\dummy-worker'}));
    if(history){for(let i=0;i<32;i++)output(('HISTORY '+i+' '+'.'.repeat(4060)+'\u001b[6n\r\n').padEnd(4096,' '));ws.send(JSON.stringify({type:'state',status:'ready',readyAfter:stream.outputSequence,sessionId:stream.sessionId}));}
    output('PS C:\\work\\'+project+'> ');
   }else if(value.type==='input'){
    output(value.data);ws.send(JSON.stringify({type:'ack',sequence:value.sequence}));
   }else if(value.type==='close')ws.send(JSON.stringify({type:'state',status:'closed',sessionId:stream.sessionId}));
  });ws.onClose(()=>{stream.closed=true;});
 });
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto('/mini-app'+entry);await expect(page.locator('#project-cards .project-card')).toHaveCount(2);return{sessions,commands,streams,errors,operations,accounts,deletions};
}
test('starts with an explicit project picker and opens the second project once',async({page},testInfo)=>{
 const f=await setup(page);expect(f.commands).toHaveLength(0);await expect(page.locator('#project-picker')).toBeVisible();await page.screenshot({path:testInfo.outputPath('project-picker.png')});
 await page.locator('.project-card[data-project-id="bot-check"]').click();await expect(page.locator('#terminal-project')).toHaveText('Bot check service API');
 await expect.poll(()=>f.commands.filter(c=>c.action==='open').length).toBe(1);expect(f.commands[0].projectId).toBe('bot-check');
 await expect(page.locator('#terminal-state')).toHaveText('Terhubung');await expect(page.locator('#terminal-cwd')).toHaveText('C:\\work\\bot-check-service-api');
 await expect(page.locator('#terminal-open')).toHaveCount(0);expect(f.errors).toEqual([]);
});
test('terminal typing uses its bound realtime channel; switching projects never redirects old input',async({page},testInfo)=>{
 const f=await setup(page);await page.locator('.project-card[data-project-id="bot-check"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');
 await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type('echo Dad');
 await expect.poll(()=>f.streams[0].messages.filter((m:any)=>m.type==='input').map((m:any)=>m.data).join('')).toBe('echo Dad');
 expect(f.commands.some(c=>c.action==='terminal.input'||c.action==='terminal.open')).toBe(false);
 await page.locator('#terminal-project').click();await page.locator('.project-card[data-project-id="poc"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');
 await expect(page.locator('#terminal-cwd')).toHaveText('C:\\work\\dummy-worker');await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type('second');
 await expect.poll(()=>f.streams.at(-1).messages.filter((m:any)=>m.type==='input').map((m:any)=>m.data).join('')).toBe('second');expect(f.streams[0].closed).toBe(true);
 expect(f.streams[0].messages.filter((m:any)=>m.type==='input').map((m:any)=>m.data).join('')).toBe('echo Dad');
 await page.screenshot({path:testInfo.outputPath('terminal.png')});expect(f.errors).toEqual([]);
});
test('terminal fills the viewport, fits a mobile keyboard resize and returns to projects',async({page},testInfo)=>{
 const f=await setup(page);await page.locator('.project-card[data-project-id="bot-check"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');
 await expect(page.locator('.topbar')).toBeHidden();await expect(page.locator('#workspace-access')).toBeVisible();
 const viewport=page.viewportSize()!,box=await page.locator('#terminal-panel').boundingBox();expect(box!.width).toBeGreaterThan(viewport.width-4);expect(box!.height).toBeGreaterThan(viewport.height-4);
 await page.setViewportSize({width:390,height:480});await expect.poll(async()=>Math.round((await page.locator('.shell').boundingBox())!.height)).toBeLessThanOrEqual(480);
 await expect(page.locator('#terminal')).toBeVisible();await page.screenshot({path:testInfo.outputPath('keyboard-sized-terminal.png')});
 await page.locator('#terminal-back').click();await expect(page.locator('#project-picker')).toBeVisible();await page.locator('.project-card[data-project-id="bot-check"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');expect(f.streams).toHaveLength(2);expect(f.errors).toEqual([]);
});
test('a full terminal history renders and acknowledges before live typing without stopping input',async({page})=>{
 const f=await setup(page,{history:true});await page.locator('.project-card[data-project-id="bot-check"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');
 await expect.poll(()=>f.streams[0].messages.filter((m:any)=>m.type==='output.ack').at(-1)?.sequence).toBe(33);expect(f.streams[0].messages.filter((m:any)=>m.type==='input')).toHaveLength(0);
 await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type('echo Dad');await expect.poll(()=>f.streams[0].messages.filter((m:any)=>m.type==='input').map((m:any)=>m.data).join('')).toBe('echo Dad');
 await expect(page.locator('#terminal-connection')).toBeHidden();expect(f.errors).toEqual([]);
});
test('keeps identically named projects on different Agents in separate sessions',async({page})=>{
 const f=await setup(page,{multiAgent:true});await page.locator('.project-card[data-agent-id="vps-01"][data-project-id="demo"]').click();await expect(page.locator('#terminal-project')).toHaveText('VPS project');await page.locator('#terminal-back').click();await page.locator('.project-card[data-agent-id="rdp-01"][data-project-id="demo"]').click();await expect(page.locator('#terminal-project')).toHaveText('RDP project');await page.locator('#terminal-back').click();await page.locator('.project-card[data-agent-id="vps-01"][data-project-id="demo"]').click();const opens=f.commands.filter((c:any)=>c.action==='open');expect(opens[0].agentId).toBe('vps-01');expect(opens[1].agentId).toBe('rdp-01');expect(opens[0].sessionId).toBe(opens[2].sessionId);
});
test('reviews a new project before provisioning and sends cookies only through the private form',async({page})=>{
 const f=await setup(page,{multiAgent:true});await page.locator('#add-project').click();await page.getByLabel('Project ID',{exact:true}).fill('second');await page.getByLabel('Nama project',{exact:true}).fill('Second');await page.getByLabel('URL GitHub atau path folder',{exact:true}).fill('https://github.com/example/second');await page.getByRole('button',{name:'Tinjau rencana',exact:true}).click();await expect(page.locator('#workspace-result')).toContainText('/private/second');expect(f.commands.filter((c:any)=>c.operation?.action==='project.apply')).toHaveLength(0);await page.getByRole('button',{name:'Setujui dan jalankan',exact:true}).click();await expect(page.locator('#workspace-result')).toContainText('Source project siap');await expect(page.getByRole('button',{name:'Buka project',exact:true})).toBeInViewport();expect(f.commands.filter((c:any)=>c.operation?.action==='project.apply')).toHaveLength(1);await page.screenshot({path:'test-results/workspace-provision-'+test.info().project.name+'.png',fullPage:true});await page.locator('[data-close="workspace-dialog"]').click();await expect(page.getByRole('button',{name:/Second/})).toBeVisible();
 await page.locator('.project-card[data-agent-id="vps-01"][data-project-id="demo"]').click();await page.locator('#workspace-access').click();await page.getByLabel('Nama koneksi / ID',{exact:true}).fill('admin');await page.getByLabel('Origin HTTPS backend',{exact:true}).fill('https://admin.example.test');await page.getByLabel('Kegunaan',{exact:true}).fill('Service IDs');await page.getByLabel('Cookie header (name=value; name=value)',{exact:true}).fill('session=private-cookie');await page.getByRole('button',{name:'Simpan akses privat',exact:true}).click();await expect(page.locator('#workspace-result')).toContainText('Tersimpan');expect(f.commands.some((c:any)=>c.action==='turn'&&c.text?.includes('private-cookie'))).toBe(false);expect(f.commands.find((c:any)=>c.operation?.action==='backend.put')).toMatchObject({agentId:'vps-01',operation:{projectId:'demo',cookie:'session=private-cookie'}});await expect(page.getByLabel('Cookie header (name=value; name=value)',{exact:true})).toHaveValue('');
 await page.screenshot({path:'test-results/workspace-access-'+test.info().project.name+'.png',fullPage:true});
});


test('shows provisioning failure and reads an existing receipt after reopening without repeating apply',async({page})=>{
 const f=await setup(page,{multiAgent:true}),id=randomUUID();
 f.operations.set(id,{id,agentId:'vps-01',status:'failed',result:{ok:false,code:'GIT_AUTH_FAILED'}});
 await page.evaluate(id=>localStorage.setItem('kids.workspace.operation',JSON.stringify({id,agentId:'vps-01'})),id);
 await page.locator('#add-project').click();await page.getByRole('button',{name:'Periksa penyiapan terakhir'}).click();
 await expect(page.locator('#workspace-result')).toContainText('Akses GitHub ditolak');await expect(page.locator('#workspace-form button[type=submit]')).toBeDisabled();
 await page.locator('[data-close="workspace-dialog"]').click();await page.locator('#add-project').click();await page.getByRole('button',{name:'Periksa penyiapan terakhir'}).click();
 await expect(page.locator('#workspace-result')).toContainText('GIT_AUTH_FAILED');expect(f.commands.filter((c:any)=>c.operation?.action==='project.apply')).toHaveLength(0);expect(f.errors).toEqual([]);
 await page.screenshot({path:'test-results/workspace-failure-'+test.info().project.name+'.png',fullPage:true});
});


test('shows an unknown VPS account operation and checks its status without submitting another check',async({page})=>{
 const f=await setup(page,{multiAgent:true});f.accounts.set('vps-01',{busy:true,state:{status:'unknown'},operations:[{status:'unknown',code:'PROCESS_UNKNOWN'}]});
 await page.locator('#check-agent-account').click();await page.getByRole('combobox',{name:'Agent',exact:true}).selectOption('vps-01');await page.getByRole('button',{name:'Periksa akun',exact:true}).click();
 await expect(page.locator('#workspace-result')).toContainText('PROCESS_UNKNOWN');await expect(page.getByRole('button',{name:'Periksa akun',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Periksa status lagi',exact:true}).click();await expect(page.locator('#workspace-result')).toContainText('pemeriksaan tertahan');expect(f.commands.filter(c=>c.action==='account-check')).toHaveLength(0);
 f.accounts.set('vps-01',{busy:false,state:{status:'signed_in',accountMasked:'d***@e***.test'}});await page.getByRole('button',{name:'Periksa status lagi',exact:true}).click();
 await expect(page.locator('#workspace-result')).toContainText('Terhubung, Dad');await expect(page.getByRole('button',{name:'Periksa akun',exact:true})).toBeEnabled();expect(f.errors).toEqual([]);
});

test('replaces the account spinner with an explicit timeout and keeps retries read-only',async({page})=>{
 const f=await setup(page,{multiAgent:true});await page.clock.install();
 await page.locator('#check-agent-account').click();await page.getByRole('combobox',{name:'Agent',exact:true}).selectOption('vps-01');await page.getByRole('button',{name:'Periksa akun',exact:true}).click();await expect(page.locator('#workspace-result')).toContainText('Kids sedang memeriksa akun');
 for(let i=0;i<91;i++){await page.clock.runFor(1000);}
 await expect(page.locator('#workspace-result')).toContainText('90 detik');await expect(page.getByRole('button',{name:'Periksa akun',exact:true})).toBeDisabled();expect(f.commands.filter(c=>c.action==='account-check')).toHaveLength(1);
});

test('renames, archives and restores a conversation without losing the stored session',async({page},testInfo)=>{
 const f=await setup(page);await page.locator('.project-card[data-project-id="bot-check"]').click();
 if(!(await page.locator('#project-picker').isVisible()))await page.locator('#terminal-back').click();if(await page.locator('#menu').isVisible()&&!(await page.locator('#rail').evaluate(el=>el.classList.contains('visible'))))await page.locator('#menu').click();
 page.once('dialog',dialog=>dialog.accept('Investigasi login Dad'));await page.locator('.session-row').filter({hasText:'Bot check service API'}).getByRole('button',{name:'Ubah nama',exact:true}).click();await expect(page.locator('#sessions')).toContainText('Investigasi login Dad');
 const id=[...f.sessions.values()].find(s=>s.projectId==='bot-check').id;
 page.once('dialog',dialog=>dialog.accept());await page.locator('.session-row').filter({hasText:'Investigasi login Dad'}).getByRole('button',{name:'Arsipkan',exact:true}).click();await expect.poll(()=>f.sessions.get(id).archived).toBe(true);await expect(page.locator('#project-picker')).toBeVisible();
 if(!(await page.locator('#project-picker').isVisible()))await page.locator('#terminal-back').click();if(await page.locator('#menu').isVisible()&&!(await page.locator('#rail').evaluate(el=>el.classList.contains('visible'))))await page.locator('#menu').click();await page.locator('#toggle-archive').click();await expect(page.locator('#sessions')).toContainText('Investigasi login Dad');await page.getByRole('button',{name:'Pulihkan',exact:true}).click();await expect.poll(()=>f.sessions.get(id).archived).toBe(false);await page.locator('#toggle-archive').click();await expect(page.locator('#sessions')).toContainText('Investigasi login Dad');expect(f.commands.filter(c=>c.action==='archive')).toHaveLength(1);await page.screenshot({path:testInfo.outputPath('session-management.png')});expect(f.errors).toEqual([]);
});
test('keeps terminal and mobile session menu below Telegram controls through fullscreen and keyboard resize',async({page},testInfo)=>{
 const f=await setup(page);await page.evaluate(()=>{const app=(window as any).Telegram.WebApp;app.safeAreaInset={top:44,bottom:20,left:0,right:0};app.contentSafeAreaInset={top:56,bottom:0,left:0,right:0};app._events.contentSafeAreaChanged();});
 await page.locator('.project-card[data-project-id="bot-check"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');
 expect((await page.locator('#terminal-back').boundingBox())!.y).toBeGreaterThanOrEqual(100);
 await page.locator('#terminal-back').click();if(await page.locator('#menu').isVisible()){expect((await page.locator('#menu').boundingBox())!.y).toBeGreaterThanOrEqual(100);await page.locator('#menu').click();expect((await page.locator('#new-session').boundingBox())!.y).toBeGreaterThanOrEqual(100);await page.locator('#close-menu').click();}
 await page.locator('.project-card[data-project-id="bot-check"]').click();await page.setViewportSize({width:390,height:480});await expect.poll(async()=>Math.round((await page.locator('.shell').boundingBox())!.height)).toBeLessThanOrEqual(480);expect((await page.locator('#terminal-back').boundingBox())!.y).toBeGreaterThanOrEqual(100);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:testInfo.outputPath('telegram-safe-area.png')});expect(f.errors).toEqual([]);
});

test('ends a terminal via Agent command even after its realtime connection is disconnected',async({page})=>{
 const f=await setup(page);await page.locator('.project-card[data-project-id="poc"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');f.streams[0].disconnect();await expect(page.locator('#terminal-state')).toHaveText('Sambungan terjeda');
 page.once('dialog',dialog=>dialog.accept());await page.locator('#terminal-close').click();await expect(page.locator('#terminal-state')).toHaveText('Terminal diakhiri');expect(f.commands.filter(c=>c.action==='terminal.close')).toHaveLength(1);expect(f.errors).toEqual([]);
});
test('does not hide a conversation when its Agent cannot confirm archive',async({page})=>{
 const f=await setup(page,{archiveFailure:true});await page.locator('.project-card[data-project-id="poc"]').click();if(!(await page.locator('#project-picker').isVisible()))await page.locator('#terminal-back').click();if(await page.locator('#menu').isVisible()&&!(await page.locator('#rail').evaluate(el=>el.classList.contains('visible'))))await page.locator('#menu').click();page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'Arsipkan',exact:true}).click();await expect(page.locator('#notice')).toContainText('Agent offline');expect([...f.sessions.values()].every(s=>!s.archived)).toBe(true);await expect(page.locator('#sessions .session-row')).toHaveCount(1);expect(f.errors).toEqual([]);
});

test('shows the locking session inside a blocked terminal and permits closing it without opening old AI chat',async({page})=>{
 const f=await setup(page,{terminalBlocked:true});await page.locator('.project-card[data-project-id="poc"]').click();await page.locator('#terminal-back').click();if(await page.locator('#menu').isVisible()&&!(await page.locator('#rail').evaluate(el=>el.classList.contains('visible'))))await page.locator('#menu').click();await page.locator('#new-session').click();
 await expect(page.locator('#terminal-blockers')).toContainText('terminal_open');const close=page.locator('#terminal-blockers').getByRole('button',{name:'Tutup sesi penghambat',exact:true});await expect(close).toBeVisible();page.once('dialog',dialog=>dialog.accept());await close.click();await expect(close).toBeDisabled();await page.locator('#terminal-retry').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');await expect(page.locator('#terminal-blockers')).toBeEmpty();expect(f.commands.filter(c=>c.action==='close')).toHaveLength(1);expect(f.errors).toEqual([]);
});

test('opens directly to terminal and keeps legacy Chat history read-only',async({page})=>{
 const f=await setup(page,{resumeFailure:true});await page.locator('.project-card[data-project-id="poc"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');
 await expect(page.locator('#tab-chat')).toHaveCount(0);await expect(page.locator('#prompt')).toHaveCount(0);await expect(page.locator('#mode')).toHaveCount(0);expect(f.commands.filter(c=>c.action==='open')).toHaveLength(1);expect(f.commands[0].surface).toBe('terminal');expect(f.commands.some(c=>c.action==='turn')).toBe(false);
 await page.locator('#legacy-history').click();await expect(page.locator('#history-dialog')).toBeVisible();await expect(page.locator('#history-content')).toContainText('Pertanyaan lama Dad');await expect(page.locator('#history-content')).toContainText('Jawaban lama Codex');expect(f.commands.filter(c=>c.action==='open')).toHaveLength(1);expect(f.errors).toEqual([]);
});

test('Telegram project link opens the chosen Agent and resumes the active terminal before a more recently renamed session',async({page})=>{
 const f=await setup(page,{multiAgent:true});const active={id:randomUUID(),projectId:'demo',agentId:'vps-01',createdAt:1,updatedAt:1,terminalStatus:'terminal_ready'},recent={...active,id:randomUUID(),updatedAt:Date.now(),terminalStatus:'closed'};f.sessions.set(active.id,active);f.sessions.set(recent.id,recent);
 await page.goto('/mini-app?agentId=vps-01&projectId=demo');await expect(page.locator('#terminal-state')).toHaveText('Terhubung');expect(f.commands.at(-1)).toMatchObject({action:'open',agentId:'vps-01',projectId:'demo',sessionId:active.id});await expect(page.locator('#auth-dialog')).toHaveCount(0);expect(f.errors).toEqual([]);
});
test('renews authorization after wake without showing a password modal or replaying terminal input',async({page})=>{
 const f=await setup(page);await page.locator('.project-card[data-project-id="bot-check"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');const opens=f.commands.filter(c=>c.action==='open').length;
 await page.route('**/mini-api/auth/renew',route=>route.fulfill({json:{token:'new-owner-token'}}));f.streams[0].disconnect();await page.evaluate(()=>window.dispatchEvent(new Event('online')));await expect(page.locator('#terminal-state')).toHaveText('Terhubung');await expect(page.locator('#auth-dialog')).toHaveCount(0);expect(f.commands.filter(c=>c.action==='open')).toHaveLength(opens);expect(f.streams.every(stream=>stream.messages.filter((m:any)=>m.type==='input').length===0)).toBe(true);expect(f.errors).toEqual([]);
});
test('deletes a session only after explicit confirmation and preserves other project sessions',async({page})=>{
 const f=await setup(page);await page.locator('.project-card[data-project-id="bot-check"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');const id=[...f.sessions.values()].find(s=>s.projectId==='bot-check').id;await page.locator('#terminal-back').click();if(await page.locator('#menu').isVisible())await page.locator('#menu').click();
 const remove=page.locator('.session-row').filter({hasText:'Bot check service API'}).getByRole('button',{name:'Hapus',exact:true});page.once('dialog',dialog=>dialog.dismiss());await remove.click();expect(f.commands.some(c=>c.action==='delete')).toBe(false);
 page.once('dialog',dialog=>dialog.accept());await remove.click();await expect.poll(()=>f.sessions.has(id)).toBe(false);await expect(page.locator('#notice')).toContainText('Riwayat sesi dihapus');expect(f.commands.find(c=>c.action==='delete')).toMatchObject({confirmed:true,sessionId:id});expect([...f.sessions.values()].some(s=>s.projectId==='poc')).toBe(true);expect(f.errors).toEqual([]);
});
test('keeps a session visible when deletion cannot be dispatched to the Agent',async({page})=>{
 const f=await setup(page,{deleteFailure:true});await page.locator('.project-card[data-project-id="poc"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');await page.locator('#terminal-back').click();if(await page.locator('#menu').isVisible())await page.locator('#menu').click();page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'Hapus',exact:true}).click();await expect(page.locator('#notice')).toContainText('Agent offline');expect(f.sessions.size).toBe(1);expect(f.errors).toEqual([]);
});
test('expired Telegram authorization shows inline reopening instructions without a login dialog',async({page})=>{
 await setup(page);await page.route('**/mini-api/auth',route=>route.fulfill({status:401,json:{code:'INVALID_TELEGRAM_SESSION'}}));await page.reload();await expect(page.locator('#access-message')).toContainText('Tidak perlu password');await expect(page.locator('#reopen-telegram')).toBeVisible();await expect(page.locator('#auth-dialog')).toHaveCount(0);await expect(page.locator('#preview-access')).toBeHidden();
});

test('recovers a lost deletion response by reading its receipt after reload without dispatching deletion again',async({page})=>{
 const f=await setup(page);await page.locator('.project-card[data-project-id="bot-check"]').click();await expect(page.locator('#terminal-state')).toHaveText('Terhubung');const id=[...f.sessions.values()].find(s=>s.projectId==='bot-check').id;await page.locator('#terminal-back').click();if(await page.locator('#menu').isVisible())await page.locator('#menu').click();
 await page.route('**/mini-api/command',async route=>{const body=route.request().postDataJSON();if(body.action!=='delete')return route.fallback();f.commands.push(body);f.deletions.set(body.id,{id:body.id,sessionId:id,status:'pending'});return route.abort('failed');});
 page.once('dialog',dialog=>dialog.accept());await page.locator('.session-row').filter({hasText:'Bot check service API'}).getByRole('button',{name:'Hapus',exact:true}).click();await expect.poll(()=>f.commands.filter(c=>c.action==='delete').length).toBe(1);const operation=f.commands.find(c=>c.action==='delete');f.deletions.get(operation.id).status='succeeded';f.sessions.delete(id);
 await page.reload();await expect.poll(()=>page.evaluate(()=>localStorage.getItem('kids.mini.deletion'))).toBe(null);expect(f.commands.filter(c=>c.action==='delete')).toHaveLength(1);expect(f.errors).toEqual([]);
});
test('does not open an unknown project or Agent supplied in a Telegram link',async({page})=>{
 const f=await setup(page,{entry:'?agentId=unconfigured&projectId=missing'});await expect(page.locator('#project-picker')).toBeVisible();await expect(page.locator('#notice')).toContainText('sudah tidak tersedia');expect(f.commands).toHaveLength(0);expect(f.errors).toEqual([]);
});
