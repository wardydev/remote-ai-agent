import {test,expect,type Page} from '@playwright/test';
async function setup(page:Page,{lost=false}={}){
 const actions:any[]=[],requests=new Map<string,any>();let registered=false;
 await page.addInitScript(()=>{(window as any).Telegram={WebApp:{initData:'test-owner',ready(){},expand(){},setHeaderColor(){},setBackgroundColor(){}}};});
 await page.route('https://telegram.org/**',r=>r.abort());
 await page.route('**/mini-api/**',async route=>{
  const url=new URL(route.request().url()),body=route.request().postDataJSON();
  if(url.pathname.endsWith('/auth/renew'))return route.fulfill({status:401,json:{code:'TELEGRAM_REOPEN_REQUIRED'}});
  if(url.pathname.endsWith('/auth'))return route.fulfill({json:{token:'fixture-token'}});
  if(url.pathname.endsWith('/state'))return route.fulfill({json:{online:true,projects:[],sessions:[]}});
  if(url.pathname.endsWith('/notifications'))return route.fulfill({json:{services:[{agentId:'vps-01',projectId:'notifications',scriptId:'notify',name:'Internal notifications',entrypoint:'notify.php',online:true,registered,ready:registered,registryWritable:true,observation:null}]}});
  if(url.pathname.endsWith('/register')){actions.push(body);registered=true;return route.fulfill({json:{status:'pending'}});}
  if(url.pathname.includes('/registrations/'))return route.fulfill({json:{change:{status:'applied'}}});
  if(url.pathname.endsWith('/actions')){actions.push(body);const task={id:'fixture-task',status:'completed',action:body.action,result:{code:'OK',text:body.action==='logs'?'notification-fixture-ready':'Process observed'}};requests.set(body.requestId,task);if(lost&&body.action==='start')return route.abort('failed');return route.fulfill({json:task});}
  if(url.pathname.includes('/requests/'))return route.fulfill({json:{task:requests.get(url.pathname.split('/').at(-1)!)||null}});
  return route.fulfill({json:{ok:true}});
 });
 await page.goto('/mini-app');await page.getByRole('button',{name:'Notifikasi PHP',exact:true}).click();return{actions};
}
test('registers without execution, confirms target and reads notification logs',async({page})=>{
 const f=await setup(page),dialog=page.getByRole('dialog',{name:'Service notifikasi PHP'});await expect(dialog).toBeVisible();
 page.once('dialog',d=>d.accept());await dialog.getByRole('button',{name:'Daftarkan notifikasi'}).click();await expect(dialog.getByRole('button',{name:'Start',exact:true})).toBeEnabled();expect(f.actions).toHaveLength(1);expect(f.actions[0].action).toBeUndefined();
 page.once('dialog',d=>d.dismiss());await dialog.getByRole('button',{name:'Start',exact:true}).click();expect(f.actions).toHaveLength(1);
 page.once('dialog',d=>d.accept());await dialog.getByRole('button',{name:'Start',exact:true}).click();await expect(dialog.getByRole('button',{name:'Log',exact:true})).toBeEnabled();
 expect(f.actions[1]).toMatchObject({agentId:'vps-01',projectId:'notifications',scriptId:'notify',action:'start',confirmed:true});
 await dialog.getByRole('button',{name:'Log',exact:true}).click();await expect(dialog.locator('pre')).toContainText('notification-fixture-ready');
});
test('reads a lost action receipt after reopening without submitting a second start',async({page})=>{
 const f=await setup(page,{lost:true}),dialog=page.getByRole('dialog',{name:'Service notifikasi PHP'});
 page.once('dialog',d=>d.accept());await dialog.getByRole('button',{name:'Daftarkan notifikasi'}).click();await expect(dialog.getByRole('button',{name:'Start',exact:true})).toBeEnabled();
 page.once('dialog',d=>d.accept());await dialog.getByRole('button',{name:'Start',exact:true}).click();await expect(dialog.getByRole('status')).toContainText('Belum berhasil');
 await page.reload();await page.getByRole('button',{name:'Notifikasi PHP',exact:true}).click();await expect(page.getByRole('dialog').locator('pre')).toContainText('completed');expect(f.actions.filter(a=>a.action==='start')).toHaveLength(1);
});
