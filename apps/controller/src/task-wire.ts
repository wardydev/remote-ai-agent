import type { ScriptTask } from '@remote/protocol';
// Voice provenance belongs to Controller persistence/audit. Agent executes the
// same registered operation as text, so keep its execution contract unchanged.
export function taskForAgent(task:ScriptTask):ScriptTask {
 if(!task.payload.inputSource&&!task.payload.voiceMessageId)return task;
 // Do not rewrite an already signed payload. New direct script tasks have no
 // approval; legacy non-voice approvals retain their original binding.
 if(task.approval)throw new Error('SIGNED_VOICE_PAYLOAD');
 const {inputSource:_source,voiceMessageId:_voice,...payload}=task.payload;
 return {...task,payload};
}
