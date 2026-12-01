# Diskusi script dan eksekusi sekali jalan

Codex membaca evidence source publik, mencari script dan menjelaskan kontraknya. **Agent menjalankan script**, bukan terminal Codex. Model tetap tanpa shell/tools eksekusi dan tidak diberi `.env` atau cookie. Script aplikasi yang di-approve berjalan native dalam project aktif, dengan dependency, jaringan, akses browser dan hak akun Windows Agent. Script dapat membaca `.env` milik project melalui kodenya sendiri; tidak otomatis diisolasi seperti pengujian worktree.

## Aktivasi

Update source Controller dan Agent bersama-sama, build, lalu restart keduanya dengan konfigurasi/path data yang sama. Tidak ada migrasi MySQL baru: action, request, proposal dan hasil memakai tabel task/approval/audit JSON yang sudah ada. Ledger SQLite lokal otomatis naik ke versi **6**; backup sebelum upgrade dan jangan downgrade Agent ke versi yang tidak mendukungnya.

Fitur default `ONE_SHOT_ENABLED=auto`, aktif jika runtime script dan koordinasi akun Codex sudah aktif. Tidak perlu konfigurasi per-file/per-ID. `ONE_SHOT_ENABLED=false` mematikan fitur; `true` eksplisit tetap memerlukan runtime script. Project harus terdaftar, `analysis.enabled=true`, executable Node/PHP tersedia pada allowlist runtime, dan takeover dikonfirmasi untuk eksekusi. Akun Codex harus siap untuk pembahasan baru.

Project tidak wajib clean/tracked Git untuk eksekusi script. Ini menjalankan source live yang ditinjau, berbeda dari coding di worktree. Source evidence yang dibaca untuk proposal di-hash dan diperiksa kembali sebelum eksekusi serta setiap command. Perubahan pada evidence membuat proposal lama ditolak. Ini bukan snapshot seluruh dependency/node_modules, environment, browser atau database; resource runtime tetap live.

## 1. Cari dan diskusikan dahulu

Pilih project:

```text
/use bot-check
```

Contoh:

```text
/codex bot-check/api cari update-canva-login.js, jelaskan cara kerja, argumen dan dampaknya. Jangan jalankan dulu.
```

Atau command eksplisit:

```text
/scriptinfo bot-check/api update-canva-login.js jelaskan cara pakainya
```

Bahasa alami juga tersedia:

```text
Cari script update-canva-login.js dan jelaskan cara pakainya.
```

Hasil: action `script-plan`, `SCRIPT_INFO`, penjelasan file, cara pakai, jenis proses dan dampak. **Tidak ada script yang dijalankan**. Jika nama file sama ada di beberapa folder, sebut path relatif lengkap. Discovery/evidence terbatas; bila belum cukup, bot tidak boleh mengklaim sudah memahami kontrak.

## 2. Siapkan ID yang akan diproses

Balas pesan pembahasan:

```text
Jalankan untuk ID 1 2 3 4 5
```

Bot memakai referensi guide dari reply. Tanpa reply, context disimpan di MySQL dengan scope owner/Agent/project dan harus cocok dengan tepat satu script yang masih valid. Jika beberapa script telah dibahas, bot meminta pilihan; sebut nama file atau reply pesan yang sesuai.

Permintaan lengkap tanpa pembahasan terpisah juga boleh:

```text
Jalankan update-canva-login.js untuk ID 1 2 3 4 5
```

Command eksplisit:

```text
/execscript bot-check/api update-canva-login.js 1 2 3 4 5
```

Ini **menyiapkan rencana saja**, bukan persetujuan eksekusi. Codex tidak memilih atau mengubah ID Anda. Argumen dibentuk Agent berdasarkan kontrak source yang ditinjau:

| Mode | Perintah untuk ID 1, 2, 3 |
| --- | --- |
| `single-id` | Tiga proses berurutan: `node file.js 1`, lalu `2`, lalu `3` |
| `ids-list` | Satu proses: `node file.js 1 2 3` |
| `no-args` | Satu proses tanpa ID, hanya jika source jelas tidak membutuhkan argumen |
| `unknown` | Tidak dapat dieksekusi; perlu penjelasan/kontrak lebih jelas |

MVP menerima maksimum **20 ID numerik unik**, masing-masing 1–20 digit. Spasi/koma boleh menjadi pemisah dalam prompt; nol awal dipertahankan sebagai string. Flag, shell operator, path tambahan, cookie dan argumen bebas tidak didukung. Script loop/server atau lifecycle belum jelas tetap sebagai pembahasan, bukan runnable one-shot. Entrypoint yang sudah terdaftar langsung pada supervisor diarahkan ke `/run`.

Hasil yang dapat dieksekusi adalah `SCRIPT_PLAN_READY`, memuat path, runtime, mode, ID, cara pakai dan dampak. Jika belum ada ID yang diwajibkan atau kontrak belum jelas, hasil tetap `SCRIPT_INFO`.

## 3. Tinjau dan approve

1. Pada `SCRIPT_PLAN_READY`, pilih **Tinjau Eksekusi Script**.
2. Task `script-run` dibuat dengan `awaiting_approval`.
3. Periksa executable, path relatif pada project aktif, mode, urutan ID dan dampak pada DB/login/browser.
4. Pilih **Setujui Eksekusi Script** atau **Tolak**.

`gas koding` hanya untuk persetujuan perbaikan kode, bukan untuk menjalankan script. Persetujuan eksekusi script memakai tombol approval task ini. Menyebut “jalankan” tidak melewati approval.

Proposal berlaku 30 menit; task approval/eksekusi maksimum 10 menit. Approval single-use, terikat owner, task, project, revisi registry dan payload proposal lengkap. Mengubah file evidence/registry, memakai proposal kedaluwarsa atau mengubah ID membatalkan kesesuaian rencana. Klik ulang rencana lama mengembalikan task yang sama; tidak membuat eksekusi ulang.

## 4. Runner dan hasil

Agent menggunakan executable native yang diizinkan, `shell:false`, working directory project dan argv literal. Tidak menjalankan PowerShell/cmd, `npm` script, command substitution atau terminal Codex berdasarkan prompt. Environment Agent disaring sehingga token Controller/DeepInfra tidak diwariskan. Ini tidak membatasi kode aplikasi yang memang di-approve menjalankan proses/dependency sendiri dalam hak akun Windows Agent.

- Eksekusi berurutan, maksimum **90 detik per command** dan dibatasi masa berlaku task keseluruhan.
- Output maksimum 128 KiB per command; laporan hanya cuplikan yang disanitasi.
- Berhenti saat exit nonzero, timeout, pembatalan atau hasil tidak pasti. Sisa ID ditandai `skipped`.
- Tidak ada retry otomatis, rollback database atau pembatalan efek login yang sudah terjadi.
- Proses diawasi dengan PID, waktu pembuatan dan executable; tidak dihentikan berdasarkan nama proses.
- Descendant yang teramati tetapi masih hidup setelah root selesai menyebabkan `unknown`; runner tidak mengklaim semua proses selesai atau otomatis membunuh sesi browser yang sukses.
- Proses yang tidak sempat teridentifikasi, spawn gap atau crash tetap memerlukan pemeriksaan operator. Identitas/captured descendants bukan bukti bahwa semua orphan yang tak teramati pasti sudah berhenti.

| Hasil | Arti |
| --- | --- |
| `SCRIPT_RUN_COMPLETED` | Semua command selesai dengan exit 0 |
| `SCRIPT_RUN_FAILED` | Command/validasi gagal; baca status setiap ID |
| `SCRIPT_RUN_CANCELLED` | Pembatalan sudah ditangani, bukan rollback efek |
| Status task `unknown` | Outcome/proses belum terverifikasi; jangan ulangi otomatis |

Exit 0 bukan bukti akun berhasil login; periksa output/status aplikasi. Ringkasan per-ID tersanitasi disimpan pada `AGENT_DATA_DIR/script-runs/<task-id>.json`, dengan akses privat. File ini bukan raw log lengkap; cuplikan dibatasi dan tidak dibersihkan otomatis. Redaksi bersifat heuristik: hindari logging credential pada script sumber.

Untuk meminta pembatalan:

```text
/cancel <task-id-script-run>
```

Untuk memantau:

```text
/tasks <task-id>
/scripts bot-check/api
```

Status API tetap dapat diperiksa saat batch berjalan. Mutasi project lain pada project yang sama diserialkan oleh task lock. Jika Agent restart ketika script sedang berjalan, operasi tidak dilanjutkan/diulang otomatis; tinjau hasil lokal dan proses yang masih hidup.

Untuk unknown, hentikan Agent dan pastikan helper beserta turunannya berhenti serta dampaknya sudah ditinjau, kemudian gunakan `workflow:resolve` sesuai [panduan recovery](ai-integration.md#outcome-unknown-dan-recovery). Jangan memakai `worker:resolve` untuk menutup task one-shot. Restart Agent untuk menyampaikan hasil. Recovery tidak mengulang ID atau mengembalikan efek yang sudah terjadi.

## Dashboard

Buka **Akun Codex → Perbaikan & Uji Service → Script sekali jalan**. Pilih project/target, isi path script dan ID numerik:

- **Cari & Jelaskan Script**: read-only.
- **Siapkan Eksekusi Script**: menghasilkan proposal untuk ditinjau.
- Detail task menyediakan **Tinjau Eksekusi Script**, approval dan hasil yang sama dengan Telegram.

## Pengujian awal di RDP tanpa menyentuh service nyata

Repository Agent menyediakan `fixtures/one-shot-id.cjs`. Script hanya mencetak JSON; tidak mengakses jaringan, browser, database atau menulis file. Satu ID per proses. ID `13` sengaja exit 1 untuk menguji stop-on-failure.

Dari repository Agent pada RDP, salin satu kali ke project terdaftar. Tolak overwrite file yang sudah ada:

```powershell
Set-Location C:\Users\Administrator\Downloads\remote-ai-agent
$fixtureTarget = 'C:\Users\Administrator\Downloads\bot-check-service-api\one-shot-id.cjs'
if (Test-Path -LiteralPath $fixtureTarget) { throw 'File sudah ada; periksa sebelum melanjutkan.' }
Copy-Item -LiteralPath '.\fixtures\one-shot-id.cjs' -Destination $fixtureTarget
```

Tidak perlu menambah script registry atau rebuild untuk file fixture baru. Pada Telegram:

```text
/scriptinfo bot-check/api one-shot-id.cjs jelaskan cara pakainya
/execscript bot-check/api one-shot-id.cjs 1 2 3
```

Harapan: pembahasan tanpa eksekusi; kemudian `SCRIPT_PLAN_READY`. Tinjau dan approve lewat dua langkah tombol. Hasil akhir `SCRIPT_RUN_COMPLETED` dengan tiga exit 0, ID tepat `1`, `2`, `3` dan `fixture:true` pada cuplikan output.

Uji kegagalan:

```text
/execscript bot-check/api one-shot-id.cjs 1 13 3
```

Setelah approval, harapan: ID 1 selesai, ID 13 gagal exit 1, ID 3 `skipped`; task `SCRIPT_RUN_FAILED`. Tidak ada retry.

Uji penolakan/duplikasi:

1. Buat proposal lain, buka review lalu **Tolak**. Tidak ada eksekusi.
2. Klik ulang tombol pada proposal yang sudah dijalankan. Task yang sama dikembalikan; tidak menjalankan ulang ID.
3. Buat proposal baru, ubah komentar file fixture sebelum approve. Harapan `SCRIPT_RUN_FAILED` sebelum spawn karena hash berubah. Buat pembahasan/proposal baru, jangan melewati guard.
4. Coba `jalankan one-shot-id.cjs untuk ID 1; whoami`. Harapan ditolak sebelum task eksekusi; shell tidak dipanggil.
5. Bila ingin menghapus fixture setelah selesai, hapus hanya file yang tadi disalin setelah memastikan tidak ada task yang memakainya.

Setelah fixture lulus, diskusikan `update-canva-login.js` yang sebenarnya. Jangan memakai ID produksi percobaan tanpa meninjau cara kerja dan efek script terlebih dahulu. Implementasi tidak mengklaim kontrak atau keberhasilan script tersebut sebelum source RDP diperiksa.
