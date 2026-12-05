import { z } from 'zod';

// A closed transport API; the browser cannot choose arbitrary JSON-RPC methods.
const base = { id: z.string().uuid(), sessionId: z.string().uuid(), projectId: z.string().regex(/^[\w-]{1,64}$/), actorId: z.string().regex(/^[1-9]\d{0,19}$/), expiresAt: z.number().int().positive() };
export const miniCommandSchema = z.discriminatedUnion('action', [
  z.object({ ...base, action: z.literal('open') }).strict(),
  z.object({ ...base, action: z.literal('turn'), text: z.string().min(1).max(6000), mode: z.enum(['discuss','code']) }).strict(),
  z.object({ ...base, action: z.literal('interrupt') }).strict(),
  z.object({ ...base, action: z.literal('approval'), approvalId: z.string().uuid(), accept: z.boolean() }).strict(),
  z.object({ ...base, action: z.literal('terminal.open') }).strict(),
  z.object({ ...base, action: z.literal('terminal.input'), data: z.string().max(4096) }).strict(),
  z.object({ ...base, action: z.literal('terminal.resize'), cols: z.number().int().min(20).max(300), rows: z.number().int().min(5).max(150) }).strict(),
  z.object({ ...base, action: z.literal('terminal.close') }).strict(),
  z.object({ ...base, action: z.literal('git.review'), operation: z.enum(['commit','push']), files: z.array(z.string().min(1).max(240)).min(0).max(40), message: z.string().max(500) }).strict(),
  z.object({ ...base, action: z.literal('git.prepare') }).strict(),
  z.object({ ...base, action: z.literal('git.execute'), reviewId: z.string().uuid() }).strict(),
  z.object({ ...base, action: z.literal('artifacts') }).strict(),
  z.object({ ...base, action: z.literal('close') }).strict(),
]);
export type MiniCommand = z.infer<typeof miniCommandSchema>;
// Chunking keeps UTF-8, diffs and terminal output below the existing WS limit.
export const miniPacketSchema = z.object({ sessionId: z.string().uuid(), sequence: z.number().int().positive(), eventId: z.string().uuid(), part: z.number().int().min(0).max(255), parts: z.number().int().min(1).max(256), body: z.string().max(5600).regex(/^[A-Za-z0-9+/]*={0,2}$/) }).strict();
export type MiniPacket = z.infer<typeof miniPacketSchema>;
export const miniAckSchema = z.object({ sessionId: z.string().uuid(), sequence: z.number().int().nonnegative() }).strict();
