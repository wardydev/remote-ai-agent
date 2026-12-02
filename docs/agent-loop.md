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
- Jawaban ringkas berasal dari hasil tool; receipt mutasi memakai hasil native. Detail teknis dan langkah tersanitasi tersedia lewat tombol Detail. Kegagalan tool/tindakan tidak memicu retry otomatis. Model dapat memakai fallback terbatas bila modul fallback diaktifkan.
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

## Gaya Kids dan format Telegram

Loop dan peringkas memakai aturan personality yang sama: pengguna dipanggil Dad, asisten menyebut diri Kids, pembuka Inggris pendek sesuai bukti, penjelasan Indonesia yang singkat. Normalisasi cadangan mengganti sapaan formal dalam prosa model, dengan mempertahankan teks di blok kode dan URL. Aturan penulisan ringkas merupakan instruksi model, bukan jaminan ketepatan analisis; ketidakpastian dan batas bukti tetap harus dipertahankan.

Jawaban loop, progress edit, receipt task, approval edit, dan notifikasi menggunakan HTML Telegram. Formatter aplikasi mengubah penekanan, bullet, serta inline/blok kode dari subset Markdown. HTML dari model/source selalu di-escape; nilai `<`, `>` dan `&` tidak diteruskan sebagai tag. Teks dibatasi sebelum tag dibuat, dan code tidak dinest di dalam bold/italic. Log mentah dari command tetap literal agar regex/command/nilai log tidak berubah. Laporan asli di Detail tetap tersedia.

`taskStatus: completed` berarti permintaan pemeriksaan selesai. Itu tidak membuktikan proses script sedang berjalan, seluruh akun sukses, atau service sehat. `processStatus` dan log terbaru adalah bukti terpisah; ringkasan diminta menjelaskan batas cuplikannya.

Perubahan presentation ini hanya memerlukan build/restart Controller; tidak ada migration, konfigurasi tambahan, atau pembaruan Agent Windows. Referensi: [Telegram formatting options](https://core.telegram.org/bots/api#formatting-options).

## Log TXT untuk diagnosis loop

Controller otomatis membuat satu log metadata untuk setiap run baru di:

```text
<root-repository>/logs/agent-loop/YYYY-MM-DD/<run-id>.txt
```

Folder tanggal dan timestamp memakai **UTC**. Run ID juga terlihat di tombol **Detail pemeriksaan**. File baru muncul ketika ada chat/voice yang masuk ke agent loop; command langsung seperti `/logs` tidak memulai loop dan tidak membuat file ini. Run yang gagal sebelum pencatatan MySQL memakai ID percobaan lokal. Duplicate delivery dicatat sebagai duplicate tanpa menjalankan ulang model/tool.

Default sudah aktif tanpa menambah `.env`. Opsi Controller jika ingin mengganti lokasi/retensi:

```dotenv
# Harus path absolut; jangan gunakan direktori publik/webroot.
AGENT_LOOP_LOG_DIR=/Users/wardy/working-area/remote-bot/logs/agent-loop
AGENT_LOOP_LOG_RETENTION_DAYS=7
```

Cari file dari terminal Mac pada root repository:

```sh
rg --files --no-ignore logs/agent-loop -g '*.txt'
# Ganti TANGGAL dan RUN-ID sesuai hasil di atas:
tail -n 80 "logs/agent-loop/TANGGAL/RUN-ID.txt"
```

Contoh metadata yang diharapkan ketika provider menolak request:

```text
2026-12-02T03:06:18.000Z RUN_ID=... PROJECT=bot-check
2026-12-02T03:06:18.010Z STEP=1 STAGE=MODEL_REQUEST EVENT=START
2026-12-02T03:06:19.000Z STEP=1 STAGE=MODEL_REQUEST EVENT=ERROR CAUSE=PROVIDER_RATE_LIMIT HTTP=429
2026-12-02T03:06:19.010Z STEP=1 STAGE=RUN EVENT=END CAUSE=PROVIDER_RATE_LIMIT TASK_STATUS=interrupted
```

Tahap meliputi cek project, journal, memory, request/body/parse/validasi model, validasi argumen tool, eksekusi tool, pengiriman task, dan perubahan status task. Durasi dicatat dalam milidetik. Tidak semua tahap memiliki event SUCCESS tersendiri; event ERROR menunjukkan tahap yang sedang berjalan ketika gagal. HTTP 400/401/429/5xx, timeout/jaringan, JSON rusak, validasi field, dan parallel calls mendapat kategori spesifik. `MODEL_PARALLEL_CALLS` berarti model mengusulkan lebih dari satu call pada turn yang saat ini hanya mengizinkan satu; usulan tersebut belum dieksekusi. TXT ini membantu identifikasi, bukan retry/fallback otomatis.

Yang **tidak dicatat di TXT**: prompt/chat, isi memory, argumen/nilai field tool, source, isi log service, cookie/token/API key, stack trace, raw error dan body respons provider. TXT memakai daftar metadata yang diizinkan, bukan serialisasi objek error/response. MySQL tetap menyimpan journal tersanitasi yang sudah ada, dengan kategori/stage kegagalan yang diperjelas.

Folder dibuat privat (0700), file 0600, dan direktori/file symlink tidak dipakai untuk penulisan. Rotasi 64 KiB per bagian, maksimum 3 bagian per run (`.2.txt`, `.3.txt`); setelah batas tercapai event tambahan diabaikan. Retensi default 7 hari (opsi 1–30), maksimum 1.000 file selesai; file aktif dipertahankan. Pembersihan berlangsung saat run mulai/selesai dan hanya menyentuh nama file milik logger. Folder log default dikecualikan dari Git. Jika storage log bermasalah, Controller memberi warning tersanitasi sekali; penulisan log tidak memicu pengulangan tindakan.

Untuk mengaktifkan pembaruan ini, build/restart Controller Mac. Tidak diperlukan migration atau pembaruan Agent Windows. Ulangi chat yang sebelumnya gagal, lalu periksa file TXT barunya; file lama tidak diisi ulang secara retroaktif.


## Fallback model loop

Model utama tetap mengikuti `DEEPINFRA_INTENT_MODEL` (Qwen yang sudah dipakai). Kandidat cadangan default adalah `deepseek-ai/DeepSeek-V4.1-Flash-1017`. Fallback **nonaktif secara default** sampai model cadangan lolos probe pada akun lokal.

Dari root repository pada Mac, jalankan:

```sh
pnpm loop:check --fallback
```

Probe ini memakai API key yang sudah tersedia dan model dari `AGENT_LOOP_FALLBACK_MODEL` atau default DeepSeek. Ia melakukan maksimal dua panggilan berbayar: model diminta memilih tool `files`, lalu menerima hasil tool sintetis dan diminta menjawab berdasarkan hasil tersebut. Tidak ada project/service/Agent yang dibaca atau dijalankan. Hasil yang diperlukan:

```json
{"toolCallingReady":true,"roundTripReady":true,"noToolExecuted":true}
```

Model ID juga ditampilkan. Probe pertama saja dapat dijalankan dengan `pnpm loop:check`; `--roundtrip` menguji dua tahap pada model utama. Error jaringan (`ENOTFOUND`, dll.) berarti pengujian belum terbukti, bukan otomatis key atau model tidak tersedia. Uji nyata dari lingkungan coding ini terhalang DNS; lakukan probe dari terminal Mac yang biasa menjalankan Controller.

Setelah probe fallback berhasil, tambahkan pada `.env` Controller:

```dotenv
AGENT_LOOP_FALLBACK_ENABLED=true
AGENT_LOOP_FALLBACK_MODEL=deepseek-ai/DeepSeek-V4.1-Flash-1017
```

Build dan restart Controller. Tidak diperlukan migrasi, credential tambahan, atau pembaruan Agent RDP. Untuk menonaktifkan, set `AGENT_LOOP_FALLBACK_ENABLED=false` lalu restart. Nama cadangan tidak boleh sama dengan model utama.

Perilaku saat aktif:

- Satu perpindahan model maksimum per run. Run berikutnya mencoba model utama kembali; model cadangan tidak memengaruhi run/project lain.
- Fallback dipakai untuk timeout panggilan model, HTTP 429/5xx, koneksi sementara tertentu (misalnya reset koneksi), respons JSON/model yang tidak lengkap, parallel calls yang belum didukung, atau struktur argumen tool yang tidak valid.
- Autentikasi/HTTP 400, batas konteks, DNS/konfigurasi jaringan, pembatalan/batas waktu run, penolakan policy/approval, Agent offline, dan kegagalan tool/task tidak memicu fallback model.
- Pergantian mengulang **panggilan model pada checkpoint yang sama**, dengan pasangan assistant tool-call/tool-result yang sudah ada. Usulan gagal belum ditambahkan ke percakapan dan belum dieksekusi. Tool/tindakan sebelumnya tidak diputar ulang.
- Struktur usulan tool divalidasi sebelum diserahkan ke loop. Validasi project, target, consent, dan approval tetap dilakukan oleh loop/TaskService/supervisor yang sudah ada.
- Sesudah beralih, model cadangan dipakai sampai run selesai. Jika cadangan juga gagal, run berhenti; tidak ada rantai model tambahan atau retry tanpa batas.
- Timeout request tetap maksimum 25 detik/model. Run tetap dibatasi 180 detik; pada sisa waktu pendek, budget request utama dipendekkan untuk menyisakan waktu bagi cadangan. Perpindahan dilewati jika waktu tersisa kurang dari satu detik. HTTP 429/5xx memakai jeda singkat yang juga dihitung dalam budget.
- Kids memberi progres singkat ketika berpindah. Personality, redaksi data, serta format HTML tetap sama. TXT mencatat `MODEL`, `FROM_MODEL`, `TO_MODEL`, `ATTEMPT`, budget, alasan, dan hasil perpindahan. Hanya model dari konfigurasi yang boleh tertulis; prompt/body respons tetap tidak dicatat.

Fallback hanya mengganti model pengambil keputusan di agent loop. Router intent lama, STT, ringkasan notifikasi command langsung, dan Codex ChatGPT memakai jalur masing-masing. Kedua model fallback berada pada provider yang sama, sehingga gangguan menyeluruh DeepInfra tetap bisa menggagalkan keduanya. Pencarian file yang berulang dan pemilihan source yang kurang relevan juga perlu ditangani terpisah.
