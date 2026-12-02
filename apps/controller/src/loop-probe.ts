import{loopTools,type LoopMessage,type LoopModel}from'./loop-model.js';
/** Synthetic tool round trip only: no RPC, shell, project read, or production service. */
export async function probeLoopModel(client:LoopModel,roundtrip:boolean){
 const messages:LoopMessage[]=[{role:'system',content:'Compatibility test only. First call files with operation list_files and query semrush. Do not answer with prose before calling. After receiving the synthetic tool result, answer briefly including the file path from it. No real tools will be executed.'},{role:'user',content:'Find the Semrush source filenames.'}];
 const result=await client.turn(messages,loopTools,new AbortController().signal);
 let ready=false;try{const args=JSON.parse(result.call?.arguments??'null');ready=result.call?.name==='files'&&args?.operation==='list_files'&&args?.query==='semrush';}catch{}
 let roundTripReady:boolean|undefined;
 if(ready&&roundtrip){
  const call=result.call!;
  messages.push({role:'assistant',content:null,tool_calls:[{id:call.id,type:'function',function:{name:call.name,arguments:call.arguments}}]},{role:'tool',tool_call_id:call.id,content:JSON.stringify({ok:true,code:'OK',text:'app/check/semrush.js (synthetic fixture; not a real project read)'})});
  const final=await client.turn(messages,loopTools,new AbortController().signal);
  roundTripReady=!!final.text?.includes('app/check/semrush.js')&&!final.call;
 }
 return{toolCallingReady:ready,...(roundtrip?{roundTripReady:roundTripReady??false}:{}),noToolExecuted:true};
}
