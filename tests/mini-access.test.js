import {describe,it,expect,vi} from 'vitest';
import {SessionAccess} from '../apps/controller/ui/mini/session-access.js';
const reply=(status,value)=>({ok:status>=200&&status<300,status,json:async()=>value});
describe('automatic Mini App authentication',()=>{
 it('resumes with a private renewal cookie even when Telegram init data is stale',async()=>{
  const fetcher=vi.fn(async path=>path.endsWith('/auth/renew')?reply(200,{token:'renewed'}):reply(200,{projects:[]})),onState=vi.fn();const access=new SessionAccess({fetcher,initData:()=>'',onState});expect(await access.request('state')).toEqual({projects:[]});expect(fetcher.mock.calls[0][1].credentials).toBe('include');expect(fetcher).toHaveBeenCalledTimes(2);expect(onState).toHaveBeenLastCalledWith('ready');
 });
 it('authenticates the Telegram owner automatically on first use and never asks for a password',async()=>{
  const fetcher=vi.fn(async(path,options)=>path.endsWith('/auth/renew')?reply(401,{}):reply(200,{token:'owner'})),access=new SessionAccess({fetcher,initData:()=> 'signed-init-data'});await access.authorize();expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({initData:'signed-init-data'});expect(access.token).toBe('owner');
 });
 it('single-flights expired-token renewal and retries only requests explicitly rejected as unauthorized',async()=>{
  let renew=0;const mutations=[];const fetcher=vi.fn(async(path,options)=>{if(path.endsWith('/auth/renew')){renew++;await new Promise(resolve=>setTimeout(resolve,10));return reply(200,{token:'new'});}if(options.headers.Authorization==='Bearer old')return reply(401,{});mutations.push(options.body);return reply(200,{ok:true});});const access=new SessionAccess({fetcher});access.token='old';await Promise.all([access.request('command',{id:'same-request'}),access.request('state')]);expect(renew).toBe(1);expect(mutations.filter(Boolean)).toEqual([JSON.stringify({id:'same-request'})]);
 });
 it('preserves an uncertain mutation after network loss without retrying it',async()=>{
  const fetcher=vi.fn(async()=>{throw new TypeError('network down');}),access=new SessionAccess({fetcher});access.token='current';await expect(access.request('command',{id:'one'})).rejects.toThrow();expect(fetcher).toHaveBeenCalledOnce();
 });
 it('shows inline Telegram reopening when neither cookie nor fresh Telegram authorization is usable',async()=>{
  const onState=vi.fn(),access=new SessionAccess({fetcher:async()=>reply(401,{}),initData:()=> 'stale',onState});await expect(access.authorize()).rejects.toThrow('TELEGRAM_REOPEN_REQUIRED');expect(onState).toHaveBeenLastCalledWith('reopen');
 });
 it('keeps offline recovery distinct from expired authorization',async()=>{
  const onState=vi.fn(),access=new SessionAccess({fetcher:async()=>{throw new TypeError('offline');},onState});await expect(access.authorize()).rejects.toThrow();expect(onState).toHaveBeenLastCalledWith('offline');
 });
});
