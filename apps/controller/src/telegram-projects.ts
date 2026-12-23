import {InlineKeyboard,type Bot,type Context} from 'grammy';
import type {AgentRegistry} from './agents.js';
import type {TaskStore} from './task-store.js';
export function installTerminalProjects(bot:Bot,store:Pick<TaskStore,'scripts'>,registry:AgentRegistry,agentIds:string[],baseUrl:string){
 const base=new URL(baseUrl);if(base.protocol!=='https:'||base.username||base.password)throw new Error('HTTPS_MINI_APP_REQUIRED');
 async function show(ctx:Context,page=0){
  try{
   const projects=(await Promise.all([...new Set(agentIds)].map(async agentId=>(await store.scripts(agentId))?.projects.map(project=>({agentId,id:project.id,name:project.name}))??[]))).flat();
   if(!projects.length){await ctx.reply('Belum ada project terdaftar, Dad. Tambahkan project dari Mini App.');return;}
   const pages=Math.ceil(projects.length/20);page=Math.max(0,Math.min(page,pages-1));const keyboard=new InlineKeyboard();
   for(const project of projects.slice(page*20,(page+1)*20)){
    const url=new URL(base);url.searchParams.set('agentId',project.agentId);url.searchParams.set('projectId',project.id);
    const online=registry.list().some(agent=>agent.id===project.agentId&&agent.online);
    keyboard.webApp(`${project.name} · ${project.agentId}${online?'':' · offline'}`.slice(0,100),url.href).row();
   }
   if(page>0)keyboard.text('‹ Sebelumnya','mp:'+(page-1));if(page+1<pages)keyboard.text('Berikutnya ›','mp:'+(page+1));
   await ctx.reply(`Pilih project untuk membuka terminal, Dad.\nHalaman ${page+1}/${pages}`,{reply_markup:keyboard});
  }catch{await ctx.reply('Daftar project belum dapat dibaca. Coba /projects kembali, Dad.');}
 }
 bot.command('projects',ctx=>show(ctx));
 bot.callbackQuery(/^mp:(\d{1,5})$/,async ctx=>{await ctx.answerCallbackQuery();await show(ctx,Number(ctx.match[1]));});
 return show;
}
