# Voice note Telegram dan kontrol script langsung

Voice Telegram diproses pada Controller: owner/private-chat validation → download terbatas → normalisasi FFmpeg ke PCM WAV mono 16 kHz → DeepInfra Whisper Bahasa Indonesia → tampilkan transkripsi → router intent yang sama dengan teks → antrean MySQL → Agent Windows. Audio tidak dikirim ke RDP atau Codex. DeepInfra menerima file WAV, bukan URL Telegram yang mengandung bot token.

## Kebijakan owner terbaru

Start, stop dan restart langsung masuk antrean bila tindakan/target jelas, melalui teks, voice, slash command, atau dashboard. Tidak ada tombol approval untuk ketiganya. Owner whitelist, script terdaftar/aktif, takeover, dependency, revisi konfigurasi, TTL dan pemeriksaan identitas proses tetap berlaku. Negasi dan pertanyaan tidak boleh menjadi mutasi; target ambigu meminta klarifikasi. Penghapusan approval ini tidak berlaku pada konfirmasi ganti/logout akun Codex atau fitur edit kode di masa depan.

Stop/restart API tetap mencakup dependants sesuai urutan stop yang diverifikasi Agent. Bila satu proses belum terbukti berhenti, urutan dihentikan. Restart API hanya menyalakan API kembali, bukan seluruh dependants. Start PHP tetap memerlukan API yang dimiliki Agent dan ready; sistem tidak mengambil alih proses manual.

Migration 5 membatalkan task script lama yang masih `awaiting_approval`, dengan audit. Task lama tersebut tidak diubah menjadi queued secara otomatis. Kirim instruksi baru bila masih dibutuhkan.

## Aktivasi

1. Hentikan Controller dan Agent untuk upgrade. Pasang source baru pada kedua komputer, kemudian jalankan `pnpm install` dan `pnpm build` (Windows: `pnpm.cmd`). Agent perlu pembaruan protocol/kebijakan stop/restart meskipun audio sepenuhnya diproses Controller.
2. Pada komputer Controller:

   ```sh
   pnpm db:migrate
   pnpm db:verify
   ```

   Migration 5 menambahkan `raa_voice_messages`, kolom `audio_seconds` dan `voice_message_id` pada `raa_ai_usage`, dan membatalkan approval script lama yang pending. Database lain, task history, dan credential Codex dipertahankan. Tidak mengedit migration 1–4.

3. Pastikan **FFmpeg pada Controller** dapat berjalan dan mendecode Opus:

   ```sh
   ffmpeg -version
   ffmpeg -decoders
   ```

   FFmpeg tidak diperlukan di Windows Agent. Pada Mac dengan instalasi Homebrew yang rusak, perbaiki instalasi terlebih dahulu, misalnya `brew reinstall ffmpeg`, lalu ulangi pemeriksaan. Pada lingkungan pengerjaan saat ini, binary FFmpeg gagal memuat `libx265.215.dylib`; converter macOS `afconvert` juga gagal pada sampel OGG/Opus. Karena itu default menggunakan FFmpeg, bukan menganggap converter bawaan mendukung voice Telegram.

4. Tambahkan pada `.env` **Controller**, pertahankan key/token/owner yang sudah ada:

   ```dotenv
   TELEGRAM_ENABLED=true
   TASKS_ENABLED=true
   DEEPINFRA_INTENT_ENABLED=true
   VOICE_ENABLED=true
   VOICE_STT_MODEL=openai/whisper-large-v3-turbo
   VOICE_STT_FALLBACK=false
   VOICE_MAX_SECONDS=300
   VOICE_MAX_BYTES=20000000
   VOICE_RETENTION_DAYS=30
   # Isi hanya jika FFmpeg tidak tersedia melalui PATH:
   # VOICE_CONVERTER_EXECUTABLE=/absolute/path/to/ffmpeg
   ```

   `DEEPINFRA_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID` dan `DEFAULT_PROJECT_ID` memakai pengaturan yang sudah ada. Tidak ada credential voice baru. `VOICE_ENABLED` memerlukan Telegram, task persistence, key dan intent aktif.

5. Uji satu sampel ucapan Indonesia pendek yang tidak mengandung credential:

   ```sh
   pnpm speech:check /absolute/path/sample.ogg
   ```

   File boleh berupa OGG/Opus, WAV, MP3 atau M4A. Perintah ini melakukan normalisasi lalu **satu panggilan STT berbayar**, tanpa membuat task atau mengirim Telegram. Output hanya status, model, durasi, jumlah karakter dan biaya jika dilaporkan provider; tidak mencetak transcript/key/raw error. Keberhasilan ini belum membuktikan akurasi istilah project; cek preview Telegram pada langkah berikut.

6. Restart Controller dan Agent. Pastikan `/agents`, `/scripts`, dan kontrol teks normal berjalan sebelum mencoba voice.

Tidak ada pengaturan voice pada `.env.agent`. Untuk penambahan script/alias selanjutnya, registry dinamis yang sudah ada tetap digunakan.

## Contoh penggunaan

Kirim sebagai voice note Telegram:

- “Cek status API.”
- “Jalankan multi check.”
- “Hentikan bot login.”
- “Restart API project.”
- “Codex periksa kode dan log bot login, apakah ada indikasi kendala?”
- “Cek status RDP.”
- “Cek usage Codex.”
- “Daftar project.” / “Daftar script.”

Bot menampilkan `Transkripsi voice: …`, lalu hasil pemahaman/task. Tindakan yang jelas langsung dijadwalkan setelah preview, tanpa menunggu persetujuan. Perhatikan akurasi transkripsi karena sistem mengikuti hasil yang terbaca. Satu instruksi mendukung satu tindakan utama; target ambigu meminta penjelasan. Anda dapat menjawab klarifikasi dengan voice berikutnya atau teks; task tetap tercatat berasal dari voice awal dan menggunakan UUID voice yang sama untuk idempotensi. Konteks voice berlaku 120 detik setelah pertanyaan terakhir (teks biasa 60 detik), dibatasi percobaan, dan direset pada batal, perubahan project/registry, command eksplisit, atau restart Controller.

Pencocokan memakai registry terbaru (ID, nama, alias), normalisasi kapital/spasi/tanda hubung, serta padanan `check`/`cek`. Contoh `multicek`, `multi cek`, `multi check`, `multi-check`, dan `multicheck` dapat cocok dengan script `multi-check` yang terdaftar. Ini bukan pencocokan typo bebas: ejaan yang tidak dikenali atau bertabrakan dengan script lain tetap meminta klarifikasi. Alias baru dari GUI digunakan tanpa membuat ulang bot.

Contoh percakapan yang sekarang didukung:

```text
Owner (voice): multicek
Bot: Multi Check ingin dijalankan, dihentikan, direstart, dicek statusnya, dilihat lognya, atau diinvestigasi?
Owner (voice atau teks): cek status
Bot: Task status bot-check/multi-check ...
```

Urutan sebaliknya juga didukung: “jalankan” → pertanyaan target → “multicek”. Mengulang nama saja tidak dianggap sebagai start. Satu model intent tetap digunakan; model menerima registry, hasil pencocokan dan pertanyaan klarifikasi aktual. Tidak ada tahap penerjemahan atau LLM tambahan.

`/cancelvoice` membatalkan audio yang sedang diunduh/ditranskripsi dan mereset klarifikasi. Pesan teks baru saat audio aktif juga membatalkan pemrosesan audio yang terlambat agar tidak bertabrakan dengan instruksi baru. Pembatalan tidak menarik kembali task yang sudah tersimpan/dikirim; periksa `/tasks`. Untuk membatalkan investigasi aktif, gunakan `/cancel <task-id>` seperti sebelumnya.

Satu audio diproses pada satu waktu; pesan voice tambahan diminta menunggu. Command eksplisit tetap dapat digunakan saat transkripsi menunggu provider. Jika project aktif atau registry berubah selama transkripsi, hasil lama tidak dirutekan; kirim instruksi baru. Jika Agent offline, tidak ada task baru yang dijadwalkan diam-diam untuk nanti.

## Batas, penyimpanan dan pemulihan

- Maksimum 300 detik/20.000.000 byte, dapat diturunkan melalui konfigurasi. Ukuran diverifikasi dari metadata dan byte download aktual; durasi dibaca dari PCM hasil decode, bukan hanya klaim Telegram.
- Download timeout 30 detik, getFile 15 detik, konversi 20 detik, STT 90 detik. Konverter memakai argumen tetap tanpa shell, satu thread untuk FFmpeg, protokol `file,pipe`, batas durasi/ukuran hasil, dan pemantauan ukuran file.
- WAV yang diunggah dibersihkan menjadi header PCM minimal agar metadata container tidak ikut dikirim. Tidak ada source/log project yang dikirim ke STT.
- Direktori audio sementara privat dihapus sebelum routing, juga pada kegagalan/pembatalan. Folder milik aplikasi yang tersisa setelah crash, berumur lebih dari 10 menit dan dimiliki user yang sama, dibersihkan saat startup dan berkala.
- `raa_voice_messages` menyimpan update ID unik, owner/agent/chat/message IDs, durasi, byte, status, model, transkripsi tersanitasi, referensi task dan timestamps. Tidak menyimpan bot token, API key, URL download, atau audio.
- Konten transkripsi pada MySQL dibersihkan setelah `VOICE_RETENTION_DAYS` (default 30). Metadata/tombstone update ID tetap disimpan untuk dedup permanen. Pesan preview yang sudah terkirim di Telegram mengikuti pengelolaan chat Telegram, bukan retention MySQL.
- Usage STT yang berhasil menyimpan durasi audio/model/biaya yang dilaporkan; biaya tidak dihitung memakai harga tetap. Jika fallback diaktifkan, maksimal satu fallback ke `openai/whisper-large-v3`, hanya pada HTTP 404/503. Tidak retry otomatis pada network timeout, auth, billing, atau rate limit.
- Saat Controller restart, voice `processing/routing` yang belum terhubung ke task ditandai interrupted tanpa replay. Jika task sudah committed, hubungan voice/task tersimpan dalam transaksi yang sama dan mekanisme queue/reconciliation normal berlaku. Duplicate update tidak melakukan STT/eksekusi kedua; seluruh exactly-once pada proses OS tetap tidak dijanjikan.

## Task unknown dengan Agent online

Metadata `inputSource` dan `voiceMessageId` tetap disimpan pada payload task MySQL untuk audit/idempotensi, tetapi tidak dikirim dalam kontrak eksekusi Agent. Agent menerima operasi script yang sama seperti teks. Ini menghindari penolakan field tambahan oleh protocol Agent yang lebih lama. Agent tetap perlu upgrade kebijakan start/stop/restart dari rilis voice awal agar kontrol langsung bekerja.

Task `unknown` tanpa hasil kini menampilkan `NO_AGENT_EVENT` bila belum ada event Agent yang tercatat, atau `RESULT_PENDING` bila belum ada hasil akhir. Ini berbeda dari `PROCESS_UNKNOWN` yang berasal dari pemeriksaan proses. Controller juga mencatat kode penutupan WebSocket (contoh 1008 untuk penolakan protocol), tanpa raw payload/token.

Untuk memeriksa task dari terminal Controller:

```sh
pnpm voice:inspect 2b46c217-0dff-49ef-b69f-0b40b9e45128
```

Perintah ini hanya membaca status, urutan event, waktu, revisi registry dan heartbeat terakhir, dalam scope Agent/owner terkonfigurasi. Tidak mencetak transcript/prompt/log mentah, mengubah database, atau mengulang task. Metadata tambahan dapat menyebabkan Agent lama menutup koneksi sebelum ACK, tetapi penyebab task pada RDP tertentu tetap perlu dibuktikan lewat hasil inspeksi dan log Agent. Pembacaan MySQL dari sandbox pengerjaan masih ditolak `EPERM`.

Task unknown lama tidak otomatis ditutup atau dicoba ulang setelah upgrade. Gunakan hasil inspeksi dan prosedur recovery yang sesuai; jangan menganggap worker mati hanya karena task unknown.

Perbaikan klarifikasi, pencocokan dan proyeksi payload ini cukup dipasang dengan build/restart Controller. Tidak ada migration baru setelah versi 5. Jika Agent belum menerima upgrade voice awal, perbarui Agent sesuai langkah aktivasi di atas.

## Validasi

Unit/integration fixture memakai Telegram, STT dan OS palsu; mencakup owner/group rejection, bounded download, durasi aktual, invalid STT, redaction, fallback terbatas, negasi, direct start/stop/restart, klarifikasi voice-ke-voice/teks dua arah, alias collision, negasi/model yang mengarang aksi, kompatibilitas payload Agent, pembatalan, offline, perubahan registry, cleanup dan idempotensi.

Migrasi MySQL nyata dan STT nyata belum berhasil dijalankan dari sandbox pengerjaan: koneksi MySQL ditolak `EPERM`, DNS DeepInfra gagal `ENOTFOUND`. Perbaikan FFmpeg, migrasi dari terminal pemilik dan uji voice Telegram Indonesia pada RDP tetap menjadi pengujian penerimaan yang diperlukan.

Referensi provider yang diperiksa saat implementasi:

- [Telegram getFile](https://core.telegram.org/bots/api#getfile): batas download Bot API standar.
- [DeepInfra Speech Recognition](https://docs.deepinfra.com/apis/speech): multipart audio, endpoint native, WAV/MP3.
- [DeepInfra Whisper Turbo API](https://deepinfra.com/openai/whisper-large-v3-turbo/api): model dan struktur hasil native.
