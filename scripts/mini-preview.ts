import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
// UI/proxy only. Never starts polling Telegram, recovers tasks, or opens MySQL.
const backend=new URL(process.env.MINI_PREVIEW_BACKEND??'https://arkad.akunbox.cloud');
if(backend.protocol!=='https:'||backend.username||backend.password||backend.pathname!=='/')throw new Error('HTTPS_BACKEND_ORIGIN_REQUIRED');
const port=Number(process.env.MINI_PREVIEW_PORT??4010);
const ui=new URL('../apps/controller/ui/mini/',import.meta.url);
const assets:Record<string,[string,string]>={'/mini-app':['index.html','text/html'],'/mini-app/':['index.html','text/html'],'/mini-app/app.js':['app.js','text/javascript'],'/mini-app/style.css':['style.css','text/css']};
const server=createServer(async(req,res)=>{
  try {
    const url=new URL(req.url??'/',`http://127.0.0.1:${port}`);
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    if(url.pathname==='/'){res.writeHead(302,{Location:'/mini-app'});res.end();return;}
    if(url.pathname.startsWith('/mini-api/')) {
      if(!['GET','POST','OPTIONS'].includes(req.method??'')){res.writeHead(405);res.end();return;}
      const chunks:Buffer[]=[];let size=0;for await(const data of req){size+=data.length;if(size>16384){res.writeHead(413);res.end();return;}chunks.push(data);}
      const headers:Record<string,string>={};for(const key of ['authorization','content-type','origin']){const value=req.headers[key];if(typeof value==='string')headers[key]=value;}
      const response=await fetch(new URL(url.pathname+url.search,backend),{method:req.method,headers,signal:AbortSignal.timeout(20000),redirect:'error',...(req.method==='POST'?{body:Buffer.concat(chunks)}:{})});
      res.writeHead(response.status,{'Content-Type':response.headers.get('content-type')??'application/json'});if(response.body)for await(const bytes of response.body as any)res.write(bytes);res.end();return;
    }
    const asset=assets[url.pathname];if(!asset){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':asset[1]});res.end(await readFile(new URL(asset[0],ui)));
  }catch{res.writeHead(502,{'Content-Type':'application/json'});res.end(JSON.stringify({code:'PREVIEW_BACKEND_UNAVAILABLE'}));}
});
server.on('error',(error:NodeJS.ErrnoException)=>{console.error(`MINI_PREVIEW_LISTEN_FAILED (${error.code??'UNKNOWN'}). Jalankan dari terminal lokal yang mengizinkan port ${port}.`);process.exitCode=1;});
server.listen(port,'127.0.0.1',()=>console.log(`Mini App preview: http://127.0.0.1:${port}/mini-app (backend ${backend.origin}; no Telegram polling)`));
for(const signal of ['SIGINT','SIGTERM']as const)process.once(signal,()=>server.close());
