> Untuk kemampuan voice terkini, lihat [panduan voice](voice.md). Start/stop/restart script terdaftar kini langsung diproses jika target jelas. Bagian berikut menjelaskan aktivasi Telegram awal.

# Telegram dan `/usage`

Implementasi read-only untuk `/help`, `/agents`, `/status`, dan `/usage [agent-id]`. Owner ditentukan oleh numeric Telegram user ID dan hanya private chat yang diproses. Command mutasi worker, voice, coding, serta durable task/history belum termasuk tahap ini.

## Controller lokal

`.env` lokal telah disetel `TELEGRAM_ENABLED=true` untuk restart berikutnya. Tidak ada proses polling baru yang dijalankan oleh proses implementasi. Credential tidak ditampilkan atau dimasukkan Git. Hentikan Controller lama sebelum menjalankan Controller baru; satu bot hanya boleh memiliki satu consumer long polling.

Dari direktori proyek:

```sh
pnpm typecheck
pnpm test:unit
pnpm build
pnpm telegram:check
pnpm dev:controller
```

`telegram:check` hanya memanggil `getMe` dan `getWebhookInfo`, tidak mengirim pesan, memulai polling, atau mengubah webhook. Jika ada webhook, operator perlu menyelesaikan perpindahan ke polling; script tidak menghapus webhook otomatis. HTTP 401 mengindikasikan token perlu diperiksa. Error jaringan tidak membuktikan token salah.

Biarkan ngrok tetap mengarah ke port 3000. Buka private chat dengan bot dari akun owner dan tekan Start. Uji `/help`, `/agents`, dan `/status` dengan jeda sekurangnya satu detik. Setelah polling aktif, menu command private chat diperbarui secara best effort. Jika perubahan menu gagal, command tetap bisa diketik langsung.

Semua pesan pengguna lain atau group diabaikan sebelum request Agent. Pembatasan frekuensi dan dedup update pada tahap ini berada di memori, sehingga reset ketika Controller restart.

## Pembaruan Agent Windows

Update kode `apps/`, `packages/`, `scripts/`, konfigurasi build/root package, dan lockfile pada folder repository Windows. Pertahankan `.env.agent` lokal Windows yang sudah bekerja. Jangan menyalin `.env` Controller, `credential.md`, `node_modules`, atau `dist` dari macOS.

Update Controller dahulu, lalu Agent. Agent baru mengiklankan capability `codex.usage`; Controller lama belum mendukung capability tambahan ini. Controller baru masih menerima Agent lama, tetapi `/usage` menampilkan belum didukung sampai Agent diperbarui.

Pada PowerShell Windows, dari folder proyek yang saat ini digunakan:

```powershell
cd C:\Users\Administrator\Downloads\remote-ai-agent
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
$env:ENV_FILE = (Resolve-Path .env.agent -ErrorAction Stop).Path
pnpm.cmd poc:usage
```

`poc:usage` membaca limit langsung pada akun Windows yang sedang digunakan tanpa Telegram. Script hanya menampilkan data quota yang disaring, tidak menampilkan email/token/raw diagnostics. Jalankan dengan account Windows yang sudah login Codex melalui ChatGPT.

Pengaturan Agent opsional:

```dotenv
CODEX_USAGE_ENABLED=true
CODEX_USAGE_TIMEOUT_MS=12000
```

Jika `CODEX_NOT_FOUND`/executable tidak ditemukan, set `CODEX_EXECUTABLE` pada `.env.agent` ke absolute path **native `codex.exe`**, bukan shim `codex.cmd`. Lokasi npm x64 default yang dideteksi otomatis:

```text
C:/Users/Administrator/AppData/Roaming/npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe
```

Sesuaikan dengan lokasi nyata instalasi. Jangan menambahkan prompt/argumen ke konfigurasi executable. Semua pemanggilan menggunakan argument array dan `shell: false`.

Setelah PoC berhasil, hentikan Agent lama melalui Ctrl+C, lalu start ulang dengan kode baru:

```powershell
$env:ENV_FILE = (Resolve-Path .env.agent -ErrorAction Stop).Path
pnpm.cmd --filter @remote/agent start
```

Tunggu `Agent connected and registered`. Di Telegram, kirim `/usage` atau `/usage rdp-01`.

## Arti output

- Persentase yang ditampilkan adalah **sisa limit akun ChatGPT**, dihitung dari `100 - usedPercent`.
- Periode diambil dari provider; tidak diasumsikan selalu 5 jam/mingguan.
- Reset dan waktu pengambilan menggunakan `DISPLAY_TIMEZONE` Controller, default `Asia/Makassar`.
- Penggunaan akun di perangkat lain dapat memengaruhi limit ini.
- Tidak ada perkiraan harga atau angka token per task yang dibuat dari persentase limit.
- Pembacaan sukses dicache 30 detik di memori. Cache tidak bertahan setelah Controller restart.
- Saat Agent offline atau pembacaan gagal, cache terakhir diberi label **DATA TERAKHIR** dan timestamp; tanpa cache bot menyatakan belum ada data tersimpan.
- Request bersamaan pada Agent yang sama digabung. Timeout Controller 20 detik; pembaca Codex 12 detik secara default, maksimal 15 detik. Kedua mesin perlu memiliki waktu sistem yang sinkron.

## Cara kerja pembacaan Codex

Agent menjalankan `codex app-server --listen stdio://` sebagai proses lokal singkat dan mengirim urutan `initialize` → `initialized` → `account/read` → `account/rateLimits/read`. Tidak ada thread/task AI yang dimulai dan tidak ada endpoint Codex publik. Data mentah akun disaring di Agent sebelum dikirim melalui WSS. Permintaan login/refresh credential dari server tidak dilayani otomatis.

Belum ada bukti pembacaan limit langsung pada Codex Windows 0.172.0 sampai operator menjalankan `poc:usage`. Jika method tidak didukung, bot melaporkan kondisi tersebut, tanpa mengarang angka atau membaca output UI secara scraping. Acuan: [Codex app-server](https://learn.chatgpt.com/docs/app-server).

## Acceptance manual

1. Owner private chat: `/help`, `/agents`, `/status`, dan `/usage` berhasil.
2. Akun lain dan group: tidak mendapat data dan tidak memicu pembacaan Agent.
3. RDP offline: bot tetap menjawab; `/usage` memberi status offline/cache lama.
4. Query usage berulang: hasil terbaru memakai cache, tanpa banyak proses Codex.
5. Codex belum login/CLI hilang/method tidak didukung: pesan aman, tanpa credential/raw error.
6. Restart Controller/Agent: request pending diselesaikan sebagai gagal/offline; tidak diputar ulang setelah reconnect.

## Bukti validasi implementasi

Typecheck, build, dan 30 test tanpa jaringan lulus saat implementasi. Test memakai API Telegram dan proses Codex tiruan, sehingga tidak mengirim pesan/inference. Test handshake termasuk satu alur penggunaan Controller–Agent nyata tersedia di `tests/connection.test.ts`, tetapi environment implementasi menolak pembukaan port loopback dengan EPERM. Jalankan `pnpm test` pada terminal lokal untuk melengkapi pengujian tersebut. Pemeriksaan Telegram langsung juga masih perlu dijalankan dari environment yang memiliki akses jaringan.
