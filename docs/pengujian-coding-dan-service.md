# Panduan pengujian coding dan service

Panduan ini menguji alur **analisis → rencana → persetujuan → coding terpisah → review → pengujian**, melalui Telegram dan dashboard. Contoh menggunakan project `bot-check`, target `api`, dan lokasi Windows:

```text
C:\Users\Administrator\Downloads\bot-check-service-api
```

Source aplikasi aktif tetap di folder tersebut. Hasil coding dibuat di worktree terpisah; tidak otomatis diterapkan ke service aktif.

## 1. Persiapan sekali setelah pembaruan

1. Sinkronkan source terbaru ke Mac dan Windows RDP. `git pull` hanya mengambil perubahan yang sudah di-commit/push; perubahan lokal Codex belum tersedia di remote sampai dipublikasikan.
2. Hentikan Controller dan Agent sebelum mengganti build. Jangan menjalankan dua Agent dengan ledger yang sama. Gunakan `.env.agent`, registry, akun Windows dan direktori data yang sama seperti sebelumnya.
3. Build dan jalankan kembali kedua komponen.

Pada Mac, dari folder repository Controller:

```zsh
pnpm install --frozen-lockfile
pnpm build
pnpm dev:controller
```

Pertahankan MySQL dan ngrok yang sudah dipakai. Pastikan URL Controller pada Agent masih sesuai tunnel aktif.

Pada PowerShell Windows, dari repository Agent:

```powershell
Set-Location C:\Users\Administrator\Downloads\remote-ai-agent
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
$env:ENV_FILE = (Resolve-Path .env.agent -ErrorAction Stop).Path
pnpm.cmd --filter @remote/agent start
```

Project yang sudah memiliki `analysis.enabled=true` memakai discovery source otomatis. Untuk alur dasar, tidak perlu menambahkan daftar file atau command pengujian baru. Perhatikan override lama:

- `CODING_ENABLED` dan `SERVICE_TESTING_ENABLED` default `auto` jika tidak ditulis. Nilai `false` eksplisit tetap mematikan fitur; hapus override atau ubah menjadi `auto` jika ingin mengaktifkannya.
- Coding otomatis membutuhkan runtime script dan koordinasi akun Codex yang sudah aktif: `SCRIPT_CONTROL_ENABLED=true` dan `CODEX_AUTH_ENABLED=true`.
- `coding.enabled=false` tetap mematikan coding pada project.
- Jika pernah memasang contoh `coding.files: ["app.js"]`, pembatas itu masih berlaku. Hapus `files`/`verify`, atau object `coding` lama, jika ingin memakai discovery umum. Restart Agent setelah mengubah konfigurasi lokal.

Tidak ada migrasi database baru khusus perubahan ini. Database harus sudah mengikuti migrasi fitur sebelumnya. Jangan menghapus ledger untuk mengulang pengujian.

## 2. Pastikan koneksi dan akun siap

Kirim di Telegram:

```text
/status
/projects
/use bot-check
/scripts
```

Hasil yang diharapkan:

- `rdp-01` online dan project `bot-check` terdaftar.
- `/use` mengonfirmasi project aktif.
- `bot-check/api` muncul dalam daftar script.

Di dashboard, buka **Akun Codex**, gunakan **Periksa akun** dan **Uji Codex** bila kesiapan akun belum diketahui. Akun harus siap sebelum pengujian model. Tidak perlu login ulang jika masih valid.

Di PowerShell RDP, catat kondisi awal repository aplikasi:

```powershell
Set-Location C:\Users\Administrator\Downloads\bot-check-service-api
git rev-parse --show-toplevel
git rev-parse HEAD
git status --short
git worktree list
```

Folder project harus merupakan root Git dengan HEAD valid. Source yang dipilih untuk coding harus tracked dan bersih terhadap HEAD. Simpan catatan perubahan manual yang sudah ada; jangan melakukan reset atau commit otomatis untuk melewati pemeriksaan.

## 3. Uji analisis tanpa perubahan

Kirim:

```text
/codex bot-check/api jelaskan pemasangan router /api pada app.js berdasarkan source yang tersedia, tanpa mengubah kode
```

Harapan: task `analyze` selesai dengan `ANALYSIS_COMPLETED`, berisi penjelasan berbasis evidence. Source publik relevan ditemukan otomatis; model harus mengakui bila evidence tidak cukup.

Periksa kembali `git status --short` dan `git worktree list` di folder aplikasi. Tidak boleh ada perubahan atau worktree coding baru akibat analisis ini.

## 4. Uji rencana sebelum coding

Untuk percobaan awal yang mudah ditinjau, gunakan perubahan dokumentasi kecil pada file yang memang tersedia:

```text
/fix bot-check/api pada app.js, usulkan satu komentar singkat untuk menjelaskan pemasangan router /api. Pertahankan seluruh perilaku aplikasi. Susun identifikasi dan strategi dahulu.
```

Harapan:

- Action `plan`, kemudian `completed` dengan hasil `PLAN_READY`.
- Ada identifikasi, strategi, file usulan dan pengujian usulan bila tersedia.
- Belum ada source aplikasi yang berubah atau worktree coding baru.

Catat ID task plan. Gunakan ID task tersebut untuk memilih rencana; jangan menggantinya dengan ID proposal/hash.

Jika `app.js` tidak tersedia sebagai evidence, mengandung secret, terlalu besar, atau tidak bersih, pilih file source publik lain yang disebut dalam hasil analisis. Jangan menonaktifkan pemeriksaan secret atau memaksakan perubahan pada file yang belum diperiksa.

## 5. Uji “jangan koding dulu”

Setelah mendapat `PLAN_READY`, kirim:

```text
jangan koding dulu
```

Harapan: bot mengonfirmasi mode analisis. Rencana lama diblokir dan approval coding yang belum berjalan dibatalkan.

Coba salah satu cara berikut memakai rencana lama:

- Klik tombol coding lama, jika pesannya masih menampilkan tombol.
- Balas pesan rencana lama dengan `gas koding`.
- Kirim `gas koding <ID-TASK-PLAN-LAMA>`.

Harapan: rencana lama ditolak; tidak ada coding baru. Jika coding sudah aktif sebelum pesan hold diterima, bot hanya meminta pembatalan. Perubahan yang sudah dibuat tidak di-rollback otomatis; tinjau task dan worktree.

Hold berlaku untuk rencana/coding owner pada Agent tersebut, bukan untuk menghentikan API/PHP. Sesudah hold, buat rencana baru untuk melanjutkan. Analisis dan pembuatan rencana baru tetap read-only sampai Anda memberikan persetujuan baru.

## 6. Uji persetujuan dan coding

Kirim ulang permintaan `/fix` pada langkah 4. Tunggu `PLAN_READY`, lalu baca strategi dan file usulannya.

**Cara paling jelas:** balas pesan plan baru dengan:

```text
gas koding
```

Alternatif:

```text
gas koding <ID-TASK-PLAN-BARU>
```

Atau klik **Tinjau approval coding**, tinjau detail task `awaiting_approval`, kemudian pilih **Setujui & Mulai Coding**.

Harapan:

- Task `code` melewati antrean/eksekusi dan berakhir `completed` dengan `CODE_READY`.
- Laporan menampilkan ringkasan, lokasi worktree, diff preview, dan keterangan bahwa tes belum dijalankan.
- Source aplikasi aktif dan commit HEAD tetap sama seperti kondisi awal.

Di folder aplikasi pada RDP:

```powershell
git status --short
git rev-parse HEAD
git worktree list
```

Worktree baru boleh muncul. Tinjau diff lengkap pada lokasi yang dilaporkan, atau file:

```text
<AGENT_DATA_DIR>\code-workspaces\<ID-TASK-CODE>.diff
```

Bandingkan dengan strategi yang disetujui. Jangan menyalin hasil ke folder aktif sebelum review selesai.

Jika hasil `NO_CHANGES`/validasi gagal karena komentar sudah ada, gunakan perbaikan kecil lain yang benar-benar diperlukan dan buat plan baru. Plan yang sudah dipakai tidak digunakan ulang.

## 7. Uji pemeriksaan hasil coding

Pada pesan `CODE_READY`, pilih **Siapkan pengujian worktree**. Baca command yang ditampilkan sebelum menyetujui.

Harapan awal: action `verify`, status `awaiting_approval`. Belum ada pengujian dijalankan sebelum approval.

Setujui. Harapan akhir: `VERIFY_COMPLETED` dengan exit code/output.

| Pemeriksaan | Arti hasil exit 0 |
| --- | --- |
| `node --check <file>` | Sintaks satu file JS valid |
| `php -l <file>` | Sintaks satu file PHP valid |
| `node --test <file-test...>` | Tes Node yang disebut command berhasil |

Command ditemukan dari evidence yang tersedia atau override lama. Jika pemeriksaan tidak didukung, verifikasi belum tersedia. Exit 0 bukan bukti seluruh service benar. Snapshot tidak membawa `.env`, node_modules atau data produksi; tes yang membutuhkan dependency dapat gagal tanpa berarti perubahan kode pasti salah.

Sesudah verifikasi, pastikan API/PHP yang sudah berjalan tidak otomatis di-restart dan source aktif tetap sama.

## 8. Uji pilihan rencana dan penyimpanan konteks

Lakukan masing-masing skenario dengan plan baru yang belum dipakai. Gunakan `jangan koding dulu` untuk memblokir plan sebelumnya sebelum menyiapkan skenario berikutnya.

| Skenario | Langkah | Hasil yang diharapkan |
| --- | --- | --- |
| Satu plan aktif | Buat satu plan, kirim `gas koding` tanpa reply | Plan tunggal project aktif disetujui |
| Dua plan aktif | Buat dua plan, kirim `gas koding` tanpa reply | Bot meminta pilihan; tidak menjalankan coding |
| Pilihan eksplisit | Balas salah satu dari dua plan dengan `gas koding` | Hanya plan yang dipilih diproses |
| Ucapan ambigu | Kirim `ok`, `gas koding?`, atau `kalau saya bilang gas koding nanti` | Tidak ada task coding yang disetujui |
| Controller restart | Buat satu plan; restart Controller; tunggu Agent online; balas plan dengan `gas koding` | Konteks tersimpan, plan tetap dapat dipilih jika masih valid |
| Hold lalu restart | Buat plan; kirim hold; restart Controller; coba setujui plan lama | Tetap ditolak; restart tidak menghapus hold |
| Plan kedaluwarsa | Tunggu lebih dari 30 menit, lalu setujui plan | Ditolak; buat plan baru |
| Target berubah | Pindah project dengan `/use`, lalu kirim consent tanpa referensi | Tidak mengambil plan project lain |

Untuk uji penolakan source berubah, lakukan hanya pada project uji: buat plan, ubah file yang ada dalam evidence atau HEAD, lalu setujui plan lama. Harapan: `WORKFLOW_FAILED` dengan diagnostik stale/dirty; tidak menerapkan rencana lama. Review perubahan manual sebelum memulihkan file.

## 9. Uji endpoint API aktif

Ini menguji service yang sudah berjalan pada port `4567`, bukan worktree hasil coding yang belum diterapkan.

Kirim:

```text
/scripts bot-check/api
/testservice
```

Pastikan API `running` dan HTTP ready. `/testservice` menampilkan test yang tersedia dari discovery/config. Gunakan ID yang benar dari daftar, misalnya:

```text
/testservice bot-check/api-health
```

Harapan awal: `service-test`, `awaiting_approval`, dengan URL/method dan penjelasan dampak. Tinjau bahwa target adalah `http://127.0.0.1:4567/health`, lalu setujui.

Harapan akhir: `SERVICE_TEST_COMPLETED`, status HTTP, durasi dan hasil kesesuaian. HTTP 200 pada health hanya membuktikan endpoint merespons; tidak membuktikan login/premium.

`completed` berarti runner selesai. Laporan `testPassed=false`/hasil tidak sesuai tetap harus ditindaklanjuti. Route parameter atau body dinamis belum tentu ditemukan; jangan menyimpulkan endpoint tidak ada hanya karena tidak muncul di daftar.

## 10. Uji credential melalui dashboard

1. Buka **Akun Codex → Perbaikan & Uji Service**.
2. Pilih project dan endpoint pengujian yang kontrak serta dampaknya sudah dipahami.
3. Isi ID, misalnya `service-a-test`, dan cookie pada form privat. Gunakan credential uji yang memang berhak Anda gunakan.
4. Simpan; periksa metadata. Nilai cookie tidak boleh ditampilkan kembali.
5. Dari Telegram, gunakan ID test sebenarnya dan referensi credential:

```text
/testservice bot-check/<ID-TEST> service-a-test
```

Tinjau URL, metode, efek dan ID/versi credential, lalu setujui. Laporan tidak boleh memuat cookie mentah, Set-Cookie atau body respons arbitrer. Ini runner HTTP; bukan otomatisasi browser atau injeksi cookie jar Puppeteer.

**Uji versi credential:** siapkan task test tetapi jangan approve; ganti cookie dengan ID yang sama di dashboard; approve task lama. Harapan: task lama gagal sebelum request dikirim karena versi berubah. Buat task baru untuk memakai versi terbaru.

Jangan kirim cookie asli melalui Telegram/voice. Jika ingin memeriksa penolakan format teks, gunakan nilai dummy, misalnya `Cookie: session=DUMMY-NOT-A-REAL-COOKIE`; harapannya bot meminta input lewat dashboard dan tidak meneruskannya ke intent/Codex.

## 11. Voice dan dashboard sebagai jalur alternatif

Setelah pengujian teks berhasil, ulangi skenario sederhana melalui voice:

```text
Coba perbaiki komentar pada app.js, jangan koding dulu.
```

Periksa transkripsinya. Harapan: hold tersimpan dan rencana tetap read-only bila permintaan perbaikan cukup jelas. Jika STT salah atau target ambigu, klarifikasi; jangan menganggap transkripsi sebagai hasil investigasi.

Untuk approval voice, gunakan `gas koding` hanya ketika project aktif memiliki satu plan valid. Jika lebih dari satu, gunakan reply teks/ID task atau tombol untuk memilih.

Dashboard memakai workflow yang sama: form **Identifikasi & Buat Rencana** menghasilkan plan; buka detail task untuk review, approval coding dan verifikasi. Ulangi satu alur dari dashboard dan cocokkan task ID/status dengan Telegram.

## 12. Cleanup dan penanganan gagal

Untuk worktree percobaan yang sudah ditinjau, pilih **Tinjau Buang Worktree**, baca task discard dan setujui. Harapan: `WORKTREE_DISCARDED`; worktree percobaan dihapus, source aktif dan riwayat/diff tetap ada. Worktree dengan perubahan manual tambahan atau file untracked baru harus ditolak untuk menghindari kehilangan data.

| Temuan | Tindakan |
| --- | --- |
| Agent offline | Periksa Controller/ngrok, URL dan koneksi Agent sebelum membuat task baru |
| `queued`/`running` | Tunggu hasil; lihat `/tasks <task-id>`, jangan mengirim duplikat |
| `unknown` | Hasil belum pasti; tinjau dampak/proses lokal sebelum recovery; jangan retry otomatis |
| `PLAN_STALE`/`SOURCE_DIRTY` | Review source/HEAD dan buat plan baru; jangan reset perubahan manual |
| Evidence tidak cukup | Perjelas path/file; batas discovery bukan bukti semua source sudah diperiksa |
| `VERIFY_UNAVAILABLE` | Belum ada command yang didukung; jangan mengklaim tes sudah berjalan |
| `POLICY`/sandbox gagal | Gunakan panduan diagnostik; jangan menonaktifkan sandbox |
| Credential gagal | Periksa ID, origin, versi dan expiry melalui dashboard |
| Hold gagal tersimpan | Periksa Controller/MySQL dan task; bot tidak menjamin approval lama sudah diblokir |

Recovery workflow `unknown` hanya setelah dampak ditinjau dan seluruh helper terkait dipastikan berhenti. Hentikan Agent, gunakan ENV_FILE/data directory yang sama, lalu dari repository Agent:

```powershell
pnpm.cmd workflow:resolve <ID-TASK-WORKFLOW> --confirm-outcome-reviewed
```

Restart Agent untuk menyampaikan hasil. Command tidak membatalkan efek HTTP atau mengembalikan perubahan kode. Jangan memakai recovery proses worker untuk menutup workflow coding/testing.

## 13. Catat bukti dan hasil

Gunakan format berikut untuk setiap kasus. Jangan sertakan cookie, token, `.env` atau raw diagnostic log.

| Kasus | Task ID | Hasil yang diharapkan | Hasil aktual | Lulus/gagal |
| --- | --- | --- | --- | --- |
| Analisis | | `ANALYSIS_COMPLETED`, source tetap | | |
| Plan | | `PLAN_READY`, belum ada coding | | |
| Hold | | Plan/approval lama diblokir | | |
| Coding | | `CODE_READY`, hanya worktree berubah | | |
| Verifikasi | | Command/exit/output jelas | | |
| Ambiguitas | | Meminta pilihan, tanpa coding | | |
| Restart Controller | | Konteks/hold tetap berlaku | | |
| HTTP health | | Approval lalu hasil HTTP | | |
| Credential | | Metadata saja, versi lama ditolak | | |
| Cleanup | | Worktree dibuang sesuai approval | | |

## 14. Tes otomatis untuk pengembang

Dari repository pada Mac:

```zsh
pnpm typecheck
pnpm build
pnpm test:unit
```

Untuk integration test MySQL, jalankan dari terminal lokal yang memang dapat mengakses database development yang dikonfigurasi:

```zsh
RUN_MYSQL_TESTS=1 pnpm exec vitest run tests/mysql.integration.test.ts
```

Integration test memakai Agent ID uji terpisah dan melakukan cleanup. Jangan arahkan ke database produksi. Ini mencakup penyimpanan consent/hold lintas instance store, tetapi tidak menggantikan pengujian Telegram/RDP.

Verifikasi implementasi sebelumnya: **328 tes unit lulus**, typecheck dan build berhasil. Tes MySQL langsung dari lingkungan Codex terhalang `connect EPERM 127.0.0.1:3306`; pengujian Windows/Telegram dalam panduan ini belum dinyatakan lulus sampai hasil aktual dicatat.

Referensi konfigurasi dan batas implementasi: [AI integration](ai-integration.md#rencana-perbaikan-coding-dengan-approval-dan-pengujian-service).

Untuk skenario mencari script Node/PHP dan menjalankannya dengan batch ID melalui Agent, gunakan [pengujian script sekali jalan](script-sekali-jalan.md#pengujian-awal-di-rdp-tanpa-menyentuh-service-nyata). Fitur ini memakai proposal dan approval terpisah dari coding.
