Dokumentasi terminal langsung terbaru: docs/direct-terminal.txt. Bagian AI Chat/App Server di bawah merupakan catatan arsitektur lama.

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

Reverse proxy HTTPS tetap menuju `127.0.0.1:4002`. Pastikan `/mini-app`, `/mini-api/*`, serta kedua WebSocket `/agent` dan `/mini-api/terminal` diteruskan ke Controller dengan dukungan HTTP Upgrade. Tidak perlu webhook Telegram. File screenshot dibaca melalui API yang memerlukan autentikasi, bukan URL file publik.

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

Setelah Controller hidup kembali, menu **Open Kids** dipasang hanya pada private chat owner. Buka menu tersebut untuk melihat pemilih project. Pilih project mana pun, termasuk project kedua: aplikasi melanjutkan sesi terakhir project itu atau membuat satu sesi baru bila belum ada. Dropdown project juga benar-benar mengganti workspace aktif. **Percakapan baru** membuat sesi terpisah pada project yang sedang dipilih. Login Telegram ditolak untuk owner lain, signature salah, atau initData yang berumur lebih dari 5 menit. Token browser berlaku 1 jam dan disimpan di memori halaman; jika kedaluwarsa atau Controller restart, tutup lalu buka kembali dari Telegram.

Mode **Diskusi** memakai sandbox read-only. Mode **Coding** memberi workspace write dan meneruskan permintaan approval native yang didukung ke UI. Izin terkelola Codex tetap berlaku. Eskalasi dari mode diskusi ditolak. Raw reasoning tidak diteruskan; UI menampilkan pesan, aktivitas, ringkasan reasoning yang memang diekspos Codex, output command, dan diff.

Terminal menjalankan PowerShell sebagai user Agent. Diskusi read-only pada sesi yang sama dapat berlangsung sambil terminal hidup. Coding yang menulis file tetap ditolak bila workspace sedang dikuasai terminal; akhiri terminal dahulu sebelum memulai coding. Ini terminal manusia langsung; tidak melewati perintah script terdaftar atau intent LLM bot lama. Membuka tab Terminal langsung menyambungkan PTY yang sudah hidup atau membuatnya sekali di root project. Tidak perlu tombol Buka terminal atau `cd` untuk berpindah project. Berpindah project atau menutup tampilan tidak mematikan proses terminal lama.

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
5. **Terminal:** pilih project kedua dan ketuk Terminal; shell otomatis terbuka di root project itu. Jalankan `Get-Location` dan `node --version`. Uji Ctrl+C, Ctrl lalu huruf, Esc, Tab, arah, dan paste. Berpindah ke project pertama harus membuka terminal terpisah; kembali tidak membuat PTY tambahan. Uji Chat read-only saat terminal hidup, serta penolakan Coding sampai terminal diakhiri. Pada mobile, terminal mengisi layar dan menyesuaikan ukuran ketika keyboard atau rotasi mengubah viewport. Fullscreen native digunakan bila Telegram mendukungnya.
6. **Gambar:** dalam Coding, minta Codex memakai browser testing yang tersedia di RDP dan menyimpan PNG/JPEG di directory artifact yang diberikan dalam context turn. Klik **Hasil preview**, lalu buka/download gambar. Browser/Puppeteer tetap memerlukan dependency serta akses browser yang sesuai di RDP; fitur ini tidak otomatis memasang browser.
7. **Commit:** klik Git changes → Prepare Commit dengan form kosong. Codex mengusulkan file serta pesan secara read-only. Atau isi file/pesan sendiri untuk review terarah. Review diff, file, branch dan HEAD, lalu Setujui Commit. Hasil terverifikasi berdasarkan Git sesungguhnya, bukan kalimat model.
8. **Push:** Review Push menunjukkan remote/URL, branch dan HEAD. Setelah disetujui, Codex melakukan push tanpa force. Receipt mengecek remote HEAD menggunakan `git ls-remote`. Windows Git tetap memerlukan identitas commit serta akses SSH/credential remote yang valid. Pengujian otomatis memakai repository temp; tidak push ke repository produksi.
9. **Isolasi:** buka percakapan lain, pastikan jawaban tidak bercampur. Dua sesi yang mencoba menguasai workspace sama ditolak. Token/signature salah atau browser tanpa login tidak dapat membaca event maupun gambar.

## Penyimpanan dan batas awal

- Maksimal 4 App Server hidup dan 20 sesi tersimpan per Agent; gunakan kembali sesi lama. Tutup sesi aktif yang tidak digunakan agar tidak menahan pergantian akun/investigasi bot lama.
- Chat/event transport terpotong di bawah batas WebSocket 16 KiB, memiliki sequence dan ack setelah tersimpan. Agent menyimpan outbox di SQLite; Controller menyimpan event terenkripsi di MySQL. Koneksi putus tidak memicu retry efek otomatis.
- Screenshot PNG/JPEG maksimum 750.000 byte, maksimum 12 file per pengambilan. Controller menyimpan file terenkripsi privat dan metadata MySQL; endpoint kedaluwarsa setelah 7 hari, cleanup berjalan setiap jam. Payload gambar di packet journal diganti metadata setelah file tersimpan. Conversation/event source lain disimpan sampai kebijakan backup/retensi operator diterapkan.
- SQLite Agent dan Codex home mengandung konteks privat. Lindungi directory persistent serta backupnya. Jangan letakkan `MINI_APP_DATA_DIR` di folder website publik.
- Request tidak memperoleh respons berarti hasil belum pasti. UI meminta pemeriksaan/recovery; jangan mengirim ulang command mutasi secara membabi buta. Agent restart tidak memulihkan terminal interaktif atau approval lama secara otomatis.
- xterm.js 6.0.0 dan addon-fit 0.11.0 disajikan dari dependency aplikasi sendiri melalui `/mini-app/vendor/*`. Tidak memerlukan CDN atau build addon native Windows. Jalankan `pnpm install --frozen-lockfile` setelah pembaruan source.
- Input/output terminal menggunakan WebSocket browser yang diautentikasi lewat frame pertama, lalu koneksi Agent yang sudah ada. Token tidak ditaruh di URL. Tidak ada polling 700 ms, interval flush 250 ms, atau pencatatan database per karakter pada jalur ini. Input digabung singkat, diberi sequence per koneksi dan tidak diulang setelah putus. Output terbaru disimpan terbatas 128 KiB di memori Agent untuk reattach; ini bukan rekaman terminal permanen.
- Browser terputus tidak menghentikan PTY. Reconnect hanya attach kembali, tanpa mengirim ulang ketikan atau command. Jika input terakhir belum terkonfirmasi, periksa prompt/output sebelum mengulang. Agent restart tetap memerlukan recovery sesi; sesi tidak boleh diam-diam berpindah root.
- Bila muncul `TERMINAL_AGENT_UPGRADE_OR_OFFLINE`, update source, install, build, dan restart Agent. Registrasi Agent baru harus menyertakan `mini.terminal`; flag yang sudah ada tetap digunakan, tanpa credential atau migrasi database tambahan.

## Validasi pengembang

```sh
pnpm typecheck
pnpm test:unit
pnpm build
pnpm exec playwright install chromium
pnpm test:mini-ui
RUN_MYSQL_TESTS=1 pnpm exec vitest run tests/mysql.integration.test.ts
```

Jalankan integration MySQL hanya pada database pengembangan. `mini:check`, MySQL nyata, browser visual, koneksi ngrok, serta uji Windows adalah validasi runtime terpisah dari unit test. Keberhasilan unit test tidak membuktikan semua layanan eksternal tersebut sudah terhubung.

Pengujian browser mobile/desktop memakai backend dan WebSocket mock, tidak menyentuh RDP atau memanggil model. Uji Windows dan jaringan ngrok tetap diperlukan untuk mengukur latensi sebenarnya.

Pada uji MySQL ditemukan pembacaan nested JSON mengubah urutan properti payload approval lama. Store sekarang menormalisasi payload dengan schema yang sama saat menulis dan membaca, sehingga approval tidak keliru dibatalkan setelah round trip database. Tidak ada perubahan kebijakan approval.

## Pengujian langsung Controller lokal lewat ngrok

Untuk mode yang sedang Dad gunakan, ngrok mengarah ke Controller lokal port 3000. Konfigurasi privat `.env.mini-local` memisahkan pengujian dari `.env` utama: Mini App dan tasks aktif, Telegram polling/voice/agent loop nonaktif. Dengan demikian bot VPS tetap menjadi satu-satunya poller.

```sh
ENV_FILE="$PWD/.env.mini-local" node --import tsx apps/controller/src/index.ts
```

Tunnel yang sudah hidup tetap digunakan. Agent RDP diarahkan ke `wss://URL-NGROK/agent`, sementara menu owner menunjuk `https://URL-NGROK/mini-app`. Setelah update source Agent, jalankan install/build dan restart; tutup lalu buka ulang Mini App karena restart Controller mengganti token browser. Jangan menjalankan Controller lokal kedua pada port yang sama.

Controller harus diperbarui sebelum Agent yang mengiklankan capability baru. Jika kembali ke VPS yang belum diperbarui, nonaktifkan dulu `REMOTE_CODEX_ENABLED` dan `REMOTE_TERMINAL_ENABLED` di Agent supaya handshake compatible; untuk memakai Mini App di VPS, perbarui backend VPS terlebih dahulu.

## Perbaikan flow control terminal

History 128 KiB menjadi sekitar 180 KiB setelah base64/envelope. Pengiriman seluruh history dalam satu loop sempat melewati guard TLS 128 KiB dan menutup input meskipun Dad belum mengetik. Writer sekarang menunggu callback penulisan socket, berhenti sementara jika transport penuh, lalu melanjutkan saat buffer turun. ACK input mendapat prioritas atas history.

Browser baru menegosiasikan flow control melalui frame autentikasi. Controller membatasi output yang belum diproses layar ke 32 KiB dan melanjutkan setelah callback penulisan xterm mengirim `output.ack`. Browser lama tetap dapat tersambung tanpa output ACK. Semua antrean dibatasi; tidak ada penyimpanan database per karakter.

Input normal dikirim pada giliran event loop berikutnya, tanpa polling 700 ms. Maksimum input belum terkonfirmasi 16 KiB/32 paket, dengan buffer paste sementara 64 KiB. Kondisi buffer sementara penuh akan ditunggu, bukan langsung dianggap error. ACK yang tidak datang selama 15 detik menghasilkan diagnostik khusus dan input tidak dikirim ulang. Ukuran terminal yang sama tidak dikirim berulang.

Diagnostik Controller/Agent mencatat stage, kode, queued bytes, buffered bytes, dan session ID; tidak mencatat ketikan, source, cookies, atau isi output. `TERMINAL_AGENT_*` menunjukkan sisi pengiriman RDP, `TERMINAL_RENDER_ACK_TIMEOUT` menunjukkan layar belum mengakui output, dan `TERMINAL_INPUT_ACK_TIMEOUT` menunjukkan ketikan belum dikonfirmasi. PTY tidak otomatis dimatikan saat koneksi tampilan berhenti.

Setelah perbaikan ini update/build/restart Controller dan Agent sekali, lalu tutup dan buka Mini App kembali. Tidak ada migrasi database atau credential baru. Uji dengan history penuh, mengetik/paste, resize, disconnect/reconnect, lalu periksa alur Diskusi → Coding → approval → diff/verifikasi. Latensi jaringan HP–ngrok–RDP tetap terpisah dari hasil benchmark TLS lokal.

Saat reattach terminal yang sudah hidup, layar masuk fase replay singkat dan baru menerima input setelah history selesai diproses. Balasan otomatis VT/posisi kursor dari history lama tidak diteruskan sebagai ketikan baru ke PowerShell. Startup shell baru tetap menangani query terminal yang memang masih aktif.

## Multi-Agent dan provisioning

Panduan setup Agent VPS, pendaftaran GitHub/folder, CloudPanel, cookies backend via curl,
serta pengujian lokal/ngrok: [workspaces.md](workspaces.md). Controller memerlukan migrasi 9.

## Pemulihan sesi, arsip, dan fullscreen Telegram

Perubahan terbaru memerlukan migration **12** di Controller dan pembaruan/build/restart Controller serta kedua Agent. Lihat [langkah penyesuaian](mini-app-recovery.txt). Riwayat dan thread lama tetap disimpan; Codex dapat menolak resume thread, sehingga keberhasilan login tidak otomatis membuktikan resume lintas akun. Terminal dapat dibuka tanpa resume chat.

Daftar percakapan menampilkan judul atau nama project beserta ID pendek. **Ubah nama**, **Arsipkan**, dan **Arsip percakapan → Pulihkan** tersedia. Arsip menutup proses sesi setelah konfirmasi Dad dan menunggu ACK Agent; jika Agent offline/gagal, percakapan tetap terlihat. Arsip bersifat dapat dipulihkan dan tidak menghapus file proyek atau akun.

Error workspace menampilkan sesi penghambat dan tombol menutupnya. **Akhiri** terminal memakai jalur perintah Agent meski koneksi realtime terputus; status berhasil hanya setelah konfirmasi Agent. Fullscreen memakai safe area sistem dan area kontrol Telegram ([referensi Telegram](https://core.telegram.org/bots/webapps#contentsafeareainset)); verifikasi browser mensimulasikan inset dan perubahan ukuran keyboard, sedangkan Telegram pada perangkat produksi tetap perlu pemeriksaan setelah deployment.
