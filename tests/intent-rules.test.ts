import { describe, expect, it } from 'vitest';
import { enforceIntent } from '../apps/controller/src/intent.js';
import { clarifiedMutation, guardClarification, statusQuestion } from '../apps/controller/src/intent-rules.js';

const ambiguous = { decision: 'clarify' as const,action: null,target: null };
const mutation = { decision: 'action' as const,action: 'start' as const,target: 'project' as const };
describe('target-scoped mutation guard',() => {
  it.each([
    ['Nyalakan API projek bot-check saja, jangan jalankan bot login PHP.','project'],
    ['Nyalakan API saja jangan jalankan bot login','project'],
    ['Jangan jalankan bot login, nyalakan API','project'],
    ['nyalakan projek tapi jangan bot login','project'],
    ['nyalakan API tanpa bot login','project'],
    ['jalankan PHP, jangan jalankan API','bot-login'],
  ])('resolves a clear scoped instruction even when the model asks again: %s',(text,target) => {
    expect(enforceIntent(text,ambiguous)).toEqual({ decision: 'action',action: 'start',target });
  });
  it.each(['jangan nyalakan API','jangan matikan projek','tidak jalankan PHP'])('does not execute pure negation: %s',text => {
    expect(enforceIntent(text,mutation)).toEqual({ decision: 'noop',action: null,target: null });
  });
  it.each(['nyalakan API dan jalankan PHP','nyalakan API dan jangan jalankan API','apakah perlu nyalakan API?','kalau mati nyalakan API','"nyalakan API"','nyalakan API; hapus file'])('does not turn ambiguity, questions or quoted text into mutation: %s',text => {
    expect(enforceIntent(text,mutation).decision).toBe('clarify');
  });
  it('does not override an unsupported-operation denial',() => {
    expect(enforceIntent('nyalakan API, hapus semua file',mutation).decision).toBe('deny');
    expect(enforceIntent('nyalakan API',{ decision: 'deny',action: null,target: null }).decision).toBe('deny');
  });
  it('resolves a target-only clarification without discarding the original negation/question',() => {
    expect(clarifiedMutation('nyalakan','project API')).toEqual(mutation);
    expect(clarifiedMutation('Nyalakan API, jangan bot login','project API')).toEqual(mutation);
    expect(clarifiedMutation('Nyalakan API, jangan bot login','bot login')?.decision).toBe('clarify');
    expect(clarifiedMutation('apakah perlu nyalakan?','project API')).toBeUndefined();
    expect(clarifiedMutation('jangan nyalakan API','project API')?.decision).toBe('clarify');
  });
  it('does not treat a negative/question answer or missing action as consent',() => {
    expect(guardClarification('nyalakan','jangan jalankan API',mutation).decision).toBe('noop');
    expect(guardClarification('nyalakan','apakah API saja?',mutation).decision).toBe('clarify');
    expect(guardClarification('tolong','project API',mutation).decision).toBe('clarify');
    expect(enforceIntent('project API',mutation).decision).toBe('clarify');
  });
});
describe('simple status routing',() => {
  it.each([
    ['apakah saat ini projek bot check kita jalan?','project'],
    ['cek status API','project'],
    ['apakah bot login PHP sedang aktif?','bot-login'],
  ])('reads process state without Codex: %s',(text,target) => {
    expect(statusQuestion(text)).toEqual({ action: 'status',target });
  });
  it.each(['nyalakan API','kenapa API mati?','periksa kode dan log bot login','API jalan tapi log error, analisis dong'])('keeps investigation/mutation out of status shortcut: %s',text => {
    expect(statusQuestion(text)).toBeUndefined();
  });
});

describe('registry-based spoken names and bidirectional clarification',()=>{
 const scripts=[{id:'api',role:'api'},{id:'bot-login',role:'bot-login'},{id:'multi-check',name:'Multi Check',aliases:['premium loop']}];
 it.each(['multicek','multi cek','multi check','multi-check','Multi-check.','multicheck'])('matches the registered spoken variant %s without inventing an action',text=>{
  expect(statusQuestion('cek status '+text,scripts)?.target).toBe('multi-check');
  expect(enforceIntent('jalankan '+text,ambiguous,scripts)).toEqual({decision:'action',action:'start',target:'multi-check'});
  expect(enforceIntent(text,mutation,scripts).decision).toBe('clarify');
  expect(enforceIntent(text,{decision:'action',action:'status',target:'multi-check'},scripts).decision).toBe('clarify');
 });
 it.each([['jalankan','start'],['hentikan','stop'],['restart','restart'],['cek status','status'],['lihat log','logs'],['investigasi','analyze']] as const)('fills only the missing action from %s',(answer,action)=>{
  expect(guardClarification('multicek',answer,ambiguous,scripts)).toEqual({decision:'action',action,target:'multi-check'});
 });
 it('fills only the missing target for read-only requests',()=>{
  expect(guardClarification('cek status','multicek',ambiguous,scripts)).toEqual({decision:'action',action:'status',target:'multi-check'});
  expect(guardClarification('lihat log','Multi-check.',ambiguous,scripts)).toEqual({decision:'action',action:'logs',target:'multi-check'});
 });
 it('does not execute repeated names or a negated/question action answer',()=>{
  expect(guardClarification('multicek','Multi-check.',mutation,scripts).decision).toBe('clarify');
  expect(guardClarification('multicek','jangan restart',mutation,scripts).decision).toBe('noop');
  expect(guardClarification('multicek','apakah perlu restart?',mutation,scripts).decision).toBe('clarify');
  expect(guardClarification('jangan jalankan multicek','jalankan',mutation,scripts).decision).not.toBe('action');
 });
 it('never resolves collisions, disabled scripts or multiple independent targets to a guessed action',()=>{
  const collision=[...scripts,{id:'multi-cek',name:'Multi Cek'}];
  expect(enforceIntent('jalankan multicek',mutation,collision).decision).toBe('clarify');
  expect(statusQuestion('cek status multicek',collision)?.ambiguous).toBe(true);
  expect(enforceIntent('nyalakan multi check dan API',mutation,scripts).decision).toBe('clarify');
  expect(enforceIntent('nyalakan multicek',mutation,[...scripts.slice(0,2),{id:'multi-check',enabled:false}]).decision).toBe('clarify');
 });
 it('does not match an arbitrary near-spelling and prefers a full registered name over a contained API label',()=>{
  expect(statusQuestion('cek status notmulticek',scripts)?.target).toBeUndefined();
  expect(statusQuestion('cek status multi chex',scripts)?.target).toBeUndefined();
  expect(statusQuestion('cek status multi check API',[...scripts,{id:'multi-check-api',name:'Multi Check API'}])?.target).toBe('multi-check-api');
 });
});

describe('no forced action/target matching',()=>{
 const scripts=[{id:'multi-check',name:'Multi Check',aliases:['cek premium']},{id:'premium-a',aliases:['premium loop']},{id:'premium-b',aliases:['premium loop']}];
 const guessed={decision:'action' as const,action:'start' as const,target:'multi-check'};
 it.each(['multicek dong','script multi check ya','Multi-check please','lihat log multi check'])('does not let an LLM invent start for %s',text=>{
  expect(enforceIntent(text,guessed,scripts).decision).toBe('clarify');
 });
 it('accepts an unambiguous explicit target answer after a colliding alias without guessing between them',()=>{
  expect(enforceIntent('jalankan premium loop',guessed,scripts).decision).toBe('clarify');
  expect(guardClarification('jalankan premium loop','premium-b',ambiguous,scripts)).toEqual({decision:'action',action:'start',target:'premium-b'});
  expect(guardClarification('jalankan premium-a dan premium-b','premium-b',guessed,scripts).decision).toBe('clarify');
 });
});
