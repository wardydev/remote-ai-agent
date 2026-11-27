import type { TaskResult } from '@remote/protocol';

// Never publish provider stderr or echoed prompts. Only fixed explanations and
// constrained config-field names leave the Agent, even for unknown secret formats.
export function analysisFailure(options: { exitCode: number | null; signal?: string; diagnostics: string; overflow?: boolean; spawnError?: string }): TaskResult {
  const text = options.diagnostics;
  let reason = 'NO_REPORT'; let explanation = 'Output Codex tidak memuat laporan akhir yang dapat dibaca.';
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
      'features.shell_tool','features.multi_agent','features.plugins','features.computer_use','--ask-for-approval','--ignore-user-config','--strict-config','--ephemeral','--json','--skip-git-repo-check']);
    if (field && !knownFields.has(field)) field = undefined;
  } else if (/quota|rate.?limit|usage limit|insufficient_quota|\b429\b|limit reached/i.test(text)) {
    reason = 'RATE_LIMIT'; explanation = 'Codex melaporkan batas penggunaan/kuota. Periksa /usage atau halaman penggunaan ChatGPT.';
  } else if (/unauthori[sz]ed|not (?:logged|signed) in|authentication|invalid.*(?:auth|token)|token.*expired|\b401\b|login required|please log in/i.test(text)) {
    reason = 'AUTHENTICATION'; explanation = 'Codex melaporkan masalah autentikasi. Periksa codex.cmd login status menggunakan akun Windows yang menjalankan Agent.';
  } else if (/sandbox|blocked by policy|permission denied|access is denied|\b403\b|not allowed by.*(?:policy|requirements)/i.test(text)) {
    reason = 'POLICY'; explanation = 'Izin, sandbox, atau kebijakan lokal menolak investigasi. Periksa policy lokal tanpa melonggarkan izin read-only.';
  } else if (/network|connection|dns|timed? out|stream disconnected|failed to (?:connect|send request)|error sending request/i.test(text)) {
    reason = 'NETWORK'; explanation = 'Codex melaporkan kendala koneksi ke layanan model.';
  } else if (options.exitCode !== 0 || options.signal) {
    reason = 'PROCESS_EXIT'; explanation = 'Proses Codex keluar sebelum laporan akhir tersedia; penyebab spesifik belum teridentifikasi.';
  }
  return { code: 'ANALYSIS_FAILED',exitCode: options.exitCode,text: [
    `Diagnostik: ${reason}`,`Exit code: ${options.exitCode ?? 'tidak tersedia'}`,
    ...(options.signal && /^[A-Z0-9]{1,16}$/.test(options.signal) ? [`Signal: ${options.signal}`] : []),
    ...(field ? [`Opsi/field: ${field}`] : []),explanation,'Raw error, prompt, dan credential tidak dikirim.',
  ].join('\n') };
}
