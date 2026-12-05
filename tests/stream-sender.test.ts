import{describe,it,expect,vi,afterEach}from'vitest';
import{StreamSender}from'../packages/protocol/src/stream-sender.js';
afterEach(()=>vi.useRealTimers());
describe('bounded callback-driven WebSocket writer',()=>{
 it('sends a full 128 KiB history without bursting 180 KiB into the TLS buffer',async()=>{
  const sent:string[]=[],callbacks:Array<()=>void>=[],fault=vi.fn();
  const socket={readyState:1,bufferedAmount:0,send:vi.fn((data:string,done:()=>void)=>{socket.bufferedAmount+=Buffer.byteLength(data);sent.push(data);callbacks.push(()=>{socket.bufferedAmount=0;done();});})};
  const writer=new StreamSender(()=>socket,fault),data=Buffer.alloc(4096).toString('base64');
  for(let i=0;i<32;i++)writer.enqueue({type:'output',i,data});expect(sent).toHaveLength(1);
  for(let i=0;i<32;i++){expect(socket.bufferedAmount).toBeLessThan(65536);callbacks.shift()!();await Promise.resolve();}
  expect(sent).toHaveLength(32);expect(sent.map(value=>JSON.parse(value).i)).toEqual(Array.from({length:32},(_,i)=>i));expect(fault).not.toHaveBeenCalled();writer.stop();
 });
 it('waits for shared transport pressure to drain and prioritizes input ACK over queued history',async()=>{
  vi.useFakeTimers();const sent:any[]=[],fault=vi.fn(),socket={readyState:1,bufferedAmount:90000,send:(value:string,done:()=>void)=>{sent.push(JSON.parse(value));done();}};
  const writer=new StreamSender(()=>socket,fault);writer.enqueue({type:'output'});writer.enqueue({type:'ack'},{urgent:true});expect(sent).toHaveLength(0);socket.bufferedAmount=0;await vi.advanceTimersByTimeAsync(11);
  expect(sent.map(item=>item.type)).toEqual(['ack','output']);expect(fault).not.toHaveBeenCalled();writer.stop();
 });
 it('bounds memory and reports only queue metrics on permanent stalls',()=>{
  vi.useFakeTimers();const fault=vi.fn(),socket={readyState:1,bufferedAmount:90000,send:vi.fn()};
  const writer=new StreamSender(()=>socket,fault,{maxQueuedBytes:100,highWater:65536,stallMs:50});writer.enqueue({text:'private output'});vi.advanceTimersByTime(60);expect(fault).toHaveBeenCalledWith({reason:'SEND_STALLED',queuedBytes:25,bufferedBytes:90000});expect(JSON.stringify(fault.mock.calls)).not.toContain('private output');
 });
 it('does not write queued data or retry after disconnect',()=>{
  vi.useFakeTimers();const fault=vi.fn(),socket={readyState:1,bufferedAmount:90000,send:vi.fn()};const writer=new StreamSender(()=>socket,fault);writer.enqueue({private:'old session'});writer.stop();socket.bufferedAmount=0;vi.advanceTimersByTime(1000);expect(socket.send).not.toHaveBeenCalled();expect(fault).not.toHaveBeenCalled();
 });
});
