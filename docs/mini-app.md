# Kids Mini App — Chat Codex dan Terminal

Mini App memakai Codex App Server **stdio di Windows RDP**, diteruskan melalui koneksi Agent yang sudah ada. Tidak ada DeepInfra atau peringkas tambahan pada jalur ini. Bot Telegram lama tetap menggunakan satu long polling di VPS.

Browser → HTTPS Controller → WebSocket Agent → Codex App Server lokal. Token bot, token Agent, dan credential Codex tidak dikirim ke browser. Browser memakai token sesi pendek setelah validasi `initData` Telegram untuk owner.

## 1. Perbarui VPS

Di folder project VPS:

```sh
git pull
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm build
```

Migration **8** menambahkan `raa_mini_sessions`, `raa_mini_packets`, `raa_mini_commands`, dan `raa_mini_artifacts`. Tabel/data lama dipertahankan. Command tersimpan sebagai metadata/hash; isi percakapan dan event dienkripsi AES-256-GCM.

Tambahkan ke `.env` Controller (port 4002 dan MySQL yang sekarang tetap digunakan):

```dotenv
MINI_APP_ENABLED=true
MINI_APP_URL=https://arkad.akunbox.cloud/mini-app
MINI_APP_ORIGINS=https://arkad.akunbox.cloud
MINI_APP_DATA_DIR=/home/akunbox-arkad/mini-app-private
MINI_APP_DATA_KEY=ISI_DENGAN_64_KARAKTER_HEX_ACAK
MINI_APP_PREVIEW_ENABLED=false
```

Generate key sekali dari terminal privat:

```sh
node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'
mkdir -p /home/akunbox-arkad/mini-app-private
chmod 700 /home/akunbox-arkad/mini-app-private
```

Directory harus bisa ditulis oleh user PM2 dan berada **di luar document root**. Simpan key bersama backup privat; menggantinya membuat event/gambar lama tidak bisa dibaca. Jangan kirim key ke Telegram/Git. Restart **proses Controller yang sekarang**, memakai nama PM2 yang Dad gunakan, dan `--update-env` bila environment PM2 berubah. Jangan menjalankan Controller/polling kedua.

Reverse proxy HTTPS tetap menuju `127.0.0.1:4002`. Pastikan `/mini-app`, `/mini-api/*`, dan WebSocket `/agent` diteruskan ke Controller. Tidak perlu webhook Telegram. File screenshot dibaca melalui API yang memerlukan autentikasi, bukan URL file publik.

## 2. Perbarui Windows Agent

Di repository Agent Windows, bukan folder service bot:

```powershell
git pull
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
$env:ENV_FILE = (Resolve-Path .env.agent).Path
pnpm.cmd mini:check
```

`mini:check` menjalankan proses Node sementara dan PTY di directory temp melalui API native Codex. Tidak ada turn model, login baru, commit, push, atau perubahan project aktif. Kedua tahap harus `passed: true`, diikuti `MINI_NATIVE_OK`. Ini perlu dijalankan di RDP karena pengujian Mac tidak membuktikan dukungan PTY pada Windows Server 2019.

Jika gagal, jangan mengaktifkan remote terminal dulu. Periksa versi Codex (schema implementasi diperiksa terhadap **0.172.0**), user Windows, Codex home, izin App Server dan dukungan PTY. Jangan mengganti sandbox menjadi full access untuk memaksa lolos.

Tambahkan pada `.env.agent`:

```dotenv
REMOTE_CODEX_ENABLED=true
REMOTE_TERMINAL_ENABLED=true
```

Tetap gunakan `SCRIPT_CONTROL_ENABLED=true`, `CODEX_AUTH_ENABLED=true`, registry, `AGENT_DATA_DIR`, user Windows, login, dan `CONTROLLER_URL=wss://arkad.akunbox.cloud/agent` yang sekarang. Restart Agent sekali setelah build. Gunakan **Periksa akun** di dashboard bila status akun belum terverifikasi. Menutup browser Mini App tidak menutup sesi Codex; **Akhiri sesi** melepas sesi serta terminalnya sebelum mengganti akun.

Workspace berasal dari root project yang sudah terdaftar di registry Agent. Tidak perlu mendaftarkan setiap script untuk terminal/Codex Mini App. Browser tidak bisa mengirim path workspace atau metode RPC bebas.

## 3. Buka di Telegram

Setelah Controller hidup kembali, menu **Open Kids** dipasang hanya pada private chat owner. Buka menu tersebut, pilih workspace, lalu **Percakapan baru**. Login Telegram ditolak untuk owner lain, signature salah, atau initData yang berumur lebih dari 5 menit. Token browser berlaku 1 jam dan disimpan di memori halaman; jika kedaluwarsa atau Controller restart, tutup lalu buka kembali dari Telegram.

Mode **Diskusi** memakai sandbox read-only. Mode **Coding** memberi workspace write dan meneruskan permintaan approval native yang didukung ke UI. Izin terkelola Codex tetap berlaku. Eskalasi dari mode diskusi ditolak. Raw reasoning tidak diteruskan; UI menampilkan pesan, aktivitas, ringkasan reasoning yang memang diekspos Codex, output command, dan diff.

Terminal menjalankan PowerShell sebagai user Agent. Terminal dan turn Codex tidak boleh menguasai workspace yang sama bersamaan. Tutup terminal sebelum meminta Codex melakukan pekerjaan baru. Ini terminal manusia langsung; tidak melewati perintah script terdaftar atau intent LLM bot lama.

## 4. Preview lokal + ngrok, tetap memakai bot/VPS sekarang

Di Mac, jalankan **hanya frontend/proxy preview**:

```sh
MINI_PREVIEW_BACKEND=https://arkad.akunbox.cloud pnpm mini:preview
```

Terminal lain:

```sh
ngrok http 4010
```

Ambil URL HTTPS tunnel. Preview UI tanpa backend/login: `https://URL-NGROK/mini-app?demo=1`. Halaman menandai data demo dengan jelas; tidak ada command yang dijalankan.

Untuk uji remote sebenarnya, VPS harus sudah memakai backend migration 8 dan Agent harus sudah diperbarui. Tambahkan origin tunnel ke `.env` VPS:

```dotenv
MINI_APP_ORIGINS=https://arkad.akunbox.cloud,https://URL-NGROK
```

Restart Controller VPS. Jangan mengubah URL Agent; Agent tetap terhubung ke VPS. Proxy lokal hanya meneruskan `/mini-api` ke origin VPS HTTPS yang dikonfigurasi.

Lalu, dari terminal Mac dengan `.env` berisi token bot/owner yang sama:

```sh
pnpm mini:menu set https://URL-NGROK/mini-app
```

Perintah ini menyimpan menu lama ke `.mini-menu-backup.json` yang diabaikan Git. Tidak menjalankan polling dan tidak mengubah webhook. Buka ulang menu Telegram. Untuk browser biasa selama pengujian saja, aktifkan `MINI_APP_PREVIEW_ENABLED=true` di VPS dan gunakan password dashboard yang sudah dikonfigurasi. Matikan lagi setelah selesai.

Pemulihan menu:

```sh
pnpm mini:menu restore
```

Hapus origin ngrok dari VPS setelah preview selesai. Restart VPS dapat mengembalikan menu ke `MINI_APP_URL`; pasang menu preview kembali jika diperlukan.

## 5. Urutan pengujian

Gunakan workspace Git percobaan untuk coding/commit; jangan uji perubahan pertama pada service aktif.

1. **Diskusi:** “Kids, jelaskan struktur project ini. Jangan mengubah file.” Pastikan aktivitas serta jawaban muncul, dan tidak ada perubahan Git.
2. **Kontinuitas:** lanjutkan “bagian mana yang perlu diperiksa berikutnya?” tanpa memilih project ulang. Thread Codex tetap sama.
3. **Coding minor:** pilih Coding, minta perubahan kecil pada file percobaan dan `node --check`. Periksa diff dan output pengujian asli. Approval native yang muncul dapat disetujui sekali atau ditolak.
4. **Reconnect:** tutup Mini App di tengah pekerjaan, buka kembali sesi yang sama. Event tersimpan diputar kembali untuk tampilan; turn tidak dikirim ulang. Restart Agent menandai sesi interrupted. **Buka kembali** adalah tindakan eksplisit untuk resume thread dan membersihkan App Server lama yang identitas prosesnya masih terverifikasi; turn/keystroke lama tidak diulang.
5. **Terminal:** saat Codex idle, buka Terminal, jalankan `Get-Location` dan `node --version`. Coba input, resize, Ctrl+C, tutup. Pastikan turn baru ditolak saat terminal masih terbuka.
6. **Gambar:** dalam Coding, minta Codex memakai browser testing yang tersedia di RDP dan menyimpan PNG/JPEG di directory artifact yang diberikan dalam context turn. Klik **Hasil preview**, lalu buka/download gambar. Browser/Puppeteer tetap memerlukan dependency serta akses browser yang sesuai di RDP; fitur ini tidak otomatis memasang browser.
7. **Commit:** klik Git changes → Prepare Commit dengan form kosong. Codex mengusulkan file serta pesan secara read-only. Atau isi file/pesan sendiri untuk review terarah. Review diff, file, branch dan HEAD, lalu Setujui Commit. Hasil terverifikasi berdasarkan Git sesungguhnya, bukan kalimat model.
8. **Push:** Review Push menunjukkan remote/URL, branch dan HEAD. Setelah disetujui, Codex melakukan push tanpa force. Receipt mengecek remote HEAD menggunakan `git ls-remote`. Windows Git tetap memerlukan identitas commit serta akses SSH/credential remote yang valid. Pengujian otomatis memakai repository temp; tidak push ke repository produksi.
9. **Isolasi:** buka percakapan lain, pastikan jawaban tidak bercampur. Dua sesi yang mencoba menguasai workspace sama ditolak. Token/signature salah atau browser tanpa login tidak dapat membaca event maupun gambar.

## Penyimpanan dan batas awal

- Maksimal 4 App Server hidup dan 20 sesi tersimpan per Agent; gunakan kembali sesi lama. Tutup sesi aktif yang tidak digunakan agar tidak menahan pergantian akun/investigasi bot lama.
- Event transport terpotong di bawah batas WebSocket 16 KiB, memiliki sequence dan ack setelah tersimpan. Agent menyimpan outbox di SQLite; Controller menyimpan event terenkripsi di MySQL. Koneksi putus tidak memicu retry efek otomatis.
- Screenshot PNG/JPEG maksimum 750.000 byte, maksimum 12 file per pengambilan. Controller menyimpan file terenkripsi privat dan metadata MySQL; endpoint kedaluwarsa setelah 7 hari, cleanup berjalan setiap jam. Payload gambar di packet journal diganti metadata setelah file tersimpan. Conversation/event source lain disimpan sampai kebijakan backup/retensi operator diterapkan.
- SQLite Agent dan Codex home mengandung konteks privat. Lindungi directory persistent serta backupnya. Jangan letakkan `MINI_APP_DATA_DIR` di folder website publik.
- Request tidak memperoleh respons berarti hasil belum pasti. UI meminta pemeriksaan/recovery; jangan mengirim ulang command mutasi secara membabi buta. Agent restart tidak memulihkan terminal interaktif atau approval lama secara otomatis.
- xterm.js dipin ke 6.0.0 melalui jsDelivr. Bila CDN tidak tersedia, output dan input baris tetap tersedia sebagai fallback; dukungan terminal penuh memerlukan bundle tersebut. Tidak ada package native tambahan yang harus dibangun di Windows.

## Validasi pengembang

```sh
pnpm typecheck
pnpm test:unit
pnpm build
RUN_MYSQL_TESTS=1 pnpm exec vitest run tests/mysql.integration.test.ts
```

Jalankan integration MySQL hanya pada database pengembangan. `mini:check`, MySQL nyata, browser visual, koneksi ngrok, serta uji Windows adalah validasi runtime terpisah dari unit test. Keberhasilan unit test tidak membuktikan semua layanan eksternal tersebut sudah terhubung.
