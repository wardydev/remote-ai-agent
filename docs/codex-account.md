# Akun Codex melalui dashboard

Modul **Akun Codex** mengelola login ChatGPT pada Windows RDP yang menjalankan Agent. Anda membuka tautan resmi di browser Mac atau perangkat lain, memasukkan kode sekali pakai, dan menyelesaikan otorisasi manual. Credential disimpan oleh Codex pada RDP, mengikuti akun Windows, `CODEX_HOME`, dan `cli_auth_credentials_store` yang sama dengan Agent. Aplikasi tidak menerima pasangan email/password.

Untuk **satu login yang diterapkan ke Windows dan VPS**, ikuti [panduan akun bersama](codex-shared-account.txt): migration 11, pembaruan semua Agent, serta store `file` wajib. Panduan di bawah menjelaskan operasi akun individual; store `auto`/`keyring` tetap didukung untuk operasi individual. Validasi refresh token bersama pada dua mesin masih menjadi langkah penerimaan setelah deployment.

## Aktivasi pertama

1. Pada komputer Controller, perbarui source lalu jalankan:

   ```sh
   pnpm install
   pnpm db:migrate
   pnpm build
   ```

   Migrasi 4 menambah `raa_codex_auth_state`, `raa_codex_auth_operations`, serta kolom audit `codex_auth_operation_id`. Migrasi 1–3 dan data project/task tetap dipertahankan. Tidak ada MySQL pada RDP.

2. Tambahkan pada `.env` Controller (pertahankan password dashboard dan owner yang sudah ada):

   ```dotenv
   TASKS_ENABLED=true
   DASHBOARD_ENABLED=true
   CODEX_AUTH_ENABLED=true
   ```

3. Pada folder source di Windows RDP, perbarui source dengan cara yang biasa digunakan, lalu:

   ```powershell
   pnpm.cmd install
   pnpm.cmd build
   $env:ENV_FILE = (Resolve-Path .env.agent).Path
   pnpm.cmd codex:auth-check
   ```

   Pemeriksaan ini hanya membandingkan skema RPC yang dihasilkan CLI dalam direktori sementara; tidak membaca credential, login, logout, atau menghubungi model. Kompatibilitas skema sudah diperiksa lokal pada Codex CLI 0.172.0. Ini belum membuktikan device authorization tersedia bagi akun/workspace Anda.

4. Tambahkan pada `.env.agent` Windows:

   ```dotenv
   SCRIPT_CONTROL_ENABLED=true
   CODEX_AUTH_ENABLED=true
   ```

   Pertahankan `AGENT_DATA_DIR`, token, registry, dan `CODEX_EXECUTABLE` yang sudah benar. Jalankan Agent dengan user Windows yang selama ini login Codex. Credential store `file`, `auto`, dan `keyring` didukung; `ephemeral` ditolak. Modul membaca pilihan store Codex dan menggunakannya juga saat membaca usage/investigasi/uji model. Jangan menggunakan dua proses Agent untuk satu data directory atau mengganti `CODEX_HOME` di tengah proses.

5. Restart Controller dan Agent **sekali untuk memasang modul**. Pada Windows:

   ```powershell
   $env:ENV_FILE = (Resolve-Path .env.agent).Path
   pnpm.cmd --filter @remote/agent start
   ```

6. Buka `/dashboard`, masuk menggunakan password dashboard, lalu pilih **Akun Codex**. Agent harus online dan mengirim capability `codex.auth`. Klik **Periksa akun** dahulu untuk memverifikasi akun yang sudah ada. Saat modul baru aktif, investigasi ditahan sampai akun terverifikasi; API dan PHP tetap dapat dikendalikan.

Pergantian akun berikutnya tidak membutuhkan migration, build, atau restart. Logout/login GUI ini tidak mengubah API atau script PHP.

## Penggunaan

- **Periksa akun**: membaca login dan limit saat ini, tanpa membuat permintaan model. Identitas ditampilkan tersamarkan. Limit yang terbaca tidak membuktikan model sudah siap.
- **Hubungkan akun**: untuk Codex yang belum login. Jika akun sudah terhubung, akun itu dipertahankan; gunakan Ganti akun untuk menggantinya.
- **Ganti akun**: tampilkan konfirmasi terlebih dahulu. Setelah Anda menyetujui, Codex lokal mengeluarkan akun lama dan memverifikasi logout sebelum memulai login baru. Ini bukan logout global semua perangkat.
- Saat **Menunggu otorisasi Anda**, buka `https://auth.openai.com/codex/device` melalui tombol resmi dan masukkan kode di dashboard. Pastikan browser sedang menggunakan akun baru yang Anda inginkan. Selesaikan login/MFA/consent sendiri. Jika device-code login dinonaktifkan, periksa pengaturan keamanan akun atau izin workspace ChatGPT; aplikasi tidak menggantinya dengan automation password/browser.
- Sukses login menghasilkan status **Terhubung**. Pilih **Uji Codex** untuk mengirim satu prompt tetap yang meminta jawaban `OK`, di direktori sementara kosong dengan tools dinonaktifkan. Ini memakai limit akun, tanpa source project. Hasil **Siap digunakan** terpisah dari status login. Gangguan jaringan/model/config atau limit tidak otomatis berarti akun sudah mati.
- **Logout Codex**: membutuhkan konfirmasi, melepas credential Codex lokal yang dipakai Agent. API dan PHP tetap berjalan.
- **Batalkan percobaan**: meminta Agent membatalkan dan membersihkan login yang bersangkutan, termasuk kemungkinan login selesai bersamaan dengan pembatalan. Tunggu hasil Agent sebelum mencoba lagi.

Jika Ganti akun gagal, dibatalkan, atau kedaluwarsa, akun lama **tidak dipulihkan otomatis**. Gunakan Periksa akun untuk melihat kondisi aktual, lalu hubungkan ulang bila diperlukan. Jika browser mengotorisasi akun lama lagi, riwayat akan menandai `SAME_ACCOUNT`.

Hanya satu operasi akun per Agent yang boleh aktif. Investigasi yang queued/aktif/unknown harus selesai atau dibatalkan dan direkonsiliasi dahulu. Selama operasi akun, investigasi baru ditahan dan pembacaan usage sementara tidak tersedia. Pembaca usage lama dihentikan sebelum credential dimutasi; respons terlambat dan cache lama dibuang. Perubahan identitas/generasi akun memisahkan dan membersihkan ringkasan context investigasi lokal. Riwayat task lama tetap tersimpan sebagai riwayat.

## Data dan akses

- MySQL menyimpan status terakhir, identitas tersamarkan, fingerprint HMAC (bukan email asli), plan, generasi, status/hasil operasi, TTL, actor dan audit. Tidak menyimpan password, OAuth token, isi `auth.json`, login ID provider, atau device code.
- SQLite Agent otomatis naik ke versi 4 untuk metadata akun dan jurnal operasi dengan sequence/ACK serta identitas proses Codex milik operasi. Device code dan provider login ID hanya berada di memori Agent; code dapat berada di memori Controller/browser selama percobaan aktif.
- Code hanya diambil dari endpoint dashboard yang memerlukan sesi login dan `Cache-Control: no-store`; tidak masuk respons bootstrap umum, task history, audit, Telegram, localStorage atau log. Navigasi keluar modul menghapus tampilan code. Reload dashboard dapat mengambilnya kembali selama Agent masih memegang percobaan aktif.
- Mutasi menggunakan sesi dashboard, validasi Origin, owner yang dikonfigurasi, input ketat, dan UUID idempotensi. Gagal kirim tidak menyebabkan login/logout diulang otomatis.
- Semua credential mengikuti penyimpanan resmi Codex. Lindungi folder profil Windows dan `AGENT_DATA_DIR` dengan izin privat. Jangan memasukkan credential akun ke form script atau Telegram.

## Koneksi putus dan pemulihan

Jika Controller/ngrok putus sementara Agent tetap hidup, operasi yang sudah diterima bisa tetap berlangsung sampai TTL. Buka lagi dashboard setelah terhubung; Controller meminta snapshot/jurnal Agent. Tidak ada replay otomatis login atau logout. Data akun offline ditandai sebagai data terakhir.

Jika Agent berhenti/crash, percobaan aktif menjadi terputus setelah identitas proses milik operasi diverifikasi dan dihentikan. Tidak ada login baru otomatis. Klik Periksa akun setelah sinkronisasi selesai. Jangan menutup proses Codex milik sesi lain secara sembarang.

Untuk `PROCESS_UNKNOWN`, jika pemulihan otomatis belum dapat membuktikan proses berhenti:

1. Hentikan Agent. Verifikasi secara manual semua proses Codex milik **operasi tersebut**, termasuk kemungkinan proses turunan, sudah berhenti. API/PHP tidak perlu dihentikan.
2. Setelah crash, tunggu lease SQLite sekitar 30 detik. Dalam folder source RDP, dengan `.env.agent` yang sama:

   ```powershell
   $env:ENV_FILE = (Resolve-Path .env.agent).Path
   pnpm.cmd codex:auth-resolve <operation-uuid> --confirm-codex-stopped
   ```

3. Restart Agent, tunggu hasil tersinkron, lalu Periksa akun. Perintah ini tidak membaca/menghapus credential dan tidak mengulang login/logout.

`LEDGER_LOST` berarti jurnal operasi Controller tidak ditemukan pada Agent. Bahkan bila sequence Controller masih 0, sistem tidak menganggap operasi pasti belum berjalan. Periksa `AGENT_DATA_DIR` dan pulihkan data directory asli terlebih dahulu. **Jangan menghapus SQLite untuk menghilangkan error.** Jika jurnal benar-benar tidak dapat dipulihkan, hentikan Controller dan Agent, verifikasi proses Codex terkait sudah berhenti di RDP, lalu jalankan dari komputer Controller:

```sh
pnpm codex:auth-resolve-controller <operation-uuid> --confirm-agent-and-codex-stopped
```

Ini hanya menutup operasi `unknown` milik Agent/owner terkonfigurasi dengan audit operator dan mempertahankan status akun unknown. Bila jurnal lokal masih mempunyai operasi pending, selesaikan juga lewat `codex:auth-resolve` sebelum restart. Sesudah keduanya terhubung kembali, gunakan Periksa akun. Skrip recovery tidak ditawarkan sebagai tombol GUI karena memerlukan pemeriksaan proses lokal.

## Pengujian penerimaan di RDP

Setelah migration dan aktivasi, uji Periksa akun yang sudah ada terlebih dahulu. Uji Ganti akun ketika Anda memang siap melepas akun lama: lihat tautan/kode dari Mac, otorisasi akun baru, pastikan identitas/plan diperbarui, lalu Uji Codex dan `/usage` Telegram. Pastikan API/PHP tetap berjalan. Uji juga pembatalan percobaan dan reconnect Controller dengan Agent tetap hidup. Pengujian otomatis memakai RPC/model palsu dan tidak melakukan pergantian akun nyata.
