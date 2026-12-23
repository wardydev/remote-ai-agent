# Remote AI Agent

Controller lokal dan Agent Windows untuk kendali melalui Telegram. Implementasi mencakup koneksi, status/usage, dan task worker dummy yang memerlukan aktivasi; belum merupakan MVP lengkap. Tidak menggunakan Docker.

Dashboard privat untuk Agent, project, script, task, log, dan pendaftaran script dinamis tersedia di `/dashboard`. Ikuti [aktivasi dashboard](docs/dashboard.md) untuk migration 3, login, dan upgrade Agent sekali; penambahan script setelah aktivasi tidak memerlukan build/restart.

Modul [Akun Codex](docs/codex-account.md) menambahkan login/ganti akun ChatGPT melalui tautan device-code yang dapat dibuka dari Mac, pemeriksaan akun, logout, dan uji model. Aktivasi pertama memerlukan migration 4 dan `CODEX_AUTH_ENABLED=true` pada Controller serta Agent; pergantian akun selanjutnya dilakukan dari dashboard.

Untuk sekali otorisasi yang diterapkan ke Windows dan VPS, gunakan [akun Codex bersama](docs/codex-shared-account.txt). Fitur ini memerlukan migration 11, pembaruan Controller serta kedua Agent, dan penyimpanan kredensial `file`; pengujian refresh token di dua mesin tetap diperlukan.

## Yang sudah diimplementasikan

- Monorepo TypeScript: Controller Fastify, Agent native Node.js, shared protocol Zod.
- Koneksi outbound Agent lewat `/agent`: token terikat agent ID, validasi schema, pembatasan payload, heartbeat 15 detik, unreachable setelah 45 detik, reconnect dengan backoff dan jitter.
- Telegram private-chat owner whitelist: `/help`, `/agents`, `/status`, `/usage`; polling dikendalikan konfigurasi.
- Pembacaan limit Codex melalui stdio app-server lokal di Agent, dengan cache, timeout, dan penanda data lama.
- Konfigurasi lokal, generator token, import credential opsional, pemeriksaan environment/MySQL tanpa perubahan database.
- Worker dummy PHP/Node.js tanpa akses produksi serta contoh registry Windows.

Durable task queue MySQL, ledger SQLite, supervisor script terdaftar, kontrol start/stop/restart langsung untuk target jelas, dan command worker tersedia di balik konfigurasi aktivasi. Integrasi intent DeepInfra, dependency API/PHP, dan investigasi Codex read-only tersedia pada [panduan integrasi AI](docs/ai-integration.md). Voice note tersedia melalui [panduan voice](docs/voice.md), dengan transkripsi DeepInfra dan routing yang sama seperti teks. Perbaikan minor tersedia melalui workflow rencana dan approval. Presence koneksi tetap dipulihkan saat Agent register kembali.

## Setup lokal

Prasyarat: Node.js 22.17+, pnpm 10, MySQL lokal. Database `remote_ai_agent` sudah dibuat pada MySQL 9.4.0; kompatibilitas migration dengan versi ini masih perlu diuji. Default konfigurasi database: `127.0.0.1:3306`, user `root`, password kosong, charset `utf8mb4`. Tidak ada koneksi MySQL langsung dari RDP.

```sh
pnpm install
pnpm setup:local --import-credentials
pnpm doctor
pnpm typecheck
pnpm test
pnpm build
```

`setup:local` membuat `.env` dengan token Agent acak, permission `0600` pada POSIX, dan menolak overwrite. Opsi `--import-credentials` hanya membaca field `bot telegram`, `telegram id`, dan `API key DeepInfra` dari `credential.md`; nilai RDP tidak diimpor. Tanpa opsi itu, isi credential secara manual. Script tidak mencetak secret. `.env`, `.env.agent`, dan `credential.md` diabaikan Git.

`doctor` bersifat read-only. Exit code 1 menandakan ada pemeriksaan yang perlu dituntaskan; Codex/PHP belum terpasang di Controller tidak menghalangi tes koneksi. Validitas Telegram, DeepInfra, dan autentikasi Codex belum diperiksa oleh doctor.

## Tes koneksi pada satu komputer

Terminal pertama:

```sh
pnpm dev:controller
```

Terminal kedua:

```sh
pnpm dev:agent
```

Agent menggunakan `.env` yang sama untuk tes loopback. Harus muncul `Agent connected and registered`. Endpoint `http://127.0.0.1:3000/health` hanya menampilkan health Controller, tanpa metrics/secret.

Untuk mengaktifkan Telegram, isi token dan numeric owner ID, set `TELEGRAM_ENABLED=true`, lalu restart Controller. Uji `/agents` dan `/status`. Hanya jalankan satu consumer polling untuk bot yang sama. Mengaktifkan polling akan memproses pesan bot; setup/build/test tidak mengirim pesan Telegram.

Implementasi Telegram terbaru beserta `/usage`, PoC pembacaan limit Windows, dan langkah pembaruan Agent dijelaskan di [panduan Telegram](docs/telegram-setup.md). `.env` lokal yang sudah ada telah diaktifkan untuk restart berikutnya; `.env.example` tetap memakai polling nonaktif agar instalasi baru tidak memulai bot tanpa konfigurasi.

Command tambahan `/tasks`, `/scripts`, `/run`, `/stop`, `/restart`, `/logs` membutuhkan aktivasi task Controller dan script control Agent. Default keduanya nonaktif; migration dan registry dummy tidak dijalankan diam-diam. Lihat [panduan worker](docs/worker-tasks.md).

## Ngrok dan Windows RDP

1. Konfigurasikan ngrok authtoken pada komputer lokal melalui konfigurasi ngrok; jangan masukkan token ke repository.
2. Jalankan Controller, lalu jalankan `ngrok http 3000` pada terminal lain.
3. Gunakan hostname HTTPS endpoint yang diberikan ngrok sebagai `wss://HOST/agent` pada Windows. Ngrok meneruskan WebSocket ke port Controller lokal. Ngrok authtoken berbeda dari token Agent.
4. Copy repository ke `C:/remote-ai-agent` di RDP **tanpa** `credential.md`, `.env` Controller, dan folder `node_modules`. Install dependency dan build di Windows.
5. Copy `config/examples/agent.env.example` menjadi `.env.agent`. Isi token yang sama dengan Controller dan alamat WSS. File Windows hanya berisi konfigurasi Agent; jangan salin credential database/provider/Telegram.

PowerShell dari direktori repository Windows:

```powershell
.\deploy\windows\check-environment.ps1
pnpm install
pnpm build
$env:ENV_FILE = (Resolve-Path .env.agent).Path
pnpm doctor --agent
pnpm --filter @remote/agent start
```

Jalankan dengan akun Windows yang nantinya memiliki akses workspace dan login Codex. Agent dapat diuji di foreground dahulu; Task Scheduler dan reboot/logoff belum divalidasi. `.env.agent` harus dibatasi ACL ke account operator/Agent. Controller, ngrok, dan komputer lokal harus tetap aktif.

Jika endpoint berubah, perbarui `CONTROLLER_URL` pada Windows dan restart Agent. Token dikirim melalui header autentikasi, bukan URL. TLS WSS berakhir di ngrok untuk HTTP tunnel; jangan menganggapnya sebagai enkripsi langsung hingga proses Controller.

## Worker dummy dan workspace uji

```sh
pnpm dummy:worker
```

Gunakan Ctrl+C untuk menghentikan. Untuk pengujian terbatas, POSIX:

```sh
DUMMY_MAX_TICKS=2 node fixtures/dummy-worker/worker.mjs
DUMMY_MAX_TICKS=2 php fixtures/dummy-worker/worker.php
```

Di PowerShell, set `$env:DUMMY_MAX_TICKS = '2'` sebelum menjalankan worker. Worker hanya menulis stdout. Untuk memakai supervisor dan duplicate protection, ikuti [panduan worker](docs/worker-tasks.md), generate registry lokal melalui `pnpm setup:worker`, lalu aktifkan script control. Contoh registry Windows perlu disesuaikan dengan executable/path sebenarnya sebelum dipakai.

Untuk PoC Codex, buat repository terpisah dengan Git pada folder uji tanpa credential produksi. Login ChatGPT dilakukan langsung di RDP pada account Agent. Sandbox/read-only, resume, worktree, test, dan cancel harus lulus PoC sebelum adapter diaktifkan.

## Validasi dan batas fase

Pencarian script, penjelasan Codex dan eksekusi native oleh Agent setelah approval: [script sekali jalan](docs/script-sekali-jalan.md).

Untuk menguji analisis, persetujuan “gas koding”, hold “jangan koding dulu”, worktree, dan pengujian service dari Telegram/dashboard, ikuti [panduan pengujian coding dan service](docs/pengujian-coding-dan-service.md).

Test meliputi autentikasi owner/Agent, transport aman, batas protocol, stale presence, handshake nyata, reconnect registration replacement, dan identity mismatch. Test tidak memanggil Telegram, DeepInfra, atau OpenAI. Test handshake memerlukan izin membuka port loopback.

Lihat [checklist Phase 0](docs/phase-0.md) untuk status dan gate sebelum melanjutkan. Detail rancangan penuh berada di [PRD](PRD-Remote-AI-Agent.md).

Referensi implementasi: [ws authentication/upgrade](https://github.com/websockets/ws/blob/master/README.md#client-authentication), [grammY long polling](https://grammy.dev/guide/deployment-types), [mysql2 promise connection](https://sidorares.github.io/node-mysql2/docs/examples/connections/create-connection), [ngrok WebSocket](https://ngrok.com/docs/gateway/endpoints/http).

Percakapan Kids memakai [agent loop LLM](docs/agent-loop.md) dengan tool status/log, pencarian source publik, investigasi Codex, progres, dan jawaban ringkas. Aktivasi terbaru memerlukan migration 7 serta pembaruan Controller dan Agent sekali.

### Telegram Mini App

Mini App kini membuka **terminal PTY langsung** ketika proyek dipilih. AI Chat telah dihentikan; riwayat lama tetap dapat dibaca. Panduan update Controller/RDP/VPS dan validasi: [terminal langsung](docs/direct-terminal.txt).

Chat Codex native, terminal RDP, approval, preview gambar, dan review Commit/Push: [setup dan pengujian](docs/mini-app.md). Controller tetap memakai long polling yang sekarang.

Pemulihan terminal/sesi lama, judul dan arsip percakapan, serta safe area fullscreen Telegram: [penyesuaian Mini App](docs/mini-app-recovery.txt), versi terbaru membutuhkan migration 13 dan pembaruan Controller/kedua Agent.

Mini App mendukung pemulihan sesi Telegram otomatis, `/projects` dengan tombol terminal per Agent, serta Hapus permanen riwayat Mini App setelah penghentian sesi terkonfirmasi. Lihat [panduan terminal dan pemulihan](docs/direct-terminal.txt).

Panel Dashboard/Mini App untuk worker PHP notifikasi internal terdaftar: [kontrol notifikasi](docs/notification-services.md). Target ditinjau dan dikonfigurasi eksplisit; default tidak menjalankan service apa pun.
