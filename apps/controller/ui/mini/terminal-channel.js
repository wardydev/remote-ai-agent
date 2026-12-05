// A channel belongs to one immutable workspace/session. Input is never replayed.
export class TerminalChannel {
  constructor({sessionId,token,url,onState,onOutput,onError,onLatency,Socket=globalThis.WebSocket}) {
    Object.assign(this,{sessionId,token,url,onState,onOutput,onError,onLatency,Socket});
    this.stopped=false;this.ready=false;this.sequence=0;this.pending='';this.sent=new Map();this.retries=0;
  }
  connect(){
    if(this.stopped)return;
    const ws=new this.Socket(this.url);this.socket=ws;this.ready=false;this.sequence=0;this.clearInput();this.onState('connecting');
    ws.onopen=()=>{if(this.socket!==ws||this.stopped)return;ws.send(JSON.stringify({type:'auth',token:this.token,sessionId:this.sessionId}));};
    ws.onmessage=event=>{
      if(this.socket!==ws||this.stopped)return;
      let message;try{message=JSON.parse(event.data);}catch{this.stop();this.onError('TERMINAL_INVALID_FRAME');return;}
      if(message.sessionId&&message.sessionId!==this.sessionId){this.stop();this.onError('WORKSPACE_MISMATCH');return;}
      if(message.type==='state'){
        if(message.status==='ready'){this.ready=true;this.retries=0;this.onState('ready',message);}
        else{this.ready=false;this.onState(message.status,message);if(['closed','replaced','interrupted'].includes(message.status))this.stop();}
      }else if(message.type==='output')this.onOutput(message.data);
      else if(message.type==='ack'){const at=this.sent.get(message.sequence);if(at!==undefined){this.onLatency?.(Math.round(performance.now()-at));this.sent.delete(message.sequence);}}
      else if(message.type==='error'){
        this.onError(message.code);
        if(message.code==='SESSION_BUSY'){ws.close();}else this.stop();
      }
    };
    ws.onerror=()=>{};
    ws.onclose=event=>{
      if(this.socket!==ws||this.stopped)return;
      this.ready=false;this.clearInput();this.onState('disconnected');
      if([4401,4403,4409,1008].includes(event.code)){this.stop();this.onError(event.code===4401?'MINI_AUTH_REQUIRED':'TERMINAL_RECONNECT_REQUIRED');return;}
      if(++this.retries>5){this.stop();this.onError('TERMINAL_RECONNECT_REQUIRED');return;}
      // Reattach only. Old input and commands are never sent again.
      this.reconnectTimer=setTimeout(()=>this.connect(),Math.min(3000,400*this.retries));
    };
  }
  input(data){
    if(!this.ready||this.stopped)return false;
    if(new TextEncoder().encode(this.pending+data).length>65536){this.stop();this.onError('TERMINAL_BACKPRESSURE');return false;}
    this.pending+=data;if(!this.inputTimer)this.inputTimer=setTimeout(()=>this.flush(),8);return true;
  }
  flush(){
    clearTimeout(this.inputTimer);this.inputTimer=undefined;
    if(!this.ready||this.stopped){this.pending='';return;}
    const text=this.pending;this.pending='';let chunk='',size=0;
    for(const char of text){const bytes=new TextEncoder().encode(char).length;if(size+bytes>4096){if(!this.write(chunk))return;chunk='';size=0;}chunk+=char;size+=bytes;}
    if(chunk)this.write(chunk);
  }
  write(data){
    if(!this.ready||this.socket?.readyState!==1||this.socket.bufferedAmount>65536||this.sent.size>256){this.stop();this.onError('TERMINAL_BACKPRESSURE');return false;}
    const sequence=++this.sequence;this.sent.set(sequence,performance.now());this.socket.send(JSON.stringify({type:'input',sequence,data}));return true;
  }
  resize(cols,rows){if(this.ready&&!this.stopped)this.socket.send(JSON.stringify({type:'resize',cols,rows}));}
  closeTerminal(){if(this.ready&&!this.stopped){this.flush();this.socket.send(JSON.stringify({type:'close'}));}}
  clearInput(){clearTimeout(this.inputTimer);this.inputTimer=undefined;this.pending='';this.sent.clear();}
  stop(){this.stopped=true;this.ready=false;this.clearInput();clearTimeout(this.reconnectTimer);this.socket?.close();}
}
