// A channel belongs to one immutable workspace/session. Unsent/uncertain input is never replayed.
const encoder=new TextEncoder(),INPUT_WINDOW=16384,INPUT_PACKETS=32,STALL_MS=15000;
function takeChunk(text,maxBytes){let bytes=0,end=0;for(const char of text){const size=encoder.encode(char).length;if(bytes+size>maxBytes)break;bytes+=size;end+=char.length;}return{text:text.slice(0,end),rest:text.slice(end),bytes};}
export class TerminalChannel {
  constructor({sessionId,token,url,onState,onOutput,onError,onLatency,flowControl=false,Socket=globalThis.WebSocket}) {
    Object.assign(this,{sessionId,token,url,onState,onOutput,onError,onLatency,flowControl,Socket});
    this.stopped=false;this.ready=false;this.sequence=0;this.pending='';this.sent=new Map();this.sentBytes=0;this.retries=0;this.rendered=new Set();this.outputAck=0;this.outputAckSent=0;
  }
  connect(){
    if(this.stopped)return;
    const ws=new this.Socket(this.url);this.socket=ws;this.ready=false;this.sequence=0;this.clearInput();this.rendered.clear();this.outputAck=0;this.outputAckSent=0;this.lastResize='';this.pendingResize=undefined;this.pendingReady=undefined;this.onState('connecting');
    ws.onopen=()=>{if(this.socket!==ws||this.stopped)return;ws.send(JSON.stringify({type:'auth',token:this.token,sessionId:this.sessionId,...(this.flowControl?{flowControl:true}:{})}));};
    ws.onmessage=event=>{
      if(this.socket!==ws||this.stopped)return;
      let message;try{message=JSON.parse(event.data);}catch{this.fail('TERMINAL_INVALID_FRAME');return;}
      if(message.sessionId&&message.sessionId!==this.sessionId){this.fail('WORKSPACE_MISMATCH');return;}
      if(message.type==='state'){
        if(message.status==='ready'){if(message.readyAfter>this.outputAck){this.ready=false;this.pendingReady=message;this.onState('replaying');}else this.becomeReady(message);}
        else{this.ready=false;this.onState(message.status,message);if(['closed','replaced','interrupted'].includes(message.status))this.stop();}
      }else if(message.type==='output'){
        let acknowledged=false;
        const done=()=>{
          if(acknowledged||this.socket!==ws||this.stopped)return;acknowledged=true;
          if(Number.isSafeInteger(message.sequence)&&message.sequence>0){this.rendered.add(message.sequence);while(this.rendered.delete(this.outputAck+1))this.outputAck++;this.flushControls();if(this.pendingReady&&this.outputAck>=this.pendingReady.readyAfter)this.becomeReady(this.pendingReady);}
        };
        try{this.onOutput(message.data,done);if(!message.sequence)done();}catch{this.fail('TERMINAL_RENDER_FAILED');}
      }else if(message.type==='ack'){
        const item=this.sent.get(message.sequence);if(item){this.onLatency?.(Math.round(performance.now()-item.at));this.sentBytes-=item.bytes;this.sent.delete(message.sequence);this.armAckTimer();this.flush();}
      }else if(message.type==='error'){
        if(message.code==='SESSION_BUSY'){this.onError(message.code);ws.close();}else this.fail(message.code);
      }
    };
    ws.onerror=()=>{};
    ws.onclose=event=>{
      if(this.socket!==ws||this.stopped)return;
      const uncertain=this.sent.size>0;this.ready=false;this.clearInput();this.onState('disconnected');if(uncertain)this.onError('TERMINAL_INPUT_UNCONFIRMED');
      if([4401,4403,4409,1008].includes(event.code)){this.fail(event.code===4401?'MINI_AUTH_REQUIRED':event.code===4409?'TERMINAL_VIEW_REPLACED':'TERMINAL_RECONNECT_REQUIRED');return;}
      if(++this.retries>5){this.fail('TERMINAL_RECONNECT_REQUIRED');return;}
      this.reconnectTimer=setTimeout(()=>this.connect(),Math.min(3000,400*this.retries));
    };
  }
  becomeReady(message){this.pendingReady=undefined;this.ready=true;this.retries=0;this.onState('ready',message);this.flushControls();}
  input(data){
    if(!this.ready||this.stopped)return false;
    if(encoder.encode(this.pending+data).length>65536){this.fail('TERMINAL_INPUT_QUEUE_FULL');return false;}
    this.pending+=data;if(!this.inputTimer)this.inputTimer=setTimeout(()=>{this.inputTimer=undefined;this.flush();},0);return true;
  }
  flush(){
    clearTimeout(this.inputTimer);this.inputTimer=undefined;if(!this.ready||this.stopped)return;
    if(this.socket?.readyState!==1)return;
    this.flushControls();
    while(this.pending&&this.sent.size<INPUT_PACKETS&&this.sentBytes<INPUT_WINDOW){
      if(this.socket.bufferedAmount>65536){this.deferDrain();return;}
      const chunk=takeChunk(this.pending,Math.min(2048,INPUT_WINDOW-this.sentBytes));if(!chunk.bytes)return;
      const sequence=++this.sequence;this.sent.set(sequence,{at:performance.now(),bytes:chunk.bytes});this.sentBytes+=chunk.bytes;this.pending=chunk.rest;
      try{this.socket.send(JSON.stringify({type:'input',sequence,data:chunk.text}));}catch{this.fail('TERMINAL_INPUT_UNCONFIRMED');return;}
      this.armAckTimer();
    }
  }
  // Compatibility helper for tests/consumers: queued rather than disconnecting on transient pressure.
  write(data){if(!this.input(data))return false;this.flush();return !this.stopped;}
  armAckTimer(){
    clearTimeout(this.ackTimer);this.ackTimer=undefined;const oldest=this.sent.values().next().value;if(!oldest)return;
    this.ackTimer=setTimeout(()=>{this.ackTimer=undefined;const item=this.sent.values().next().value;if(item&&performance.now()-item.at>=STALL_MS)this.fail('TERMINAL_INPUT_ACK_TIMEOUT');else this.armAckTimer();},Math.max(1,STALL_MS-(performance.now()-oldest.at)));
  }
  deferDrain(){
    if(this.drainTimer||this.stopped)return;this.blockedAt??=performance.now();
    if(performance.now()-this.blockedAt>=STALL_MS){this.fail('TERMINAL_BROWSER_SEND_STALLED');return;}
    this.drainTimer=setTimeout(()=>{this.drainTimer=undefined;this.flushControls();this.flush();},10);
  }
  flushControls(){
    if(this.stopped||this.socket?.readyState!==1)return;
    if(this.socket.bufferedAmount>65536){this.deferDrain();return;}this.blockedAt=undefined;
    try{
      if(this.outputAck>this.outputAckSent){this.socket.send(JSON.stringify({type:'output.ack',sequence:this.outputAck}));this.outputAckSent=this.outputAck;}
      if(this.pendingResize&&this.ready){const value=this.pendingResize;this.pendingResize=undefined;this.socket.send(JSON.stringify(value));this.lastResize=value.cols+':'+value.rows;}
    }catch{this.fail('TERMINAL_BROWSER_WRITE_FAILED');}
  }
  resize(cols,rows){if(!this.ready||this.stopped||this.lastResize===cols+':'+rows)return;this.pendingResize={type:'resize',cols,rows};clearTimeout(this.resizeTimer);this.resizeTimer=setTimeout(()=>this.flushControls(),0);}
  closeTerminal(){if(this.ready&&!this.stopped&&this.socket?.readyState===1){this.pending='';this.socket.send(JSON.stringify({type:'close'}));}}
  clearInput(){for(const name of ['inputTimer','ackTimer','drainTimer','resizeTimer']){clearTimeout(this[name]);this[name]=undefined;}this.pending='';this.sent.clear();this.sentBytes=0;this.blockedAt=undefined;}
  fail(code){this.stop();this.onState('blocked');this.onError(code);}
  stop(){this.stopped=true;this.ready=false;this.clearInput();clearTimeout(this.reconnectTimer);this.socket?.close();}
}
