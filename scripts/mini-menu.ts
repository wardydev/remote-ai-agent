import { config } from 'dotenv';
import { readFile,writeFile,unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
config({path:process.env.ENV_FILE??fileURLToPath(new URL('../.env',import.meta.url))});
const token=process.env.TELEGRAM_BOT_TOKEN,owner=process.env.TELEGRAM_OWNER_ID;
if(!token||!/^\d+:[\w-]+$/.test(token)||!owner||!/^\d+$/.test(owner))throw new Error('TELEGRAM_CONFIG_REQUIRED');
const action=process.argv[2],url=process.argv[3],backup=fileURLToPath(new URL('../.mini-menu-backup.json',import.meta.url));
async function api(method:string,body:unknown):Promise<any>{const response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});const value=await response.json()as any;if(!value.ok)throw new Error('TELEGRAM_MENU_FAILED');return value.result;}
try{
  if(action==='set'){
    const parsed=new URL(url!);if(parsed.protocol!=='https:'||parsed.username||parsed.password)throw new Error('HTTPS_MINI_URL_REQUIRED');
    const previous=await api('getChatMenuButton',{chat_id:Number(owner)});await writeFile(backup,JSON.stringify(previous),{mode:0o600,flag:'wx'});
    await api('setChatMenuButton',{chat_id:Number(owner),menu_button:{type:'web_app',text:'Open Kids',web_app:{url:parsed.href}}});
    console.log('Menu Open Kids diperbarui hanya untuk private chat owner. Polling/webhook tidak diubah. Backup lokal disimpan untuk restore.');
  }else if(action==='restore'){
    await api('setChatMenuButton',{chat_id:Number(owner),menu_button:JSON.parse(await readFile(backup,'utf8'))});await unlink(backup);console.log('Menu owner dipulihkan.');
  }else console.log('Usage: pnpm mini:menu set https://host/mini-app | pnpm mini:menu restore');
}catch(error){console.error(error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'MENU_OPERATION_FAILED_NO_TOKEN_LOGGED');process.exitCode=1;}
