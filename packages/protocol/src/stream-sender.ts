export interface StreamSocket {
  readyState:number;
  bufferedAmount:number;
  send(data:string,callback:(error?:Error)=>void):void;
}
export type StreamFault={reason:'QUEUE_FULL'|'SEND_STALLED'|'WRITE_FAILED'|'SOCKET_CLOSED';queuedBytes:number;bufferedBytes:number};
type Item={data:string;bytes:number;permit?:()=>boolean;onWrite?:()=>void};

/** Bounded, callback-driven writer. A full TLS buffer pauses a channel, not its Agent. */
export class StreamSender {
  private normal:Item[]=[];
  private urgent:Item[]=[];
  private bytes=0;
  private writing=false;
  private stopped=false;
  private timer?:ReturnType<typeof setTimeout>;
  private writeDeadline?:ReturnType<typeof setTimeout>;
  private blockedAt?:number;
  constructor(private readonly socket:()=>StreamSocket|undefined,private readonly fault:(fault:StreamFault)=>void,
    private readonly options={maxQueuedBytes:1048576,highWater:65536,stallMs:15000}){}
  enqueue(value:unknown,options:{urgent?:boolean;permit?:()=>boolean;onWrite?:()=>void}={}):boolean{
    if(this.stopped)return false;
    const data=JSON.stringify(value),bytes=Buffer.byteLength(data);
    if(this.bytes+bytes>this.options.maxQueuedBytes){this.fail('QUEUE_FULL');return false;}
    (options.urgent?this.urgent:this.normal).push({data,bytes,permit:options.permit,onWrite:options.onWrite});this.bytes+=bytes;this.resume();return true;
  }
  resume():void{clearTimeout(this.timer);this.timer=undefined;this.pump();}
  private pump():void{
    if(this.stopped||this.writing)return;
    const queue=this.urgent.length?this.urgent:this.normal,item=queue[0];if(!item){this.blockedAt=undefined;return;}
    const socket=this.socket();if(!socket||socket.readyState!==1){this.fail('SOCKET_CLOSED');return;}
    if(socket.bufferedAmount>=this.options.highWater||item.permit?.()===false){
      this.blockedAt??=Date.now();if(Date.now()-this.blockedAt>=this.options.stallMs){this.fail('SEND_STALLED');return;}
      this.timer=setTimeout(()=>{this.timer=undefined;this.pump();},10);this.timer.unref?.();return;
    }
    this.blockedAt=undefined;queue.shift();this.bytes-=item.bytes;this.writing=true;
    // Do not issue the next send until the current TLS/socket write callback completes.
    this.writeDeadline=setTimeout(()=>this.fail('SEND_STALLED'),this.options.stallMs);this.writeDeadline.unref?.();
    try{item.onWrite?.();socket.send(item.data,error=>{clearTimeout(this.writeDeadline);this.writeDeadline=undefined;this.writing=false;if(this.stopped)return;if(error){this.fail('WRITE_FAILED');return;}queueMicrotask(()=>this.pump());});}
    catch{clearTimeout(this.writeDeadline);this.writeDeadline=undefined;this.writing=false;this.fail('WRITE_FAILED');}
  }
  private fail(reason:StreamFault['reason']):void{if(this.stopped)return;const state={reason,queuedBytes:this.bytes,bufferedBytes:this.socket()?.bufferedAmount??0};this.stop();this.fault(state);}
  stop():void{this.stopped=true;clearTimeout(this.timer);clearTimeout(this.writeDeadline);this.timer=undefined;this.writeDeadline=undefined;this.normal=[];this.urgent=[];this.bytes=0;}
}
