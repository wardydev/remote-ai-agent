> Pembaruan kebijakan: sejak migration 5, start/stop/restart script tidak memerlukan approval. Teks dan voice memakai antrean langsung untuk tindakan/target yang jelas; owner, registry, dependency, TTL dan verifikasi proses tetap berlaku. Bagian bukti pengujian lama di bawah merupakan catatan historis. Lihat [voice](voice.md) untuk aktivasi terkini.

# Durable task dan worker dummy

Tahap ini menambahkan antrean MySQL, ledger SQLite lokal, registry script, kontrol proses langsung, supervisor proses, dan command Telegram. Voice memiliki aktivasi terpisah; coding via Telegram dan remote self-update belum diaktifkan.

## Status implementasi dan aktivasi

Script control default **nonaktif** pada kedua aplikasi. Command Telegram read-only dan `/usage` tetap dapat dipakai tanpa database task. Aktivasi memerlukan migration MySQL dan konfigurasi lokal Windows yang eksplisit.

- Controller: `TASKS_ENABLED=true` setelah `db:migrate` dan `db:verify` berhasil.
- Agent: `SCRIPT_CONTROL_ENABLED=true`, absolute `AGENT_DATA_DIR`, dan absolute `SCRIPT_REGISTRY_FILE`.
- SQLite menggunakan `node:sqlite` bawaan Node.js 22.17+. Tidak memerlukan instalasi server/CLI SQLite atau dependency native tambahan. Pada Node 22, experimental warning dari modul SQLite dapat muncul.
- Data SQLite, WAL, log, dan registry lokal diabaikan Git. Data harus berada pada disk lokal persisten, bukan direktori sementara atau folder yang ditimpa saat update.

## 1. MySQL lokal

Database `remote_ai_agent` sudah dibuat oleh operator (MySQL 9.4.0, port 3306, user root, password kosong). Konfigurasi tetap dibaca dari `.env` Controller; credential tidak disalin ke Windows.

Jalankan dari terminal lokal macOS pada direktori repository:

```sh
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm db:verify
```

Migration menggunakan SQL version-controlled melalui `mysql2`, tanpa dependency ORM baru. Tabel memakai prefix `raa_`: `raa_agents`, `raa_projects`, `raa_scripts`, `raa_tasks`, `raa_task_events`, `raa_approvals`, `raa_audit_logs`, serta `raa_schema_migrations`. Database dan tabel lain tidak dihapus. Timestamp internal disimpan sebagai epoch milliseconds UTC. ID dibandingkan secara case-sensitive melalui collation `utf8mb4_bin`.

Migration mengambil advisory lock dan memverifikasi checksum. DDL MySQL melakukan implicit commit; jika terputus di tengah, perintah CREATE dapat dijalankan ulang. Versi migration baru dicatat setelah semua statement sukses. Jangan mengedit migration yang sudah diterapkan; buat migration lanjutan pada perubahan skema berikutnya. Backup data yang penting sebelum migration.

Setelah berhasil, ubah/tambahkan satu entry pada `.env`:

```dotenv
TASKS_ENABLED=true
```

Hentikan Controller lama, lalu:

```sh
pnpm build
pnpm dev:controller
```

Jika persistence diaktifkan tetapi skema/koneksi tidak siap, Controller gagal startup sebelum mengeksekusi task. Set `TASKS_ENABLED=false` untuk menjalankan kembali fitur read-only saat memperbaiki database. Proses implementasi tidak mengaktifkan task secara diam-diam.

## 2. Update dan persiapan Windows

Update source, root manifests, lockfile, `migrations/`, dan script baru di Windows. Pertahankan `.env.agent` yang sudah bekerja. Jangan menyalin `.env` Controller, `credential.md`, `node_modules`, atau `dist` macOS.

Dari PowerShell pada folder repository Windows:

```powershell
cd C:\Users\Administrator\Downloads\remote-ai-agent
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
node -e "console.log(typeof require('node:sqlite').DatabaseSync)"
pnpm.cmd setup:worker
```

Pemeriksaan SQLite harus menampilkan `function`. `setup:worker` membuat `config/projects.local.json` menggunakan lokasi Node dan repository Windows yang aktual, hanya untuk `fixtures/dummy-worker/worker.mjs`. Script menolak overwrite jika registry sudah ada. PHP tidak diperlukan untuk tes dummy Node ini.

Hentikan worker dummy yang sebelumnya dijalankan manual sebelum tes supervisor. Sistem ini hanya mengelola proses yang diluncurkannya sendiri; tidak mengadopsi terminal/proses manual yang sudah ada.

Ubah/tambahkan entry pada `.env.agent` (satu entry per key):

```dotenv
SCRIPT_CONTROL_ENABLED=true
AGENT_DATA_DIR=C:/Users/Administrator/remote-ai-agent-data
SCRIPT_REGISTRY_FILE=C:/Users/Administrator/Downloads/remote-ai-agent/config/projects.local.json
```

Sesuaikan absolute path bila repository berada di lokasi lain. Batasi ACL folder data dan registry ke operator/account Agent; mode POSIX `0600/0700` bukan pengganti ACL Windows. Pertahankan token dan endpoint WSS yang sudah diuji.

Hentikan Agent lama melalui Ctrl+C, lalu:

```powershell
$env:ENV_FILE = (Resolve-Path .env.agent -ErrorAction Stop).Path
pnpm.cmd --filter @remote/agent start
```

Controller baru harus berjalan lebih dahulu. Tunggu `Agent connected and registered`. Registry dikirim otomatis; belum ada worker yang dijalankan hanya karena Agent dinyalakan.

## 3. Command Telegram

Kirim dari private chat owner dengan jeda setidaknya satu detik:

```text
/scripts
/scripts poc/dummy-node
/run poc/dummy-node
/tasks
/logs poc/dummy-node 20
/stop poc/dummy-node
/restart poc/dummy-node
/tasks <task-uuid>
```

- `/scripts`: registry terakhir; online/unreachable. Dengan target, meminta status proses aktual melalui durable task.
- `/run`: start script allowlisted; proses yang terverifikasi masih berjalan menghasilkan `ALREADY_RUNNING`, bukan spawn baru.
- `/stop` dan `/restart`: langsung membuat task queued untuk target eksplisit. Rencana stop dependants diverifikasi terhadap registry; tidak ada tombol approval.
- `/logs`: 1–100 baris, dibatasi panjangnya dan disanitasi sebelum dikirim/disimpan pada task pusat.
- `/tasks`: sepuluh task terakhir milik owner; dengan UUID menampilkan detail hasil.

Task start selesai ketika proses terverifikasi berjalan. Worker terus hidup setelah task start completed. Status worker diperiksa terpisah melalui `/scripts <target>`.

Task memiliki TTL 120 detik. Permintaan baru ketika Agent offline ditolak. Task queued yang pernah diterima saat online hanya dapat didispatch selama masih valid. Start/stop/restart tidak membutuhkan approval. Lease acknowledgement 20 detik; task running yang tidak memberikan hasil dalam 180 detik menjadi unknown untuk rekonsiliasi.

Progress/hasil mengedit pesan task yang sama. Pointer pesan dan versi notifikasi disimpan di MySQL; kegagalan delivery tidak mengubah outcome task. Jika acknowledgement pesan awal gagal, gunakan `/tasks` sebelum mengirim instruksi baru.

## 4. Keandalan dan batasan

- Controller mencatat dispatched sebelum mengirim task. Jika hasilnya tidak pasti, tidak mengirim ulang `task.execute`; ia meminta rekonsiliasi.
- Agent mencatat accepted sebelum side effect, memakai dedup task ID, approval replay protection, lock per script, serta lease pemilik ledger 30 detik.
- SQLite WAL + synchronous FULL menyimpan event sebelum dikirim. Controller ACK hanya setelah transaksi event MySQL commit; event tanpa ACK dikirim ulang secara deduplicated.
- Pending task yang terputus/restart berubah menjadi unknown dan dicocokkan dengan ledger serta identitas proses. Terminal outcome tidak ditimpa event terlambat.
- Identitas proses: PID, creation time, dan executable. PID yang sama dengan creation time berbeda tidak dibunuh atau dianggap worker lama.
- Windows memakai fixed PowerShell/CIM untuk inspeksi dan `taskkill /PID ... /T /F` untuk stop tree terverifikasi. Tidak ada shell string dari Telegram. Registry lokal memuat executable/args yang diotorisasi operator.
- Worker memakai stdout/stderr gabungan ke file lokal append-only, sehingga tidak bergantung pada pipe milik Agent. Credential Agent/provider/database serta NODE_OPTIONS tidak diwariskan ke worker.
- Saat Agent masih berjalan, root/descendant snapshot dipantau. Jika root hilang dan keberadaan seluruh tree tidak dapat dipastikan, status menjadi unknown; tidak otomatis membuat instance baru.
- Stop/restart pada Windows, detach worker, dan perilaku setelah crash/reboot tetap wajib diuji di RDP nyata. Pengujian lokal memakai process inspector tiruan; ini tidak membuktikan perilaku OS Windows.
- Raw log lokal dilindungi directory permissions/ACL, maksimal tiga generasi dengan threshold 5 MiB dan pemeriksaan periodik. Copy-truncate mempertahankan file handle worker dan dapat kehilangan baris saat rotasi. Saat Agent mati, rotasi juga berhenti. Redaction mencakup secret yang diketahui/pola umum; tinjau konfigurasi sebelum memakai log produksi.
- Tidak ada penjadwalan auto-start worker saat reboot atau deploy produksi otomatis.

## 5. Pemulihan unknown

Jika ledger memiliki PID/creation time/executable yang cocok, task start dapat diselesaikan dari observed process tanpa spawn ulang. Task yang terputus sebelum spawn marker dibuat dapat ditutup sebagai failed, tanpa mengeksekusi ulang.

Crash di antara spawn dan persistence identitas tetap menyisakan ketidakpastian. Jangan menghapus `agent.sqlite` atau menandai sukses hanya berdasarkan dugaan. Task unknown menahan mutasi berikutnya pada script tersebut; log/status read-only tetap tersedia.

Pemulihan administratif lokal setelah inspeksi manual:

1. Hentikan Agent dan tunggu operasinya selesai. Setelah crash paksa, tunggu minimal 30 detik agar lease pemilik lama berakhir.
2. Periksa Task Manager/Process Explorer dan hentikan **seluruh** proses worker beserta descendant yang bersangkutan. Cocokkan executable dan argumen dari registry. Jangan menghentikan semua `node.exe` karena Agent/aplikasi lain dapat memakai executable yang sama.
3. Hanya setelah yakin seluruh tree berhenti, jalankan dari repository Windows:

```powershell
$env:ENV_FILE = (Resolve-Path .env.agent -ErrorAction Stop).Path
pnpm.cmd worker:resolve poc/dummy-node --confirm-tree-stopped
```

Script menolak jika proses dengan identitas tersimpan masih hidup atau ledger dimiliki Agent lain. Flag tersebut adalah konfirmasi operator untuk descendant yang tidak dapat diidentifikasi dari crash gap. Ia mencatat audit lokal, menutup task unknown sebagai failed, dan menandai proses stopped. Perintah ini tidak tersedia melalui Telegram/WSS dan tidak mengulang task.

Restart Agent agar hasil recovery dikirim ke Controller. Setelah `/tasks` menunjukkan hasilnya, owner dapat memberi instruksi start baru.

Jika task tetap unknown karena tidak pernah masuk ledger Agent (misalnya Controller crash setelah commit dispatched tetapi sebelum pengiriman), jangan menganggap tidak ada side effect hanya dari absennya catatan. Setelah inspeksi seluruh tree dan recovery lokal di atas, operator dapat menutup **task unknown tersebut saja** dari terminal Controller:

```sh
pnpm tasks:resolve <task-uuid> --confirm-tree-stopped
```

Perintah lokal ini hanya mengubah unknown menjadi failed dengan audit administratif. Terminal outcome lain tidak bisa diubah olehnya. Jangan menjalankannya ketika worker/descendant mungkin masih hidup; setelah koreksi, hasil terlambat tidak akan menimpa outcome terminal tersebut. Ia tidak tersedia melalui Telegram atau WSS dan tidak menjadwalkan ulang tindakan.

Untuk backup SQLite, hentikan Agent dengan bersih dan tunggu terminal kembali, lalu salin seluruh folder data ke tempat terlindungi. Jangan menyalin hanya database utama dari koneksi WAL aktif dan menganggapnya backup konsisten.

## 6. Acceptance dan verifikasi

Lokal Controller:

```sh
pnpm typecheck
pnpm test:unit
pnpm build
pnpm db:migrate
pnpm db:verify
RUN_MYSQL_TESTS=1 pnpm exec vitest run tests/mysql.integration.test.ts
pnpm test
```

Test MySQL bersifat opt-in dan memakai Agent ID test yang unik di database development terkonfigurasi. Test membersihkan row task/registry miliknya; audit registry umum dapat tertinggal sebagai jejak tes. Tidak menjalankan worker atau Telegram. Test tersebut memverifikasi dedup concurrency, serialisasi mutasi, unknown reconciliation, approval replay/actor binding, dan expiry dengan MySQL nyata.

Uji manual RDP:

| Skenario | Harapan |
|---|---|
| Run dummy dua kali | Satu PID, task kedua ALREADY_RUNNING |
| Logs | Output dummy terlihat; credential test disanitasi |
| Clear stop request | Proses milik Agent dihentikan langsung |
| Approve stop | Root dan descendants terverifikasi berhenti |
| Duplicate/expired script task | Tidak ada eksekusi baru |
| Restart | PID baru setelah tree lama terverifikasi berhenti |
| Restart Agent saat worker hidup | Worker tidak digandakan; identitas lama dapat diverifikasi |
| Disconnect sebelum hasil ACK | Event dipulihkan, task tidak di-spawn ulang |
| Controller restart | Histori tetap ada, in-flight direkonsiliasi |
| Agent offline | Bot merespons dan menolak task baru |
| Crash gap/identity mismatch | Unknown, tidak ada blind retry; gunakan runbook lokal |

Migration dari environment implementasi masih ditolak dengan EPERM; schema MySQL belum diterapkan oleh agent pengembang. Pembukaan port loopback dan inspeksi proses OS juga dibatasi di environment tersebut. Tidak menganggap test simulated sebagai acceptance Windows/MySQL nyata.

Bukti implementasi 27 November 2026: typecheck dan build lulus; 68 test lokal tanpa jaringan lulus, termasuk file SQLite nyata, dedup/outbox, owner fencing, approval binding/replay, PID reuse, expiry saat restart, dan redaction baris log parsial. Enam test handshake tertahan EPERM; tiga test MySQL tersedia sebagai opt-in dan belum dijalankan terhadap database nyata. `pnpm db:migrate` telah dicoba dan ditolak EPERM sebelum migration diterapkan.
