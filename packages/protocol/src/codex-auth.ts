import { z } from 'zod';
export const codexAuthActionSchema=z.enum(['check','connect','switch','logout','test']);
export const codexAuthStatusSchema=z.enum(['pending','preparing','logging_out','waiting_user','verifying','succeeded','failed','cancelled','expired','interrupted','unknown']);
export const codexAuthCodeSchema=z.enum(['OK','ALREADY_CONNECTED','SAME_ACCOUNT','BUSY','DISABLED','OFFLINE','UNSUPPORTED','NOT_AUTHENTICATED','UNSUPPORTED_ACCOUNT','DEVICE_LOGIN_UNAVAILABLE','LOGIN_FAILED','LOGIN_EXPIRED','CANCELLED','INTERRUPTED','PROCESS_UNKNOWN','NOT_ACCEPTED','LEDGER_LOST','RPC_FAILED','CONFIGURATION','NETWORK','RATE_LIMIT','POLICY','SANDBOX_SETUP','SANDBOX_UNSUPPORTED','FILESYSTEM_ACCESS','UPSTREAM_DENIED','MODEL_UNAVAILABLE','TLS','IDENTITY_UNAVAILABLE','IDENTITY_CHANGED','TEST_FAILED']);
export const codexAuthStateSchema=z.object({generation:z.string().uuid(),status:z.enum(['unknown','signed_out','signed_in','switching']),readiness:z.enum(['unchecked','ready','limited','unavailable']),
 accountMasked:z.string().max(128).regex(/^[A-Za-z0-9]\*{3}@[A-Za-z0-9]\*{3}(?:\.[A-Za-z]{2,10})?$/).optional(),fingerprint:z.string().regex(/^[a-f0-9]{64}$/).optional(),
 plan:z.enum(['free','plus','pro','team','business','enterprise','edu','unknown']).optional(),checkedAt:z.string().datetime(),error:codexAuthCodeSchema.optional(),
}).strict();
export type CodexAuthState=z.infer<typeof codexAuthStateSchema>;
export const codexAuthCommandSchema=z.object({id:z.string().uuid(),actorId:z.string().regex(/^[1-9]\d{0,19}$/),action:codexAuthActionSchema,expiresAt:z.string().datetime()}).strict();
export type CodexAuthCommand=z.infer<typeof codexAuthCommandSchema>;
export const codexAuthProgressSchema=z.object({command:codexAuthCommandSchema,status:codexAuthStatusSchema,sequence:z.number().int().positive(),state:codexAuthStateSchema,code:codexAuthCodeSchema,observedAt:z.string().datetime(),identityChanged:z.boolean().optional()}).strict();
export type CodexAuthProgress=z.infer<typeof codexAuthProgressSchema>;
export const codexAuthChallengeSchema=z.object({operationId:z.string().uuid(),actorId:z.string().regex(/^[1-9]\d{0,19}$/),generation:z.string().uuid(),expiresAt:z.string().datetime(),
 verificationUrl:z.literal('https://auth.openai.com/codex/device'),userCode:z.string().regex(/^[A-Z0-9-]{6,32}$/),
}).strict();
export type CodexAuthChallenge=z.infer<typeof codexAuthChallengeSchema>;
export function authTerminal(status:string):boolean{return ['succeeded','failed','cancelled','expired','interrupted'].includes(status);}
