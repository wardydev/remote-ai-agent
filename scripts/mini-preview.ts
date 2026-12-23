import{miniAssets}from'../apps/controller/src/mini-assets.js';
import {WebSocket,WebSocketServer}from'ws';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
// UI/proxy only. Never starts polling Telegram, recovers tasks, or opens MySQL.
const backend=new URL(process.env.MINI_PREVIEW_BACKEND??'https://arkad.akunbox.cloud');
if(backend.protocol!=='https:'||backend.username||backend.password||backend.pathname!=='/')throw new Error('HTTPS_BACKEND_ORIGIN_REQUIRED');
const port=Number(process.env.MINI_PREVIEW_PORT??4010);
const assets=miniAssets();
const server=createServer(async(req,res)=>{
  try {
    const url=new URL(req.url??'/',`http://127.0.0.1:${port}`);
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    if(url.pathname==='/'){res.writeHead(302,{Location:'/mini-app'});res.end();return;}
    if(url.pathname.startsWith('/mini-api/')) {
      if(!['GET','POST','OPTIONS'].includes(req.method??'')){res.writeHead(405);res.end();return;}
      const chunks:Buffer[]=[];let size=0;for await(const data of req){size+=data.length;if(size>16384){res.writeHead(413);res.end();return;}chunks.push(data);}
      const headers:Record<string,string>={};for(const key of ['authorization','content-type','origin','cookie']){const value=req.headers[key];if(typeof value==='string')headers[key]=value;}
      const response=await fetch(new URL(url.pathname+url.search,backend),{method:req.method,headers,signal:AbortSignal.timeout(20000),redirect:'error',...(req.method==='POST'?{body:Buffer.concat(chunks)}:{})});
      res.writeHead(response.status,{'Content-Type':response.headers.get('content-type')??'application/json',...(response.headers.getSetCookie().length?{'Set-Cookie':response.headers.getSetCookie()}:{})});if(response.body)for await(const bytes of response.body as any)res.write(bytes);res.end();return;
    }
    const asset=assets[url.pathname];if(!asset){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':asset.type});res.end(await readFile(asset.file));
  }catch{res.writeHead(502,{'Content-Type':'application/json'});res.end(JSON.stringify({code:'PREVIEW_BACKEND_UNAVAILABLE'}));}
});
const wss=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false});
server.on('upgrade',(request,socket,head)=>{
  if(request.url!=='/mini-api/terminal'||!request.headers.origin||wss.clients.size>=16){socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;}
  wss.handleUpgrade(request,socket,head,client=>{
    const target=new URL('/mini-api/terminal',backend);target.protocol='wss:';
    const upstream=new WebSocket(target,{origin:request.headers.origin,maxPayload:16384,perMessageDeflate:false,handshakeTimeout:10000});const pending:Array<{bytes:Buffer;binary:boolean}>=[];
    client.on('error',()=>{});upstream.on('error',()=>{client.close(1012,'Preview backend unavailable');});
    client.on('message',(bytes,binary)=>{if(upstream.readyState===WebSocket.OPEN){if(upstream.bufferedAmount>65536){client.close(1013,'Backpressure');return;}upstream.send(bytes,{binary});}else if(upstream.readyState===WebSocket.CONNECTING&&pending.length<2)pending.push({bytes:Buffer.from(bytes as Buffer),binary});else client.close(1012,'Preview backend unavailable');});
    upstream.on('open',()=>{for(const item of pending)upstream.send(item.bytes,{binary:item.binary});pending.length=0;});
    upstream.on('message',(bytes,binary)=>{if(client.readyState===WebSocket.OPEN&&client.bufferedAmount<131072)client.send(bytes,{binary});else upstream.close();});
    client.on('close',()=>upstream.close());upstream.on('close',()=>client.close());
  });
});
server.on('error',(error:NodeJS.ErrnoException)=>{console.error(`MINI_PREVIEW_LISTEN_FAILED (${error.code??'UNKNOWN'}). Jalankan dari terminal lokal yang mengizinkan port ${port}.`);process.exitCode=1;});
server.listen(port,'127.0.0.1',()=>console.log(`Mini App preview: http://127.0.0.1:${port}/mini-app (backend ${backend.origin}; no Telegram polling)`));
for(const signal of ['SIGINT','SIGTERM']as const)process.once(signal,()=>server.close());
