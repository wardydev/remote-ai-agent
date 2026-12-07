import {z} from 'zod';
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const base={id:z.string().uuid(),actorId:z.string().regex(/^[1-9]\d{0,19}$/),expiresAt:z.number().int().positive()};
export const backendProfileSchema=z.object({id,name:z.string().min(1).max(80),origin:z.string().url().max(300).refine(v=>{const u=new URL(v);return u.protocol==='https:'&&u.origin===v&&!u.username&&!u.password;}),entryPath:z.string().startsWith('/').max(500).default('/'),purpose:z.string().max(500),credentialId:id,expiresAt:z.string().datetime()}).strict();
export const projectInputSchema=z.object({id,name:z.string().min(1).max(80),source:z.enum(['github','folder']),location:z.string().min(1).max(500),destination:z.string().max(500).optional(),branch:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_./-]{0,99}$/).optional()}).strict();
export const siteInputSchema=z.object({domain:z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/),siteUser:z.string().regex(/^[a-z][a-z0-9-]{1,30}$/),runtime:z.enum(['node','php','static','proxy']),port:z.number().int().min(1024).max(65535).optional(),version:z.string().regex(/^\d{1,2}(?:\.\d{1,2})?$/).optional()}).strict();
export const backendReadFields={connectionId:id,documentId:z.string().uuid(),view:z.enum(['text','html','links','tables','forms']).default('text'),offset:z.number().int().min(0).max(16*1024*1024).default(0),limit:z.number().int().min(100).max(8000).default(5000),search:z.string().min(1).max(120).optional()};
export const backendReadOptionsSchema=z.object(backendReadFields).strict();
export type BackendReadOptions=z.infer<typeof backendReadOptionsSchema>;
export const workspaceActionSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('status')}).strict(),
 z.object({action:z.literal('process.plan'),projectId:id,name:id,executable:z.string().min(1).max(1000),args:z.array(z.string().max(1024)).max(32),cwd:z.string().max(1000).optional()}).strict(),
 z.object({action:z.literal('process.start'),projectId:id,reviewId:z.string().uuid()}).strict(),
 z.object({action:z.literal('process.stop'),projectId:id,name:id}).strict(),
 z.object({action:z.literal('process.status'),projectId:id,name:id.optional()}).strict(),
 z.object({action:z.literal('process.logs'),projectId:id,name:id}).strict(),
 z.object({action:z.literal('project.plan'),project:projectInputSchema}).strict(),
 z.object({action:z.literal('project.apply'),reviewId:z.string().uuid()}).strict(),
 z.object({action:z.literal('environment.put'),projectId:id,content:z.string().min(1).max(6000),replace:z.boolean().default(false)}).strict(),
 z.object({action:z.literal('backend.list'),projectId:id}).strict(),
 z.object({action:z.literal('backend.put'),projectId:id,profile:backendProfileSchema,cookie:z.string().min(1).max(4096).regex(/^[\x20-\x7e]+$/)}).strict(),
 z.object({action:z.literal('backend.delete'),projectId:id,connectionId:id}).strict(),
 z.object({action:z.literal('backend.request'),projectId:id,connectionId:id,path:z.string().startsWith('/').max(1000),method:z.enum(['GET','HEAD']).default('GET')}).strict(),
 z.object({action:z.literal('backend.read'),projectId:id,...backendReadFields}).strict(),
 z.object({action:z.literal('backend.remember'),projectId:id,connectionId:id,path:z.string().startsWith('/').max(1000),description:z.string().max(300)}).strict(),
 z.object({action:z.literal('site.plan'),site:siteInputSchema}).strict(),
 z.object({action:z.literal('site.apply'),reviewId:z.string().uuid()}).strict(),
]);
export const workspaceRequestSchema=z.object({...base,operation:workspaceActionSchema}).strict();
export const workspaceResultSchema=z.object({id:z.string().uuid(),ok:z.boolean(),code:z.string().regex(/^[A-Z0-9_]{1,80}$/),data:z.unknown().optional()}).strict();
export type WorkspaceAction=z.infer<typeof workspaceActionSchema>;
export type WorkspaceRequest=z.infer<typeof workspaceRequestSchema>;
export type WorkspaceResult=z.infer<typeof workspaceResultSchema>;
export type BackendProfile=z.infer<typeof backendProfileSchema>;

export const workspaceProgressSchema=z.object({id:z.string().uuid(),stage:z.enum(['preparing','cloning','checking_out','registering','creating_site','issuing_certificate'])}).strict();
