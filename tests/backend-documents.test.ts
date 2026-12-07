import {describe,it,expect,afterEach} from 'vitest';
import {BackendDocuments} from '../apps/agent/src/backend-documents.js';
import {backendReadOptionsSchema} from '../packages/protocol/src/index.js';
const stores:BackendDocuments[]=[];afterEach(()=>stores.splice(0).forEach(s=>s.clear()));
function store(options:ConstructorParameters<typeof BackendDocuments>[0]={}){const s=new BackendDocuments(options);stores.push(s);return s;}
const input={projectId:'demo',connectionId:'admin',version:'v1',url:'https://backend.example.test/admin/rentals',status:200,redact:(s:string)=>s};
function read(s:BackendDocuments,id:string,extra:object={}){return s.read('demo','admin','v1',backendReadOptionsSchema.parse({connectionId:'admin',documentId:id,...extra}));}
describe('large backend document reading',()=>{
 it('budgets escaped JSON bytes and preserves Unicode across page boundaries',()=>{
  for(const text of ['租'.repeat(9000),'"\\'.repeat(6000),'😀"\\租'.repeat(6000)]){
   const s=store(),page=s.put({...input,body:text});expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(13000);expect(page.truncated).toBe(true);
   let offset=0,full='',pages=0;for(;;){const chunk=read(s,page.documentId as string,{offset,limit:8000});expect(Buffer.byteLength(JSON.stringify(chunk))).toBeLessThanOrEqual(11000);const body=String(chunk.text);for(const char of body)expect(char.length===2||!(char.charCodeAt(0)>=0xD800&&char.charCodeAt(0)<=0xDFFF)).toBe(true);full+=body;pages++;if(chunk.nextOffset===null)break;expect(Number(chunk.nextOffset)).toBeGreaterThan(offset);offset=Number(chunk.nextOffset);expect(pages).toBeLessThan(100);}
   expect(full).toBe(text);
  }
 });
 it('extracts relevant HTML structure beyond large boilerplate and decodes entities',()=>{
  const s=store(),page=s.put({...input,body:'<html><title>Rental &amp; Report</title><style>'+('x'.repeat(300000))+'</style><body><p>Zona waktu Asia/Jakarta</p><div>'+('noise '.repeat(3000))+'</div><form action="/admin/rentals" method="get"><input name="date" value="2026-12-07"><select name="status"><option value="active">Active</option></select></form><table><caption>Today</caption><tr><th>ID</th><th>Customer</th></tr><tr><td>1942</td><td>Rently &amp; Co</td></tr></table><a rel="next" href="?page=2&amp;date=2026-12-07">Next page</a><script type="application/json">{"reportTimezone":"Asia/Jakarta"}</script></body></html>'});
  expect(page.title).toBe('Rental & Report');expect(page.tableCount).toBe(1);expect(page.formCount).toBe(1);expect(page.linkCount).toBe(1);
  expect(String(read(s,page.documentId as string,{view:'tables'}).text)).toContain('Rently & Co');expect(String(read(s,page.documentId as string,{view:'forms'}).text)).toContain('2026-12-07');expect(String(read(s,page.documentId as string,{view:'links'}).text)).toContain('page=2&date=2026-12-07');
  expect(JSON.stringify(read(s,page.documentId as string,{search:'1942'}))).toContain('Rently & Co');expect(JSON.stringify(read(s,page.documentId as string,{search:'reportTimezone'}))).toContain('Asia/Jakarta');
 });
 it('searches literally without regex interpretation and supports continuing through matches',()=>{
  const s=store(),text=Array.from({length:35},(_,i)=>`Record ${i}: [SPECIAL.*] rental 1942`).join('\n'),page=s.put({...input,body:text});let offset=0,total=0;
  for(;;){const result=read(s,page.documentId as string,{search:'[special.*]',offset});const matches=(result as any).matches;expect(matches.length).toBeLessThanOrEqual(10);total+=matches.length;if(result.nextOffset===null)break;expect(Number(result.nextOffset)).toBeGreaterThan(offset);offset=Number(result.nextOffset);}
  expect(total).toBe(35);expect((read(s,page.documentId as string,{search:'不存在'})as any).matches).toEqual([]);
 });
 it('does not expose reflected or form secrets in any view, including encoded HTML and JSON',()=>{
  const s=store(),secret='private&cookie',redact=(v:string)=>v.split(secret).join('[REDACTED]'),body='<html><head><meta name="csrf-token" content="unknown-meta-secret"></head><body><p>private&#38;cookie</p><a href="/reports?x=private&#38;cookie">Go</a><form><input name="password" value="unknown-password"><input type="hidden" name="_token" value="unknown-csrf"></form><!-- hidden comment --></body></html>',page=s.put({...input,body,redact});
  for(const view of ['text','html','links','tables','forms']){const result=JSON.stringify(read(s,page.documentId as string,{view}));for(const value of [secret,'private&amp;cookie','unknown-meta-secret','unknown-password','unknown-csrf','hidden comment'])expect(result).not.toContain(value);}
  const json=s.put({...input,body:'{"value":"private\\u0026cookie"}',redact});expect(String(read(s,json.documentId as string).text)).not.toContain(secret);
 });
 it('keeps documents scoped to project, connection and credential version',()=>{
  const s=store(),page=s.put({...input,body:'private report'}),args=backendReadOptionsSchema.parse({connectionId:'admin',documentId:page.documentId});
  for(const [project,connection,version]of [['other','admin','v1'],['demo','other','v1'],['demo','admin','v2']])expect(()=>s.read(project!,connection!,version!,args)).toThrow('BACKEND_DOCUMENT_SCOPE_MISMATCH');
  s.invalidate('demo','admin');expect(()=>read(s,page.documentId as string)).toThrow('BACKEND_DOCUMENT_EXPIRED');
 });
 it('expires and evicts cached pages rather than retaining an unbounded history',()=>{
  let now=1000;const s=store({now:()=>now,ttlMs:10000,maxBytes:10000});const first=s.put({...input,body:'a'.repeat(2000)});s.put({...input,body:'b'.repeat(2000)});s.put({...input,body:'c'.repeat(2000)});expect(()=>read(s,first.documentId as string)).toThrow('BACKEND_DOCUMENT_EXPIRED');
  const recent=s.put({...input,body:'recent'});now+=10001;expect(()=>read(s,recent.documentId as string)).toThrow('BACKEND_DOCUMENT_EXPIRED');
 });
 it('returns empty and end-of-document chunks without creating an endless cursor',()=>{
  const s=store(),page=s.put({...input,body:''});expect(read(s,page.documentId as string)).toMatchObject({text:'',nextOffset:null,truncated:false});const short=s.put({...input,body:'short'});expect(read(s,short.documentId as string,{offset:1000})).toMatchObject({text:'',nextOffset:null,truncated:false});
 });
});
