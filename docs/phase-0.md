# Phase 0 — kesiapan dan bukti PoC

## Keputusan yang disepakati

- Controller berjalan lokal tanpa Docker; MySQL lokal `remote_ai_agent`, versi 9.4.0, port 3306.
- Windows Agent: Windows Server 2019 Datacenter x64, RAM 33 GB, Xeon E5-2680 v4. Jumlah core belum diverifikasi.
- Transport pengembangan melalui ngrok, koneksi Agent outbound WSS.
- Codex menggunakan login ChatGPT Plus pada akun Windows Agent; pengujian dukungan environment tetap wajib.
- Password Administrator RDP tidak dibutuhkan oleh Controller atau Agent.

## Persiapan

- [x] Struktur monorepo, environment examples, `.gitignore` untuk secret.
- [x] Script setup lokal dengan token Agent acak dan import credential opsional.
- [x] Doctor lokal/Windows, termasuk pemeriksaan MySQL read-only.
- [x] Worker dummy PHP/Node.js dan contoh registry Windows.
- [x] Implementasi awal transport read-only dan status Telegram.
- [ ] Dependency terinstal, build/typecheck/test lengkap lulus pada environment yang memiliki akses npm.
- [ ] Koneksi MySQL lokal terverifikasi dari runtime aplikasi.
- [x] Ngrok authtoken dan endpoint aktif (berdasarkan hasil operator).
- [x] Dependency Windows dan akun Agent digunakan dalam PoC oleh operator.
- [x] Repository Git uji Codex dibuat terpisah dari credential oleh operator.

## Technical PoC (Phase 1 dalam rencana percakapan)

- [ ] Koneksi loopback Controller–Agent, status online/offline.
- [x] Koneksi Windows melalui ngrok, putus dan auto-reconnect dilaporkan lulus oleh operator.
- [ ] Telegram owner/private auth dan status saat Agent offline.
- [ ] Download voice, STT Bahasa Indonesia dan istilah teknis.
- [ ] Intent benchmark: negasi, ambigu, bahasa campuran, JSON malformed.
- [ ] Supervisor dummy: start/stop/process tree/log/duplicate start.
- [ ] Codex login, sandbox read-only, JSONL, resume, isolated write/test, cancel.
- [ ] Disconnect/lock/logoff/reboot dan browser lifecycle Windows.
- [ ] Permissions, secrets, dan sandbox dibuktikan pada akun Windows aktual.

PRD menamai technical PoC sebagai Phase 0. Pada rencana percakapan, persiapan dipisahkan menjadi Phase 0 dan technical PoC menjadi Phase 1. Checklist ini mempertahankan kedua gate, tanpa menganggap kode scaffold sebagai bukti PoC sudah lulus.

Tidak mengaktifkan mutating task atau bypass sandbox untuk melewati gate yang gagal. Credential tidak diuji ke provider secara otomatis oleh setup. Belum ada migration tabel aplikasi atau klaim kompatibilitas MySQL 9.4 untuk seluruh MVP.

## Bukti validasi lokal — 25 November 2026

- Worker Node.js dan PHP berjalan dua tick dan exit dengan sukses; PHP lint lulus.
- Generator `.env` diuji dengan import credential Markdown, penolakan overwrite, penolakan input malformed tanpa partial write, pengecualian credential RDP, serta permission `0600` di POSIX.
- Sintaks/transpile TypeScript diperiksa menggunakan compiler dari cache npm; ini bukan full typecheck.
- Sebelas assertion protocol (owner private chat, transport, token, dan penolakan execution event) lulus menggunakan Zod dari cache lokal.
- `.env` lokal telah dibuat; Telegram tetap nonaktif. Tidak ada request inference atau pesan Telegram yang dikirim oleh validasi ini.
- `pnpm install` gagal dengan `ENOTFOUND registry.npmjs.org` dari lingkungan eksekusi. Build, full typecheck, dan Vitest termasuk handshake loopback belum dijalankan. Lockfile belum tersedia sampai dependency berhasil di-resolve.

## Pembaruan tahap Telegram — 27 November 2026

Dependency dan lockfile sudah tersedia. Typecheck, build, dan 30 test tanpa jaringan lulus. Test handshake tetap memerlukan terminal yang diizinkan membuka port loopback. Operator mengonfirmasi auto-reconnect dan Agent tetap hidup setelah RDP disconnect; PoC login/investigasi/edit Codex juga telah dilaporkan dilakukan.

Implementasi `/usage` ditambahkan sebagai pembacaan limit akun melalui stdio app-server, terpisah dari eksekusi coding. `.env` Controller diaktifkan untuk polling pada restart berikutnya; belum ada polling baru atau pesan Telegram yang dikirim saat implementasi. Validasi live Telegram dan limit Codex Windows tetap perlu dilakukan. Langkahnya terdapat di [panduan Telegram](telegram-setup.md).

## Pembaruan tahap durable task dan worker — 27 November 2026

Operator mengonfirmasi pengujian Telegram termasuk `/usage` berhasil. Tahap berikutnya menambahkan migration MySQL, queue/approval/audit, SQLite ledger/outbox, registry lokal, supervisor dummy, dan command `/tasks`, `/scripts`, `/run`, `/stop`, `/restart`, `/logs`. Aktivasi task/script control tetap default nonaktif sampai persiapan selesai.

Typecheck/build dan 68 test lokal lulus. Enam test handshake tertahan pembatasan port loopback; tiga test MySQL disediakan sebagai opt-in. Percobaan migration ditolak EPERM dari lingkungan implementasi sehingga database belum dimigrasikan. Acceptance worker Windows dan migration nyata tetap harus dilakukan dari terminal operator. Lihat [setup worker dan runbook recovery](worker-tasks.md).
