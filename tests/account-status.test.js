import {describe,it,expect} from 'vitest';
import {accountStatus} from '../apps/controller/ui/mini/account-status.js';
describe('account check presentation',()=>{
 it('ends the spinner on an unknown PROCESS_UNKNOWN operation without pretending the account is signed out',()=>{
  const value=accountStatus({busy:true,state:{status:'unknown'},operations:[{status:'unknown',code:'PROCESS_UNKNOWN'}]});expect(value).toMatchObject({done:true,blocked:true});expect(value.text).toContain('PROCESS_UNKNOWN');expect(value.text).not.toContain('sedang memeriksa');
 });
 it('distinguishes queued checks, verified account and unavailable readiness',()=>{
  expect(accountStatus({busy:true,operations:[{status:'pending'}]})).toMatchObject({done:false,blocked:true});
  expect(accountStatus({busy:false,state:{status:'signed_in',readiness:'unavailable'}})).toMatchObject({done:true,blocked:false});
 });
});
