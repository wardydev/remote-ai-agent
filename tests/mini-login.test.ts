import {afterEach,describe,it,expect,vi} from 'vitest';
import {MiniLogins} from '../apps/controller/src/mini-login.js';
afterEach(()=>vi.useRealTimers());
describe('private Mini App renewal cookies',()=>{
 it('issues only opaque cookies, expires them and revokes logout without weakening Telegram checks',async()=>{
  vi.useFakeTimers();const logins=new MiniLogins('123'),token=await logins.issue(),cookie=logins.cookie(token);expect(cookie).toContain('HttpOnly; Secure; SameSite=None; Partitioned');expect(cookie).toContain('Path=/mini-api');expect(logins.read(cookie)).toBe(token);expect(logins.read(cookie+'; '+cookie)).toBeUndefined();expect(await logins.valid(token)).toBe(true);await logins.revoke(token);expect(await logins.valid(token)).toBe(false);
  const next=await logins.issue();vi.advanceTimersByTime(7*86400000+1);expect(await logins.valid(next)).toBe(false);expect(logins.cookie('',true)).toContain('Max-Age=0');
 });
});
