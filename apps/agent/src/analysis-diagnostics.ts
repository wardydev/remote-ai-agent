import type { TaskResult } from '@remote/protocol';

export type AnalysisFailureOptions = { exitCode: number | null; signal?: string; diagnostics: string; eventDiagnostics?: string; overflow?: boolean; spawnError?: string };
export type AnalysisFailureReason = 'NO_REPORT'|'EXECUTABLE_NOT_FOUND'|'SPAWN_FAILED'|'OUTPUT_LIMIT'|'CONFIGURATION'|'RATE_LIMIT'|'AUTHENTICATION'|'POLICY'|'NETWORK'|'PROCESS_EXIT'|'SANDBOX_SETUP'|'SANDBOX_UNSUPPORTED'|'FILESYSTEM_ACCESS'|'UPSTREAM_DENIED'|'MODEL_UNAVAILABLE'|'TLS';
// Never publish provider stderr or echoed prompts. Only fixed explanations and
// constrained config-field names leave the Agent, even for unknown secret formats.
export function classifyAnalysisFailure(options: AnalysisFailureOptions): { reason: AnalysisFailureReason; explanation: string; field?: string } {
  // JSONL failure messages describe the turn; stderr may also contain unrelated
  // startup warnings. Prefer a recognized event cause over the latter.
  if (options.eventDiagnostics && !options.spawnError && !options.overflow) {
    const event = classifyAnalysisFailure({ ...options, diagnostics: options.eventDiagnostics, eventDiagnostics: undefined });
    if (event.reason !== 'PROCESS_EXIT' && event.reason !== 'NO_REPORT') return event;
  }
  const text = options.diagnostics;
  let reason: AnalysisFailureReason = 'NO_REPORT'; let explanation = 'Output Codex tidak memuat laporan akhir yang dapat dibaca.';
  let field: string | undefined;
  if (options.spawnError) {
    reason = options.spawnError === 'ENOENT' ? 'EXECUTABLE_NOT_FOUND' : 'SPAWN_FAILED';
    explanation = 'Executable Codex tidak tersedia atau tidak dapat dijalankan oleh akun Agent.';
  } else if (options.overflow) {
    reason = 'OUTPUT_LIMIT'; explanation = 'Output Codex melebihi batas 1 MiB.';
  } else if (/unknown field|unrecognized (?:field|key)|unexpected argument|invalid (?:configuration|config|value)|error (?:loading|parsing) config|failed to (?:load|parse).*config|permission profile.*(?:unknown|invalid|not found)|missing field|unknown variant/i.test(text)) {
    reason = 'CONFIGURATION'; explanation = 'Codex menolak opsi CLI atau konfigurasi; periksa kompatibilitas versi dan konfigurasi sistem Windows.';
    field = /(?:unknown field|unrecognized (?:field|key)|unexpected argument|missing field|unknown variant)\s+[`'"]([A-Za-z0-9_.:-]{1,80})[`'"]/i.exec(text)?.[1];
    const knownFields = new Set(['default_permissions','permissions','filesystem','network','enabled','extends','shell_tool','multi_agent','plugins','computer_use','web_search',
      'model','windows.sandbox','features.shell_tool','features.multi_agent','features.plugins','features.computer_use','--ask-for-approval','--ignore-user-config','--strict-config','--ephemeral','--json','--skip-git-repo-check','--output-schema']);
    if (field && !knownFields.has(field)) field = undefined;
  } else if (/quota|rate.?limit|usage limit|insufficient_quota|\b429\b|limit reached/i.test(text)) {
    reason = 'RATE_LIMIT'; explanation = 'Codex melaporkan batas penggunaan/kuota. Periksa /usage atau halaman penggunaan ChatGPT.';
  } else if (/unauthori[sz]ed|not (?:logged|signed) in|authentication|invalid.*(?:auth|token)|token.*expired|\b401\b|login required|please log in/i.test(text)) {
    reason = 'AUTHENTICATION'; explanation = 'Codex melaporkan masalah autentikasi. Periksa codex.cmd login status menggunakan akun Windows yang menjalankan Agent.';
  } else if (/elevated Windows sandbox requires effective.*:root.*read access|cannot enforce.*(?:deny.read|read restrictions)|restricted.token sandbox.*refusing to run|sandbox.*(?:unsupported|not supported)/i.test(text)) {
    reason = 'SANDBOX_UNSUPPORTED'; explanation = 'Backend sandbox tidak mendukung batas baca pada profil ini. Periksa kecocokan profil dan backend; tidak ada fallback izin.';
  } else if (/\b1385\b|logon failure.*logon type|sandbox.*(?:setup failed|not (?:set up|initialized)|provisioning failed)|failed to (?:initialize|set up|create).*sandbox|sandbox_apply.*(?:denied|not permitted)/i.test(text)) {
    reason = 'SANDBOX_SETUP'; explanation = 'Setup sandbox Windows belum siap atau hak logon sandbox ditolak. Periksa provisioning untuk akun Windows Agent.';
  } else if (/model.*(?:not found|does not exist|not supported|unavailable)|(?:unsupported|unknown) model/i.test(text)) {
    reason = 'MODEL_UNAVAILABLE'; explanation = 'Model yang dipilih tidak tersedia untuk sesi ini. Periksa CODEX_ANALYSIS_MODEL dan akses akun.';
  } else if (/\b403\b|forbidden|upstream.*(?:denied|rejected)/i.test(text)) {
    reason = 'UPSTREAM_DENIED'; explanation = 'Layanan atau gateway menolak permintaan. Ini belum membuktikan penolakan sandbox lokal; periksa akses akun dan jaringan.';
  } else if (/certificate|\bTLS\b|\bSSL\b|unknown issuer/i.test(text)) {
    reason = 'TLS'; explanation = 'Koneksi aman ke layanan model gagal. Periksa sertifikat, waktu sistem, dan proxy pada RDP.';
  } else if (/blocked by policy|not allowed by.*(?:policy|requirements)|requirements.*(?:reject|forbid)|sandbox.*(?:denied|blocked)/i.test(text)) {
    reason = 'POLICY'; explanation = 'Izin, sandbox, atau kebijakan lokal menolak investigasi. Periksa policy lokal tanpa melonggarkan izin read-only.';
  } else if (/permission denied|access is denied|operation not permitted|\bEACCES\b|\bEPERM\b/i.test(text)) {
    reason = 'FILESYSTEM_ACCESS'; explanation = 'Akses OS ditolak. Periksa ACL executable, credential store, dan direktori snapshot untuk akun Windows Agent.';
  } else if (/network|connection|dns|timed? out|stream disconnected|failed to (?:connect|send request)|error sending request/i.test(text)) {
    reason = 'NETWORK'; explanation = 'Codex melaporkan kendala koneksi ke layanan model.';
  } else if (options.exitCode !== 0 || options.signal) {
    reason = 'PROCESS_EXIT'; explanation = 'Proses Codex keluar sebelum laporan akhir tersedia; penyebab spesifik belum teridentifikasi.';
  }
  return { reason, explanation, field };
}

export function analysisFailure(options: AnalysisFailureOptions): TaskResult {
  const { reason, explanation, field } = classifyAnalysisFailure(options);
  return { code: 'ANALYSIS_FAILED',exitCode: options.exitCode,text: [
    `Diagnostik: ${reason}`,`Exit code: ${options.exitCode ?? 'tidak tersedia'}`,
    ...(options.signal && /^[A-Z0-9]{1,16}$/.test(options.signal) ? [`Signal: ${options.signal}`] : []),
    ...(field ? [`Opsi/field: ${field}`] : []),explanation,'Raw error, prompt, dan credential tidak dikirim.',
  ].join('\n') };
}
