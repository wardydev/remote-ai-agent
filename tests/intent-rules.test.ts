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
