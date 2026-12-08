---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-11-09T19:58:23-03:00"
  docs/desafio.txt: "2026-12-06T13:24:13-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-08T10:18:44-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-11-09T19:58:23-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-11-09T19:58:23-03:00"
  docs/phases/phase-02-auth/context.md: "2026-11-09T19:58:23-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-08T09:40:23-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified._

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/` — the phase section of `docs/project-plan.md` names no subproject; source: `docs/desafio.txt` ("Este é um desafio de backend: a entrega é a API, o worker, a infraestrutura e os artefatos do processo").

**Deferred subprojects:** `next-frontend/` — "a interface de vídeo não faz parte do escopo desta fase" (`docs/desafio.txt`).

**Sequencing notes:** "> Depende de: Fase 01, Fase 02"

**Neighbors (for boundary detection only):**

- **Phase 02:** Fase 02 — Cadastro, Login e Gerenciamento de Conta — Fluxo completo de criação de conta, confirmação por e-mail, login, logout e recuperação de senha.
- **Phase 04:** Fase 04 — Gerenciamento de Vídeos e Canal — Edição das informações do vídeo, fluxo de rascunho e publicação, painel de administração do canal e página pública. (> Depende de: Fase 02, Fase 03)

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Queue Technology | decided | A (BullMQ + Redis via `@nestjs/bullmq`) | @nestjs/bullmq, bullmq |
|     └─ Last revision: 2026-12-08 — Lost-job window bounded by a visible failure, no longer closed by the sweep… | | | | | | |
| phase-03-videos/TD-02 | phase | Backend | 10GB Upload Strategy | decided | A (Presigned multipart, direct to storage) | — |
|     └─ Last revision: 2026-12-06 — Upload parameters and part integrity fixed for the plan: declared size at most 10 GiB (… | | | | | | |
| phase-03-videos/TD-03 | phase | Backend | How the API Learns the Upload Finished | decided | A (Client `POST .../upload/complete`; API verifies parts against storage) | — |
| phase-03-videos/TD-04 | phase | Backend | Worker Topology and FFmpeg Availability | decided | A (Separate entrypoint in `nestjs-project`) | ffmpeg |
| phase-03-videos/TD-05 | phase | Backend | How the Worker Reads Video Bytes for Analysis | decided | A (`ffprobe` over presigned HTTP URL) | — |
|     └─ Last revision: 2026-12-06 — The presigned URL handed to `ffprobe`/`ffmpeg` is valid for 15 min (env-configurable, J… | | | | | | |
| phase-03-videos/TD-06 | phase | Backend | FFmpeg Invocation Layer | decided | A (`execFile` behind injectable runner) | — |
|     └─ Last revision: 2026-12-06 — Thumbnail frame taken at 10% of the probed duration (a single frame, seeking to… | | | | | | |
| phase-03-videos/TD-07 | phase | Backend | Streaming Delivery | decided | A (Presigned redirect; storage serves `206`), no proxy switch | — |
|     └─ Last revision: 2026-12-06 — The open question in the Recommendation is closed: no `VIDEO_STREAM_MODE` switch ships;… | | | | | | |
| phase-03-videos/TD-08 | phase | Backend | Download Delivery | decided | A (`302` + signed `attachment` disposition) | — |
|     └─ Last revision: 2026-12-06 — The download URL is valid for 15 min (env-configurable, Joi default); it only has to st… | | | | | | |
| phase-03-videos/TD-09 | phase | Backend | Unique Public URL Identifier | decided | B (`crypto` token + `UNIQUE` + `23505` retry) | — |
| phase-03-videos/TD-10 | phase | Backend | Video Status Lifecycle and Failure Semantics | decided | A (Four states: draft/processing/ready/error) | — |
|     └─ Last revision: 2026-12-08 — (iv) revised: a `processing` row stranded for 30 min with no pending… | | | | | | |
| phase-03-videos/TD-11 | phase | Backend | Bucket and Key Organization | decided | B (Two buckets: private videos, public thumbnails) | — |
|     └─ Last revision: 2026-12-06 — Key layout fixed within Option B: videos bucket `<channel-id>/<video-id>/origin… | | | | | | |
| phase-03-videos/TD-12 | phase | Backend | S3 Client Library and Endpoint Configuration | decided | A (`@aws-sdk/client-s3` + `s3-request-presigner`) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| phase-03-videos/TD-13 | phase | Backend | Storage Service Abstraction and Test Strategy | decided | A (S3-only against Compose MinIO) | — |
| phase-03-videos/TD-14 | phase | Backend | Authorization Model for Video Endpoints | decided | A (Open consumption, closed production; download authenticated) | — |
|     └─ Last revision: 2026-12-06 — The delete route is `DELETE /videos/:public_id`, aligned with every other video route, … | | | | | | |
| phase-03-videos/TD-15 | phase | Backend | Accepted Input Formats and Browser Playback Compatibility | decided | B (Allowlist declared at upload start, verified by `ffprobe`) | — |
| phase-03-videos/TD-16 | phase | Backend | Storage Retention and Cleanup | decided | A (Clean up at the event, sweep as catch-up) | — |
|     └─ Last revision: 2026-12-08 — Stuck-processing parameter changed: a `processing` row with no pending job… | | | | | | |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-11, phase-03-videos/TD-12, phase-03-videos/TD-13, phase-03-videos/TD-16 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-04 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02, phase-03-videos/TD-03, phase-03-videos/TD-14, phase-03-videos/TD-15, phase-03-videos/TD-16 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-10, phase-03-videos/TD-14 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-03, phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-10, phase-03-videos/TD-15 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-06 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-09 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-07, phase-03-videos/TD-14, phase-03-videos/TD-15 |
| Download do vídeo pelo usuário | phase-03-videos/TD-08, phase-03-videos/TD-14 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** it is the only option satisfying all four criteria simultaneously: a visible `redis` service in Compose, an event-driven completion signal that makes the asynchronous e2e deterministic without sleeps, native Nest DI integration, and retry/backoff/dedup as plain job options. pg-boss is the stronger answer on transactional integrity, and that advantage is real — but it would leave the Compose criterion to argument and fork queue tables away from TypeORM's migration history. The lost-job window Redis introduces is closed deliberately by the reconciliation sweep in TD-10 rather than left open.
**Libraries:** @nestjs/bullmq, bullmq

**Revisions:**
- 2026-12-06 — Retry parameters fixed for the plan: 3 attempts with exponential backoff starting at 5 s (`attempts: 3`, `backoff: { type: 'exponential', delay: 5000 }`), env-configurable with Joi defaults. Deterministic failures still skip retries per TD-10 (i). Rationale: plan parameter set accepted by the project owner at `/plan-build`.
- 2026-12-08 — Lost-job window bounded by a visible failure, no longer closed by the sweep: a job lost between committing `processing` and enqueueing is recovered if the client retries `complete`; otherwise the TD-10 sweep marks the video `error`/`PROCESSING_FAILED` after 30 min instead of re-enqueueing it. Decision A unchanged. Rationale: stuck `processing` videos are no longer re-enqueued, to avoid an infinite loop on a file that kills the worker (see the 2026-12-08 revision of TD-10 (iv)). (Resolves IC-1 of the phase validation.)

### phase-03-videos/TD-02

**Recommendation:** it is the only option that is simultaneously within the 5 GiB-per-request limit, resumable as `docs/project-plan.md` §4 requires ("permita retomar em caso de falha de conexão"), and structurally outside the API's byte path. Resumability is binding, not optional: an endpoint that reports the parts storage already holds (read from storage via `ListParts`, never from the client) and re-issues presigned URLs for the missing ones (paginated) is a requirement of the phase, covering both a dropped connection and a transfer that outlives a signature window. Integrity is enforced by storage and API, not trusted to the client: each part carries a checksum that storage verifies on `PUT`, and the API verifies the assembled part list before completing (TD-03). The client keeps no etags or per-part state. Its cost is real bookkeeping complexity, which is why TD-03 (completion signal) and TD-10 (orphan cleanup) exist as separate decisions rather than being folded in. Option B is eliminated by arithmetic, not preference; Option D by the challenge contract.
**Libraries:** —

**Revisions:**
- 2026-12-06 — Upload parameters and part integrity fixed for the plan: declared size at most 10 GiB (10 × 1024³ bytes); fixed 64 MiB parts, so at most 160 parts; each presigned `UploadPart` URL valid for 1 h. Each part is sent with a `Content-MD5` header that storage verifies, rejecting a mismatching part (`BadDigest`); `Content-MD5` is not an `x-amz-*` header, so it needs no signing, which matters because the presigner leaves the body unsigned (`UNSIGNED-PAYLOAD`). An integration test against the Compose MinIO proves a corrupted part is rejected. Values are env-configurable with Joi defaults. Rationale: the project owner chose `Content-MD5` over `x-amz-checksum-sha256` (S3 documents the check; a SHA-256 header would have to be signed with a value the API does not know when signing); browsers lack native MD5, so the frontend phase adds a small MD5 library.

### phase-03-videos/TD-03

**Recommendation:** **Option A (explicit `complete` call)**, with Option C retained as a reconciliation net rather than an alternative. The protocol forces the API to own finalization, so the endpoint exists either way; making it the official signal costs nothing and buys a deterministic transition that the e2e suite can assert on. Integrity responsibility is layered and never rests on the client: storage verifies each part's checksum on upload (TD-02); at `complete` the API verifies the part list read from storage against the recorded plan before assembling, then confirms the assembled size; the worker's `ffprobe` then rejects a file that is byte-complete but not a readable, accepted video (TD-10, TD-15). Corruption that leaves a structurally valid video (damaged frames mid-file, already present on the client's disk) is detectable only by decoding the whole file and is out of scope. Option B is redundant by construction under presigned multipart and would trade determinism for nothing.
**Libraries:** —

### phase-03-videos/TD-04

**Recommendation:** it delivers the two properties that are actually required (own process, own Compose service) at the lowest cost, and reuses the TypeORM/config/test foundation the earlier phases built. Option C is the better long-term structure but its blast radius makes it a dedicated refactoring task, not a line item in this phase. FFmpeg via `apt` in the shared `Dockerfile.dev` is recommended in all three options, since the test runner lives in the API container — which also means `library-refs.md` must pin the observed apt version (`ffmpeg -version` output), not only npm packages.
**Libraries:** ffmpeg

### phase-03-videos/TD-05

**Recommendation:** it is the only option whose cost is proportional to the work rather than to the file, and FFmpeg's HTTP protocol supports it as a first-class, tunable path rather than a trick. The dependency on Range support is satisfied by both MinIO and S3. Option C must be rejected on correctness, not just performance: seeking is required by both the probe and the thumbnail step.
**Libraries:** —

**Revisions:**
- 2026-12-06 — The presigned URL handed to `ffprobe`/`ffmpeg` is valid for 15 min (env-configurable, Joi default). Rationale: plan parameter set accepted by the project owner at `/plan-build`.

### phase-03-videos/TD-06

**Recommendation:** Option B's deprecation is decisive for a path this central, and Option A's cost is a small wrapper that in exchange yields no new dependency, shell-injection safety by construction, a cleanly unit-testable pure parser, and direct access to the FFmpeg HTTP options TD-05 relies on. The apt-installed version from TD-04 must then be recorded in `library-refs.md` as a system dependency, since it is no longer visible in `package.json`.
**Libraries:** —

**Revisions:**
- 2026-12-06 — Metadata persisted as nine typed columns on the video row, with no raw-probe JSON field: duration, width, height, video codec, audio codec (null when there is no audio stream), container format, real byte size, frame rate and bitrate. Width and height are stored in display orientation (rotation metadata applied), so a portrait phone recording is not persisted as landscape. The failure reason stays in TD-10's `error_reason`; the probe's output and stderr go to the worker log together with the video id for troubleshooting, not to the database. Rationale: the project owner chose typed columns (queryable, testable, part of the API contract) over a schemaless field; frame rate and bitrate come from the same `ffprobe` call at no extra cost. (Resolves AMB-1 of the phase validation.)
- 2026-12-06 — Thumbnail frame taken at 10% of the probed duration (a single frame, seeking to that offset). The offset always falls inside the video, so short videos need no special case, and it usually skips black opening frames; no black-frame detection is attempted. Rationale: deterministic and assertable in tests, and it reuses the duration already probed; FFmpeg's representative-frame filter was rejected because it decodes a batch of frames over HTTP. (Resolves AMB-2 of the phase validation.)

### phase-03-videos/TD-07

**Recommendation:** Constraint 2 decides it: the architecture diagram the project owns places streaming between frontend and storage, and Option B would contradict the documented architecture to satisfy a parenthetical example. The requirement's substance ("sem exigir download completo") is met and directly assertable. Because the wording tension is real and the mitigation is cheap, this TD should also settle whether to ship a `VIDEO_STREAM_MODE=redirect|proxy` switch (default `redirect`), which makes the range-proxy available as roughly a dozen lines plus one e2e without compromising the diagram.
**Libraries:** —

**Revisions:**
- 2026-12-06 — The open question in the Recommendation is closed: no `VIDEO_STREAM_MODE` switch ships; streaming is redirect-only, as the Decision records. The stream URL is valid for 4 h (env-configurable, Joi default), long enough for a long video watched with seeks, since any Range request after expiry fails. Rationale: decided by the project owner in `/research`; TTL from the plan parameter set accepted at `/plan-build`.

### phase-03-videos/TD-08

**Recommendation:** symmetric with the upload decision (large payloads never traverse the API) and with the streaming decision (storage serves the bytes), while keeping whatever access gate TD-14 settles at the only layer that can enforce it (the API, where the JWT lives). Option C fails the requirement outright; Option B reintroduces the byte-path problem on egress.
**Libraries:** —

**Revisions:**
- 2026-12-06 — The download URL is valid for 15 min (env-configurable, Joi default); it only has to start the transfer, which continues past expiry. Rationale: plan parameter set accepted by the project owner at `/plan-build`.

### phase-03-videos/TD-09

**Recommendation:** it satisfies both the hard requirement and the project plan's shortness goal, adds no dependency (sidestepping the ESM/CommonJS mismatch entirely), and reuses a collision-retry pattern already proven in this codebase. Worth stating explicitly in the plan: uniqueness is guaranteed by the database constraint, with entropy only reducing retry frequency — this distinction separates a real guarantee from a probabilistic assertion.
**Libraries:** —

### phase-03-videos/TD-10

**Recommendation:** it maps one-to-one onto the acceptance criterion and avoids Option B's unmaintainable state. The remaining semantics this TD must settle alongside the state set: (i) **failure classification** — deterministic failures (corrupt file, no video stream) short-circuit retries, while transient ones (storage 5xx, network) rethrow so the queue retries with backoff; retrying a corrupt file three times is pure waste. (ii) **The three-layer `catch` split** that satisfies `nestjs-services.md`: the processing *service* never swallows; the queue *processor* catches only to classify and **rethrows**, because the queue needs the throw to drive retry; and only the *terminal-failure listener* logs without rethrowing — rethrowing there would take down the worker. That listener is precisely the rule's documented "background task / event handler" carve-out, and recording it here keeps a reviewer from reading it as a violation. (iii) **Column representation** — a `varchar` + check constraint evolves more cheaply than a Postgres `ENUM` given Phase 04's upcoming visibility states, and the migration's `down()` must drop the type if an enum is chosen. (iv) **Reconciliation sweep** — closes the two gaps no client closes: orphan drafts (abort the multipart, remove the row) and `processing` rows stranded by an API crash between commit and enqueue (re-enqueue). This is the net that makes TD-01 Option A's lost-job window acceptable, and it is the first item to cut if the phase runs long — in which case the gaps become documented limitations rather than silent bugs.
**Libraries:** —

**Revisions:**
- 2026-12-06 — Boundary with Phase 04: `status` carries only the processing lifecycle; `draft` is the challenge's "rascunho" (pre-registered, upload not finished). Phase 04's draft→publication flow and public/unlisted visibility will live in a separate field, never as new values of `status`; the varchar + check note in (iii) applies to the lifecycle only. Rationale: Phase 04 is outside this challenge, and keeping the two axes apart avoids overloading the word "rascunho". (Resolves AMB-3 of the phase validation.)
- 2026-12-08 — (iv) revised: a `processing` row stranded for 30 min with no pending `process-video` job (waiting/delayed/active) is marked `error` with `PROCESSING_FAILED` instead of being re-enqueued; the original is kept and purged after the 7-day retention like any non-deterministic failure (TD-16). Rationale: a file that kills the worker before it can mark the video would otherwise loop forever through re-enqueues. Trade-off accepted: a job lost between committing `processing` and enqueueing is still recovered if the client retries `complete` (it re-enqueues; a duplicate `jobId` is ignored), but once the sweep runs the video ends in `error` instead of being recovered — the sweep now bounds TD-01 Option A's lost-job window with a visible failure rather than closing it. Decided by the project owner during `/implement` of SI-03.17.

### phase-03-videos/TD-11

**Recommendation:** the differing access profiles are the point: thumbnails need unsigned cacheable URLs for future listing pages, while video objects must never be anonymously readable, and expressing that as a bucket boundary rather than a prefix condition makes the failure mode of a policy mistake far less severe. Two points the plan should fix regardless of the option chosen: object keys are derived from the internal UUID and **never** from user-supplied text (title or filename), and `storage_key`/`thumbnail_key` are persisted columns treated as the source of truth — never recomputed from other fields.
**Libraries:** —

**Revisions:**
- 2026-12-06 — Key layout fixed within Option B: videos bucket `<channel-id>/<video-id>/original`, thumbnails bucket `<channel-id>/<video-id>/thumbnail.jpg`, both ids internal UUIDs (never user-supplied text). The thumbnails bucket's anonymous policy grants only `s3:GetObject` (read a known key), never listing. Rationale: the project owner chose to group objects by owning channel for readability and for removing a channel's objects by prefix; the transfer cost noted under Option C does not apply because a channel is 1:1 with its user and not transferable. Exposing the channel UUID in stream and thumbnail URLs grants no access (every permission is checked by the API, video objects are private), and the GetObject-only policy prevents enumerating a channel's videos through the public bucket.

### phase-03-videos/TD-12

**Recommendation:** it is the only option that keeps "MinIO in dev, S3 in production" a configuration change rather than a rewrite, and its support for every operation the phase requires is documented rather than assumed. Whichever client is chosen, the dual-endpoint split must be explicit in the config namespace and the Joi schema: an **internal** endpoint (the Compose service name, used by API and worker for server-side calls) and a **public** endpoint used when signing URLs that clients outside the network will fetch. Both default to the Compose service name per the project's Docker rule — which is also what lets the e2e suite, running inside the network, actually `PUT` to a presigned URL.
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

### phase-03-videos/TD-13

**Recommendation:** the presigning requirement makes the local driver not merely weaker but structurally unable to exercise the phase's core contract, and the challenge explicitly asks for real infrastructure in the tests. It also follows the project's existing precedent of integration-testing against Compose services rather than introducing a second mechanism. This decision supersedes the guidance in the testing guide's `external-systems.md` for object storage. The project owner set the precedence: `docs/desafio.txt` is the evaluation contract and governs where it conflicts with the repository's skills. If this option is decided, the phase plan carries the update of `.claude/skills/testing-guide-nestjs-project/references/external-systems.md` (object storage: test against the Compose MinIO, no local-filesystem driver) as an explicit deliverable of its closing SI, for two reasons: (i) the skill is loaded automatically whenever tests are written, so leaving it unchanged would keep steering later work toward a fake storage that the challenge forbids; (ii) `docs/desafio.txt` requires the AI documentation to be consistent with the code at delivery. The skill is not edited before this TD is decided.
**Libraries:** —

### phase-03-videos/TD-14

**Recommendation:** it matches the platform behaviour `CLAUDE.md` already documents (anonymous watching), fits the Phase 02 guard model without new mechanisms (global JWT, `@Public()` on metadata and stream only), and keeps download a signed-in action as the project owner indicated. Endpoint matrix under this option: producing endpoints (`POST /videos`, part-URL re-issuance, `POST .../upload/complete`, `DELETE /videos/:id`) and `GET .../status` → authenticated + channel owner; `GET /videos/:public_id` (only `ready`) and `GET .../stream` → `@Public()`; `GET .../download` → authenticated. Other-channel access yields 404, not 403. Throttling: the inherited global limit of 10 req/min would break status polling, part-URL re-issuance and streaming, so those routes get per-route overrides (elevated `@Throttle`, `@SkipThrottle()` on stream). The plan must record that, with streaming served directly from storage, presigned URLs are capability URLs for their TTL, so authenticated download is a product gate at URL issuance (JWT + short TTL + `attachment`) rather than a cryptographic boundary.
**Libraries:** —

**Revisions:**
- 2026-12-06 — Phase 03 boundary: a `ready` video is watchable by anyone holding its link (this phase ships no listing, so access is link-only in practice); publication and visibility belong to Phase 04 and will gate on a separate field (see the TD-10 revision). `DELETE /videos/:id` ships in this phase (authenticated channel owner; removes the video's prefix in both buckets per TD-16). Editing video information (title, description, category, custom thumbnail) is Phase 04; the title is supplied at `POST /videos`. Rationale: the project owner confirmed that Phase 04 is outside this challenge and kept the endpoint matrix and TD-16's deletion rule as decided. (Resolves AMB-3 of the phase validation.)
- 2026-12-06 — The delete route is `DELETE /videos/:public_id`, aligned with every other video route, so the client only needs the public id. Throttling values: `GET /videos/:public_id/status` and part-URL re-issuance 60 req/min; stream `@SkipThrottle()`; every other route keeps the inherited 10 req/min. Rationale: the project owner chose route consistency over the literal `:id` of the endpoint matrix, and accepted the plan parameter set at `/plan-build`.

### phase-03-videos/TD-15

**Recommendation:** it makes `ready` mean "watchable in every major browser" at no extra CPU or storage, by reusing the `ffprobe` call the phase already makes (TD-05/TD-06) and routing rejections through TD-10's deterministic-failure path. Option A leaves the streaming deliverable dependent on luck; Options C and D add whole-file processing that `docs/project-plan.md` §4's storage concern argues against and that no source of this phase asks for. The cost is recorded, not hidden: HEVC/MOV uploads such as iPhone recordings are refused with `UNSUPPORTED_FORMAT`, and transcoding stays a documented upgrade path for a later phase. Allowlist under this option: MP4 family with H.264 video plus AAC or MP3 audio, or WebM family with VP8/VP9 video plus Opus or Vorbis audio, audio optional; HEVC and AV1 excluded because their browser support is hardware-dependent.
**Libraries:** —

### phase-03-videos/TD-16

**Recommendation:** a deterministic failure can never become playable, so keeping its original has no product value; the row keeps the reason the owner needs. Space is reclaimed immediately where the outcome is certain, and kept for a grace period only where reprocessing could still succeed. It relies only on mechanisms this phase already builds, stays portable between MinIO and S3, and every rule is assertable against the Compose MinIO. Option C cannot replace the sweep on MinIO, and Option D leaves §4 unaddressed. Grace period and sweep interval are plan parameters.
**Libraries:** —

**Revisions:**
- 2026-12-06 — Sweep parameters fixed for the plan: the sweep runs every 15 min; a `draft` without `complete` for 24 h is an orphan (multipart aborted, row removed); a `processing` row with no job for 30 min is re-enqueued; the original of a transient-exhausted failure is kept 7 days, then deleted. All values env-configurable with Joi defaults. Rationale: plan parameter set accepted by the project owner at `/plan-build`.
- 2026-12-08 — Stuck-processing parameter changed: a `processing` row with no pending job for 30 min is no longer re-enqueued; it is marked `error` with `PROCESSING_FAILED`, and its original follows the 7-day retention of transient-exhausted failures. The other sweep parameters (15 min interval, 24 h orphan draft, 7-day retention) are unchanged. Rationale: see the 2026-12-08 revision of TD-10 (iv) — a file that kills the worker would otherwise loop through re-enqueues.

## Inherited Decisions Detail

_Inheritance filtered to what this backend-only phase builds on (`docs/desafio.txt`: backend scope; "Reuse os padrões do projeto"). Kept: config/env (phase-01 TD-01..04), endpoint auth guard (phase-02-auth/TD-02), DTO validation (TD-06), domain error filter (TD-07), throttler (TD-08), OpenAPI tooling and exported spec (openapi-docs-nestjs/TD-01..02). Omitted: frontend decisions (phase-02-auth-frontend, next-frontend-*), since `next-frontend/` is out of scope, and backend decisions this phase does not touch (password hashing, refresh tokens, e-mail tokens, mailer, channel handle, Swagger UI exposure policy). Re-apply this filter if /plan-context is rerun._

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.

**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.

**Libraries:** `@nestjs/throttler@^6.x`

### openapi-docs-nestjs/TD-01

**Recommendation:** é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger
**Revisions:**

- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options including `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_

## Inherited Deferred Capabilities

_No inherited deferred capabilities relevant to this phase. All deferred items from prior phases are frontend screens (`next-frontend/`), out of scope per `docs/desafio.txt`; they remain recorded in their origin phases' context.md._

## UI Inventory

_No screen inventory — UI↔API sync deferred. Run /screen-inventory phase-03-videos and then rerun /plan-context phase-03-videos to activate UI checks._

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

_(from `testing-guide-nestjs-project` § 3 — Feature Implementation Checklist)_

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real Compose service (Mailpit, MinIO) |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Guard (simple, delegates to Passport) | E2E only |
| Strategy (Passport) | E2E via guard |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |
