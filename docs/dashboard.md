# Dashboard dan registry script dinamis

Dashboard memakai palet terang dari referensi Omni: background `#F0F1F9`, panel putih, teks `#434467`, serta aksen biru `#3F59CA`. UI berada di Controller yang sama, tanpa web server tambahan pada Windows. Halaman Overview, Agents, Projects, Scripts, dan Tasks memakai data dari Agent/MySQL, bukan data demo. Versi ini mengelola satu Agent yang sudah dikonfigurasi dan project yang sudah didaftarkan secara lokal.

## Aktivasi sekali

Di komputer Controller, hentikan Controller dan perbarui source, lalu jalankan:

```sh
pnpm install
pnpm db:migrate
pnpm db:verify
pnpm build
```

Migration 3 menambah `raa_registry_changes`. Migration 1–2 tidak diubah dan data lama tidak dihapus. Jika terminal agen coding ditolak `EPERM`, jalankan perintah database ini langsung dari terminal lokal Anda.

Pada `.env` Controller yang sudah ada, tambahkan:

```dotenv
DASHBOARD_ENABLED=true
DASHBOARD_PASSWORD=isi-password-acak-khusus-dashboard-minimal-16-karakter
```

Gunakan password baru yang acak dan privat; contoh di atas adalah placeholder. `TASKS_ENABLED=true` dan `TELEGRAM_OWNER_ID` harus tetap aktif. Password dashboard berbeda dari bot token, Agent token, password MySQL, atau akun RDP. Untuk prompting bahasa alami, pertahankan konfigurasi DeepInfra yang sudah ada.

Di RDP, perbarui source dan tambahkan ke `.env.agent`:

```dotenv
REGISTRY_MANAGEMENT_ENABLED=true
```

Pertahankan `SCRIPT_CONTROL_ENABLED=true`, data directory, registry, serta login Codex yang sama. Build dan restart Agent sekali untuk memasang kemampuan baru:

```powershell
pnpm.cmd install
pnpm.cmd build
$env:ENV_FILE = (Resolve-Path .env.agent).Path
pnpm.cmd --filter @remote/agent start
```

SQLite Agent bermigrasi otomatis ke versi 3; tidak perlu memasang SQLite. Jangan memakai binary Agent versi lama pada data directory yang sudah di-upgrade. Registrasi lama dan proses terkelola tidak dihapus oleh upgrade ini.

Jalankan Controller seperti biasa:

```sh
pnpm dev:controller
```

Buka **http://127.0.0.1:3000/dashboard** dan login memakai password dashboard. `http://localhost:3000/dashboard` juga didukung pada konfigurasi lokal default. Jika port Controller berbeda, sesuaikan URL.

Untuk akses browser melalui ngrok, set origin HTTPS yang tepat di `.env` Controller, misalnya:

```dotenv
DASHBOARD_ORIGIN=https://hostname-ngrok-anda.ngrok-free.app
```

Restart Controller untuk perubahan environment ini. Origin tidak boleh memuat path atau trailing slash. Ketika origin eksplisit diatur, request login/mutasi hanya diterima dari origin itu. Cookie memakai HttpOnly, SameSite=Strict, serta Secure pada origin HTTPS. Login dibatasi 5 percobaan gagal per menit per alamat koneksi; sesi berlaku 8 jam dan hilang saat Controller restart. Password/session tidak disimpan di localStorage atau dikirim ke Agent/provider AI. Jangan salin `.env` Controller ke RDP.

## Menambahkan script tanpa build/restart

1. Pastikan file script sudah ada pada folder project RDP. Hentikan salinan manual script tersebut sebelum menjalankannya melalui Agent.
2. Buka **Scripts → Tambah script**.
3. Pilih project dan runtime yang telah diizinkan lokal pada RDP, kemudian isi nama, ID, path file relatif, alias Telegram, dependency, serta batas output sepi.
4. Contoh PHP: ID `check-service`, nama `Check service`, file `check-service.php`, alias `cek premium`, dependency `api`, batas sepi `900` detik.
5. Klik **Simpan & sinkronkan**. Permintaan akan tampil `Menunggu Agent` sampai Agent memvalidasi dan menyimpannya.
6. Setelah `Diterapkan`, script tersedia di dashboard dan Telegram tanpa build/restart lagi. Pendaftaran tidak menyalakan proses secara otomatis.

Dari Telegram:

```text
/scripts
/run bot-check/check-service
/scripts bot-check/check-service
/logs bot-check/check-service 30
```

Prompt bahasa alami:

```text
Jalankan cek premium di project bot-check.
```

Daftar nama, ID, dan alias aktif dibaca ulang dari registry untuk setiap permintaan. Script nonaktif tidak dipilih; nama yang ambigu meminta klarifikasi. Command eksplisit tidak membutuhkan DeepInfra. Gunakan ID yang spesifik dan alias yang tidak tumpang tindih. ID internal `project` dan `bot-login` tidak dapat dipakai untuk script baru.

## Kontrol dan tampilan

- Overview menampilkan project, jumlah Agent, observasi script yang berjalan, serta aktivitas task terbaru.
- Agents menampilkan koneksi, metrics terakhir, dan tombol baca usage Codex.
- Scripts menyediakan filter/search, detail proses, log, investigasi read-only, serta start/stop/restart.
- Tasks menampilkan 10 task terakhir dan histori 30 permintaan registrasi terakhir. Start/stop/restart langsung masuk antrean untuk target yang jelas; revisi dan urutan dependency tetap diverifikasi. Approval script lama yang masih pending dibatalkan saat migration 5, bukan dijalankan otomatis.
- Status script diperbarui dari observasi Agent sekitar 10 detik sekali; dashboard mengambil pembaruan sekitar 5 detik sekali selama tab terlihat. Data lebih tua dari 30 detik atau Agent offline diberi label `Data lama`. Status PID tidak membuktikan semua fungsi browser/login berhasil; gunakan periksa status terperinci untuk health API.

Perubahan konfigurasi hanya bisa dilakukan ketika tidak ada task yang belum selesai/unknown pada Agent. Script lain yang sudah berjalan boleh tetap hidup saat menambahkan script baru; identitas/fingerprint prosesnya dipertahankan. Untuk mengedit atau menonaktifkan script yang didaftarkan melalui dashboard, hentikan script itu dahulu dan pastikan `stopped`. Dependency yang masih dipakai script aktif tidak dapat dinonaktifkan. Registrasi awal API/bot-login dikelola lokal; GUI dapat mengontrol prosesnya tetapi tidak mengganti konfigurasi executable awal tersebut.

## Validasi dan pemulihan konfigurasi

Agent hanya menerima runtime PHP/Node yang ada pada allowlist executable lokal. Tidak ada field shell bebas, executable baru, argumen runtime bebas, upload source, atau path keluar project. File dan symlink harus tetap berada dalam project, ekstensi harus cocok, dependency harus ada dan bebas siklus. Maksimal 16 script per project, dengan batas payload registry yang juga berlaku. Menambah runtime/executable baru tetap merupakan pengaturan lokal oleh operator.

Registry lama dipertahankan sampai kandidat tervalidasi. Agent menulis file sementara, melakukan flush, lalu mengganti registry secara atomik dan memperbarui object registry yang dipakai supervisor. Permintaan memiliki UUID, revisi awal, histori MySQL, dan hasil persisten SQLite. Permintaan sama boleh dikirim ulang dengan aman bila koneksi terputus. Marker `lastChangeId` pada registry menangani crash setelah file terganti tetapi sebelum hasil tersimpan. Tidak ada retry start/stop proses dari alur konfigurasi.

Bila Agent offline setelah permintaan tersimpan, status tetap pending dan direkonsiliasi ketika Agent tersedia lagi. Jika revisi berubah, file tidak ada, task masih aktif, script belum berhenti, atau dependency tidak valid, hasil ditolak dengan alasan. Perbaiki kondisi tersebut, refresh daftar, lalu buat permintaan baru. Jangan mengubah `projects.local.json` manual bersamaan dengan pembaruan GUI; perubahan manual eksternal dideteksi dan ditolak agar tidak tertimpa.

Tidak ada penghapusan file source. Menonaktifkan script hanya menutup akses eksekusi melalui registry. Snapshot source untuk Codex tetap mengikuti allowlist project yang sudah dipilih lokal, bukan otomatis semua script baru. Panel investigasi menjelaskan batas ini, dan Agent memberi metadata bila source target belum termasuk evidence. Log target tetap bisa dianalisis. Upload file, project baru, konfigurasi runtime baru, dan edit/deploy kode bukan bagian dashboard ini.

## Verifikasi

Unit test mencakup autentikasi/cookie/origin, pembatasan login, scope owner, approval, form dan render client dengan DOM fixture, penolakan input shell/path, hot update registry, persistensi/replay request, dependency, telemetry stale, dan prompting script baru tanpa membuat ulang bot. Test tidak menjalankan bot produksi, memanggil model berbayar, atau mengirim WhatsApp. DOM fixture bukan pengganti inspeksi visual browser; browser tidak tersedia pada lingkungan pengerjaan ini. Validasi Windows/MySQL nyata dilakukan setelah aktivasi pada mesin pemilik.
