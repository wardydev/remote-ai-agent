import {describe,it,expect} from 'vitest';
import {backendContext} from '../apps/agent/src/backend-context.js';
const connection={id:'rently-backend',name:'Rently backend',origin:'https://rently.example.test',entryPath:'/admin',purpose:'Rental reports and service IDs',expiresAt:'2030-01-01T00:00:00.000Z'};
function metadata(context:string){return JSON.parse(context.split('\n')[1]!);}
describe('per-turn backend metadata',()=>{
 it('makes project connection discovery explicit without requiring Dad to name internal actions',()=>{
  const context=backendContext('rently-bot',[connection]);expect(metadata(context)).toMatchObject({activeProject:'rently-bot',status:'available',connections:[{id:'rently-backend',origin:connection.origin,entryPath:'/admin',expired:false}]});
  for(const hint of ['backend.list','backend.request','CODEX_SANDBOX_NETWORK_DISABLED','does not inherit','timezone'])expect(context).toContain(hint);
 });
 it('serializes only public metadata and redacts credential-like URL parameters',()=>{
  const value={...connection,entryPath:'/admin?access_token=private-value',cookie:'session=secret-cookie',data:'encrypted-cookie',version:'private-vault-version',credentialId:'private-reference',navigation:[{path:'/reports?token=private-navigation',description:'Daily report'}]};
  const context=backendContext('rently-bot',[value]);for(const secret of ['private-value','secret-cookie','encrypted-cookie','private-vault-version','private-reference','private-navigation'])expect(context).not.toContain(secret);
 });
 it('marks expired connections and bounded metadata without inventing remote login status',()=>{
  const connections=Array.from({length:20},(_,i)=>({...connection,id:'connection-'+i,purpose:'x'.repeat(500),navigation:Array.from({length:10},()=>({path:'/reports/'+('a'.repeat(1000)),description:'x'.repeat(300)}))}));
  const context=backendContext('demo',connections);expect(Buffer.byteLength(context)).toBeLessThan(15000);expect(metadata(context).omitted).toBeGreaterThan(0);expect(metadata(backendContext('demo',[connection],true,Date.parse('2031-01-01'))).connections[0].expired).toBe(true);
 });
 it('distinguishes no configured connection from unavailable metadata',()=>{
  expect(metadata(backendContext('demo',[]))).toMatchObject({status:'available',connections:[]});expect(metadata(backendContext('demo',[],false))).toMatchObject({status:'unavailable',connections:[]});
 });
});
