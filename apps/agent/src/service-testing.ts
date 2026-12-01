import { type ScriptTask, type TaskResult } from '@remote/protocol';
import type { ScriptRegistry } from './script-registry.js';
import type { CredentialVault } from './credential-vault.js';
export async function testService(task:ScriptTask,registry:ScriptRegistry,vault:CredentialVault,request:typeof fetch=fetch):Promise<TaskResult>{
  const test=registry.project(task.payload.projectId)?.serviceTests.find(test=>test.id===task.payload.testId&&test.scriptId===task.payload.scriptId);
  if(!test)return {code:'POLICY_DENIED'};
  let requested=false;
  let cookie='';
  try{
    if(task.payload.credentialId)cookie=await vault.get(task.payload.projectId,task.payload.credentialId,task.payload.credentialVersion!,new URL(test.url).origin);
    if(Date.parse(task.expiresAt)<=Date.now())return {code:'EXPIRED'};
    const headers:Record<string,string>={Accept:'application/json'};let body: string|undefined;
    if(test.method==='POST'){headers['Content-Type']='application/json';body=JSON.stringify({...test.body,...(cookie&&test.cookiePlacement==='json'?{[test.cookieField]:cookie}:{})});}
    if(cookie&&test.cookiePlacement==='header')headers.Cookie=cookie;
    requested=true;
    const started=Date.now();const response=await request(test.url,{method:test.method,headers,body,redirect:'manual',signal:AbortSignal.timeout(Math.max(1,Math.min(30000,Date.parse(task.expiresAt)-Date.now())))});
    // No automatic redirects/retries. Response headers/cookie jars are never exported.
    const reader=response.body?.getReader();let bytes=0;let limited=false;const chunks:Uint8Array[]=[];
    try{if(reader)while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>16384){limited=true;break;}chunks.push(part.value);}}finally{await reader?.cancel().catch(()=>{});}
    // Publish only recognized status values/booleans. Arbitrary string fields
    // can echo credentials in transformed formats and are deliberately omitted.
    let preview='';let data:any;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));const safe:Record<string,unknown>={};for(const key of ['success','premium','active'])if(typeof data?.[key]==='boolean')safe[key]=data[key];if(['ok','success','failed','error','premium','free','active','inactive'].includes(data?.status))safe.status=data.status;preview=JSON.stringify(safe);}catch{}
    const assertions=test.assertions.map(assertion=>{let actual:unknown=data;for(const part of assertion.path.split('.'))actual=actual&&typeof actual==='object'&&Object.hasOwn(actual,part)?(actual as Record<string,unknown>)[part]:undefined;return {path:assertion.path,expected:assertion.equals,observed:typeof actual==='boolean'||['ok','success','failed','error','premium','free','active','inactive'].includes(actual as string)?String(actual):'tidak ditampilkan/tidak tersedia',matched:actual===assertion.equals};});
    const pass=response.status===test.expectedStatus&&!limited&&assertions.every(assertion=>assertion.matched);
    return {code:'SERVICE_TEST_COMPLETED',testPassed:pass,text:[`Pengujian: ${test.name}`,`HTTP: ${response.status}; ekspektasi ${test.expectedStatus}`,`Durasi: ${Date.now()-started} ms`, `Hasil: ${pass?'sesuai HTTP dan assertion terdaftar':'belum sesuai / respons terlalu besar'}`, ...assertions.map(assertion=>'Assertion '+assertion.path+': '+(assertion.matched?'sesuai':'tidak sesuai / field tidak tersedia')+'; observasi '+assertion.observed+'; ekspektasi '+String(assertion.expected)),limited?'Respons dibatasi 16 KiB.':'',preview,'Status HTTP saja tidak membuktikan akun premium atau login berhasil. Cookie dan respons mentah tidak dikirim.'].filter(Boolean).join('\n').slice(0,2200)};
  }catch{return {code:'WORKFLOW_FAILED',...(requested?{processStatus:'unknown' as const}:{}),text:requested?'Request sudah dimulai tetapi hasilnya belum pasti. Periksa dampak pada service sebelum menutup status unknown atau meminta pengujian baru. Tidak diulang otomatis.':'Credential/version/expiry atau endpoint belum siap; request belum dikirim. Raw error tidak dikirim.'};}
}
