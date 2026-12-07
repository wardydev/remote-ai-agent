# Multi-Agent workspace, backend, dan CloudPanel

Controller tetap satu. Mini App memilih pasangan **Agent + project**, bukan project ID saja. Telegram command lama dan dashboard script tetap menggunakan AGENT_ID utama; Mini App mendukung semua Agent yang diizinkan.

## Yang tersedia

- Daftar project lintas Agent, sesi/thread terpisah, draft terpisah, terminal terikat sesi.
- Daftarkan folder existing atau clone GitHub lewat form **Tambah project** atau tool Codex `workspace`.
- Rencana provisioning dahulu, lalu persetujuan sekali pakai. Clone tidak menjalankan dependency/install scripts. `codeReady` berbeda dari `runtimeReady`.
- Profil backend per project, cookies terenkripsi, request GET/HEAD memakai curl. Secret dikirim ke curl melalui stdin, tidak melalui command line atau chat.
- Codex menelusuri HTML/JSON dan link/search/pagination lewat agent loop native, tanpa DeepInfra. Peta navigasi ditemukan/disimpan melalui `backend.remember`.
- Site CloudPanel Node/PHP/static/reverse proxy melalui CLI, port otomatis jika Node/proxy belum ditentukan, certificate HTTPS dicoba setelah site dibuat. Aplikasi belum dianggap berjalan hanya karena site tersedia.
- Sesi idle dapat diparkir saat batas proses tercapai; thread tetap tersimpan dan dilanjutkan. Terminal/turn aktif tidak diparkir paksa. Restart melaporkan interruption dan tidak mengulang command.

## 1. Controller: tambah identitas Agent

Pertahankan AGENT_ID dan AGENT_TOKEN Windows yang sekarang. Tambahkan di environment Controller:

```dotenv
AGENT_CREDENTIALS={"vps-01":"TOKEN_BARU_UNIK_MINIMAL_32_KARAKTER"}
```

Buat token dengan `openssl rand -hex 32`, salin ke konfigurasi privat Controller dan Agent. Jangan commit token. Setiap Agent harus memakai token berbeda.

Jalankan dari repository:

```bash
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm build
```

Migrasi 9 menambahkan `raa_workspace_operations` dan `raa_backend_connections`. Tabel sesi lama sudah memiliki agent_id; riwayat tidak dipindah/dihapus. MySQL menyimpan metadata akses, bukan isi cookies. Metadata backend pada Agent adalah sumber operasional; mirror Controller diperbarui setelah penyimpanan akses lewat UI berhasil.

Restart Controller sebelum memperbarui Agent. Controller baru tetap mengirim command Mini App tanpa field routing tambahan ke Agent lama.

## 2. Agent VPS: setup sebagai root

Controller dan Agent adalah dua proses terpisah, walaupun repository dan VPS sama. Gunakan ENV_FILE terpisah, jangan menjalankan Agent dengan environment Controller. Contoh `.env.agent-vps`:

```dotenv
AGENT_ID=vps-01
AGENT_TOKEN=TOKEN_YANG_SAMA_DENGAN_ENTRY_VPS_DI_CONTROLLER
CONTROLLER_URL=wss://arkad.akunbox.cloud/agent
AGENT_DATA_DIR=/root/arkad-agent-data
SCRIPT_REGISTRY_FILE=/root/arkad-agent-data/projects.json
WORKSPACE_ROOT=/root/arkad-workspaces
WORKSPACE_ALLOWED_ROOTS=[]
WORKSPACE_MANAGEMENT_ENABLED=true
SCRIPT_CONTROL_ENABLED=true
REMOTE_CODEX_ENABLED=true
REMOTE_TERMINAL_ENABLED=true
REMOTE_MAX_LIVE_SESSIONS=1
CODEX_AUTH_ENABLED=true
CODEX_EXECUTABLE=/root/.nvm/versions/node/v24.13.0/bin/codex
CLOUDPANEL_ENABLED=true
CLOUDPANEL_EXECUTABLE=/usr/bin/clpctl
CODEX_USAGE_ENABLED=true
REGISTRY_MANAGEMENT_ENABLED=true
```

WORKSPACE_ROOT berbeda dari AGENT_DATA_DIR. Folder website existing dapat ditambahkan ke WORKSPACE_ALLOWED_ROOTS, misalnya `["/home/site-user/htdocs"]`. Root yang diberikan mengizinkan pendaftaran subfoldernya; jangan gunakan `/` jika tidak diperlukan. Site yang dibuat tool otomatis menambahkan document root-nya ke daftar yang diizinkan.

```bash
ENV_FILE=.env.agent-vps pnpm setup:workspace
ENV_FILE=.env.agent-vps pnpm workspace:check
ENV_FILE=.env.agent-vps pnpm mini:check
```

Setup membuat registry awal berisi **Workspace manager**, tanpa menjalankan aplikasi atau menimpa registry existing. `workspace:check` memeriksa penerimaan dynamic tools App Server tanpa turn model; `mini:check` memeriksa process/PTY. Login ChatGPT harus dilakukan sebagai root, sama dengan proses Agent.

Contoh PM2 (sesuaikan path repository jika berbeda):

```bash
cd /home/akunbox-arkad/htdocs/arkad.akunbox.cloud
ENV_FILE=/home/akunbox-arkad/htdocs/arkad.akunbox.cloud/.env.agent-vps \
  pm2 start apps/agent/dist/index.js --name arkad-agent-vps \
  --interpreter /root/.nvm/versions/node/v24.13.0/bin/node
pm2 save
```

Pada Mini App pilih **Periksa Codex Agent**, pilih vps-01, lalu periksa akun sebelum membuka sesi. Login CLI yang berhasil belum mengisi status verifikasi coordinator Agent. Pemeriksaan akun hanya membaca akun, tidak mengeluarkan akun lama.

## 3. Tambah project lewat prompting

Pilih **Workspace manager** pada Agent tujuan. Buat percakapan baru setelah upgrade agar thread memiliki tool workspace (thread lama dipertahankan, tidak ditimpa).

```text
Kids, siapkan project dari https://github.com/organisasi/repository dengan ID layanan-a.
Tinjau rencananya dulu, jangan install atau menjalankan aplikasi.
```

Codex memakai `project.plan`. Pada mode Coding, apply meminta persetujuan tombol sekali pakai. Pada Diskusi, apply ditolak. Alternatif: form **Tambah project** melakukan review dan approval secara langsung.

Setelah project terdaftar, pilih project tersebut untuk melanjutkan coding. Sesi manager tidak otomatis berpindah project. Dependensi, build, tes, dan startup dilakukan oleh Codex dalam workspace project setelah source diperiksa dan Dad menyetujui langkah yang diperlukan. GitHub SSH memakai SSH key root dan known_hosts yang sudah tersedia; HTTPS private repo memakai credential helper yang sudah tersedia. Token di URL ditolak.

Jika clone terputus, folder `.partial-<uuid>` dipertahankan untuk pemeriksaan; tidak ada retry otomatis. Jika registry berubah, rencana harus ditinjau lagi. Satu registry saat ini maksimal 8 project dan 16 script per project.

## 4. Environment dan akses backend

Pada project yang dipilih, buka **Akses backend / Env**:

- Environment: isi `.env` lewat form privat. File harus di-ignore Git dan tidak tracked. Penggantian file existing membutuhkan pilihan eksplisit. Tidak memicu restart aplikasi.
- Backend: nama/ID koneksi, origin HTTPS (tanpa path), halaman awal (misalnya `/admin`), kegunaan, cookie header `name=value; name=value`, dan expiry.
- Cookie maksimal 4096 karakter ASCII; masa simpan maksimal 30 hari, tidak memperpanjang masa berlaku sesi backend yang sebenarnya.
- Tersedia daftar metadata dan hapus akses. Mengisi ID yang sama memperbarui akses tersebut.

Cookies tersimpan AES-256-GCM di `<AGENT_DATA_DIR>/service-credentials`; kunci lokal `vault.key` berada pada direktori privat yang sama. Backup direktori Agent termasuk kunci jika perlu memulihkan akses. Enkripsi ini melindungi isi file tanpa kunci, bukan dari administrator mesin yang memiliki keduanya.

Contoh prompt:

```text
Kids, gunakan koneksi backend admin pada project ini.
Mulai dari halaman utamanya, cari halaman daftar service lalu temukan ID PNGTree.
Jangan mengubah data atau menjalankan login dulu.
```

Tool hanya menerima relative path pada origin yang didaftarkan, tidak mengikuti redirect otomatis, memakai TLS verification, timeout, dan batas respons. Jika mendapat redirect, Kids perlu memeriksa tujuan; domain lain memerlukan profil terpisah. Cookie expiry atau HTTP 401/403 dilaporkan sebagai kebutuhan autentikasi. HTTP 200 tidak selalu membuktikan login masih aktif; Codex harus memeriksa isi halaman.

HTML adalah data tidak tepercaya. Curl tidak menjalankan JavaScript. Source/browser dapat dipakai untuk menemukan endpoint bila HTML tidak berisi data; browser discovery otomatis belum menjadi bagian tool ini. POST/PUT/DELETE dengan cookies vault belum diekspos; pengujian yang mengubah state tetap perlu alur terpisah yang ditinjau.

## 5. CloudPanel

Pilih manager pada Agent Linux dengan CLOUDPANEL_ENABLED=true:

```text
Kids, siapkan site Node.js untuk layanan.domain.com dari repository ini.
DNS sudah siap. Pilih port kosong dan tunjukkan rencana sebelum membuat site.
```

Tool `site.plan` membaca ketersediaan CLI dan memilih port jika belum diberikan. `site.apply` membutuhkan approval, memeriksa port kembali, membuat site, kemudian mencoba certificate. Jika certificate gagal, hasil menyatakan site sudah dibuat dan HTTPS belum siap; jangan membuat ulang site.

Selanjutnya clone ke subfolder baru dalam site root atau daftar folder existing melalui project.plan. Default CloudPanel docroot mungkin sudah berisi file: tool tidak menimpanya. Sesuaikan docroot static/PHP sebelum publish. Clone dalam site baru mengikuti kepemilikan site user; jalankan aplikasi sebagai site user melalui proses deployment Codex yang ditinjau, walaupun Agent sendiri root. Password site user dibuat acak dan tidak dikembalikan ke chat; root dapat mengelola SSH key/password user lewat administrasi normal.

Tool tidak menganggap DNS mengarah ke VPS hanya karena domain dapat di-resolve. Validasi DNS, Nginx, ownership, certificate, runtime, health, dan restart dilakukan pada VPS sebelum menyatakan deployment berhasil. Belum ada site produksi yang dibuat dari lingkungan lokal.

## 6. Pengujian lokal dan ngrok

Gunakan database pengujian terpisah dan ENV_FILE khusus. Controller lokal dapat menerima Agent lokal serta Windows melalui HTTPS/WSS ngrok. Jangan menjalankan dua poller untuk bot yang sama.

- Untuk menguji Mini App saja, gunakan TELEGRAM_ENABLED=false pada Controller lokal dan arahkan menu Mini App ke ngrok. Poller VPS boleh tetap hidup.
- URL Mini App/allowed origin memakai HTTPS ngrok; Agent memakai WSS ngrok dengan path `/agent`.
- Domain ngrok aktif harus benar-benar mengarah ke port Controller pengujian.
- Jangan mengubah menu bot atau URL Agent produksi sebelum Controller pengujian siap.
- Setelah selesai, kembalikan menu dan koneksi Agent ke VPS. Database pengujian tidak diimpor ke produksi.

Commands otomatis:

```bash
pnpm typecheck
pnpm test:unit
pnpm exec vitest run tests/connection.test.ts
pnpm test:mini-ui
MYSQL_DATABASE=remote_ai_agent_workspace_test RUN_MYSQL_TESTS=1 \
  pnpm exec vitest run tests/mysql.integration.test.ts
pnpm workspace:check
```

Tes browser memakai mock Agent/model; tes curl HTTPS dan WebSocket menggunakan server lokal nyata. CloudPanel CLI dimock pada tes lokal. Pengujian integrasi CloudPanel nyata memerlukan VPS, domain contoh dan repository yang diizinkan.

### Preview lokal yang disiapkan pada implementasi ini

- Controller: `.env.mini-local`, port 3000, Telegram polling nonaktif.
- Agent: `.env.agent-workspace-local`, ID `local-dev`, CloudPanel nonaktif.
- Registry/data: `data/workspace-local-agent/`; repository contoh: `data/workspace-local-projects/`.
- Project awal: **Workspace manager**. Akun Codex lokal diperiksa lewat coordinator tanpa mengganti login.
- URL preview: domain ngrok yang dikonfigurasi pada MINI_APP_URL. Menu owner **Open Kids** diarahkan ke preview; tidak ada perubahan polling/webhook.
- Konfigurasi privat ini tidak ikut Git. Jangan menyalinnya sebagai konfigurasi VPS; gunakan contoh VPS di atas.

Menjalankan ulang dari dua terminal lokal setelah build:

```bash
ENV_FILE=.env.mini-local node apps/controller/dist/index.js
ENV_FILE=.env.agent-workspace-local node apps/agent/dist/index.js
```

Saat kembali ke produksi, arahkan menu ke MINI_APP_URL produksi dari konfigurasi VPS. Jika menu sempat diubah oleh setup pengujian, backup owner sebelumnya tersimpan di `data/workspace-menu-backup.json`; backup lama `.mini-menu-backup.json` dapat berasal dari pengujian terdahulu, jadi periksa tujuannya sebelum restore.

## Konteks backend otomatis pada AI Chat

Agent menyertakan snapshot metadata koneksi project pada setiap turn AI Chat: nama/ID, origin, halaman awal, kegunaan, expiry, dan beberapa path yang sudah ditemukan. Cookies, kunci vault, dan referensi internal credential tidak ikut dikirim ke model. Snapshot dibaca ulang, sehingga penambahan atau penghapusan akses terlihat pada pesan berikutnya tanpa membuat ulang project.

Contoh permintaan biasa: “Kids, cek jumlah rental hari ini dari backend yang sudah tersambung.” Codex diarahkan untuk memeriksa koneksi lalu membaca dashboard melalui workspace backend.list/backend.request. Ia tidak perlu mencari cookies dalam source atau menebak /health. Shell curl tidak otomatis membawa cookies vault; error jaringan sandbox pada shell tidak berarti tool Agent backend juga terblokir. Mode diskusi dan izin jaringan sandbox tetap dipertahankan.

Pembaruan ini membutuhkan source terbaru, build, dan restart Agent pada RDP/VPS yang mengeksekusi Codex. Tidak ada migrasi database baru. Sesi lama yang tidak memiliki tool workspace perlu percakapan AI Chat baru; riwayat lama tidak dihapus. Codex CLI pada Terminal menggunakan integrasi MCP terpisah; ikuti setup di bawah untuk mengakses koneksi yang sama.

## Backend dari Codex CLI di Terminal

Bridge MCP `arkad-backend` memberi CLI akses ke profil backend yang sama dengan AI Chat. Agent harus tetap hidup, tetapi Controller tidak terlibat pada request backend ini. Bridge hanya mendengarkan 127.0.0.1 pada port acak dan memerlukan token privat yang dirotasi setiap restart. File koneksi berada di `<AGENT_DATA_DIR>/backend-mcp/connection.json`; tidak ada token atau cookies di command line atau config MCP. Direktori ini tetap di luar repository dan webroot.

### Setup satu kali pada Windows RDP

Setelah source diperbarui, dari folder repository remote-ai-agent:

```powershell
pnpm.cmd build
$env:ENV_FILE = (Resolve-Path .env.agent).Path
pnpm.cmd setup:backend-mcp
```

Setup memakai Codex executable dan CODEX_HOME dari environment user Agent. Ia menambahkan/memperbarui satu MCP server bernama arkad-backend melalui `codex mcp add`, mempertahankan login dan konfigurasi MCP lain. Jalankan setup sebagai user yang sama dengan Codex Terminal, khususnya bila Windows username berbeda dari nama folder profil. Ulangi setup jika lokasi Node atau repository Agent berpindah.

Restart Agent setelah build. WORKSPACE_MANAGEMENT_ENABLED=true tetap diperlukan. BACKEND_MCP_ENABLED=auto (default) mengaktifkan bridge saat workspace management aktif; nilai false mematikannya. Tidak ada migrasi baru atau kebutuhan menambahkan ulang cookies.

Periksa dari folder remote-ai-agent:

```powershell
$env:ENV_FILE = (Resolve-Path .env.agent).Path
pnpm.cmd backend:mcp-check --project-dir "C:\Users\Administrator\remote-workspaces\rently-bot"
codex.cmd mcp list
```

Expected: ok=true, projectId=rently-bot, dan koneksi rently-backend. Pemeriksaan tidak memanggil model atau menampilkan cookies.

### Pakai dari Mini App Terminal atau PowerShell RDP

1. Keluar dari Codex CLI yang sudah terbuka (`/quit` atau Ctrl+C sesuai keadaan; jangan mengganggu command yang masih berjalan).
2. Pastikan folder terminal adalah root/subfolder project yang terdaftar.
3. Jalankan ulang `codex.cmd`. MCP dimuat saat CLI mulai; tidak perlu memakai AI Chat.
4. `/mcp` dapat dipakai untuk memeriksa arkad-backend dan tool backend_connections/backend_request.
5. Prompt biasa: “Kids, gunakan backend Rently yang sudah tersambung untuk mengecek jumlah rental hari ini. Konfirmasi tanggal, zona waktu dan sumber laporannya. Jangan mengubah data.”

Tool discovery memuat metadata koneksi otomatis, tanpa cookie. backend_connections membaca ulang profil setiap kali dipanggil; perubahan cookies dari UI berlaku pada request berikutnya. backend_request menerima connectionId dan relative path GET/HEAD; Agent memasangkan cookies dari vault. Tool tidak menerima projectId, shell command, cookie mentah atau URL lintas-origin.

Project dipilih dari **cwd proses MCP saat Codex CLI dimulai**, menggunakan folder terdaftar terdekat (realpath). Membuka CLI pada folder lain tidak memberikan akses ke koneksi Rently. Setelah pindah project, mulai Codex dari folder project tujuan. Jangan mengasumsikan `cd` pada command internal sesi lama mengubah binding MCP. Symlink dinilai berdasarkan lokasi sebenarnya. Jika registry memiliki dua ID pada folder yang persis sama, akses ditolak sebagai ambigu.

Jika Agent restart, stdio MCP membaca ulang descriptor pada panggilan berikutnya sehingga port/token baru bisa digunakan tanpa menyalin credential. Sesi yang sudah aktif sebelum registrasi MCP perlu dimulai ulang satu kali. Sandbox jaringan shell tetap seperti sebelumnya; request backend dilakukan oleh tool Agent. `/health` 404 pada curl manual bukan bukti koneksi backend vault gagal.

Diagnostik: BACKEND_MCP_AGENT_UNAVAILABLE berarti Agent/bridge belum hidup atau descriptor tidak bisa dibaca; MCP_WORKSPACE_NOT_REGISTERED berarti cwd bukan project terdaftar; BACKEND_NOT_FOUND berarti nama koneksi tidak tersedia pada project tersebut. Cookies kedaluwarsa diperbarui melalui form privat yang sama.

Rujukan registrasi stdio: [dokumentasi Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).

## Membaca halaman backend yang panjang

Dad tetap cukup mengisi URL/cookies dan bertanya biasa dari Codex Terminal. Tidak perlu menambahkan endpoint atau selector pada konfigurasi. Tool mengambil halaman menggunakan curl, lalu memisahkan ukuran unduhan dari ukuran balasan model:

- Maksimal unduhan 4 MiB. Melebihi batas dilaporkan `BACKEND_DOWNLOAD_TOO_LARGE`, bukan kegagalan balasan yang ambigu.
- Balasan berupa preview yang dihitung menurut ukuran JSON UTF-8 setelah escaping. Unicode atau banyak tanda kutip tidak lagi membuang seluruh hasil.
- Respons yang telah disamarkan disimpan **di RAM Agent**, maksimal 16 dokumen / 32 MiB, dengan masa berlaku 10 menit. Tidak ditulis ke repository atau ledger task. Cache hilang saat Agent restart.
- Preview menyediakan documentId, URL sumber, waktu pengambilan, judul, jumlah link/tabel/form, dan penanda truncated/nextOffset. HTTP 200 tidak dianggap bukti login sendiri.
- Codex dapat memakai backend_read (AI Chat: workspace backend.read) untuk membaca view text, html, links, tables, atau forms, mencari frasa literal/ID/tanggal, atau melanjutkan dari nextOffset. Ini tidak mengirim request jaringan baru.
- Pencarian literal mendukung kecocokan huruf besar/kecil ASCII. Offset adalah posisi karakter UTF-16 yang diberikan oleh tool; hasil potongan tidak memutus pasangan surrogate Unicode.
- Hasil pencarian berupa cuplikan, **bukan jumlah seluruh rental**. Codex harus memeriksa total laporan, filter tanggal, zona waktu dan pagination sebenarnya. Tidak menebak page=999999 untuk mencari total.
- Dokumen terikat pada project, koneksi, dan versi credential. Penggantian/penghapusan koneksi membatalkan dokumen lama. Dokumen kedaluwarsa harus diambil ulang melalui backend_request.

HTML diparse tanpa mengeksekusi JavaScript. Teks, link, tabel, form/filter dan JSON tertanam dapat ditelusuri; view HTML tersedia jika perlu menemukan endpoint yang benar. Nilai password, CSRF/token form dan cookies yang terpantul disamarkan sebelum disimpan/dibaca. Form hanya digunakan untuk memahami filter; tool tetap tidak mengirim POST atau mengeksekusi script.

### Update untuk fitur pembacaan bertahap

Ada dependency parser HTML baru. Setelah source disinkronkan pada RDP:

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
```

Restart Agent, kemudian keluar dan mulai ulang Codex CLI agar daftar tool memuat backend_read. Tidak perlu registrasi MCP ulang jika lokasi Node/repository tetap sama; tidak ada migrasi database atau konfigurasi backend baru. Cookies yang sudah tersimpan tetap digunakan.

Uji dari folder project yang benar:

> Kids, cek jumlah rental hari ini dari backend Rently yang sudah tersambung. Baca bagian laporan yang relevan dari respons lengkap, konfirmasi tanggal, zona waktu dan sumbernya. Jangan mengubah data.

Penanda truncated berarti masih ada bagian yang dapat dibaca dari cache, bukan berarti akses backend gagal. Jika data hanya dimuat JavaScript, Codex perlu menemukan dan meminta endpoint API yang dibuktikan dari halaman/source; curl tidak menjalankan browser.


## Proses aplikasi persisten dan status provisioning

Lihat [panduan pengujian runtime](testing-remote-runtime.txt) untuk update dan uji Windows/VPS.
Migrasi 10 menambahkan `raa_workspace_receipts`. Form apply sekarang mengirim operasi
asinkron ber-ID tetap, membaca progres Agent, dan menyediakan **Periksa penyiapan terakhir**
setelah dialog ditutup atau halaman dimuat ulang. Request status tidak mengulang clone.
Hasil source siap dibedakan dari aplikasi berjalan, dan hasil unknown tidak di-retry otomatis.

AI Chat menyediakan `workspace process.status/plan/start/logs/stop`; start/stop memerlukan
mode Coding dan approval sekali pakai. Terminal Codex menyediakan MCP `managed_process`
yang terikat project saat CLI diluncurkan. Tool MCP mutatif tidak tersedia pada native AI
Chat sehingga tidak melewati kontrol mode/approval native. Tidak perlu registrasi script
manual untuk setiap startup baru: Codex menyiapkan definisi setelah inspeksi repository.

Owner aplikasi diluncurkan langsung oleh Agent secara detached, bukan oleh App Server Codex.
Owner dan aplikasi tetap hidup ketika sesi Codex/Agent ditutup. Ledger menyimpan identitas
owner, mencegah duplikat, dan memverifikasi tree saat stop; log privat dibatasi ekor 32.768
karakter dan output tool sekitar 10.000 byte JSON. Ini tidak menyediakan auto-restart setelah crash/reboot,
dan tidak mengadopsi aplikasi yang sebelumnya sudah dijalankan di terminal biasa.

Konteks backend kini mengikuti scope terbaru Dad. Pertanyaan source lokal tidak wajib
mengakses backend; challenge yang terdeteksi diberi penanda `BACKEND_CHALLENGE`, tanpa
retry request yang sama atau bypass akses. RPC error menampilkan method/kode/alasan
allowlist, bukan pesan mentah, untuk membedakan thread hilang, izin, akun, dan jaringan.
