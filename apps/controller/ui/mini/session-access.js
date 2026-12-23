/** Bearer tokens stay in RAM; renewal uses the private HttpOnly cookie. */
export class SessionAccess{
 constructor({fetcher=globalThis.fetch,initData=()=>'',onState=()=>{}}={}){Object.assign(this,{fetcher:fetcher.bind(globalThis),initData,onState});this.token='';}
 async raw(route,body,token){const response=await this.fetcher('/mini-api/'+route,{credentials:'include',signal:AbortSignal.timeout(40000),method:body===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});let value;try{value=await response.json();}catch{throw new Error('BACKEND_UNAVAILABLE');}return{response,value};}
 async authorize(force=false){if(this.login)return this.login;if(this.token&&!force)return this.token;
  this.login=(async()=>{this.onState('connecting');try{
   let result=await this.raw('auth/renew',{});
   if(result.response.status===401){const initData=this.initData();if(!initData)throw new Error('TELEGRAM_REOPEN_REQUIRED');result=await this.raw('auth',{initData});}
   if(!result.response.ok){if(result.response.status===401)throw new Error('TELEGRAM_REOPEN_REQUIRED');throw new Error(result.value.code||'AUTH_UNAVAILABLE');}
   if(typeof result.value.token!=='string')throw new Error('AUTH_UNAVAILABLE');this.token=result.value.token;this.onState('ready');return this.token;
  }catch(error){this.onState(error.message==='TELEGRAM_REOPEN_REQUIRED'?'reopen':'offline');throw error;}})().finally(()=>{this.login=undefined;});return this.login;
 }
 async request(route,body){let token=await this.authorize(),result=await this.raw(route,body,token);
  if(result.response.status===401){if(this.token===token)this.token='';token=await this.authorize();result=await this.raw(route,body,token);}
  if(!result.response.ok)throw new Error(result.value.code||'REQUEST_FAILED');return result.value;
 }
 async preview(password){const result=await this.raw('auth',{password});if(!result.response.ok)throw new Error('AUTH_UNAVAILABLE');this.token=result.value.token;this.onState('ready');}
}
