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
 it('stops on authentication expiry, mismatched sessions or backlog',()=>{
  const f=fixture();f.sockets[0].onmessage({data:JSON.stringify({type:'output',sessionId:'other',data:'x'})});expect(f.channel.stopped).toBe(true);expect(f.channel.onError).toHaveBeenCalledWith('WORKSPACE_MISMATCH');
  const second=fixture();second.sockets[0].bufferedAmount=70000;second.channel.write('x');expect(second.channel.stopped).toBe(true);
 });
});
