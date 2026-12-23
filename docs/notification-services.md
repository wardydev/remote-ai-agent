# Kontrol service notifikasi PHP

Panel **Notifikasi PHP** tersedia di Dashboard → Scripts dan Mini App → daftar
proyek / toolbar terminal. Panel memakai task queue, registry, supervisor, ledger,
dan log Agent yang sudah ada. Tidak menjalankan Codex atau model untuk kontrol.

Cakupan: worker PHP notifikasi internal yang telah ditinjau operator, berjalan
lama, tanpa argumen tambahan atau dependency script. Tidak ada penemuan otomatis
file, upload script, atau input command shell bebas pada panel ini. Script sekali
jalan yang segera keluar belum mendapat lifecycle sukses khusus; gunakan panel
ini untuk worker yang memang tetap berjalan. Pengujian fitur tidak mengirim
notifikasi produksi.

## Konfigurasi

Controller: TASKS_ENABLED=true; untuk UI aktifkan DASHBOARD_ENABLED dan/atau
MINI_APP_ENABLED sesuai konfigurasi lama. Tambahkan NOTIFICATION_SERVICES pada
.env Controller, berisi array JSON target yang sudah ditinjau. Default [] tidak
menampilkan service. Contoh bentuk konfigurasi (sesuaikan projectId dengan ID
registry, bukan nama folder):

```dotenv
NOTIFICATION_SERVICES='[{"agentId":"rdp-01","projectId":"notification-project","scriptId":"crm-notif","name":"CRM notifications","entrypoint":"crm-notif.php"}]'
```

Untuk menambah worker notifikasi lain, tambahkan objek target yang ditinjau ke
array ini; identitas Agent/project/script harus unik. Tidak ada token, password,
atau isi .env pada konfigurasi daftar ini.

Agent harus online, SCRIPT_CONTROL_ENABLED=true, dan memakai AGENT_DATA_DIR serta
SCRIPT_REGISTRY_FILE sebelumnya. Pendaftaran membutuhkan
REGISTRY_MANAGEMENT_ENABLED=true / capability registry.write. Runtime PHP harus
terpasang dan executable PHP diizinkan pada registry Agent. File PHP harus sudah
ada di dalam folder proyek terdaftar dan bebas symlink keluar folder.

Environment service mengikuti kebijakan supervisor yang ada: environment privat
Controller/Agent tidak diteruskan. Worker memuat konfigurasi proyeknya sendiri.
Jangan menaruh secret pada argumen command.

## Pemakaian

1. Buka Notifikasi PHP dari Dashboard Scripts atau Mini App.
2. Pastikan Agent, projectId, scriptId, dan file tepat. Pada toolbar terminal,
   daftar dibatasi ke proyek/Agent sesi tersebut.
3. Jika belum terdaftar, pilih Daftarkan notifikasi dan konfirmasi. Pendaftaran
   tidak menjalankan worker. Tunggu hasil Agent; file/runtime harus tervalidasi.
4. Start membuat task dan menunggu hasil Agent; queued bukan bukti berjalan.
   Stop/Restart meminta konfirmasi target. Supervisor memverifikasi identitas
   proses OS, mencegah instance ganda, serta menolak kondisi tidak pasti.
5. Status dan Log meminta observasi/log baru dari Agent. Log berupa tail maksimum
   50 baris pada hasil task, bukan streaming terus-menerus. Telemetri lama/offline
   ditandai belum terverifikasi. Nilai credential yang diketahui disamarkan oleh
   WorkerLogs Agent; hindari menulis secret ke log dari aplikasi.
6. Worker terdaftar yang entrypoint/runtime-nya berbeda, punya dependency, atau
   memiliki dependent lain diblokir panel; Stop tidak boleh menjalar ke service lain.

Task disimpan di raa_tasks dan event di raa_task_events. ID permintaan disimpan
sebelum dispatch sebagai metadata lokal browser, tanpa token/log/kredensial.
Respons jaringan hilang tidak mengirim ulang aksi; buka panel dan pilih Perbarui
status permintaan untuk membaca receipt MySQL dengan ID yang sama. Hasil tetap
bisa dibaca setelah Controller restart. Bila hasil belum tercatat, panel tidak
mengklaim berhasil. Lepaskan pelacakan hanya membuang metadata browser, bukan
membatalkan task/menghentikan worker. Periksa Status sebelum tindakan berikutnya.

Registry changes dicatat di raa_registry_changes. Dispatch, hasil registrasi, dan
cache telemetri kini dipisah per Agent; hasil dari VPS tidak memakai cache RDP.
Tidak ada perubahan schema atau migrasi baru pada fitur ini (schema sebelumnya
harus sudah valid).

## Update dan validasi

- Pull setelah commit/push tersedia; install dependency dan pnpm build.
- Isi daftar target yang ditinjau pada .env Controller, lalu restart Controller
  dengan ENV_FILE lama. Perubahan daftar target memerlukan restart Controller.
- Jika konfigurasi script control/registry management Agent berubah, restart Agent
  memakai user OS, ENV_FILE, direktori data dan registry yang sama.
- Uji dengan worker notifikasi percobaan yang tidak mengirim ke penerima produksi:
  pendaftaran, start dua kali (PID tetap satu), status, log, restart, stop, koneksi
  putus, dan pembukaan panel kembali. Setelah itu validasi Windows/VPS sebenarnya.
- Service yang sudah dikelola PM2 atau proses manual harus dipindahkan secara sadar;
  supervisor tidak otomatis mengambil alih proses eksternal. Jangan menjalankan
  instance yang sama melalui dua process manager.

Pengujian lokal meliputi task routing, autentikasi/origin, target registry,
idempotensi, receipt owner-scoped, fixture PHP nyata dengan ledger dibuka ulang,
serta UI desktop/mobile. Tidak membuktikan script notifikasi produksi benar atau
Windows Task Scheduler/ConPTY sudah tervalidasi di mesin operator.
