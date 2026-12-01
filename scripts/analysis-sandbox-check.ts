import { config as loadEnv } from 'dotenv';
import { resolveCodexExecutable } from '../apps/agent/src/codex-usage.js';
import { runSandboxPreflight } from '../apps/agent/src/sandbox-preflight.js';

loadEnv({ path: process.env.ENV_FILE ?? '.env.agent' });
try {
  const result = await runSandboxPreflight({ executable: resolveCodexExecutable(process.env.CODEX_EXECUTABLE || undefined), dataDirectory: process.env.AGENT_DATA_DIR });
  console.log(JSON.stringify(result, null, 2));
  console.log('Tidak ada turn model atau perubahan login. Error mentah terbatas tersimpan lokal di evidenceDirectory; jangan kirim file log mentah.');
  if (result.passed) console.log('SANDBOX_CANARY_OK: RPC, startup Node, dan batas baca/tulis canary berhasil.');
  else {
    console.error('SANDBOX_CANARY_FAILED: periksa steps. Jangan lanjut ke uji model. Setup elevated tidak diulang otomatis.');
    process.exitCode = 1;
  }
} catch {
  console.error('SANDBOX_CHECK_UNAVAILABLE: periksa konfigurasi, executable dan akses folder analysis. Raw error tidak ditampilkan.');
  process.exitCode = 1;
}
