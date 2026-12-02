# Product Requirements Document — Remote AI Agent

| Metadata | Value |
|---|---|
| Version | 1.0 |
| Status | Proposed — ready for technical PoC |
| Scope | MVP |
| Primary interface | Telegram Bot |
| Architecture | Distributed Controller–Agent, TypeScript monorepo |
| Central database | MySQL 8.4 LTS |
| Local persistence | SQLite |

## 1. Product overview

Remote AI Agent adalah sistem personal untuk mengontrol Windows RDP melalui Telegram menggunakan text message, voice note, dan Codex. Controller berjalan di VPS; Agent berjalan secara native di Windows dan mengelola script PHP, Node.js, proses, log, serta pekerjaan coding yang diotorisasi.

### 1.1 Problem statement

Saat ini owner harus membuka RDP untuk memeriksa terminal, menjalankan ulang worker, membaca log, melakukan troubleshooting, dan melakukan perubahan kode. Workflow tersebut membutuhkan akses desktop dan intervensi manual berulang.

### 1.2 Objectives

- Mengontrol script terdaftar tanpa membuka desktop RDP.
- Mendukung instruksi bahasa Indonesia, termasuk voice note.
- Mengintegrasikan Codex untuk investigasi, coding, dan testing.
- Mempertahankan akses Telegram ketika RDP offline.
- Menyediakan task history, progress, approval, dan audit trail.
- Memungkinkan penambahan RDP dan provider AI tanpa menulis ulang business logic.

### 1.3 Non-goals MVP

Automatic production deployment, self-healing, arbitrary shell execution via Telegram, web dashboard, multi-agent AI, browser automation management mendalam, dan high-availability cluster. Multi-RDP didukung oleh desain registry dan routing, tetapi acceptance MVP cukup satu RDP.

## 2. User and use cases

Primary user: owner/operator yang diotorisasi melalui Telegram private chat.

| Use case | Example | Executor |
|---|---|---|
| Server status | Cek kondisi RDP satu | System |
| List scripts | Tampilkan semua worker | Script |
| Start | Jalankan worker tiga | Script |
| Stop/restart | Restart Node API | Script |
| Logs | Baca 100 log terakhir worker tiga | Script |
| Investigation | @codex investigasi timeout worker tiga | Codex read-only |
| Coding | Perbaiki bug tadi dan jalankan test | Codex workspace-write |
| Follow-up | Lanjutkan investigasi tadi | Codex session |
| Cancel | Batalkan task 1002 | Task manager |
| Voice | Voice note berisi salah satu instruksi di atas | STT → intent → executor |

## 3. Architecture

```mermaid
flowchart TD
  U[Owner] --> T[Telegram Bot API]
  T <--> G[Telegram Gateway - VPS]
  G --> A[Authentication and Input Normalization]
  A -->|Voice| S[Speech Adapter - DeepInfra Whisper]
  S --> I[Intent Router]
  A -->|Text| I
  I <-->|If needed| L[DeepInfra LLM]
  I --> P[Policy and Approval]
  P --> O[Orchestrator and Durable Queue]
  O <--> D[(MySQL)]
  O <--> W[WSS Gateway]
  W <-->|Outbound connection initiated by RDP| R[Windows Remote Agent]
  R <--> Q[(Local SQLite)]
  R --> X[Script Executor]
  R --> Y[System Executor]
  R --> C[Codex CLI Adapter]
  X --> F[PHP and Node.js processes]
  F --> B[Existing browsers]
  C --> K[Authorized project workspace]
  C <--> M[OpenAI inference]
```

### 3.1 Controller — VPS

Telegram gateway, authentication, speech transcription, intent routing, policy/approval, task orchestration, durable queue, agent registry, session mapping, WebSocket gateway, MySQL, audit and notification delivery. Controller tidak menjalankan script Windows atau Codex secara lokal.

### 3.2 Agent — Windows RDP

Outbound WSS client, heartbeat, local authorization, dispatcher, project/script registry, process supervisor, system metrics, log reader, Codex adapter, SQLite execution ledger dan event outbox. Agent tidak mengakses MySQL secara langsung. Agent harus menolak task yang tidak sesuai local policy meskipun berasal dari Controller.

### 3.3 Design principles

Modular monolith per aplikasi; ports/adapters untuk provider dan transport; feature-based modules; strict typed contracts; dependency injection sederhana; configuration-driven registry; least privilege; explicit state machines. Tidak menggunakan Redis, Kubernetes atau broker tambahan pada MVP.

## 4. Functional requirements

| ID | Requirement | Acceptance |
|---|---|---|
| FR-01 | Telegram Bot via BotFather, grammY long polling | Owner dapat mengirim dan menerima pesan; private chat dan numeric user ID diverifikasi sebelum processing |
| FR-02 | Text input | Text dinormalisasi tanpa menghilangkan instruksi negatif atau konteks |
| FR-03 | Voice input | Download audio, transkripsi Indonesia, tampilkan transcript, hapus temporary audio; kegagalan tidak memicu execution |
| FR-04 | Intent routing | Slash command dan explicit @codex bypass LLM bila target jelas; natural language menghasilkan schema valid atau clarification |
| FR-05 | Agent connectivity | Agent authenticate, register, heartbeat, reconnect; Controller tetap online ketika RDP offline |
| FR-06 | Registry | Agent melaporkan project dan script terdaftar; ID stabil, konfigurasi lokal authoritative |
| FR-07 | Script control | Start, stop, restart, status untuk script allowlisted; tidak membuat duplicate instance |
| FR-08 | Logs | Tail log per script, batas output, redaction, stdout/stderr capture |
| FR-09 | System status | CPU, RAM, disk, uptime, last heartbeat dan status proses |
| FR-10 | Codex investigation | Read-only task, progress, final report, tanpa perubahan file |
| FR-11 | Codex coding/testing | Approval dan isolated workspace, diff serta test result; tanpa deploy production |
| FR-12 | Sessions | Mapping per owner/agent/project/workspace; resume jika scope sesuai |
| FR-13 | Task lifecycle | Durable state, progress, cancellation, timeout, reconciliation dan history |
| FR-14 | Approval | Single-use, expiry, terikat task dan payload; reject tidak mengeksekusi |
| FR-15 | Audit | Catat actor, target, policy decision, timestamp, outcome tanpa secret |
| FR-16 | Notifications | Progress Telegram dengan message editing/throttling; final result dan offline notification |

## 5. Input and AI pipeline

### 5.1 Text and voice

1. Validate sender, private chat, update ID, rate limit dan input size.
2. Text: normalize. Voice: Telegram getFile → download sementara → validate size/duration → transcribe via SpeechProvider → delete audio.
3. Simpan transcript sesuai retention policy; tampilkan kepada owner.
4. Direct command parser → explicit agent routing → session resolution → LLM intent jika diperlukan.
5. Validate structured intent menggunakan Zod, resolve target dari registry, evaluate policy.
6. Clarify jika target/intent ambigu; bawa konteks antar-voice maupun voice/teks dengan TTL, scope owner/project/revisi, dan pertanyaan yang menyebut bagian yang belum jelas; approval jika dibutuhkan; persist dan dispatch task.

Default voice limit 300 detik dan maksimum 20.000.000 byte. Batas download Bot API standar 20 MB diverifikasi pada dokumentasi Telegram saat implementasi. Audio dinormalisasi ke PCM WAV mono 16 kHz sebelum upload karena dokumentasi DeepInfra mencantumkan WAV/MP3. Converter: FFmpeg pada Controller, dengan decoder OGG/Opus dan executable yang dapat dikonfigurasi. Tidak diperlukan FFmpeg pada Agent RDP. Batasi byte download, ukuran hasil decode, durasi aktual, dan waktu proses. Jangan mengirim URL Telegram yang mengandung bot token ke provider.

### 5.2 Provider configuration

| Capability | Candidate | Notes |
|---|---|---|
| Speech-to-text | openai/whisper-large-v3-turbo | Primary, language id |
| Speech fallback | openai/whisper-large-v3 | Retry/fallback terbatas |
| Intent | Qwen/Qwen3.6-35B-A3B | Kandidat awal; benchmark Indonesian structured output |
| Coding | OpenAI Codex CLI | Native Windows; non-interactive JSON events |

Model IDs, harga, supported audio formats, parameter API, authentication dan CLI flags harus diverifikasi terhadap dokumentasi provider saat PoC. Tidak ada harga tetap yang diasumsikan. Provider outage: direct commands tetap tersedia; voice/LLM failure meminta text/manual command; tidak menebak intent.

### 5.3 Provider contracts (illustrative)

```ts
interface SpeechProvider {
  transcribe(input: AudioInput): Promise<Transcript>;
}
interface IntentProvider {
  classify(input: IntentContext): Promise<IntentResult>;
}
interface CodingProvider {
  execute(input: CodingRequest): AsyncIterable<CodingEvent>;
  resume(input: ResumeRequest): AsyncIterable<CodingEvent>;
  cancel(taskId: string): Promise<void>;
}
```

Router intent lama menerima transcript, konteks minimal, target IDs dan daftar intent. Agent loop percakapan menerima tool results berupa metadata serta cuplikan source/log publik yang disanitasi. Ia dapat mengusulkan tool terkontrol untuk pemeriksaan dan menyiapkan aksi; tidak memiliki shell bebas atau akses credential. Output model adalah proposal, bukan authorization. Start/stop/restart langsung hanya jika pesan owner dan target lolos validasi deterministik; target hasil tebakan meminta konfirmasi terikat payload. Workflow coding/testing tetap memakai persetujuan yang sudah ditentukan. Lihat [panduan agent loop](docs/agent-loop.md) untuk aktivasi, batas, journal migration 7, dan pengujian.

## 6. Intent and approval policy

| Intent | Text | Voice |
|---|---|---|
| server.status, project.list, script.list/status/logs | Direct | Direct |
| script.start | Direct jika allowlisted, tindakan dan target jelas | Direct jika allowlisted, tindakan dan target jelas |
| script.stop, script.restart | Direct jika allowlisted, tindakan dan target jelas | Direct jika allowlisted, tindakan dan target jelas |
| codex.analyze | Read-only direct | Read-only direct |
| codex.edit, codex.test (side effects) | Confirm | Confirm |
| codex.resume | Re-evaluate scope and action | Re-evaluate scope and action |
| task.cancel | Confirm jika berdampak pada proses aktif | Confirm jika berdampak pada proses aktif |
| unknown | Clarify | Clarify |
| production.deploy, arbitrary.shell | Deny MVP | Deny MVP |

Kebijakan owner diperbarui: start, stop, dan restart script tidak memakai approval, baik teks maupun voice. Transkripsi voice ditampilkan sebelum routing; target ambigu meminta klarifikasi, dan negasi dipertahankan. Nama/alias registry dinormalisasi untuk variasi spasi/tanda hubung dan check/cek; nama saja tidak mengotorisasi aksi. Klarifikasi dapat dilanjutkan melalui voice maupun teks, dengan satu intent LLM dan validasi deterministik. Stop/restart API tetap mengikuti urutan dependants yang diverifikasi Agent.

Untuk aksi lain yang memang memerlukan approval, approval menampilkan transcript (jika voice), action, agent, project, target, mode, dan expiry. Callback hanya valid untuk owner dan payload yang sama. Approval tidak boleh digunakan ulang. Read-only diagnostics tidak boleh menjalankan command yang mengubah state. Ambiguous atau negated instructions tidak boleh diterjemahkan menjadi mutating action.

## 7. End-to-end execution flows

### 7.1 Script start

```mermaid
sequenceDiagram
  participant U as Owner
  participant V as VPS Controller
  participant D as MySQL
  participant R as RDP Agent
  participant P as Process Supervisor
  U->>V: Jalankan worker 3
  V->>V: Auth, intent, policy
  V->>D: Persist task
  V->>R: task.execute
  R->>R: Validate, persist, deduplicate
  R-->>V: task.accepted
  R->>P: Start registered script
  P-->>R: PID and verified process status
  R-->>V: task.completed
  V->>D: Persist outcome
  V-->>U: Running, PID, log reference
```

Script executor menggunakan executable dan args terdaftar, absolute path, `shell: false`, working directory yang tervalidasi. Jangan menerima shell string dari LLM. Untuk long-running worker, task start selesai ketika proses terverifikasi berjalan; status worker tetap dipantau terpisah. One-shot task selesai setelah exit code tersedia.

### 7.2 Voice note to Codex

```mermaid
sequenceDiagram
  participant U as Owner
  participant V as VPS
  participant S as DeepInfra STT
  participant I as Intent LLM
  participant R as RDP Agent
  participant C as Codex CLI
  U->>V: Voice note
  V->>S: Audio after validation
  S-->>V: Transcript
  V-->>U: Transcript preview
  V->>I: Text and allowed intents
  I-->>V: codex.analyze + target
  V->>V: Policy and durable task
  V->>R: task.execute
  R->>C: codex exec in registered workspace
  loop Progress
    C-->>R: JSONL events
    R-->>V: Normalized progress
    V-->>U: Edited progress message
  end
  C-->>R: Final report
  R-->>V: Result and session reference
  V-->>U: Findings and next action
```

Example transcript: “Coba cek kenapa worker tiga timeout saat hit endpoint Node.js, jangan ubah kode.”

Example task payload:

```json
{
  "executor": "codex",
  "projectId": "automation",
  "mode": "read-only",
  "prompt": "Investigasi timeout worker 3. Jangan ubah kode."
}
```

Illustrative local invocation (validate against installed CLI version):

```powershell
Set-Location C:\workspace\automation
codex exec --json --sandbox read-only "Investigasi timeout worker 3. Jangan ubah kode."
```

Agent memanggil CLI melalui argument array, bukan shell interpolation; parse JSONL, handle stderr, exit code, timeout dan cancellation. Simpan session ID lokal dan mapping di Controller. Codex menggunakan inference OpenAI, bukan DeepInfra. Jangan meneruskan secret atau raw diagnostic output ke Telegram.

### 7.3 Coding follow-up

Owner meminta perbaikan → discovery source publik dalam project terdaftar → identifikasi masalah dan strategi read-only → consent owner pada rencana tertentu → isolated Git worktree → kandidat perubahan tervalidasi → review diff → approval pengujian → report. Tidak wajib konfigurasi per-file/per-command untuk alur dasar; Agent menemukan source dan command pemeriksaan yang didukung. `gas koding` hanya menyetujui tepat satu rencana aktif owner/project atau rencana yang direferensikan. Jika ambigu, minta pilihan; jawaban umum/hipotetis/negasi tidak mengotorisasi coding. `jangan koding dulu` membatalkan approval belum berjalan, memblokir rencana lama secara persisten, dan meminta pembatalan coding aktif tanpa rollback otomatis. Source privat dan path keluar project dikecualikan; scope dan command terlihat sebelum approval. Jika workspace/sandbox berbeda dari sesi lama, buat sesi baru dengan ringkasan yang sudah disanitasi. Tidak ada automatic commit/push/deploy ke production. Tests menggunakan environment terisolasi, bukan production endpoints secara default.

### 7.4 Diskusi script dan eksekusi oleh Agent

Owner dapat mencari script Node/PHP dalam project terdaftar, meminta Codex menjelaskan cara kerja/kontrak, lalu meminta proposal argv untuk ID tertentu. Codex tetap read-only dan tidak menjalankan script lewat terminalnya. Agent menjalankan executable native/argv literal setelah approval single-use yang mengikat owner/project/revisi/source evidence/mode/ID. MVP mendukung ID numerik unik, satu ID per proses atau list ID sesuai source, serta no-args yang terverifikasi sebagai one-shot. Kontrak/lifecycle ambigu dan loop/server tidak dijalankan sebagai one-shot. Batch berurutan, timeout 90 detik/command, berhenti saat gagal/cancel/unknown, tanpa retry/rollback otomatis. Runtime memakai project/.env/dependency live dan hak akun Agent; dampak DB/login/browser ditampilkan sebelum approval. Konteks pembahasan tersimpan pusat; progress, hasil per-ID dan identitas proses disimpan lokal. Crash/unknown tidak diteruskan otomatis. Coding, verifikasi worktree dan script control long-running tetap alur terpisah.

## 8. Project and script registry

```yaml
projects:
  - id: automation
    name: Automation Project
    path: 'C:/workspace/automation'
    codex:
      enabled: true
      defaultMode: read-only
    scripts:
      - id: worker-03
        executable: 'C:/php/php.exe'
        args: ['worker.php', '--id=3']
        workingDirectory: 'C:/workspace/automation'
        type: long-running
      - id: node-api
        executable: 'C:/Program Files/nodejs/node.exe'
        args: ['server.js']
        workingDirectory: 'C:/workspace/automation'
        type: long-running
```

Contoh dummy; sesuaikan path dan args dengan script existing. Validate canonical path, executable allowlist, typed parameters, config revision. Registry lokal authoritative, MySQL menyimpan cache metadata. Perubahan registry dilakukan melalui konfigurasi terotorisasi, bukan prompt. Existing terminal yang diluncurkan manual belum tentu memiliki stdout yang dapat ditangkap; migrasikan worker secara bertahap ke supervisor.

## 9. Communication protocol

WSS over TLS, koneksi outbound dari RDP. Agent credential unik dan revocable; bind identity ke connection. Gunakan versioned schemas, bounded payload, sequence numbers dan message IDs.

```json
{
  "version": 1,
  "messageId": "msg-001",
  "type": "task.execute",
  "agentId": "rdp-01",
  "taskId": "task-1002",
  "timestamp": "2026-01-01T00:00:00Z",
  "expiresAt": "2026-01-01T00:05:00Z",
  "payload": {}
}
```

| Event | Direction |
|---|---|
| agent.register / capabilities / heartbeat | Agent → Controller |
| task.execute / task.cancel | Controller → Agent |
| task.accepted / started / progress | Agent → Controller |
| task.completed / failed / cancelled | Agent → Controller |
| task.reconcile / event.ack | Bidirectional |

Heartbeat default 15 detik, offline setelah 45 detik tanpa heartbeat (unreachable, bukan bukti mesin mati). Reconnect exponential backoff + jitter. Persist event sebelum acknowledge; resend unacknowledged events; deduplicate by message/event ID. Expired tasks tidak boleh dieksekusi.

## 10. Task and process lifecycle

```mermaid
stateDiagram-v2
  [*] --> created
  created --> validated
  validated --> awaiting_approval
  validated --> queued
  awaiting_approval --> queued: approved
  awaiting_approval --> cancelled: rejected or expired
  queued --> dispatched
  dispatched --> accepted
  accepted --> running
  running --> completed
  running --> failed
  running --> cancelling
  cancelling --> cancelled: verified stopped
  dispatched --> unknown: lost acknowledgement
  running --> unknown: lost connection
  unknown --> running: reconciled
  unknown --> completed: reconciled
  unknown --> failed: reconciled
  unknown --> cancelled: reconciled
```

Terminal states immutable kecuali administrative correction audited. Unknown bukan failed. Jangan auto-retry mutating tasks dengan outcome unknown. Queued tasks memiliki TTL; permintaan mutasi baru saat Agent offline ditolak; task yang sudah diterima hanya boleh didispatch selama TTL dan revisi registry masih valid. Tidak ada replay otomatis untuk outcome unknown. Local ledger persist task sebelum side effect; per-script lock dan process identity (PID + creation time + executable) mencegah duplicate start. Exactly-once execution tidak dijanjikan; crash antara spawn dan persistence membutuhkan reconciliation. Cancellation hanya dilaporkan sukses setelah diverifikasi; perubahan file yang sudah terjadi tidak otomatis dibatalkan.

## 11. Data architecture

MySQL 8.4 LTS, InnoDB, utf8mb4, UTC timestamps. Drizzle ORM + mysql2. Migrations version-controlled. MySQL authoritative untuk desired task state dan audit; Agent authoritative untuk observed execution state. Controller merekonsiliasi keduanya.

| Table | Key fields / constraints |
|---|---|
| users | id, telegram_user_id UNIQUE, role, enabled |
| agents | id, credential_hash, status, last_seen_at, version |
| projects | id, agent_id FK, external_id, config_revision; UNIQUE(agent_id, external_id) |
| scripts | id, project_id FK, external_id, type, config_revision; UNIQUE(project_id, external_id) |
| conversations | id, user_id FK, agent_id, project_id, active_session_id |
| voice_messages | UUID, telegram_update_id UNIQUE, actor/agent/chat/message IDs, status, transcript tersanitasi, duration_seconds, byte_length, model, task_id, code, timestamps |
| messages | id, conversation_id FK, telegram_update_id UNIQUE (incoming), type, transcript/text, created_at |
| tasks | id, actor_id, agent_id, intent, payload_json, status, idempotency_key UNIQUE, expires_at, lease_until, result_json |
| task_events | id, task_id FK, event_id UNIQUE, sequence, type, sanitized_payload, created_at |
| codex_sessions | id, conversation_id, agent_id, project_id, workspace_ref, provider_session_id, mode |
| approvals | id, task_id FK, payload_hash, actor_id, status, expires_at, consumed_at |
| audit_logs | id, actor_id, task_id, action, outcome, timestamp |
| ai_usage | id, task/message reference, provider, model, tokens/audio_seconds, estimated_cost |

Indexes: tasks(agent_id,status,expires_at), tasks(status,lease_until), task_events(task_id,sequence), agents(last_seen_at), audit_logs(timestamp). Queue claim menggunakan transaction + `SELECT ... FOR UPDATE SKIP LOCKED`, lease dan dispatch recovery. Jangan menahan transaksi selama network I/O. Approval consumption dan queue transition atomik.

SQLite local: execution_ledger, managed_processes, local_sessions, event_outbox. WAL mode bila sesuai; persistent disk; recover on restart. Raw stdout/stderr disimpan sebagai rotating local files, bukan seluruhnya di MySQL. Retention default usulan: raw logs 14 hari, messages/task events 30 hari, audit 90 hari; configurable dan perlu approval owner. Audio temporary dihapus setelah processing termasuk failure cleanup. Backup MySQL harian dan uji restore.

## 12. Repository and technology stack

```text
remote-ai-agent/
  apps/
    controller/src/
      telegram/ auth/ speech/ intent/ policy/
      orchestrator/ agents/ tasks/ sessions/ approvals/
      websocket/ persistence/ notifications/
    agent/src/
      connection/ heartbeat/ dispatcher/ policy/
      registry/ executors/ processes/ logs/ persistence/
      executors/codex/ executors/script/ executors/system/
  packages/
    protocol/ contracts/ validation/ logger/
  deploy/
    vps/docker-compose.yml
    windows/install.ps1
  config/examples/
  tests/integration/
  tests/e2e/
  pnpm-workspace.yaml
  README.md
```

| Layer | Choice |
|---|---|
| Runtime | Node.js LTS, TypeScript, pnpm workspace |
| Controller | Fastify, grammY, WebSocket |
| Database | MySQL 8.4 LTS, Drizzle, mysql2; local SQLite |
| AI | DeepInfra adapters, Codex CLI adapter |
| Validation/logging/testing | Zod, Pino, Vitest |
| VPS | Linux, Docker Compose, Caddy TLS |
| Windows | Native Node.js, Task Scheduler, process supervisor |

Dependency rules: domain/application tidak import Telegram/DB/provider concrete implementation; adapters implement contracts; protocol package tidak bergantung pada app; no circular dependencies. Unit tests untuk policy, routing dan state transitions; contract tests antar Controller dan Agent.

## 13. Deployment and operations

### VPS

Deploy Controller dan MySQL melalui Docker Compose, persistent volumes, Caddy HTTPS/WSS, firewall hanya membuka port yang diperlukan. MySQL tidak exposed public. Telegram polling hanya satu active consumer. Secrets melalui protected environment/secret files. Health checks, restart policy, database migrations dan backups. Baseline usulan 2 vCPU, 2–4 GB RAM; benchmark sebelum production.

### Windows RDP

Install Node.js, Git, Codex CLI dan dependency. Register agent menggunakan credential unik. Configure local registry dan ACL. Task Scheduler menjalankan agent dengan account yang sesuai; test reboot dan disconnect. Browser GUI dapat memerlukan interactive user session; background agent dan GUI launcher mungkin harus dipisahkan. Jangan mengandalkan Windows service Session 0 untuk browser GUI. Codex auth harus tersedia untuk account yang menjalankannya. WSL hanya fallback setelah uji akses workspace dan proses Windows.

Update Controller dan Agent secara independen dengan versioned releases, backward-compatible protocol dan rollback manual terdokumentasi. Jangan memberikan Codex akses untuk mengubah policy, supervisor atau credential agent. Remote self-update di luar MVP.

## 14. Security and privacy requirements

- Numeric Telegram owner ID whitelist, private chat only, dedup update, rate limits; protect bot token dan enable account security.
- TLS certificate verification; per-agent credentials, rotation/revocation, expiry dan replay protection.
- Enforce local policy independent of Controller, canonical paths, allowlisted executable/args, no arbitrary shell endpoint.
- Codex read-only default; workspace-write hanya setelah approval, isolated worktree, OS-level least privilege dan ACL. Jangan menonaktifkan sandbox untuk mengatasi incompatibility.
- Pisahkan credential production, agent, Codex dan provider; jangan expose secret melalui logs, prompts, audio URL atau audit payload. Read-only tidak berarti data tidak dapat keluar; restrict accessible files dan egress sesuai kebutuhan.
- Treat repository content, logs, transcript dan model output as untrusted data; prompt injection tidak boleh mengubah policy atau memperluas akses.
- Jangan mengirim raw source/logs ke intent provider; review data handling provider untuk Codex dan STT sebelum mengirim informasi sensitif.
- Approval payload binding, expiry, single use, audit. Emergency local kill switch/revoke agent access; recovery melalui akses admin terpisah.

## 15. Non-functional requirements

| Area | Proposed MVP target |
|---|---|
| Availability | Controller tetap merespons saat Agent offline |
| Responsiveness | Acknowledge Telegram request ≤ 2 detik pada kondisi normal; hasil AI asynchronous |
| Heartbeat | 15 detik; unreachable setelah 45 detik |
| Concurrency | 1 Codex task per agent; serialize mutating tasks per script |
| Reliability | Durable queue, deduplication, reconciliation, no blind retry |
| Observability | Structured logs, task correlation ID, sanitized errors, provider usage |
| Maintainability | Typed contracts, migrations, config validation, tests, README |
| Scalability | Agent ID routing dan independent deployment; no HA guarantee |

Targets adalah acceptance goals, bukan hasil benchmark. Batas timeout, output, storage dan queue harus configurable.

## 16. Telegram UX

Commands: `/start`, `/help`, `/agents`, `/use`, `/status`, `/projects`, `/scripts`, `/run`, `/stop`, `/restart`, `/logs`, `/codex`, `/tasks`, `/cancel`. Support `@codex` prefix dan reply-to task message untuk follow-up. Jika beberapa target/session mungkin, minta klarifikasi.

Example (dummy):

> Owner: Jalankan worker tiga
>
> Bot: Task #1001 — RDP-01 / automation / worker-03. Running, PID 18420.
>
> Owner: [voice note]
>
> Bot: Transcript: “Coba investigasi timeout worker tiga, jangan ubah kode.” Codex read-only, task #1002. Investigating…
>
> Bot: Investigation completed. Findings, evidence, recommendations. Files changed: 0.
>
> Owner: Perbaiki dan test.
>
> Bot: Approve workspace-write on isolated development workspace? [Approve] [Reject]

Progress edits throttled; final report ringkas dengan option mengambil log/diff yang disanitasi. Telegram delivery failure tidak mengubah hasil execution; notification dapat dikirim ulang secara deduplicated.

## 17. Development roadmap and gates

### Phase 0 — Technical PoC (mandatory)
- [ ] BotFather token, private chat auth, text dan voice download.
- [ ] Whisper transcription Bahasa Indonesia dan istilah teknis; validasi format audio, harga dan model availability.
- [ ] Intent benchmark termasuk negation, ambiguous target, mixed Indonesian/English dan malformed JSON.
- [ ] WSS connect, heartbeat, disconnect/reconnect.
- [ ] Dummy PHP start/stop dan log capture; duplicate start test.
- [ ] Codex install/auth, read-only, JSONL, resume, isolated write, test dan cancel dari background account.
- [ ] Windows disconnect/lock/logoff/reboot dan browser behavior.
- [ ] Verify OS permissions, secret isolation dan sandbox.

Gate: jika Codex sandbox atau GUI lifecycle gagal, selesaikan dengan supported execution environment sebelum mengaktifkan fitur terkait. Jangan bypass security.

### Phase 1 — Foundation
Monorepo, shared protocol, MySQL migrations, Controller, Agent, auth, WSS, heartbeat, deployment scripts.

### Phase 2 — Script control
Registry, process supervisor, logs, status, durable tasks, local ledger, reconciliation.

### Phase 3 — AI input
Speech adapter, voice normalization, intent adapter, structured validation, clarification dan approvals.

### Phase 4 — Codex
CLI adapter, JSONL normalization, sessions, read-only investigation, isolated editing/testing, cancellation dan Telegram progress.

### Phase 5 — Hardening and release
Security tests, failure injection, backups/restore, restart/reboot tests, audit, documentation dan MVP acceptance.

## 18. Acceptance and failure test matrix

| Test | Expected result |
|---|---|
| Unauthorized Telegram sender | Reject before AI/download/execution |
| Agent credential revoked | Connection denied/disconnected |
| Voice says “jangan restart worker 3” | No restart |
| Clear voice/text start, stop or restart for registered target | Queued directly without approval |
| Controller restarts after voice download/STT | Pending input interrupted, audio cleanup, no blind execution replay |
| Ambiguous worker or session | Clarification, no task dispatch |
| DeepInfra unavailable | Direct commands work; voice/intent fail safely |
| Duplicate Telegram update or task | No duplicate side effect |
| Worker already running | Existing status returned, no second process |
| Disconnect after spawn before ACK | Unknown then reconcile, no blind retry |
| Agent restart during task | Recover observed state or mark unknown |
| RDP offline | Controller reports unreachable; expired task not executed |
| Approval replay/expiry | Reject |
| Codex read-only attempts write | Blocked; production unchanged |
| Codex edit/test | Isolated diff and test evidence; no production deploy |
| Log contains credential | Redacted before Telegram/central storage |
| Cancel task | Verified cancellation or explicit unknown/failure |
| RDP disconnect/reboot | Behavior matches tested session requirements |
| MySQL backup restore | Task history and registry metadata recoverable |

Definition of Done: all FR acceptance criteria and critical security/reliability tests pass on one actual RDP; deployment and recovery runbook documented; owner can perform routine script control and Codex investigation from text and voice without opening RDP under supported session conditions.

## 19. Open decisions and risks

| Item | Status / resolution |
|---|---|
| Windows Server version | Unknown; validate Codex compatibility |
| VPS OS/resources/domain | Assumed Linux; confirm TLS and capacity |
| Codex authentication | Choose supported ChatGPT login or API key; test background account and limits |
| Browser automation library | Unknown; validate interactive session dependency |
| Existing worker commands and logs | Obtain actual paths/args; migrate safely |
| AI model IDs, formats and pricing | Candidates only; verify current DeepInfra catalog and benchmark |
| Retention and AI data policy | Proposed defaults; owner approval needed |
| Supervisor implementation | Select after Windows process lifecycle PoC |
| Production deployment | Explicitly deferred |

## 20. Final architecture decisions

VPS Controller + Windows Agent; one TypeScript monorepo, independent deployments; MySQL central and SQLite local; BotFather/grammY Telegram; DeepInfra STT and intent on demand; Codex CLI local; outbound WSS; durable task queue; registered scripts; approval and local policy; manual production deployment. No fundamental architectural blocker identified, but implementation feasibility remains conditional on Phase 0 results.

## Penyesuaian asisten operasional Kids

Owner dipanggil Dad, agent Kids; respons singkat Inggris/Indonesia, hasil teknis via Detail. Project dipilih eksplisit, context historis dipisahkan per owner/project/service; approval pending project lain dibatalkan saat pindah. LLM summarizer hanya presentasi, tidak mengubah otorisasi/status. Prioritas kontrol proses, investigasi dan perbaikan minor. Apply/rollback membutuhkan approval baru, verifikasi diff dan proses berhenti; backup privat dan penolakan edit manual. Partial failure memerlukan review operator. Tidak ada automatic commit/push/restart/DB rollback; penggunaan maintenance berulang masih memerlukan pencatatan perubahan Git melalui workflow biasa. Diagnostik script-plan menyebut tahap/field tanpa raw secret. Kesiapan Windows dan database harus dibuktikan end-to-end, terpisah dari kelulusan unit test.

## Memori percakapan operasional

Simpan pesan terbaru tersanitasi, ringkasan historis, dan topik/parameter permintaan secara terpisah di MySQL dengan scope owner/Agent/project. Selingan kontrol/log tidak menghapus topik utama. Koreksi parameter membatalkan kesesuaian rencana/approval lama, bukan mengulang atau me-rollback operasi aktif. Context masuk intent dan analisis Codex sebagai data, tidak sebagai izin. Compaction memakai batas event/token, CAS versi dan fallback tanpa LLM. Tidak menebak ID/browser/command dari ringkasan; status aktual selalu diperiksa ulang. Topik stale memerlukan verifikasi baru, dan resource/service yang belum didukung tetap memerlukan kontrak/tool tersendiri.
