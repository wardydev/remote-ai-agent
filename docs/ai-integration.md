# Integrasi AI dan kendali bot login

Alur percakapan terbaru tersedia di [Kids agent loop](agent-loop.md): chat biasa/voice → loop LLM DeepInfra → tool terkontrol → Agent Windows/Codex → jawaban ringkas. Loop menerima cuplikan source/log publik yang disanitasi untuk menalar hasil pemeriksaan. Credential tidak diteruskan; file cookie hanya metadata. Command eksplisit tetap tersedia. Dengan loop dinonaktifkan, router intent lama memakai instruksi Telegram dan metadata target saja.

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
4. Pada project dengan `analysis.enabled=true`, source publik ditemukan otomatis dalam folder project. `analysis.sourceFiles` kini opsional sebagai prioritas evidence. File privat, symlink dan direktori dependency/data dikecualikan; evidence dipilih sesuai pertanyaan, maksimum 20 file, 48 KiB/file dan 128 KiB total. Ini bukan klaim seluruh repository sudah dianalisis.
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
6. Setelah uji model berhasil, kirim `/codex bot-check/api jelaskan route service check berdasarkan file source yang tersedia, tanpa mengubah kode`. Agent mencari source publik relevan termasuk folder `app`, dengan batas evidence. Laporan harus menyebut kekurangan evidence; source privat tetap dikecualikan.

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

## Rencana perbaikan, coding dengan approval, dan pengujian service

Panduan langkah uji, contoh prompt, hasil yang diharapkan dan pencatatan bukti: [Pengujian coding dan service](pengujian-coding-dan-service.md).

Fitur menggunakan izin tingkat project yang sudah terdaftar dan memiliki `analysis.enabled=true`. Tidak wajib menambahkan `coding.files`, `verify`, atau `serviceTests` untuk pemakaian dasar. Tidak ada migrasi MySQL baru; konteks rencana, pembatalan, approval dan audit tetap memakai tabel task yang ada. Update/build Controller dan Agent bersama-sama, lalu restart keduanya. Backup ledger sebelum upgrade; jangan menghapus atau downgrade ledger.

Dengan runtime script dan koordinasi akun Codex yang sudah aktif, coding otomatis tersedia. `CODING_ENABLED` dan `SERVICE_TESTING_ENABLED` sekarang default `auto` jika tidak ditulis. Nilai `false` eksplisit tetap mematikan fitur; bila sebelumnya menyalin contoh `false`, hapus override tersebut atau ubah sekali menjadi `auto`. `SCRIPT_CONTROL_ENABLED`/`CODEX_AUTH_ENABLED` dan path registry/data yang sudah dipakai tetap berlaku. `coding.enabled=false` pada project tetap dihormati.

Agent menemukan source publik di folder project; file privat (`.env`, credential/cookie/key), symlink, Git metadata, dependency, upload, log, profile dan data dikecualikan. Relevansi dipilih dari pertanyaan dan nama file, maksimum 20 file/128 KiB, 48 KiB per file. Coding memerlukan Git root/HEAD valid dan source tracked bersih. File berisi secret yang perlu redaksi dilewati pada discovery coding. Jika evidence kurang, minta investigasi dengan path lebih spesifik; jangan menganggap semua file telah dibaca. Maksimum delapan file existing dapat diusulkan untuk satu rencana. File baru, perubahan massal, dependency install dan deployment bukan bagian workflow ini.

Pemeriksaan ditemukan otomatis: file Node test `.test/.spec.[cm]js` yang memakai `node:test` pada evidence menggunakan `node --test`; jika tidak ada, native Node `--check` pada satu file JS yang diusulkan, atau PHP `-l` pada satu file PHP. Command tepat disertakan dalam proposal/approval. Pemeriksaan sintaks bukan unit test, bukan semua file, dan bukan bukti perilaku service. Jika tidak ada pemeriksaan yang didukung, bot tidak mengklaim pengujian tersedia. Source test disalin ke snapshot sandbox tanpa `.env`, node_modules atau data produksi, network disabled, timeout 45 detik/output 32 KiB. Test yang butuh dependency dapat gagal; tidak ada instalasi otomatis.

Konfigurasi lama `coding.files`/`verify` tetap diterima sebagai override yang lebih sempit. Untuk project yang pernah diberi contoh pembatas `app.js`, hapus field `files`/`verify` (atau object `coding`) bila ingin memakai discovery project umum. Tidak perlu menambah konfigurasi baru setiap perbaikan. Git harus tersedia pada PATH Agent; checkout filter ditolak, hooks/fsmonitor dan protokol remote dinonaktifkan.

Endpoint `/health` dari script API ditemukan otomatis. Route Express GET/POST literal pada `app` atau router dengan mount lokal `require` + `app.use` yang dapat dipastikan juga ditemukan, maksimal 16 test. Route parameter, URL dinamis, import/mount kompleks dan body yang belum diketahui tidak ditebak. `/testservice` tanpa argumen menampilkan test tersedia. Kontrak spesifik tetap dapat ditambahkan melalui `serviceTests` sebagai override opsional; discovery tidak menjalankan source. Endpoint yang ditemukan belum membuktikan efek sampingnya aman: approval menampilkan URL, metode dan peringatan dampak yang belum dipastikan.

### Alur Telegram dan dashboard

```text
/fix bot-check/api identifikasi masalah timeout dan susun strategi perbaikannya
```

`@codex perbaiki ...` dan pesan imperatif `perbaiki ...` juga membuat rencana, bukan langsung mengedit. Jika target kurang jelas gunakan `/fix project/script ...`. Hasil `PLAN_READY` berisi identifikasi, strategi dan metadata proposal. Belum ada kode project diubah.

1. Pilih **Tinjau approval coding**. Task `code` baru berstatus `awaiting_approval` menampilkan strategi, daftar file, Git base commit, hash rencana dan masa berlaku.
2. Pilih **Setujui & Mulai Coding** atau tolak. Approval single-use, terikat owner/target/revisi registry dan payload. Alternatifnya balas pesan rencana dengan **gas koding**, atau kirim `gas koding <task-id>`. `gas koding` tanpa referensi hanya berlaku jika project aktif mempunyai tepat satu rencana/pending approval yang valid. Jika lebih dari satu, bot meminta pilihan. Jawaban "ok" umum, pertanyaan, negasi dan kalimat hipotetis tidak memberi izin. Plan berlaku 30 menit; task approval/eksekusi workflow 10 menit. Jika source/HEAD/revisi berubah, buat rencana baru.
3. Agent membuat Git worktree detached dengan checkout hanya evidence source publik yang dipilih; file tracked privat lain seperti `.env` tidak disalin. Codex tetap read-only dan menghasilkan kandidat isi file terstruktur. Agent memvalidasi scope/ukuran/redaksi lalu menulisnya hanya ke worktree setelah approval. Ini bukan shell/workspace-write bebas untuk model.
4. Hasil `CODE_READY` menampilkan ringkasan, daftar perubahan, lokasi worktree dan diff preview tersanitasi. Diff lengkap tetap lokal di `AGENT_DATA_DIR/code-workspaces/<task-id>.diff`. Tidak ada commit, push, merge, restart service atau deployment otomatis. Preview terbatas bukan keseluruhan diff; tinjau lengkap secara lokal sebelum penerapan manual.
5. Pilih **Siapkan pengujian worktree**, tinjau command verifikasi pada approval, lalu setujui. `VERIFY_COMPLETED` menampilkan exit code/output; exit 0 hanya berarti command yang didaftarkan tersebut berhasil, bukan bukti seluruh perilaku benar.
6. Jika ingin membuang hasil, pilih **Tinjau Buang Worktree** dan setujui task discard. Perubahan manual pada diff atau file untracked baru menyebabkan penolakan agar data tambahan tidak ikut dihapus. Riwayat dan file diff lokal dipertahankan. Revisi rencana dibuat dengan `/fix` baru; plan yang sudah digunakan tidak dieksekusi ulang.

Pesan **jangan koding dulu**, **analisis saja**, atau **diskusi dulu** disimpan sebagai hold: rencana lama diblokir, approval coding yang belum berjalan dibatalkan, task coding aktif diminta berhenti tanpa rollback perubahan yang sudah dibuat. Bot dapat tetap mengidentifikasi masalah dan membuat rencana baru secara read-only. Rencana baru memerlukan consent baru. Hold berlaku untuk rencana/coding owner pada Agent tersebut; script API/PHP tetap berjalan. Penyimpanan MySQL menjaga hold dan pemilihan rencana setelah Controller restart. Jika penyimpanan hold gagal, bot melaporkan kegagalan dan tidak mengklaim berhasil.

Dashboard: buka **Akun Codex → Perbaikan & Uji Service**. Form rencana memakai alur yang sama; review/approval/hasil tersedia di detail Tasks. API owner/session/origin guard dashboard tetap berlaku. Agent lama yang tidak mengiklankan capability workflow/testing tidak menerima action baru.

### Cookie privat dan pengujian endpoint

Pada panel Perbaikan & Uji Service, pilih project/endpoint terdaftar terlebih dahulu, isi ID credential dan **Cookie header** (`name=value; name2=value2`), lalu simpan. Nilai disimpan satu jam melalui form; protocol membatasi maksimum 24 jam. Vault AES-256-GCM memakai key lokal dan ACL pengguna Agent/SYSTEM. Pemegang akun Windows Agent/SYSTEM tetap dapat mengaksesnya; ini bukan perlindungan terhadap administrator mesin. Vault tidak diunggah dan tidak dimasukkan ke prompt, task, audit atau respons UI. Cookie aktif dimuat ke daftar redaksi lokal pada startup/sebelum penggunaan, termasuk nilai panjang dan varian URL/base64 umum, agar pantulan yang dikenali pada log ikut disamarkan. Jika vault tidak dapat dibaca untuk redaksi, pembacaan log/investigasi ditolak sementara; kontrol proses tetap tersedia. Redaksi tetap heuristik dan tidak menjamin seluruh transformasi/format atau credential lama yang sudah dihapus; hindari logging credential pada service asal. Jangan mengirim cookie mentah lewat Telegram/voice: voice terlebih dahulu diproses provider STT. Deteksi header cookie pada teks menolak routing ke intent/Codex, tetapi jangan mengandalkan deteksi heuristik sebagai pengganti input dashboard.

Credential terikat project, origin endpoint, UUID versi dan expiry. Mengganti cookie/origin menghasilkan versi baru; task yang memakai versi lama ditolak sebelum request. Daftar menampilkan metadata saja, termasuk item expired agar dapat dihapus. Maksimum 20 credential per project/100 file vault. Jika upload timeout, periksa daftar sebelum menyimpan ulang; upload tidak diulang otomatis. Credential expiry tidak otomatis menghapus file ciphertext; hapus melalui dashboard setelah tidak diperlukan. ACL private data Agent dan deny profil sandbox tetap wajib.

```text
/testservice bot-check/api-health
/testservice bot-check/service-a service-a-test
```

`service-a` harus cocok dengan test yang ditemukan otomatis atau kontrak opsional terdaftar; bot tidak menebak route parameter atau body request. Bahasa alami seperti “coba uji Service A menggunakan credential service-a-test” mencocokkan nama/ID test terdaftar dan meminta approval; target ambigu meminta diperjelas. Natural-language testing melalui voice juga menuju approval, dengan referensi credential saja.

Approval menampilkan URL/method, dampak yang didaftarkan, dan ID/versi credential. Endpoint harus HTTPS atau HTTP loopback terdaftar; query, fragment, username/password dalam URL ditolak. `cookiePlacement: header` mengirim header Cookie. Untuk endpoint POST yang menerima string cookie dalam JSON, gunakan `cookiePlacement: json`, `cookieField: cookie` (atau nama field terdaftar), serta `body` JSON statis bila diperlukan. Ini runner HTTP, bukan otomasi browser/Puppeteer atau injeksi cookie jar. Bentuk cookie lain membutuhkan adapter/kontrak terpisah.

Request tidak mengikuti redirect atau retry, timeout maksimum 30 detik, respons dibatasi 16 KiB. Laporan menampilkan HTTP/ekspektasi, durasi, dan hanya boolean/status konvensional yang dikenali. Body, header, Set-Cookie, dan pesan string arbitrer tidak dikirim karena bisa memantulkan credential. HTTP 200 tidak membuktikan premium/login berhasil; hasil domain dapat diuji melalui `assertions` lokal, misalnya `[{"path":"data.premium","equals":true}]`. Path JSON dibatasi hingga lima segmen, nilai ekspektasi hanya boolean atau status konvensional yang dikenali; laporan menampilkan sesuai/tidak sesuai tanpa mengekspor nilai arbitrer. `testPassed` terpisah dari status task completed: completed berarti proses pengujian selesai, bukan semua assertion lulus. `/testservice` menguji **service aktif pada URL terdaftar**; worktree hasil coding belum diterapkan, sehingga ini tidak otomatis menguji kode hasil perbaikan. Penerapan ke service aktif masih manual dan terpisah dari MVP ini.

### Outcome unknown dan recovery

Request HTTP yang sudah dimulai tetapi kehilangan hasil menjadi `unknown`, karena efek database/login/notifikasi mungkin sudah terjadi. Verifikasi dengan identitas/cleanup proses belum pasti juga tetap unknown. Tidak ada retry otomatis. Plan/code yang terputus tidak diteruskan setelah restart; worktree parsial dapat tetap ada untuk ditinjau. Ketidakpastian pada project menghalangi mutasi berikutnya.

Untuk menutup workflow unknown setelah meninjau dampak dan memastikan seluruh helper terkait berhenti, hentikan Agent (worker/API tidak perlu dihentikan oleh tool ini), gunakan ENV_FILE/data directory yang sama, lalu:

```powershell
pnpm.cmd workflow:resolve <task-id> --confirm-outcome-reviewed
```

Command lokal memeriksa identitas helper yang tercatat, menutup satu task workflow sebagai failed dengan audit, dan tidak mengubah status proses worker/API. Flag adalah pernyataan operator untuk gap identitas dan efek HTTP yang tidak bisa dibuktikan otomatis; ini tidak membatalkan efek yang sudah terjadi. Restart Agent untuk menyampaikan hasil outbox ke Controller. Jangan gunakan recovery worker sebagai pengganti review hasil pengujian. Jangan downgrade Controller/Agent saat workflow belum selesai atau unknown.

## Pencarian script dan runner sekali jalan

Codex mencari source dan menjelaskan cara pakai; Agent menjalankan Node/PHP native setelah approval, dengan ID numerik dinamis. Tidak memakai terminal Codex untuk eksekusi aplikasi. Lihat [panduan script sekali jalan](script-sekali-jalan.md) untuk command, batas, fixture pengujian dan recovery. Ledger Agent kini versi 6; update/build kedua komponen bersama, backup data, lalu restart. Tidak ada migrasi MySQL baru.

## Kids: konteks, ringkasan dan penerapan minor

Nama percakapan Kids, panggilan owner Dad; pembuka Inggris pendek dengan penjelasan Indonesia. `/projects` menyediakan tombol pemilihan, `/use <id>` dan `Kids, pindah ke project <id>` mengganti konteks. Project tidak berpindah otomatis hanya karena disebut dalam pertanyaan/reply. Perintah ber-target eksplisit dapat memilih project pertama jika belum ada konteks; sesudah itu pilih ulang dengan /use sebelum membahas project lain. Pergantian membatalkan approval pending pada project lain, bukan menghentikan proses/task yang sudah diotorisasi. Persetujuan diperiksa kembali terhadap project aktif.

`Kids, kenapa bisa begitu?` melanjutkan target investigasi terakhir dalam project aktif. Ringkasan historis Codex disimpan per owner/project/service/generasi akun; perubahan evidence ditandai dan tidak diperlakukan sebagai bukti keadaan terkini. Ini ringkasan konteks, bukan sesi CLI resume penuh. Source tetap ditemukan sebagai evidence; Codex tidak diberi terminal bebas.

Pesan tugas normal menampilkan acknowledgement, progress atau hasil ringkas. Tombol **Detail** menampilkan laporan teknis, ID dan metadata; `/tasks <id>` tetap tersedia. Laporan investigasi panjang diringkas DeepInfra memakai key/model intent yang sudah dikonfigurasi, hanya sebagai presentasi: approval, status proses dan hasil eksekusi tetap data Agent. Jika provider gagal, fallback adalah laporan deterministik Kids. Cache per task/version menghindari pemanggilan ulang bersamaan. Credential disanitasi sebelum peringkasan; jangan kirim credential di chat. Ringkasan AI bisa keliru; baca Detail sebelum mengambil keputusan berisiko.

`/scriptinfo` kini menyelaraskan batas panjang schema dengan validator dan mengembalikan diagnostik tahap/field, misalnya `SCRIPT_CONTRACT_INVALID`, `SCRIPT_MODEL_JSON`, `SOURCE_CHANGED`, atau validasi proposal. Tidak mencetak nilai field/raw model/credential. Tidak ada worktree untuk tugas ini. Ini perbaikan diagnostik dan ketidaksesuaian schema yang ditemukan; akar kegagalan RDP lama belum terkonfirmasi sampai diuji ulang.

### Uji dari Telegram

1. `/projects`, pilih bot-check. Kirim `Kids, cek status API`. Harapan acknowledgement/hasil singkat, tanpa task ID/PID; Detail tetap tersedia.
2. `/codex bot-check/api analisis logika service check`, lanjutkan `Kids, kenapa bisa begitu?`. Harapan konteks tetap bot-check/api dan bukti terbaru dibedakan dari ringkasan sebelumnya.
3. Sebut project lain tanpa /use. Harapan tidak ada task di project lain. Ganti lewat /use; approval pending sebelumnya dibatalkan. Tidak ada perubahan pada proses yang sudah berjalan.
4. Ulangi `/scriptinfo bot-check/api one-shot-id.cjs jelaskan cara pakainya`. Jika gagal, kirim **kode diagnostik dan nama field** dari Detail, bukan raw log/secret.
5. Buat rencana minor dengan /fix, review, approve coding dan jalankan verifikasi. Jangan menyetujui penerapan sebelum hasil dan command verifikasi jelas.

### Penerapan dan pemulihan melalui ponsel

Pada hasil `CODE_READY`, **Terapkan (proses harus berhenti)** membuat approval `apply`. Verifikasi worktree harus exit 0 pada diff yang sama. Penerapan dibatasi maksimum tiga file dan 100 baris tambah/hapus; perubahan package/lock/migration/SQL ditolak. Ini batas ukuran, bukan jaminan risiko; review dampak lintas service tetap wajib.

Hentikan worker/API melalui kontrol Telegram yang sudah ada sebelum menyetujui penerapan. Agent menolak proses tercatat running/unknown dan port health yang masih terpakai. Script belum pernah dikelola bergantung pada takeover yang sudah dikonfirmasi; proses manual tanpa port/identitas tercatat belum dapat dibuktikan tidak ada. Jangan menjalankan proses manual di luar supervisor selama alur ini.

Apply memeriksa HEAD/source/diff, menyimpan backup privat di workflow ledger, lalu mengganti file per-file secara atomik. Tidak ada commit/push, restart atau perubahan database otomatis. Source akan menjadi perubahan Git lokal; sebelum perbaikan berikutnya pada source tersebut, perubahan harus ditinjau dan dicatat ke Git melalui workflow pengembangan biasa. Versi ini belum menyediakan commit Git dari Telegram. Ini batas penggunaan berulang saat bepergian, bukan klaim seluruh maintenance dapat selesai tanpa operator.

Setelah `CHANGE_APPLIED`, gunakan `/run project/api`, cek `/scripts project/api`/health, lalu jalankan worker sesuai dependency. Health bukan bukti fungsi browser/login/premium. Jika hasil buruk, stop proses kembali, pilih **Tinjau Pemulihan Kode** pada task apply dan approve rollback. Backup hanya dipulihkan jika file aktif masih sama dengan hasil apply; edit manual ditolak agar tidak tertimpa. Jalankan kembali target dan periksa health.

Jika crash di tengah penerapan, status tetap unknown dan backup disimpan. Jangan restart/retry otomatis; perlu review lokal sebelum recovery. Rollback kode tidak membatalkan efek DB/login. Ledger SQLite kini versi 7, upgrade otomatis; backup dan update/build Controller serta Agent bersama. Tidak ada migrasi MySQL baru. Controller, MySQL dan tunnel tetap harus selalu tersedia agar Kids bisa dipakai saat laptop ditutup.

## Memori percakapan MySQL (migrasi 6)

Update Controller dan Agent bersama; jalankan `pnpm db:migrate` pada Mac sebelum restart Controller, kemudian build kedua mesin. Migrasi 6 menambah `raa_dialogue_state` dan `raa_dialogue_messages` tanpa menghapus data lama. Ini versi migrasi MySQL, berbeda dari versi SQLite Agent 7. Perbarui Agent karena payload read-only kini dapat membawa `conversationContext`.

Scope memori: owner + Agent + project, dengan maksimum 12 topik. Setiap topik menyimpan nama, target script, ID numerik yang diminta, browser yang disebut dan waktu pembaruan. Nilai ini bukan otorisasi maupun bukti konfigurasi tersebut tersedia. Pesan terbaru maksimum 12 diambil dari database, maksimal delapan dimasukkan ke context. Payload konteks dibatasi sekitar 4 KiB; riwayat lama dapat dipangkas dari input model tanpa menghapus parameter terstruktur.

Pesan/task deduplicated berdasarkan event/request. Koreksi ID/browser membatalkan approval pending dan proposal lama pada project yang sama; tugas yang sudah berdampak tidak otomatis di-rollback. Informasi sebelum pembentukan task dicatat terlebih dahulu agar koreksi tidak menunggu model. Selingan status/log/start-stop tidak mengganti topik diskusi yang ditunda. `Kids, lanjut PNGTree tadi` memilih kembali topik tersebut. `Kids, ganti ID jadi 1943` atau `Kids, ganti browser jadi test-browser-2` memperbarui parameter sebagai permintaan read-only, bukan langsung menguji service.

Setelah sekurangnya 18 event baru, DeepInfra dapat merangkum hingga 40 pesan historis, menyisakan pesan terbaru sebagai teks. Ringkasan disimpan hanya jika versi state belum berubah (compare-and-swap). Permintaan kompak bersamaan digabung; kegagalan provider tidak menggugurkan hasil task. Pesan mentah tersanitasi dipertahankan 30 hari, dibersihkan secara lazy ketika ada append pada scope tersebut. Ringkasan/topik tetap tersimpan; topik lebih dari 24 jam ditandai stale dan bukan bukti keadaan saat ini. Tidak ada vector database atau native Codex resume yang diwajibkan.

Konteks diberikan ke intent serta investigasi/perencanaan Codex sebagai data historis. Kontrol proses mengambil status terbaru dari Agent; approval tetap berasal dari tabel approval/proposal dan pemeriksaan lokal. Browser/ID yang ada di memori tidak otomatis menjadi argumen executable, tidak mengaktifkan endpoint baru, dan tidak melewati validasi kontrak. Ini belum merupakan adapter pengujian browser PNGTree yang menerima arbitrary browser config.

Jika storage belum dimigrasi/tidak bisa diakses, Kids menampilkan pemberitahuan konteks belum tersimpan; kontrol proses yang telah valid tidak diulang atau dibatalkan hanya karena penyimpanan konteks gagal. Koreksi parameter yang tidak dapat disimpan ditolak. Jangan mengandalkan ringkasan untuk tindakan berisiko ketika muncul pemberitahuan tersebut.

### Uji konteks

1. Pilih bot-check melalui /projects atau /use.
2. Kirim `Kids, periksa service login pngtree dengan ID 1942 dan browser konfig test-browser. Jelaskan dulu, jangan jalankan.` Tunggu investigasi; verifikasi ID/browser pada penjelasannya, bukan klaim pengujian sudah berjalan.
3. Kirim `Kids, cek log bot login` atau `/logs bot-check/bot-login`. Sesudah hasil, kirim `Kids, lanjut PNGTree tadi, jelaskan yang belum diperiksa`. Harapan konteks PNGTree/1942/test-browser tetap tersedia.
4. Kirim `Kids, ganti ID jadi 1943`, lalu `Kids, ganti browser jadi test-browser-2`. Harapan read-only dan proposal/approval lama menjadi tidak valid; tidak ada service dijalankan.
5. Restart Controller dan tunggu Agent online; ulangi pertanyaan lanjutan. Pilih project lain dan pastikan detail PNGTree tidak ikut terbawa; kembali bot-check untuk melanjutkan.
6. Untuk compaction, lakukan sekurangnya 18 event diskusi/hasil pada scope yang sama. Jika peringkas gagal, pesan terbaru/topik masih dapat dipakai. Jangan menafsirkan ringkasan sebagai approval.
7. Jalankan integration test database dari terminal lokal: `RUN_MYSQL_TESTS=1 pnpm exec vitest run tests/mysql.integration.test.ts`. Test memakai Agent ID uji dan melakukan cleanup, bukan menjalankan service nyata.

Migrasi dari lingkungan Codex gagal `EPERM` ke MySQL lokal. Kelulusan unit test bukan bukti migrasi atau skenario RDP sudah berhasil; catat hasil uji manual setelah migrasi.
