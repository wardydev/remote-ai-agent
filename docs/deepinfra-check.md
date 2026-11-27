# DeepInfra intent PoC

Tujuan: verifikasi API key dan kandidat intent `Qwen/Qwen3.6-35B-A3B` sebelum integrasi ke Telegram. Pengujian hanya mengirim kalimat sintetis, action/target yang diizinkan, dan schema JSON. Source bot, log, credential lain, data pelanggan, database, dan WhatsApp tidak dipakai.

## Dokumentasi resmi yang diperiksa

- [Model dan model ID](https://deepinfra.com/Qwen/Qwen3.6-35B-A3B/api)
- [Chat Completions](https://docs.deepinfra.com/chat/overview): POST `https://api.deepinfra.com/v1/openai/chat/completions`.
- [Authentication](https://docs.deepinfra.com/account/authentication): Bearer API key, scope `inference`.
- [Structured Outputs](https://docs.deepinfra.com/chat/structured-outputs): `response_format.type=json_schema`, schema strict, tetap validasi output dan truncation.

Keberadaan dokumentasi/model bukan bukti key dapat mengakses inference. Verifikasi memerlukan respons autentik dari request menggunakan key tersebut. Dukungan parameter pada model aktual juga harus dibuktikan lewat PoC.

## Jalankan di komputer lokal Controller

API key dibaca dari `.env` yang sudah tersedia (`DEEPINFRA_API_KEY`). Tidak perlu menyalin key ke RDP atau memasukkannya ke command line/chat. `ENV_FILE` dapat menunjuk file konfigurasi Controller lain. Model dapat dipilih melalui `DEEPINFRA_INTENT_MODEL`; default mengikuti kandidat PRD.

```sh
pnpm deepinfra:check
```

Maksimal dua request inference kecil: instruksi start dan instruksi negatif. Batas output masing-masing 512 token, timeout 25 detik per request. Pengujian memakai saldo inference bila request mencapai dan diproses provider. Tidak ada retry/fallback otomatis.

Benchmark awal maksimal sepuluh request kecil:

```sh
pnpm deepinfra:check --benchmark
```

Kasus: start/stop project, start/status bot login, investigasi read-only, negasi, target ambigu, bahasa campuran, negasi yang hanya membatasi target lain, dan penolakan shell bebas. Ini smoke test kecil, bukan bukti lengkap keamanan intent. Tidak ada action proses yang dieksekusi dari output model.

Output tersanitasi disimpan di `data/diagnostics/deepinfra-check.json` (diabaikan Git). Key, raw provider error, dan reasoning trace tidak dicetak. Hanya keputusan enum tervalidasi dan angka usage yang dilaporkan. Biaya bernilai null bila provider tidak memberikan estimasi; tidak dihitung menggunakan harga yang diasumsikan.

## Membaca hasil

- `authentication=accepted_for_inference`: API memberi respons completion yang dapat dikenali; key diterima untuk request yang berhasil tersebut.
- `authentication=rejected`, HTTP 401: key ditolak pada request itu.
- HTTP 403: periksa scope/access/IP policy; jangan langsung menyimpulkan key salah.
- HTTP 402: periksa saldo/billing. HTTP 429: periksa rate limit/kapasitas.
- HTTP 400/404: periksa model ID, endpoint, dan dukungan parameter. Autentikasi belum disimpulkan hanya dari status tersebut.
- `network_failed` + `ENOTFOUND`/`EPERM`: request belum memperoleh respons API; key belum terverifikasi.
- `model_response_invalid`: autentikasi dapat berhasil tetapi output tidak memenuhi kontrak/truncated.
- `intent_mismatch`: JSON valid tetapi makna klasifikasi tidak sesuai. Jangan dipakai untuk dispatch otomatis sebelum diperbaiki.
- `passed`: seluruh kasus yang diminta lulus, bukan seluruh kemungkinan instruksi.

## Hasil dari lingkungan implementasi

27 November 2026: key ditemukan di konfigurasi tanpa ditampilkan. Request langsung dan `pnpm deepinfra:check` gagal dengan `ENOTFOUND` pada host API. Belum ada respons HTTP, belum ada kasus model yang berhasil dievaluasi, dan validitas key tetap **not_verified**. Jalankan command di terminal lokal yang memiliki koneksi internet, kemudian bagikan laporan tersanitasi untuk evaluasi berikutnya.
