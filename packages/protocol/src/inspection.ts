import{z}from'zod';import{resourceId}from'./tasks.js';import{workflowPath}from'./workflows.js';
export const inspectionRequestSchema=z.object({id:z.string().uuid(),actorId:z.string().regex(/^[1-9]\d{0,19}$/),projectId:resourceId,operation:z.enum(['list_files','search_code','read_file']),query:z.string().max(100).optional(),path:workflowPath.optional(),line:z.number().int().min(1).max(100000).default(1)}).strict();
export const inspectionResultSchema=z.object({id:z.string().uuid(),projectId:resourceId,ok:z.boolean(),code:z.enum(['OK','DENIED','UNAVAILABLE','LIMIT']),text:z.string().max(6000)}).strict();
export type InspectionRequest=z.infer<typeof inspectionRequestSchema>;export type InspectionResult=z.infer<typeof inspectionResultSchema>;
