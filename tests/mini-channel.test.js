import{describe,it,expect,vi,afterEach}from'vitest';
import{TerminalChannel}from'../apps/controller/ui/mini/terminal-channel.js';
afterEach(()=>vi.useRealTimers());
function fixture(){
 const sockets=[];
 class Socket{readyState=1;bufferedAmount=0;sent=[];constructor(){sockets.push(this);}send(value){this.sent.push(JSON.parse(value));}close(){this.readyState=3;this.onclose?.({code:1000});}}
 const events=[];const channel=new TerminalChannel({sessionId:'session-A',token:'private-browser-token',url:'wss://example.test/mini-api/terminal',Socket,onState:(...args)=>events.push(args),onOutput:vi.fn(),onError:vi.fn(),onLatency:vi.fn()});channel.connect();sockets[0].onopen();sockets[0].onmessage({data:JSON.stringify({type:'state',sessionId:'session-A',status:'ready'})});return{channel,sockets,events};
}
describe('realtime terminal client',()=>{
 it('coalesces typing, preserves Unicode and sequence without per-key HTTP round trips',()=>{
  vi.useFakeTimers();const f=fixture();for(const char of 'hello Dad 🌿')f.channel.input(char);expect(f.sockets[0].sent).toHaveLength(1);vi.advanceTimersByTime(9);
  expect(f.sockets[0].sent[1]).toEqual({type:'input',sequence:1,data:'hello Dad 🌿'});f.channel.stop();
 });
 it('never replays pending or unacknowledged keystrokes on reconnect',()=>{
  vi.useFakeTimers();const f=fixture();f.channel.input('old command');vi.advanceTimersByTime(9);f.channel.input('pending command');f.sockets[0].onclose({code:1006});vi.advanceTimersByTime(500);f.sockets[1].onopen();
  expect(f.sockets[1].sent).toEqual([{type:'auth',token:'private-browser-token',sessionId:'session-A'}]);f.channel.stop();
 });
 it('discards old session input after switching views and ignores late frames',()=>{
  vi.useFakeTimers();const f=fixture();f.channel.input('wrong workspace');f.channel.stop();vi.advanceTimersByTime(100);expect(f.sockets[0].sent).toHaveLength(1);
  f.sockets[0].onmessage({data:JSON.stringify({type:'output',data:'private output'})});expect(f.channel.onOutput).not.toHaveBeenCalled();
 });
 it('stops on mismatched sessions but pauses and resumes a temporarily full socket',()=>{
  vi.useFakeTimers();
  const f=fixture();f.sockets[0].onmessage({data:JSON.stringify({type:'output',sessionId:'other',data:'x'})});expect(f.channel.stopped).toBe(true);expect(f.channel.onError).toHaveBeenCalledWith('WORKSPACE_MISMATCH');
  const second=fixture();second.sockets[0].bufferedAmount=70000;second.channel.write('x');expect(second.channel.stopped).toBe(false);expect(second.channel.pending).toBe('x');
  second.sockets[0].bufferedAmount=0;vi.advanceTimersByTime(11);expect(second.sockets[0].sent.at(-1)).toMatchObject({type:'input',sequence:1,data:'x'});second.channel.stop();
 });
 it('limits unacknowledged input and resumes the pending paste on ACK',()=>{
  vi.useFakeTimers();const f=fixture();f.channel.input('a'.repeat(24000));vi.advanceTimersByTime(1);expect(f.channel.sentBytes).toBe(16384);expect(f.channel.pending.length).toBe(7616);expect(f.channel.stopped).toBe(false);
  f.sockets[0].onmessage({data:JSON.stringify({type:'ack',sequence:1})});expect(f.channel.pending.length).toBeLessThan(7616);expect(f.channel.sentBytes).toBeLessThanOrEqual(16384);f.channel.stop();
 });
 it('reports a specific ACK timeout without retrying uncertain input',()=>{
  vi.useFakeTimers();const f=fixture();f.channel.input('unknown');vi.advanceTimersByTime(15002);expect(f.channel.onError).toHaveBeenCalledWith('TERMINAL_INPUT_ACK_TIMEOUT');expect(f.channel.stopped).toBe(true);expect(f.sockets).toHaveLength(1);
 });
 it('acknowledges sequenced output only after its render callback, in contiguous order',()=>{
  const f=fixture(),callbacks=[];f.channel.onOutput=(_data,done)=>callbacks.push(done);
  for(const sequence of [1,2])f.sockets[0].onmessage({data:JSON.stringify({type:'output',sessionId:'session-A',sequence,data:'aGk='})});
  expect(f.sockets[0].sent.filter(m=>m.type==='output.ack')).toHaveLength(0);callbacks[1]();expect(f.sockets[0].sent.filter(m=>m.type==='output.ack')).toHaveLength(0);callbacks[0]();
  expect(f.sockets[0].sent.at(-1)).toEqual({type:'output.ack',sequence:2});f.channel.stop();
 });
 it('deduplicates repeated terminal resize without delaying input',()=>{
  vi.useFakeTimers();const f=fixture();f.channel.resize(80,24);f.channel.resize(80,24);f.channel.input('x');vi.advanceTimersByTime(1);f.channel.resize(80,24);vi.advanceTimersByTime(1);
  expect(f.sockets[0].sent.filter(m=>m.type==='resize')).toHaveLength(1);expect(f.sockets[0].sent.some(m=>m.type==='input'&&m.data==='x')).toBe(true);f.channel.stop();
 });
 it('keeps replay input disabled until history is parsed, while still returning render credits',()=>{
  const f=fixture(),callbacks=[];f.channel.onOutput=(_data,done)=>callbacks.push(done);
  f.sockets[0].onmessage({data:JSON.stringify({type:'state',status:'replaying'})});
  f.sockets[0].onmessage({data:JSON.stringify({type:'output',sessionId:'session-A',sequence:1,data:'G1s2bg=='})});
  f.sockets[0].onmessage({data:JSON.stringify({type:'state',status:'ready',readyAfter:1})});
  expect(f.channel.ready).toBe(false);expect(f.channel.input('historical device response')).toBe(false);callbacks[0]();
  expect(f.sockets[0].sent.at(-1)).toEqual({type:'output.ack',sequence:1});expect(f.channel.ready).toBe(true);f.channel.stop();
 });
});
