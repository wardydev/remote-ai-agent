import{z}from'zod';
import{LoopDiagnosticError}from'./loop-diagnostics.js';
import type{LoopTurn}from'./loop-model.js';
export const fileArgs=z.object({operation:z.enum(['list_files','search_code','read_file']),query:z.string().max(100).optional(),path:z.string().max(180).optional(),line:z.number().int().min(1).max(100000).default(1)}).strict();
export const processArgs=z.object({action:z.enum(['status','logs']),scriptId:z.string().max(64),lines:z.number().int().min(1).max(100).default(40)}).strict();
export const investigation=z.object({scriptId:z.string().max(64),question:z.string().min(1).max(2000)}).strict();
export const prepare=z.object({kind:z.enum(['start','stop','restart','plan','script-plan','script-run','service-test','code','verify','apply','rollback']),scriptId:z.string().max(64),question:z.string().max(2000).optional(),parentTaskId:z.string().uuid().optional(),testId:z.string().max(64).optional(),entrypoint:z.string().max(180).optional(),ids:z.array(z.string().regex(/^\d{1,20}$/)).max(20).optional()}).strict();

/** Structural checks only. Scope, target, consent and policy remain with AgentLoop/TaskService. */
export function validateLoopTurn(turn:LoopTurn):void {
 if(!turn.call)return;
 let args:unknown;try{args=JSON.parse(turn.call.arguments);}catch{throw new LoopDiagnosticError({code:'TOOL_ARGUMENTS_INVALID'});}
 switch(turn.call.name){
  case 'files':fileArgs.parse(args);break;
  case 'process_read':processArgs.parse(args);break;
  case 'investigate':investigation.parse(args);break;
  case 'prepare_action':prepare.parse(args);break;
  case 'task_read':z.object({taskId:z.string().uuid().optional()}).strict().parse(args);break;
  case 'approve_pending':z.object({}).strict().parse(args);break;
  default:throw new LoopDiagnosticError({code:'TOOL_NOT_ALLOWED'});
 }
}
