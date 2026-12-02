import{probeLoopModel}from'../apps/controller/src/loop-probe.js';
import{config as loadEnv}from'dotenv';
import{DeepInfraLoopModel}from'../apps/controller/src/loop-model.js';
import{DEFAULT_LOOP_FALLBACK_MODEL}from'../apps/controller/src/loop-fallback.js';
import{loopFailure}from'../apps/controller/src/loop-diagnostics.js';
loadEnv({path:process.env.ENV_FILE??'.env'});
const fallback=process.argv.includes('--fallback');
const roundtrip=fallback||process.argv.includes('--roundtrip');
if(!process.env.DEEPINFRA_API_KEY){console.error('LOOP_PROBE: API_KEY_MISSING');process.exitCode=1;}
else try{
 const model=fallback?(process.env.AGENT_LOOP_FALLBACK_MODEL??DEFAULT_LOOP_FALLBACK_MODEL):(process.env.DEEPINFRA_INTENT_MODEL??'Qwen/Qwen3.6-35B-A3B');
 if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:-]{1,160}$/.test(model))throw new Error('MODEL_INVALID');
 const client=new DeepInfraLoopModel(process.env.DEEPINFRA_API_KEY,model);
 const result=await probeLoopModel(client,roundtrip);
 console.log(JSON.stringify({model,...result}));
 if(!result.toolCallingReady||roundtrip&&!result.roundTripReady)process.exitCode=1;
}catch(error){const failure=loopFailure(error);console.error('LOOP_PROBE: '+failure.code+(failure.osCode?' ('+failure.osCode+')':'')+'. No tool executed; raw error/credentials omitted.');process.exitCode=1;}
