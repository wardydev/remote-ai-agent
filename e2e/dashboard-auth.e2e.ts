import {readFileSync} from 'node:fs';
import {test,expect} from '@playwright/test';

test('one dashboard authorization displays both Agents, applies one group and retries only failed recipients',async({page},testInfo)=>{
 const now=new Date().toISOString(),expiresAt=new Date(Date.now()+600000).toISOString();
 const auth={enabled:true,available:true,agentOnline:true,agentSupported:true,busy:false,stale:false,operations:[],state:{status:'signed_in',readiness:'unchecked',accountMasked:'d***@e***.com',plan:'plus',checkedAt:now}};
 const accounts:any={enabled:true,agents:['rdp-01','vps-01'].map(agentId=>({...auth,agentId,transferSupported:true})),groups:[]};
 const snapshot={agentId:'rdp-01',agents:[],registry:{configRevision:'a'.repeat(64),projects:[]},telemetry:[],tasks:[],changes:[],codexAuth:auth,serverTime:now};
 const requests:any[]=[];
 await page.route('**/dashboard**',async route=>{
  const url=new URL(route.request().url()),pathname=url.pathname;
  if(pathname==='/dashboard'||pathname==='/dashboard/')return route.fulfill({contentType:'text/html',body:readFileSync(new URL('../apps/controller/ui/index.html',import.meta.url),'utf8')});
  if(pathname==='/dashboard/app.js'||pathname==='/dashboard/app.css')return route.fulfill({contentType:pathname.endsWith('.js')?'text/javascript':'text/css',body:readFileSync(new URL('../apps/controller/ui/'+pathname.split('/').at(-1),import.meta.url),'utf8')});
  if(pathname.endsWith('/session'))return route.fulfill({json:{authenticated:true}});
  if(pathname.endsWith('/state'))return route.fulfill({json:snapshot});
  if(pathname.endsWith('/codex/auth')){if(route.request().method()==='POST'){requests.push(route.request().postDataJSON());return route.fulfill({json:{status:'pending'}});}return route.fulfill({json:{...auth,agentId:url.searchParams.get('agentId')??'rdp-01'}});}
  if(pathname.endsWith('/codex/accounts'))return route.fulfill({json:accounts});
  if(pathname.endsWith('/codex/groups')){const body=route.request().postDataJSON();requests.push(body);const group={...body,status:'waiting_user',sourceStarted:true,sourceOperationId:'source-op',sourceStatus:'waiting_user',createdAt:Date.now(),cancelRequested:false,targets:body.targetAgentIds.map((agentId:string)=>({agentId,status:'preparing'}))};accounts.groups.unshift(group);Object.assign(accounts.agents[1],{challenge:{operationId:'source-op',expiresAt,userCode:'123456',verificationUrl:'https://auth.openai.com/codex/device'}});return route.fulfill({json:group});}
  return route.fulfill({status:404,json:{error:'NOT_FOUND'}});
 });
 await page.goto('/dashboard#codex');await expect(page.getByRole('heading',{name:'Satu login untuk semua Agent'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Samakan akun aktif ke Agent lain',exact:true})).toBeEnabled();
 await page.getByLabel('Agent untuk pengaturan individual').selectOption('vps-01');await expect(page.locator('.auth-card').last()).toContainText('AKUN INDIVIDUAL · vps-01');await page.getByRole('button',{name:'Periksa akun',exact:true}).click();await expect.poll(()=>requests.length).toBe(1);expect(requests.pop()).toMatchObject({agentId:'vps-01',action:'check'});
 await page.getByRole('button',{name:'Ganti akun semua Agent',exact:true}).click();expect(requests).toHaveLength(0);await expect(page.locator('#panel')).toContainText('vps-01 → rdp-01');
 await page.getByRole('button',{name:'Ya, terapkan',exact:true}).click();await expect(page.getByLabel('Kode otorisasi akun bersama')).toHaveText('123456');expect(requests).toHaveLength(1);expect(requests[0]).toMatchObject({sourceAgentId:'vps-01',targetAgentIds:['rdp-01'],mode:'switch',confirmed:true});
 await expect(page.getByRole('link',{name:'Buka halaman otorisasi',exact:true})).toHaveAttribute('href','https://auth.openai.com/codex/device');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 await page.screenshot({path:testInfo.outputPath('shared-auth.png'),fullPage:true});
 Object.assign(accounts.groups[0],{status:'partial',sourceStatus:'succeeded',targets:[{agentId:'rdp-01',status:'failed',code:'TRANSFER_FAILED'}]});delete accounts.agents[1].challenge;
 await page.reload();await expect(page.getByText('Berhasil sebagian',{exact:true})).toBeVisible();await expect(page.getByLabel('Kode otorisasi akun bersama')).toHaveCount(0);
 await page.getByRole('button',{name:'Terapkan akun sumber ke Agent yang gagal',exact:true}).click();await page.getByRole('button',{name:'Ya, terapkan',exact:true}).click();await expect.poll(()=>requests.length).toBe(2);expect(requests[1]).toMatchObject({sourceAgentId:'vps-01',targetAgentIds:['rdp-01'],mode:'share'});
 Object.assign(accounts.groups[0],{status:'failed',sourceStatus:'failed',sourceCode:'CACHE_FORMAT_UNSUPPORTED',targets:[{agentId:'rdp-01',status:'cancelled'}]});delete accounts.agents[1].challenge;
 await page.reload();await expect(page.locator('.auth-card').first()).toContainText('Operasi sumber: Gagal');await expect(page.locator('.auth-card').first()).toContainText('Format kredensial tidak kompatibel');await expect(page.getByRole('button',{name:'Terapkan akun sumber ke Agent yang gagal',exact:true})).toBeEnabled();
});

test('opens notification controls from the existing Scripts dashboard and targets the configured Agent',async({page})=>{
 const requests:any[]=[];const snapshot={agentId:'rdp-01',agents:[],registry:{configRevision:'a'.repeat(64),projects:[]},telemetry:[],tasks:[],changes:[],registryWritable:false};
 await page.route('**/dashboard**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/dashboard')return route.fulfill({contentType:'text/html',body:readFileSync(new URL('../apps/controller/ui/index.html',import.meta.url),'utf8')});
  if(path==='/dashboard/notification-panel.js')return route.fulfill({contentType:'text/javascript',body:readFileSync(new URL('../apps/controller/ui/mini/notification-panel.js',import.meta.url),'utf8')});
  if(path==='/dashboard/app.js'||path==='/dashboard/app.css')return route.fulfill({contentType:path.endsWith('.js')?'text/javascript':'text/css',body:readFileSync(new URL('../apps/controller/ui/'+path.split('/').at(-1),import.meta.url),'utf8')});
  if(path.endsWith('/session'))return route.fulfill({json:{authenticated:true}});
  if(path.endsWith('/state'))return route.fulfill({json:snapshot});
  if(path.endsWith('/notifications'))return route.fulfill({json:{services:[{agentId:'vps-01',projectId:'notifications',scriptId:'notify',name:'Internal notifications',entrypoint:'notify.php',online:true,registered:true,ready:true,observation:null}]}});
  if(path.endsWith('/notifications/actions')){requests.push(route.request().postDataJSON());return route.fulfill({json:{status:'queued'}});}
  if(path.includes('/notifications/requests/'))return route.fulfill({json:{task:{status:'completed',result:{code:'STOPPED',processStatus:'stopped'}}}});
  return route.fulfill({status:404,json:{error:'NOT_FOUND'}});
 });
 await page.goto('/dashboard#scripts');await page.getByRole('button',{name:'Notifikasi PHP',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Service notifikasi PHP'});await expect(dialog).toBeVisible();
 page.once('dialog',d=>d.accept());await dialog.getByRole('button',{name:'Stop',exact:true}).click();await expect(dialog.locator('pre')).toContainText('STOPPED');expect(requests).toHaveLength(1);expect(requests[0]).toMatchObject({agentId:'vps-01',projectId:'notifications',action:'stop',confirmed:true});
});
