# Integrasi AI dan kendali bot login

Alur: Telegram owner → Controller lokal → DeepInfra untuk memahami intent → task MySQL → Agent Windows → proses terdaftar. Perintah `/run`, `/stop`, `/restart`, `/logs`, `/scripts`, `/codex`, dan `@codex` langsung menuju task tanpa DeepInfra. Source/log untuk investigasi dikirim ke Codex memakai login ChatGPT pada akun Windows Agent; DeepInfra hanya menerima instruksi Telegram yang disanitasi dan metadata target.

## Aktivasi Controller lokal

Stop Controller sebelum migration, lalu dari root repository lokal:

```sh
pnpm install
pnpm db:migrate
pnpm db:verify
pnpm build
```

Migration 2 menambah flag pembatalan, context project aktif, dan pencatatan angka usage intent DeepInfra. Migration 1 dan data lama dipertahankan. Tidak ada MySQL di RDP, tidak ada Docker, dan SQLite Agent tetap memakai bawaan Node 22.17+.

Tambahkan pada `.env` Controller yang sudah ada:

```dotenv
DEEPINFRA_INTENT_ENABLED=true
DEEPINFRA_INTENT_MODEL=Qwen/Qwen3.6-35B-A3B
DEFAULT_PROJECT_ID=bot-check
```

`DEEPINFRA_API_KEY`, `TASKS_ENABLED=true`, dan pengaturan Telegram tetap menggunakan konfigurasi lokal yang sudah disiapkan. Jangan salin `.env` Controller atau credential provider ke RDP. Jalankan Controller dengan perintah biasa dan pertahankan ngrok aktif. `/usage` tetap membaca limit Codex, bukan biaya DeepInfra; angka usage DeepInfra disimpan pada `raa_ai_usage` tanpa raw prompt/respons.

## Registrasi dua proses di Windows

Copy pembaruan source ke repository Agent Windows tanpa menimpa `.env.agent` dan registry lokal. Dari root repository Windows:

```powershell
pnpm.cmd install
pnpm.cmd build
pnpm.cmd setup:project
```

Generator menambah project `bot-check` ke `config/projects.local.json`, mempertahankan dummy/entry lama dan membuat backup registry. Menolak overwrite jika `bot-check` sudah ada. Jika folder berbeda gunakan `pnpm.cmd setup:project --project-dir "C:\path\project"`.

Konfigurasi hasil:

- `bot-check/api`: native `node.exe` → lokasi `npm-cli.js` lokal → `run dev`, cwd `C:\Users\Administrator\Downloads\bot-check-service-api`. Menggunakan `.env` project seperti npm normal. Port 4567 dan GET `http://127.0.0.1:4567/health` dengan `success: true`.
- `bot-check/bot-login`: `C:\php\php.exe` menjalankan `bot-login.php` pada cwd project. Bergantung pada API milik Agent yang terverifikasi siap.

Generator tidak menjalankan/mematikan proses. Awalnya `takeoverConfirmed: false` dan `analysis.enabled: false`.

### Peralihan sekali dari terminal manual

1. Hentikan Agent sebentar untuk membaca ulang registry pada start berikutnya.
2. Hentikan loop PHP manual, kemudian terminal `npm run dev` manual. Pastikan seluruh turunannya berhenti dan port 4567 bebas. Agent tidak mengadopsi PID 50596 atau mematikan proses manual berdasarkan port.
3. Di project `bot-check` dalam registry, set `takeoverConfirmed: true` setelah langkah tersebut selesai. Flag ini adalah pernyataan operator bahwa kedua terminal manual sudah berhenti; bukan deteksi otomatis PHP manual.
4. Periksa `analysis.sourceFiles`. Batasi ke file kode yang diperlukan. `.env`, credential, cookie, node_modules, uploads, file state/results, dan path keluar project ditolak. Source file maksimum 48 KiB dan total 128 KiB; jika melampaui batas, investigasi gagal tanpa mengirim source.
5. Setelah memeriksa source allowlist dan pola redaksi, set `analysis.enabled: true` untuk investigasi.
6. Jalankan Agent memakai `.env.agent` dan data directory persisten yang sama:

```powershell
$env:ENV_FILE = (Resolve-Path .env.agent).Path
pnpm.cmd --filter @remote/agent start
```

Gunakan akun Windows yang sudah login ChatGPT (`codex.cmd login status`). Resolusi native Codex sama dengan `/usage`; `CODEX_EXECUTABLE` opsional bila autodetect gagal. Jangan membuka sesi Agent kedua pada ledger yang sama.

## Pemakaian Telegram

```text
/projects
/use bot-check
/run bot-check/api
/run bot-check/bot-login
/scripts bot-check/bot-login
/logs bot-check/bot-login 50
/codex bot-check/bot-login kenapa loop ini sering timeout?
@codex berdasarkan laporan tadi, bagian mana yang sebaiknya diperbaiki?
/cancel <task-id>
```

Contoh bahasa alami: “nyalakan projek”, “jalankan bot login”, “cek status bot login”, “lihat log bot login”, atau “analisis kendala bot login”. Target yang tidak jelas diminta diperjelas. Pertanyaan/negasi tidak diubah menjadi start/stop/restart. Kalimat edit/deploy atau shell bebas belum didukung. Owner/private-chat whitelist tetap berlaku.

Kalimat “Nyalakan API projek bot-check saja, jangan jalankan bot login PHP” menjalankan API saja: negasi diperiksa per target. Jawaban “project API” dapat melengkapi permintaan “nyalakan” yang belum memiliki target. Klarifikasi menyimpan permintaan awal dan jawaban terpisah, bukan percakapan yang terus ditumpuk. Maksimal dua respons klarifikasi yang belum terselesaikan sebelum context direset, dengan masa berlaku 60 detik. `batal`, perpindahan project, dan command eksplisit menghapus klarifikasi. Jawaban negasi/pertanyaan tidak dianggap sebagai persetujuan menjalankan proses.

Pertanyaan status sederhana melalui `/codex` atau `@codex`, misalnya “apakah saat ini projek bot check kita jalan?”, menjadwalkan task `status` untuk API tanpa memanggil model Codex. Penyebutan bot login/PHP memilih loop PHP. Untuk diagnosis kode/log gunakan pertanyaan seperti “@codex analisis kode dan log bot login, kenapa sering timeout?”. Target API yang disebutkan eksplisit pada pertanyaan memilih source API, bukan default PHP.

Start/stop/restart langsung dijadwalkan jika tindakan dan target jelas, tanpa approval, baik teks maupun voice. Rencana stop API memuat urutan `bot-login → api` dan diverifikasi terhadap revisi registry oleh Agent. Bila stop PHP tidak terverifikasi, API tidak disentuh. Restart API menjalankan kembali API saja; PHP dijalankan terpisah setelah API siap. Start API tidak otomatis menyalakan PHP.

Status membedakan PID milik Agent, HTTP API siap, dan waktu output terakhir. Kesehatan HTTP bukan bukti browser/login berhasil. Output sepi 15 menit hanya indikasi untuk diperiksa: sleep 120 detik atau cooldown 600 detik dapat normal. Monitoring ini tersedia lewat command/investigasi; belum ada klasifikasi error otomatis berkala atau notifikasi proaktif.

## Batas investigasi Codex

Setiap pertanyaan membuat snapshot berisi evidence tersanitasi. Codex berjalan pada cwd snapshot, read-only, shell tool/subagent/plugins/computer use/web dinonaktifkan, config user dilewati, dan mode ephemeral. Profil disesuaikan dengan backend: POSIX/MXC tetap memakai root deny; Windows elevated memakai root read dan deny eksplisit untuk data privat yang dikenali. Windows elevated **tidak menjamin semua lokasi di luar workspace tidak dapat dibaca**. Tidak ada fallback otomatis yang mengganti profil saat gagal. Kebijakan sistem yang lebih ketat tetap berlaku.

Pada Windows elevated, backend Codex 0.172.0 mensyaratkan effective `:root` read access. Profil lama `:root="deny"` diterima parser tetapi ditolak saat startup. Profil baru tetap melarang penulisan, sementara penolakan baca mencakup direktori data Agent, repository Agent (cwd parent), seluruh project aktif dalam registry, ENV_FILE/registry, credential/config Codex yang ada, direktori credential umum (.ssh/.aws/.azure/.kube/.gnupg/.config/.npm) dan penyimpanan credential Windows yang dikenali. Source proyek hidup tidak dibuka oleh Codex; Agent tetap membaca source allowlist dan memasukkannya sebagai evidence tersanitasi.

Daftar deny dihitung ulang pada setiap launch. Hanya path yang sudah ada dimasukkan, agar setup ACL tidak membuat file credential yang belum ada menjadi direktori sentinel. Direktori privat yang ada ditolak seluruhnya, termasuk file baru di dalamnya; file sensitif baru di luar direktori tersebut tidak otomatis dilindungi selama turn berlangsung. File/direktori lain di mesin dapat terbaca bila ACL OS mengizinkan. Tambahkan lokasi privat lain melalui `CODEX_ANALYSIS_DENY_PATHS` sebelum mengaktifkan investigasi. Ini bukan isolasi seluruh filesystem. Lihat [validasi backend elevated 0.172.0](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/windows-sandbox-rs/src/resolved_permissions.rs#L95-L109).

Snapshot Windows dipindahkan dari AGENT_DATA_DIR ke workspace sementara terpisah, dengan nama root berdasarkan hash lokasi data Agent. Folder turn dibatasi ke akun operator/SYSTEM sebelum evidence ditulis; sandbox kemudian menerapkan izin baca sesuai profilnya. Root dapat diatur memakai `CODEX_ANALYSIS_WORKSPACE_DIR` (path absolut di luar repository Agent, project hidup, dan data privat). Workspace di dalam path yang ditolak menyebabkan kegagalan, bukan pengecualian deny. Ledger, log worker, registry dan credential tidak dipindahkan. Recovery tetap dapat membersihkan snapshot lama di folder analysis setelah identitas prosesnya diverifikasi.

```dotenv
# Opsional, jika ingin lokasi persisten yang eksplisit:
# CODEX_ANALYSIS_WORKSPACE_DIR=C:/Users/Administrator/remote-ai-analysis-workspaces
# Tambahan lokasi privat yang sudah ada; jangan isi root drive atau parent workspace:
# CODEX_ANALYSIS_DENY_PATHS=["C:/Users/Administrator/private-secrets"]
```

Prompt, log, dan source adalah data tidak tepercaya, bukan izin menjalankan command. Agent tidak mengubah source project atau memanggil endpoint bot yang punya efek samping. Redaksi mencakup secret environment yang dikenal, assignment credential umum, token, email, telepon, dan proxy user/password. Redaksi heuristik bukan jaminan untuk semua format secret: source allowlist tetap perlu ditinjau. Raw log tetap lokal pada data directory; batasi ACL directory itu ke akun Agent/operator.

Satu investigasi per Agent, batas default 90 detik (maksimum konfigurasi 120 detik, dibatasi TTL task). Pesan progress dan hasil melewati outbox persisten. Ringkasan pertanyaan sebelumnya disimpan di SQLite dengan scope owner/project/script dan hash source; setiap turn memakai sesi Codex baru, bukan native resume. Hash berubah → ringkasan lama tidak digunakan. Reply `/codex` ke pesan task memilih target task tersebut.

`/cancel` hanya membatalkan investigasi, tidak mematikan API/PHP. Pembatalan yang sudah berjalan menunggu verifikasi identitas proses. Agent restart tidak mengulang investigasi: proses Codex miliknya yang masih hidup dihentikan dengan verifikasi lalu task menjadi `ANALYSIS_INTERRUPTED`. Crash di antara spawn dan penyimpanan identitas tetap `unknown` dan memblokir investigasi baru.

Untuk kasus `unknown`, hentikan Agent, periksa/hentikan seluruh proses Codex terkait secara lokal dan tunggu lease 30 detik. Gunakan recovery lokal yang sudah ada hanya setelah seluruh tree dipastikan berhenti:

```powershell
pnpm.cmd worker:resolve bot-check/bot-login --confirm-tree-stopped
```

Jika target investigasi `api`, gunakan `bot-check/api`. Recovery ini juga menyelesaikan task worker unknown pada target tersebut; jangan pakai bila worker/API terkait masih hidup. Tidak ada retry otomatis. Snapshot normal dihapus setelah selesai; snapshot crash yang tidak bisa diverifikasi dipertahankan sampai pemeriksaan lokal. Ringkasan tetap lokal sampai data directory dihapus operator.

### Diagnostik kegagalan Codex

Hasil `ANALYSIS_FAILED` menyertakan exit code dan kategori yang disanitasi. `POLICY` memerlukan pola penolakan eksplisit; kata “sandbox” dalam banner tidak cukup. HTTP 403 menjadi `UPSTREAM_DENIED`, bukan bukti penolakan sandbox lokal. Kategori tambahan: `SANDBOX_SETUP`, `SANDBOX_UNSUPPORTED`, `FILESYSTEM_ACCESS`, `MODEL_UNAVAILABLE`, dan `TLS`. Autentikasi, kuota, konfigurasi, jaringan, batas output, dan exit tanpa sebab yang dikenali tetap dibedakan. Pesan kegagalan JSONL yang dikenali diprioritaskan atas warning stderr. Raw error, prompt, dan credential tidak ditampilkan.

Investigasi dan tombol **Uji Codex** memakai pembentuk opsi yang sama: native executable, environment tersaring, model, backend Windows, permission profile, dan credential-store dari sesi autentikasi. Tambahkan pada `.env.agent` RDP:

```dotenv
CODEX_WINDOWS_SANDBOX=elevated
# Opsional: gunakan ID model yang tersedia pada sesi Codex Anda.
# CODEX_ANALYSIS_MODEL=gpt-6.2-sol
```

Model yang tidak diisi memakai default paket Codex, karena investigasi sengaja melewati config user. Tidak ada pemilihan model cadangan otomatis. `CODEX_HOME`, jika ditentukan, harus sama untuk login dan Agent. Gunakan akun Windows dan native `codex.exe` yang sama; `codex.cmd` hanya wrapper terminal. `CODEX_EXECUTABLE` dapat menunjuk native executable secara eksplisit. Jangan menyalin credential ke snapshot.

Windows Agent ini sebelumnya melaporkan build `17763`; jangan memilih MXC untuk mesin tersebut. Backend `elevated` memerlukan provisioning lokal. Nama backend tidak berarti model berjalan sebagai administrator. Backend `unelevated` tidak diterima konfigurasi aplikasi ini karena tidak mendukung deny-read yang diperlukan. Managed requirements tetap berlaku dan tidak dilewati. Lihat [dokumentasi sandbox Windows](https://learn.chatgpt.com/docs/windows/windows-sandbox).

### Urutan pengujian RDP

1. Perbarui source Windows, jalankan `pnpm.cmd install` dan `pnpm.cmd build`. Pertahankan `.env.agent`, registry, login, dan data directory. Perbarui/build Controller lokal juga karena kode diagnostik autentikasi bertambah. Tidak ada migrasi database.
2. Dari terminal Windows yang memakai identitas Agent, periksa konfigurasi tanpa model:

```powershell
$env:ENV_FILE = (Resolve-Path .env.agent).Path
pnpm.cmd analysis:check
```

Output menunjukkan versi/executable, akun Windows, lokasi Codex home, model, dan backend pilihan. Periksa kesesuaiannya dengan terminal login. Validasi parser memakai `app-server --print-startup-config` dengan CODEX_HOME sementara, sehingga tidak menguji credential store ataupun seluruh konfigurasi sesi aktual. Keberhasilan tahap ini bukan bukti sandbox/model bekerja.

3. Bila sandbox elevated belum diprovisioning, siapkan sekali pada RDP. Dari PowerShell **Run as administrator**, dengan identitas/home yang dipakai Agent:

```powershell
$agentIdentity = whoami
$agentCodexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
codex.cmd sandbox setup --elevated --user $agentIdentity --codex-home $agentCodexHome
```

Jika terminal administrator menggunakan akun berbeda, isi kedua variabel dengan identitas dan home akun Agent yang sebenarnya. Setup resmi ini dapat membuat akun sandbox lokal, mengatur firewall/hak logon, dan menyimpan pilihan backend. Aplikasi tidak menjalankannya otomatis. Penolakan oleh policy perangkat perlu diperbaiki pada perangkat tersebut, bukan dengan menonaktifkan sandbox.

4. Kembali ke terminal identitas Agent, jalankan canary tanpa model:

```powershell
$env:ENV_FILE = (Resolve-Path .env.agent).Path
pnpm.cmd analysis:sandbox-check
```

Pemeriksaan kini berjalan berurutan: RPC read-only → startup Node (`--version`) → canary dari file `canary.cjs`. Program multiline tidak lagi dikirim lewat `node -e`. Tahap yang gagal menghentikan tahap berikutnya; tidak ada retry otomatis atau fallback izin.

Canary membuat fixture pada workspace sementara terpisah dari data privat Agent. File dummy `private/outside.txt` berada pada direktori privat fixture yang ditambahkan secara eksplisit ke deny list Windows. Sukses hanya jika baca workspace berhasil, tulis workspace ditolak, dan baca file dummy privat tersebut ditolak. Hasil menyertakan `readDenyScope: explicitly-denied-private-canary-only`; hasil ini tidak menguji atau menjamin penolakan baca semua file di luar workspace. Tidak membaca source proyek atau melakukan request jaringan/model. Network tetap disetel disabled; konektivitas tidak diuji canary ini. Fixture dibersihkan setelah selesai. Hasil ini menguji tiga operasi tersebut, bukan seluruh batas keamanan OS.

Output kini memuat `passed`, daftar `steps`, dan `evidenceDirectory`. Tahap `RPC_PREFLIGHT` membaca konfigurasi efektif, managed requirements, dan `windowsSandbox/readiness`, serta menampilkan `filesystemMode`. Elevated dengan root deny yang masih terbaca akan menghentikan preflight. Status Windows harus `ready`; `notConfigured`, `updateRequired`, atau respons tidak dikenali menghentikan pemeriksaan. `NODE_STARTUP` harus mengamati versi Node dan exit 0 sebelum canary dijalankan. RPC menggunakan executable, akun, Codex home, dan override permission/model/backend yang sama. Seperti CLI sandbox, app-server tidak menyediakan flag exec `--ignore-user-config`; config user tetap dapat memengaruhi preflight. Konfigurasi efektif ditampilkan sebagai proyeksi field yang dikenali, bukan seluruh respons. Nama backend/profile dapat `unknown` bila versi tersebut tidak mengembalikannya. Readiness tidak membuktikan seluruh pembatasan file bekerja.

Output canary dalam `steps` menyertakan JSON diagnostik tersanitasi sebelum pesan OK/FAILED. `stage: CANARY_START_NOT_OBSERVED` berarti marker mulai dari program Node belum terlihat; belum membuktikan Node sempat menjalankan pemeriksaan file. `CANARY_EXECUTION` berarti marker mulai terlihat tetapi hasil lengkap belum tersedia. `BOUNDARY_CHECKS` berarti hasil lengkap tersedia; lihat `checks` dan `operations` untuk operasi yang gagal. Nilai check `null` berarti belum teramati, bukan operasi berhasil/ditolak. `ENOENT` pada baca luar workspace tidak dihitung sebagai bukti deny-read; yang diperlukan adalah penolakan akses.

Kegagalan konfigurasi, resolusi executable, persiapan fixture, dan cleanup memiliki stage tersendiri. `reason` membedakan pola error CLI, program Node, sandbox, spawn, timeout/terminasi, dan batas output 64 KiB. `win32Code`, `errorCode`, serta `signal` hanya menampilkan kode yang dikenali; field `stdoutPresent`/`stderrPresent` menunjukkan ada tidaknya output tanpa menampilkan isinya. Kategori adalah petunjuk, bukan kepastian diagnosis. Prefix native `windows sandbox failed:` yang belum memiliki penyebab lebih spesifik ditandai `WINDOWS_SANDBOX_LAUNCH_FAILED`. Jika gagal, kirim JSON diagnostik tersebut, bukan log mentah. Setup elevated yang sudah sukses tidak perlu diulang hanya karena exit code generik. Respons error RPC serta stderr command dibatasi 64 KiB per file dan disimpan di `evidenceDirectory` baru pada folder analysis. Stdout command yang gagal juga dapat disimpan lokal. Folder ini dipisahkan dari fixture dan dipertahankan setelah check; hapus sendiri setelah pemeriksaan. Pada POSIX folder memakai mode 0700 dan file 0600; pada Windows folder baru dibatasi memakai SID pengguna saat ini dan SYSTEM lewat `icacls`. Jika folder bukti privat tidak bisa disiapkan, check berhenti. ACL proyek/config/login tidak diubah. Jangan unggah file log mentah: log dapat memuat path, konfigurasi privat, atau credential dalam pesan error. Ringkasan JSON adalah output yang dapat dibagikan setelah ditinjau. Respons sukses `config/read` tidak ditulis ke file log. `rpc-process.json` berisi identitas proses helper dan dipertahankan hanya jika cleanup RPC belum terverifikasi. Check tidak mengambil lease/mengubah ledger Agent, memeriksa akun, melakukan login/logout, atau mengirim turn model.

Untuk menjalankan CLI check, cukup perbarui source di RDP; command membaca TypeScript langsung dan membangun protocol otomatis. Untuk mengaktifkan profil/snapshot baru pada investigasi dan Uji Codex, hentikan Agent, jalankan `pnpm.cmd build`, lalu restart Agent dengan ENV_FILE/data directory yang sama. Controller tidak berubah untuk perbaikan profil ini. Tidak ada migrasi database, reset ledger, login ulang, atau setup elevated ulang yang diperlukan hanya untuk mengganti profil.

Perintah `codex sandbox` tidak menyediakan `--ignore-user-config`, sehingga tahap canary memakai Codex home aktual, override permission/backend yang sama, dan `--include-managed-config`. Konfigurasi lokal lain dapat memengaruhinya; hasilnya adalah prasyarat diagnostik, bukan pengganti uji runtime. Jangan lanjut bila `SANDBOX_CANARY_FAILED`. Error `1385` mengarah ke hak logon akun sandbox; periksa konfigurasi Windows dan log lokal `.sandbox/sandbox.log`. Jangan kirim log mentah yang mengandung informasi privat.

5. Untuk aktivasi perubahan runtime model/backend sebelumnya, restart Controller dan Agent sekali setelah build. Perbaikan CLI preflight saja tidak membutuhkan restart. Jalankan **Periksa akun**, lalu **Uji Codex** di dashboard. Uji mengirim satu prompt tetap `OK` tanpa source proyek dan memakai kuota akun. Jika gagal, kategori baru menentukan apakah perlu memeriksa model/akun, koneksi, ACL, provisioning, atau policy. Akun tetap dapat terhubung walau readiness belum siap.
6. Setelah uji model berhasil, kirim `/codex bot-check/api jelaskan route service check berdasarkan file source yang tersedia, tanpa mengubah kode`. Agent hanya menyertakan `analysis.sourceFiles` yang diizinkan; menyebut folder `app` tidak otomatis memberi akses seluruh folder.

Investigasi tetap read-only, ephemeral, approval `never`, serta tidak mempunyai fallback izin yang lebih luas. Kode ini belum mengaktifkan edit/deploy. Keberhasilan Windows nyata harus dikonfirmasi dari hasil langkah di atas, bukan dari unit test Mac.

## Validasi perubahan

Unit test baru memakai respons DeepInfra dan proses OS tiruan. Tidak menjalankan bot produksi, melakukan pengecekan akun, mengirim WhatsApp, atau memanggil model berbayar. Aktivasi Windows nyata dan migrasi MySQL lokal tetap harus dilakukan pada mesin pemiliknya. Untuk cek parser dan skenario intent live opsional, lihat [diagnostik DeepInfra](deepinfra-check.md).

Referensi: [DeepInfra structured outputs](https://docs.deepinfra.com/chat/structured-outputs), [Codex non-interactive](https://learn.chatgpt.com/docs/non-interactive-mode), [Codex permissions](https://learn.chatgpt.com/docs/permissions.md), [Codex config reference](https://learn.chatgpt.com/docs/config-file/config-reference.md).

## Diagnostik worker/API berstatus unknown

Agent online hanya membuktikan koneksi, bukan bahwa PID worker masih terverifikasi. Task mutasi unknown pada satu project memblokir start/stop/restart baru sampai hasil eksekusi bisa dipastikan; jangan menghapus row, mengadopsi pemilik port manual, atau memperpanjang TTL untuk melewati kondisi ini.

Jalankan dari root repository Windows, memakai konfigurasi/data directory Agent yang sama. Agent boleh tetap hidup, tanpa recovery/reset:

```powershell
$env:ENV_FILE = (Resolve-Path .env.agent).Path
pnpm.cmd worker:inspect bot-check/api
```

Command membuka SQLite dengan `readOnly: true`, tidak memakai constructor runtime ledger, tidak mengambil lease, dan tidak mengubah task/outbox. Hanya menjalankan inspeksi OS tetap untuk membaca PID dan listener port. Tidak menjalankan bot, memanggil endpoint pengecekan akun, atau menghentikan proses. Output tidak mencetak command line, args, environment, credential, atau raw error OS.

Output memuat root PID yang tercatat dan waktu pembuatannya, kecocokan identitas sekarang, child tercatat yang masih hidup, PID listener port 4567, kecocokan konfigurasi, serta task lokal yang belum selesai. `OS_INSPECTION_FAILED`/`PORT_INSPECTION_FAILED` menunjukkan pemeriksaan tidak berhasil, bukan bahwa proses mati.

Status Telegram terbaru mempertahankan alasan `PID_NOT_RECORDED`, `PID_IDENTITY_CHANGED`, `ROOT_EXITED_CHILDREN_ALIVE`, atau `ROOT_NOT_FOUND_TREE_UNVERIFIED` sesuai bukti yang ditemukan. Status PID tidak ditimpa oleh kegagalan pemeriksaan health/port yang terpisah. Tidak adanya root maupun child tercatat belum membuktikan seluruh tree sudah berhenti. Gunakan bukti ini untuk menentukan langkah pemulihan selanjutnya; `worker:resolve` tetap hanya untuk operator yang sudah memastikan semua proses terkait berhenti.
