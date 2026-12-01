import{describe,it,expect,vi}from'vitest';import{updateTopics,memoryContext,MySqlConversationMemory,type MemoryState}from'../apps/controller/src/conversation-memory.js';import type{Pool}from'mysql2/promise';
const fresh=():MemoryState=>({topics:[],summary:'',summaryVersion:0});
describe('project conversation memory',()=>{
 it('keeps the PNGTree discussion when operational interjections occur, and resumes it with exact parameters',()=>{
  let state=updateTopics(fresh(),'periksa service login pngtree dengan id 1942 gunakan browser konfig test-browser','api');
  expect(state.topics[0]).toMatchObject({name:'pngtree',ids:['1942'],browser:'test-browser'});
  state=updateTopics(state,'cek log bot login sebentar','bot-login');state=updateTopics(state,'stop api','api');expect(state.active).toBe('pngtree');
  state=updateTopics(state,'lanjut pngtree tadi','api');expect(state.topics.find(t=>t.name==='pngtree')?.browser).toBe('test-browser');
  state=updateTopics(state,'ganti ID jadi 1943','api');expect(state.topics.find(t=>t.name==='pngtree')?.ids).toEqual(['1943']);
 });
 it('keeps different topics and corrects only the selected one, never synthesizing approval',()=>{
  let state=updateTopics(fresh(),'service pngtree ID 1942 browser test-browser','api',undefined,1);state=updateTopics(state,'service canva ID 17','api',undefined,2);state=updateTopics(state,'lanjut pngtree','api',undefined,3);
  expect(state.active).toBe('pngtree');expect(state.topics.find(t=>t.name==='canva')?.ids).toEqual(['17']);expect(JSON.stringify(state)).not.toMatch(/approved|approval|permission/);
 });
 it('bounds valid JSON context and retains exact structured parameters despite long history',()=>{
  const state=updateTopics(fresh(),'service pngtree ID 0001942 browser test-browser','api');state.summary='x'.repeat(1800);
  const context=memoryContext({version:20,state,recent:Array.from({length:12},()=>({role:'user',text:'y'.repeat(2000)}))});expect(Buffer.byteLength(context)).toBeLessThanOrEqual(4000);expect(JSON.parse(context).topic.ids).toEqual(['0001942']);
 });
 it('scopes SQL reads to owner/agent/project and restores state with a new store instance',async()=>{
  const state=updateTopics(fresh(),'service pngtree ID 1942','api');const execute=vi.fn(async(sql:string,_args:unknown[])=>sql.includes('state_json')?[[{version:3,state_json:JSON.stringify(state)}],[]]:[[{role:'user',body:'cek pngtree'}],[]]);const pool={execute}as unknown as Pool;
  const view=await new MySqlConversationMemory(pool).read('123','rdp-01','bot-check');expect(view.state.active).toBe('pngtree');for(const call of execute.mock.calls)expect(call[1]).toEqual(['123','rdp-01','bot-check']);
 });
 it('does not overwrite a concurrently updated topic when storing a compacted summary',async()=>{
  const state=updateTopics(fresh(),'service pngtree ID 1942','api');const execute=vi.fn(async(sql:string,_args:unknown[])=>sql.startsWith('SELECT version')?[[{version:20,state_json:state}],[]]:sql.includes('SELECT role,body')?[Array.from({length:20},()=>({role:'user',body:'older discussion'})),[]]:[{affectedRows:0},[]]);
  const memory=new MySqlConversationMemory({execute}as unknown as Pool);await memory.compact('123','rdp-01','bot-check',async()=> 'PNGTree belum dijalankan.');const update=execute.mock.calls.find(([sql])=>sql.startsWith('UPDATE'));expect(update?.[0]).toContain('AND version=?');expect(update?.[1]?.at(-1)).toBe(20);
 });
});
