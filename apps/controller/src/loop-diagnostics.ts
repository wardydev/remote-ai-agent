import {z} from 'zod';

export const loopStages = ['RUN','MODEL_FALLBACK','PROJECT_CHECK','JOURNAL_BEGIN','REGISTRY_READ','MEMORY_READ','MEMORY_WRITE','PROGRESS','MODEL_REQUEST','MODEL_BODY','MODEL_PARSE','MODEL_VALIDATE','TOOL_ARGUMENTS','JOURNAL_STEP','TOOL_EXECUTE','TASK_SUBMIT','TASK_WAIT','JOURNAL_FINISH'] as const;
export type LoopStage = typeof loopStages[number];
export interface LoopFailure {code:string;httpStatus?:number;osCode?:string;errorType?:string;validationFields?:string[];validationCodes?:string[]}
export interface LoopDiagnosticEvent extends Partial<LoopFailure> {
 stage:LoopStage;event:'START'|'SUCCESS'|'ERROR'|'CREATED'|'STATE'|'DUPLICATE'|'END';step?:number;durationMs?:number;
 tool?:string;taskId?:string;taskStatus?:string;processStatus?:string;resultCode?:string;
 model?:string;fromModel?:string;toModel?:string;attempt?:number;budgetMs?:number;delayMs?:number;
 inputBytes?:number;responseBytes?:number;messageCount?:number;toolCallCount?:number;finishReason?:string;
}
export type LoopTrace = (event:LoopDiagnosticEvent)=>void;
export interface LoopRunLog {emit:LoopTrace;close():void}
export interface LoopLogs {start(id:string,project:string):LoopRunLog}
export class LoopDiagnosticError extends Error {
 constructor(readonly failure:LoopFailure){super(failure.code);this.name='LoopDiagnosticError';}
}
const knownCodes = new Set(('BUSY REGISTRY_UPDATING REQUEST_CONFLICT REVISION_CHANGED UNKNOWN_PROJECT VOICE_INTERRUPTED CONTEXT_UNAVAILABLE MEMORY_UNAVAILABLE SCRIPT_EXECUTION_UNAVAILABLE SCRIPT_PLAN_UNAVAILABLE UNKNOWN_TEST USE_WORKFLOW_COMMAND VERIFY_UNAVAILABLE WORKFLOW_PAYLOAD_TOO_LARGE CONTEXT_LIMIT EMPTY_RESPONSE MODEL_RESPONSE_LIMIT MODEL_FILTERED MODEL_INCOMPLETE MODEL_EMPTY MODEL_JSON_INVALID MODEL_CALLS_INVALID MODEL_PARALLEL_CALLS VALIDATION_FAILED TOOL_ARGUMENTS_INVALID TOOL_NOT_ALLOWED UNKNOWN_SCRIPT INSPECTION_UNAVAILABLE PROJECT_CHANGED PROJECT_UNAVAILABLE LOOP_CANCELLED_OR_LIMIT STEP_LIMIT ACTION_NOT_REQUESTED EXPLICIT_APPROVAL_REQUIRED AMBIGUOUS_OR_EXPIRED_APPROVAL APPROVAL_UNAVAILABLE PARENT_TASK_REQUIRED TEST_ID_REQUIRED AGENT_OFFLINE SELECT_PROJECT ANALYSIS_DISABLED CODEX_BUSY WORKFLOW_UNAVAILABLE PLAN_UNAVAILABLE REGISTRY_CHANGED UNAUTHORIZED RUN_UNAVAILABLE DATABASE_ERROR NETWORK_ERROR REQUEST_TIMEOUT REQUEST_ABORTED UNEXPECTED_ERROR PROVIDER_RATE_LIMIT PROVIDER_AUTH_ERROR PROVIDER_REQUEST_ERROR PROVIDER_SERVER_ERROR PROVIDER_HTTP_ERROR').split(' '));
export const osCodes = new Set('ENOTFOUND EAI_AGAIN ECONNRESET ECONNREFUSED ETIMEDOUT EHOSTUNREACH ENETUNREACH EPIPE EPERM EACCES ENOSPC EIO UND_ERR_CONNECT_TIMEOUT UND_ERR_HEADERS_TIMEOUT UND_ERR_SOCKET CERT_HAS_EXPIRED UNABLE_TO_VERIFY_LEAF_SIGNATURE'.split(' '));
const validationKeys=new Set('operation query path line action scriptId lines question kind parentTaskId testId entrypoint ids taskId id type function name arguments tool_calls'.split(' '));
export function loopFailure(error:unknown):LoopFailure {
 if(error instanceof LoopDiagnosticError)return error.failure;
 if(error instanceof z.ZodError)return{code:'VALIDATION_FAILED',errorType:'ZOD_ERROR',validationFields:[...new Set(error.issues.flatMap(issue=>issue.path.map(part=>typeof part==='number'?'index':validationKeys.has(String(part))?String(part):'unknown')))].slice(0,12),validationCodes:[...new Set(error.issues.map(issue=>issue.code))].slice(0,8)};
 if(error instanceof SyntaxError)return{code:'MODEL_JSON_INVALID',errorType:'SYNTAX_ERROR'};
 const e=error as {name?:unknown;message?:unknown;code?:unknown;cause?:{code?:unknown}}|null;
 if(e?.name==='TimeoutError')return{code:'REQUEST_TIMEOUT',errorType:'TIMEOUT'};
 if(e?.name==='AbortError')return{code:'REQUEST_ABORTED',errorType:'ABORT'};
 const osCode=typeof e?.cause?.code==='string'?e.cause.code:typeof e?.code==='string'?e.code:undefined;
 if(osCode&&osCodes.has(osCode))return{code:['EPERM','EACCES','ENOSPC','EIO'].includes(osCode)?'IO_ERROR':'NETWORK_ERROR',osCode};
 if(typeof osCode==='string'&&/^ER_(?:ACCESS_DENIED_ERROR|NO_SUCH_TABLE|BAD_FIELD_ERROR|LOCK_WAIT_TIMEOUT|LOCK_DEADLOCK|CON_COUNT_ERROR)$/.test(osCode))return{code:'DATABASE_ERROR',osCode};
 const http=typeof e?.message==='string'?/^LOOP_HTTP_(\d{3})$/.exec(e.message):null;
 if(http){const status=Number(http[1]);return{code:status===429?'PROVIDER_RATE_LIMIT':[401,403].includes(status)?'PROVIDER_AUTH_ERROR':status>=500?'PROVIDER_SERVER_ERROR':status>=400?'PROVIDER_REQUEST_ERROR':'PROVIDER_HTTP_ERROR',httpStatus:status};}
 if(typeof e?.message==='string'&&knownCodes.has(e.message))return{code:e.message};
 return{code:error instanceof TypeError?'NETWORK_OR_TYPE_ERROR':'UNEXPECTED_ERROR',errorType:error instanceof TypeError?'TYPE_ERROR':error instanceof Error?'ERROR':'UNKNOWN'};
}
export function safeFailureCode(code:string):boolean{return knownCodes.has(code)||['IO_ERROR','NETWORK_OR_TYPE_ERROR'].includes(code);}
