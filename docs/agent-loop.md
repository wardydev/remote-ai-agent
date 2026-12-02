# Kids: percakapan dengan agent loop

Chat biasa dan transkripsi voice memakai loop LLM DeepInfra: memahami pesan → memilih tool → membaca hasil → menentukan pemeriksaan berikutnya → menjawab ringkas. Codex tetap memakai login ChatGPT pada Windows untuk investigasi dan workflow coding. Start/stop/restart serta one-shot tetap dijalankan supervisor Agent, bukan shell Codex.

## Aktivasi dan pembaruan

Stop Controller, lalu jalankan di Mac dari root repository:

```sh
pnpm install
pnpm db:migrate
pnpm db:verify
pnpm build
pnpm loop:check
```

Migration **7** menambah `raa_agent_runs` dan `raa_agent_steps`, tanpa menghapus data lama. `loop:check` memanggil model satu kali untuk memastikan native function/tool calling tersedia; tidak mengirim Telegram, membaca project, atau mengeksekusi tool. Hasil yang diharapkan: `toolCallingReady: true`. Model/key mengikuti `.env`. Error jaringan/provider berarti kompatibilitas belum terbukti, bukan otomatis berarti API key salah.

Konfigurasi Controller:

```dotenv
TASKS_ENABLED=true
DEEPINFRA_INTENT_ENABLED=true
AGENT_LOOP_ENABLED=auto
DEEPINFRA_INTENT_MODEL=Qwen/Qwen3.6-35B-A3B
```

`auto` mengaktifkan loop ketika task database, API key, dan intent aktif. `true` mengaktifkan secara eksplisit tanpa perlu intent lama; `false` mempertahankan router sebelumnya. API key dan Telegram tetap memakai nilai lokal yang sudah tersedia. Jangan menyalin credential Controller ke Windows.

Di Windows, perbarui source melalui mekanisme biasa, lalu:

```powershell
pnpm.cmd install
pnpm.cmd build
$env:ENV_FILE = (Resolve-Path .env.agent).Path
pnpm.cmd --filter @remote/agent start
```

Restart Controller dan Agent sekali untuk pembaruan protokol/capability `project.inspect`. Pertahankan ngrok. Tidak perlu menjalankan `setup:project` lagi untuk project yang sudah terdaftar. Project harus mengaktifkan `analysis.enabled`; investigasi Codex memerlukan login dan sandbox yang sudah lolos pemeriksaan sebelumnya. Registry/proses yang sudah dikelola tetap memakai konfigurasi lokalnya.

## Contoh pengujian Telegram

Pilih `/use bot-check`, lalu gunakan chat biasa; `@codex` tidak wajib:

1. `hi kids` → jawaban singkat; tidak membuat task proses.
2. `coba cek log multi check` → tool mengambil log terbaru; satu pesan progres diperbarui.
3. `analisis kenapa Semrush unknown error pada log tadi, jangan ubah kode` → gunakan konteks project dan log, cari source, lalu analisis bila diperlukan. Service Semrush tidak perlu menjadi script terdaftar. Penyebab belum pasti harus dinyatakan sebagai dugaan.
4. `cari file canva yang berisi cookies, sebut lokasi saja` → metadata nama/path boleh ditampilkan. Isi cookie, `.env`, credential, dan file privat ditolak.
5. `jelaskan cara kerja file tadi` → rentang source publik dibaca bila dibutuhkan; file privat tetap ditolak.
6. `matikan multi-check` / `nyalakan API saja` → langsung jika aksi dan target lolos validasi deterministik. Typo/target hasil tebakan meminta konfirmasi terikat target; periksa sebelum menyetujui.
7. `buat strategi perbaikan minor untuk masalah tadi, jangan diterapkan` → rencana workflow; bukan edit project aktif.
8. Setelah rencana siap, balas `gas koding` atau gunakan tombol rencana. `jangan koding dulu` memblokir rencana/approval coding lama memakai pengaman yang sudah ada. Coding, verifikasi, penerapan, dan rollback tetap mengikuti workflow serta approval masing-masing.
9. `/cancelloop` → menghentikan langkah loop berikutnya. Task yang sudah diterima Agent harus dibatalkan tersendiri melalui `/cancel <task-id>` jika didukung; tidak ada rollback otomatis.

Pengujian endpoint tetap memakai kontrak test yang terdaftar/discoverable; cookie melalui dashboard credential. Script sekali jalan tetap membutuhkan kontrak Node/PHP yang tervalidasi dan approval. Browser/flag/argv bebas belum menjadi tool loop; model harus menjelaskan keterbatasannya, bukan mengarang eksekusi.

Perintah eksplisit `/run`, `/stop`, `/restart`, `/logs`, `/scripts`, `/codex`, `/fix`, dan command workflow tetap tersedia sebagai jalur langsung. Jadi `/codex` masih memakai jalur investigasi command, sedangkan chat biasa dan `@codex` memakai loop saat aktif.

## Konteks, progres, dan batas

- Scope owner + Agent + project. Project tidak dipindah otomatis. Reply ke pesan task membawa fokus task; reply dari project lain ditolak.
- Memory percakapan lama dan ringkasan membantu memahami topik; bukan bukti status terkini atau persetujuan. `task_read` mengambil hasil/rencana sebelumnya, sedangkan status/log dibaca ulang.
- Tool: metadata/source publik, status/log, investigasi Codex, menyiapkan tindakan tervalidasi, dan persetujuan eksplisit. Source/log/nama file merupakan data tidak tepercaya, bukan instruksi.
- Maksimum 8 turn/tool, satu call per turn; model timeout 25 detik dan loop budget 180 detik. Pemeriksaan RPC yang sedang berjalan dapat menyelesaikan timeout-nya sebelum pembatalan teramati. Satu loop aktif per owner.
- Pesan progres mengikuti tool nyata: memahami permintaan, mencari file, membaca file, mengambil log, meminta analisis Codex. Tidak mengklaim sedang membaca file ketika belum ada tool baca.
- Jawaban ringkas berasal dari hasil tool; receipt mutasi memakai hasil native. Detail teknis dan langkah tersanitasi tersedia lewat tombol Detail. Kesalahan tidak memicu retry otomatis.
- Journal MySQL mencatat run dan langkah sebelum tool dipanggil. Duplicate update tidak menjalankan ulang run. Restart Controller menandai run yang tertinggal sebagai interrupted; task native dipulihkan memakai mekanisme rekonsiliasi yang sudah ada.
- Pencarian nama dibatasi 10.000 entri/depth 10 dan 60 hasil. Search literal source maksimum 512 KiB/30 hit; baca maksimum 48 KiB/file dan 60 baris per call. Symlink, path keluar project, dan file privat ditolak. Source/log disanitasi sebelum ke model. Temuan pencarian yang kosong pada batas scan bukan bukti seluruh project tidak memiliki teks tersebut.
- Source evidence workflow dibatasi berdasarkan byte JSON setelah escaping untuk mengurangi kegagalan `SOURCE_LIMIT`. Inventory limit, file privat, dan batas workflow lainnya tetap berlaku.

## Validasi pengembang

```sh
pnpm typecheck
pnpm test:unit
pnpm build
RUN_MYSQL_TESTS=1 pnpm exec vitest run tests/mysql.integration.test.ts
```

Tes lokal memakai fake model/Bot API serta file/SQLite sementara, tanpa mengirim pesan atau mengeksekusi service produksi. Tes MySQL opt-in memakai Agent ID terisolasi dan membersihkan data test. Uji DeepInfra nyata, migrasi MySQL, sandbox Windows, dan alur Telegram end-to-end harus dibedakan dari kelulusan unit test.
