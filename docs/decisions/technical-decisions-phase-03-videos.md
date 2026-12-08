---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-06
scope_description: "Backend foundation for video upload and processing: queue technology, 10GB upload strategy, upload-completion handoff, video worker topology and FFmpeg access, metadata/thumbnail extraction, streaming and download delivery, unique public URL identifier, video status lifecycle and failure semantics, object storage organization/client, the authorization model for video endpoints, the accepted input formats for browser playback, and storage retention and cleanup."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the whole phase: `videos/` module, `videos` table linked to the channel, object storage service, queue producer, the FFmpeg video worker, and the new Compose services (object storage, queue, worker).
- `next-frontend/` — out of scope by the phase contract: the video interface is explicitly deferred (`docs/desafio.txt`: "Há um frontend no repositório, mas a interface de vídeo não faz parte do escopo desta fase"). No open decision in this document, and no frontend code ships in this phase. **Mapped for a later frontend phase (not built here):** the client side of the TD-02 upload handshake — slice the file into parts by byte offset, `PUT` each part (with its checksum) to its presigned URL, call `complete`, and resume by asking the API which parts storage already holds and re-sending only the missing ones — plus bucket CORS allowing browser `PUT`s to storage. Browser upload libraries (e.g. Uppy) automate slicing, parallelism and retries, but their default multipart flow completes the upload directly on storage, while this design completes it through the API (TD-03); that adaptation belongs to the frontend phase. None of this affects the backend deliverables of this phase.

---

## Constraints (not open decisions)

These are fixed inputs given by the project's own documents, recorded so a reader can trace them. They are **not** TDs and carry no pending decision. Note for the pipeline: this section is not carried into `context.md` (the planning stages read each TD's Recommendation, not this section), so every constraint below that shapes a decision is also cited inside the Recommendation of the TD it constrains.

1. **Object storage is given, not chosen.** `docs/project-plan.md` and `docs/diagrams/software-arch.mermaid` already name `S3 or MinIO`. MinIO runs locally in Docker; S3 is the production swap. What is open is *how* to use it — TD-11, TD-12, TD-13.
2. **Streaming reads directly from storage.** The C4 container diagram declares `Rel(frontend, storage, "Streams", "HTTPS")`. The API is not in the byte path for playback. This constrains TD-07.
3. **Inherited global throttler.** `src/auth/auth.module.ts:29` registers `ThrottlerModule.forRoot([{ ttl: 60000, limit: 10 }])` with `ThrottlerGuard` as a global `APP_GUARD`. Every new endpoint inherits 10 req/min. Status polling, part-URL pagination and streaming all exceed it, so per-route `@Throttle`/`@SkipThrottle()` overrides are a requirement of the phase, not an optimization.
4. **Resumability is a requirement.** `docs/project-plan.md` §4 Pontos de Atenção: the 10GB upload must "permita retomar em caso de falha de conexão". `docs/desafio.txt` omits this, but it defers to `docs/project-plan.md` for the full definition of Phase 03 ("definição completa em docs/project-plan.md, Fase 03"). It is treated as binding and constrains TD-02 independently of file size.
5. **Inherited decisions not reopened.** `phase-01-configuracao-base/TD-01..TD-04` (ConfigModule, Joi env validation, `registerAs` namespaces), `phase-02-auth/TD-06..TD-08` (class-validator, DomainException filter, @nestjs/throttler), `openapi-docs-nestjs/TD-01..TD-03` (Swagger plugin + exported spec).

---

## Challenge Coverage Map

`docs/desafio.txt` names the decision areas this research must resolve and justify. The areas are split into finer TDs so each one maps onto a concrete part of the plan (Data Model, API Contracts, Events/Messages). This table shows where each named area is answered.

| Area named in `docs/desafio.txt` | Answered by |
|---|---|
| "A tecnologia de fila" | TD-01 (retry, DLQ and failure handling in TD-10) |
| "A estratégia de upload de 10GB sem travar" | TD-02 (protocol), TD-03 (how the API learns the upload finished) |
| "Como o worker roda (processo/container separado) e como ele extrai metadados e gera o thumbnail (FFmpeg/ffprobe)" | TD-04 (process, container, FFmpeg in the image), TD-05 (how the worker reads the bytes), TD-06 (how FFmpeg is invoked) |
| "A estratégia de URL única e a de streaming" | TD-09 (unique URL), TD-07 (streaming); download, a separate capability, in TD-08 |
| "O ciclo de status do vídeo e o que acontece em caso de falha no processamento" | TD-10 |
| Object storage — "como usá-lo (organização de buckets/chaves, upload pré-assinado)" | TD-11 (buckets/keys), TD-12 (client and endpoints), TD-13 (abstraction and test strategy), TD-16 (retention and cleanup, per `docs/project-plan.md` §4 "Armazenamento") |
| Access rules across upload, streaming and download (needed by the plan's Authorization Matrix) | TD-14 |
| Which uploaded formats can actually be streamed (raised by `/plan-validate` as MD-1; ties upload, processing and "Reprodução via streaming") | TD-15 |

---

## TD-01: Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The C4 diagram leaves the queue container as `"TBD"` — this is the phase's one genuinely open stack decision. The queue carries a single job type (`process-video`) from the API to a separate worker container. Four criteria decide it: (i) the acceptance list requires "fila ... subindo via docker compose", so the choice has a *visible infrastructure* consequence; (ii) the e2e suite must be able to await asynchronous completion without `sleep`, which needs a deterministic completion signal; (iii) retry with backoff and a destination for exhausted failures (DLQ) should be first-class, not hand-built; (iv) the queue's own schema must coexist with the project's TypeORM migration history.

**Options:**

### Option A: BullMQ + Redis (via `@nestjs/bullmq`)
- Redis-backed queue. `@nestjs/bullmq@12.0.2` peer-supports `@nestjs/core ^11.0.0` (verified against the installed NestJS 11), paired with `bullmq@6.x`. `attempts` + `backoff` are per-job options; `jobId` doubles as a dedup key (adding an existing id is a no-op); failed jobs stay in the `failed` set, which *is* the DLQ.
- **Pros:** Native Nest module — DI, `@Processor`/`WorkerHost`, `@OnWorkerEvent`. Puts a real `redis` service in Compose. `job.waitUntilFinished(queueEvents)` resolves the instant the job ends and **rejects with the job's own error**, giving both a non-flaky positive and negative e2e test. The `prefix` option isolates the test queue namespace so the long-running worker container cannot steal the test's job.
- **Cons:** Adds Redis — a second datastore to operate for one job type. The job lives outside Postgres, so enqueue cannot share the transaction that writes the video row: a crash between commit and enqueue loses the job, requiring a reconciliation sweep to close the window.

### Option B: pg-boss (PostgreSQL-backed)
- Uses the existing PostgreSQL 17 as the queue substrate. `pg-boss@12.41.0` requires Node `>=22.12.0` (the container runs 25.6.0). `createQueue(name, { retryLimit, retryDelay, retryBackoff, deadLetter })` provides retry with exponential backoff and a genuine named dead-letter queue; workers consume via `boss.work(name, opts, handler)`.
- **Pros:** Zero new infrastructure. Enqueue can run inside the same transaction as the video-row write, eliminating the lost-job window entirely. The `deadLetter` queue is an explicit named queue rather than a retained failure set.
- **Cons:** **Adds no queue service to Compose** — "object storage, fila e worker subindo via docker compose" would have to be argued rather than demonstrated, which is a direct scoring risk against the single evaluation list. Creates and migrates its own `pgboss` schema outside TypeORM, colliding with the `MANAGED_TABLES` convention in `src/database/migrations.integration-spec.ts`. Completion is discovered by polling (`pollingIntervalSeconds`), so e2e waits are interval-bound. Not a Nest module — provider and lifecycle wiring are hand-written.

### Option C: RabbitMQ + `@nestjs/microservices`
- Dedicated broker. On NestJS 11 the compatible line is `@nestjs/microservices@11.2.5` (12.x requires Nest 12) plus `amqplib`; the worker runs as a Nest microservice consumer.
- **Pros:** Purpose-built broker with an unambiguous Compose service and a management UI. Mature retry/dead-letter semantics via exchange topology.
- **Cons:** Heaviest operational footprint for a single job type. Retry/backoff is not a job option — it requires hand-modelling dead-letter exchanges plus TTL queues, materially more configuration than either alternative. No per-job completion primitive comparable to `waitUntilFinished`, so deterministic e2e waiting needs extra plumbing. Pins `@nestjs/microservices` to the 11.x line, adding a version ceiling the rest of the project does not have.

**Recommendation:** **Option A (BullMQ + Redis via `@nestjs/bullmq`)** — it is the only option satisfying all four criteria simultaneously: a visible `redis` service in Compose, an event-driven completion signal that makes the asynchronous e2e deterministic without sleeps, native Nest DI integration, and retry/backoff/dedup as plain job options. pg-boss is the stronger answer on transactional integrity, and that advantage is real — but it would leave the Compose criterion to argument and fork queue tables away from TypeORM's migration history. The lost-job window Redis introduces is closed deliberately by the reconciliation sweep in TD-10 rather than left open.

**Decision:** A (BullMQ + Redis via `@nestjs/bullmq`)
**Libraries:** @nestjs/bullmq, bullmq

**Revisions:**
- 2026-12-06 — Retry parameters fixed for the plan: 3 attempts with exponential backoff starting at 5 s (`attempts: 3`, `backoff: { type: 'exponential', delay: 5000 }`), env-configurable with Joi defaults. Deterministic failures still skip retries per TD-10 (i). Rationale: plan parameter set accepted by the project owner at `/plan-build`.
- 2026-12-08 — Lost-job window bounded by a visible failure, no longer closed by the sweep: a job lost between committing `processing` and enqueueing is recovered if the client retries `complete`; otherwise the TD-10 sweep marks the video `error`/`PROCESSING_FAILED` after 30 min instead of re-enqueueing it. Decision A unchanged. Rationale: stuck `processing` videos are no longer re-enqueued, to avoid an infinite loop on a file that kills the worker (see the 2026-12-08 revision of TD-10 (iv)). (Resolves IC-1 of the phase validation.)

---

## TD-02: 10GB Upload Strategy

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The phase's headline requirement, and the one with an explicit automatic-failure clause attached: passing the 10GB file through the API in a way that blocks the system fails the challenge outright. Two hard constraints bound the solution space. First, arithmetic: S3/MinIO `PutObject` has a 5 GiB per-request ceiling (the SDK surfaces `EntityTooLarge` and directs callers to the multipart API for anything larger), so a single request cannot carry 10 GiB regardless of transport. Second, `docs/project-plan.md` §4 Pontos de Atenção: the upload must "permita retomar em caso de falha de conexão" (resumable after a connection failure). Classified `Backend`: this phase ships no frontend. The chosen handshake is nevertheless the contract a later phase's frontend will implement; that client-side work is mapped in the `_Subprojects in scope:_` note and is not built here.

**Options:**

### Option A: Presigned multipart upload (client → storage, direct)
- `POST /videos` opens a multipart upload, persists the draft row (with the storage `uploadId` and the part plan: part size and part count), and returns presigned `UploadPart` URLs, each bound to that `uploadId` and one part number. The client slices the file by byte offset (part *N* = bytes `(N−1)×partSize` up to `N×partSize−1`, no format conversion) and `PUT`s each part straight to storage, in any order or in parallel. Each part carries its checksum, so storage rejects a part whose bytes were corrupted in transit (`BadDigest`) and the client re-sends only that part. The client keeps no per-part state: the API reads the authoritative part list from storage (`ListParts`) both to tell a resuming client what is missing and to finalize (TD-03). Part numbers run 1–10,000 with a 5 MiB minimum (last part exempt), so 10 GiB at 64 MiB parts is 160 parts — two orders of magnitude inside the limit.
- **Pros:** The API never touches video bytes — the requirement is satisfied structurally, not by tuning. Natively resumable: one endpoint reports the parts storage already holds and re-issues presigned URLs for the missing ones (paginated), so a dropped connection or a slow 10 GiB transfer that outlives a signature window both resume the same way. Parallelizable. The client logic reduces to a loop over part numbers with no bookkeeping to persist.
- **Cons:** The most moving parts of any option on the backend — part planning, URL signing and re-issuance, server-side part verification at completion, and abort-on-failure cleanup (an unfinished multipart otherwise lingers in storage indefinitely). How the per-part checksum is carried in a presigned URL (`Content-MD5` or an S3 `x-amz-checksum-*` header signed into the URL) must be pinned against the installed SDK in the plan. Browser clients need bucket CORS allowing `PUT` to storage.

### Option B: Single presigned `PUT`
- `POST /videos` returns one presigned `PutObject` URL; the client uploads the whole file in one request directly to storage.
- **Pros:** By far the simplest contract — one URL, one request, no bookkeeping. The API is still out of the byte path.
- **Cons:** **Arithmetically impossible for the stated requirement** — `PutObject` caps at 5 GiB, half the target. Independently disqualified by the resumability requirement of `docs/project-plan.md` §4: a single `PUT` is not resumable, so a dropped connection at 9 GiB restarts from zero.

### Option C: tus resumable protocol (`@tus/server`)
- An open resumable-upload protocol. A tus server terminates the upload (as a sidecar container or mounted into the Nest process) and relays the assembled object into storage.
- **Pros:** Resumability is the protocol's entire purpose, with mature client libraries. Offset negotiation is standardized rather than hand-rolled.
- **Cons:** Brings the bytes back into a process the project owns. Mounted into Nest it reintroduces exactly the API-in-the-byte-path problem; as a sidecar it is a second upload service outside the Nest module/DI model, duplicating auth and ownership checks. Either way it adds a protocol and a dependency to replace capability the storage already provides natively.

### Option D: Proxy through the API (`multipart/form-data` via Multer/Busboy)
- The client posts the file to a Nest endpoint; the API streams it onward to storage.
- **Pros:** Conventional, trivially understood, single endpoint.
- **Cons:** **Named as automatic failure** in `docs/desafio.txt` ("Passar o arquivo de 10GB pela API de forma que trave o sistema"). Occupies an API worker and its memory/disk for the duration of a multi-hour transfer, and is not resumable. Listed only to document that it was considered and rejected on the record.

**Recommendation:** **Option A (presigned multipart)** — it is the only option that is simultaneously within the 5 GiB-per-request limit, resumable as `docs/project-plan.md` §4 requires ("permita retomar em caso de falha de conexão"), and structurally outside the API's byte path. Resumability is binding, not optional: an endpoint that reports the parts storage already holds (read from storage via `ListParts`, never from the client) and re-issues presigned URLs for the missing ones (paginated) is a requirement of the phase, covering both a dropped connection and a transfer that outlives a signature window. Integrity is enforced by storage and API, not trusted to the client: each part carries a checksum that storage verifies on `PUT`, and the API verifies the assembled part list before completing (TD-03). The client keeps no etags or per-part state. Its cost is real bookkeeping complexity, which is why TD-03 (completion signal) and TD-10 (orphan cleanup) exist as separate decisions rather than being folded in. Option B is eliminated by arithmetic, not preference; Option D by the challenge contract.

**Decision:** A (Presigned multipart, direct to storage)

**Revisions:**
- 2026-12-06 — Upload parameters and part integrity fixed for the plan: declared size at most 10 GiB (10 × 1024³ bytes); fixed 64 MiB parts, so at most 160 parts; each presigned `UploadPart` URL valid for 1 h. Each part is sent with a `Content-MD5` header that storage verifies, rejecting a mismatching part (`BadDigest`); `Content-MD5` is not an `x-amz-*` header, so it needs no signing, which matters because the presigner leaves the body unsigned (`UNSIGNED-PAYLOAD`). An integration test against the Compose MinIO proves a corrupted part is rejected. Values are env-configurable with Joi defaults. Rationale: the project owner chose `Content-MD5` over `x-amz-checksum-sha256` (S3 documents the check; a SHA-256 header would have to be signed with a value the API does not know when signing); browsers lack native MD5, so the frontend phase adds a small MD5 library.

---

## TD-03: How the API Learns the Upload Finished

**Scope:** Backend

**Capability:** Transversal — covers: `Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance`, `Processamento automático do vídeo após upload (extração de duração e metadados)`

**Context:** Under TD-02 Option A the API hands off the byte transfer and stops observing it. Something must bring control back so processing can start "automatically after upload". This is the seam between the two capabilities and it determines whether the e2e suite can observe the transition deterministically.

**Options:**

### Option A: Client calls `POST /videos/:public_id/upload/complete`
- The client only signals "I finished sending"; it sends no part list. The API verifies ownership, then reads the parts **from storage** (`ListParts`, paginated) and checks them against the plan recorded at `POST /videos`: every part present, each non-final part exactly the planned size, and the sizes summing to the declared size. If anything is missing or the wrong size, it answers with an error naming the offending parts; the status stays `draft` and the multipart stays open, so the client re-sends those parts and calls `complete` again. Only when the check passes does the API call `CompleteMultipartUpload` with the list built from storage's own etags, issue a `headObject` to read the **real** byte size, flip the status to `processing`, and publish the job.
- **Pros:** Deterministic and synchronous — the API controls the exact moment of transition, which makes both the status transition and the enqueue directly observable in tests. Falls out of the protocol anyway: only the API holds credentials for `CompleteMultipartUpload`, so this call must exist regardless. The client's "done" is a request, not a fact: a missing, short or extra part is caught by the API against storage's own record before anything is assembled. Natural place for the idempotency gate (already `processing`/`ready` ⇒ 202 without re-enqueueing).
- **Cons:** Depends on a cooperative client. A client that uploads every part and then vanishes leaves a draft row plus an unfinished multipart — a gap that must be closed elsewhere (TD-10).

### Option B: Storage bucket notification (MinIO webhook → API)
- MinIO is configured to POST an event to the API when an object is created under the videos prefix; the handler flips status and enqueues.
- **Pros:** Does not rely on the client to report anything — the storage system itself is the source of truth that bytes landed.
- **Cons:** **Structurally redundant here:** with presigned *multipart*, no object exists until `CompleteMultipartUpload` runs, and only the API can run it — so the notification can only fire *after* the API already knows. It also makes the e2e suite dependent on MinIO's event-delivery timing, reintroducing the nondeterminism Option A removes, and adds webhook configuration plus an unauthenticated inbound endpoint to secure.

### Option C: Polling / reconciliation only
- No completion call. A scheduled sweep lists in-flight multipart uploads and promotes any that look complete.
- **Pros:** Immune to client misbehaviour; no extra endpoint.
- **Cons:** Still cannot finalize without the part/etag list, which only the client holds. Introduces latency bounded by the sweep interval between "upload done" and "processing started", degrading the user-visible promise of automatic processing. Valuable as a *safety net* (and retained as such in TD-10) but insufficient as the primary mechanism.

**Recommendation:** **Option A (explicit `complete` call)**, with Option C retained as a reconciliation net rather than an alternative. The protocol forces the API to own finalization, so the endpoint exists either way; making it the official signal costs nothing and buys a deterministic transition that the e2e suite can assert on. Integrity responsibility is layered and never rests on the client: storage verifies each part's checksum on upload (TD-02); at `complete` the API verifies the part list read from storage against the recorded plan before assembling, then confirms the assembled size; the worker's `ffprobe` then rejects a file that is byte-complete but not a readable, accepted video (TD-10, TD-15). Corruption that leaves a structurally valid video (damaged frames mid-file, already present on the client's disk) is detectable only by decoding the whole file and is out of scope. Option B is redundant by construction under presigned multipart and would trade determinism for nothing.

**Decision:** A (Client `POST .../upload/complete`; the API verifies the parts against storage before assembling)

---

## TD-04: Worker Topology and FFmpeg Availability

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The C4 diagram places the video worker in its own container (`Container(worker, "Video Worker", "FFmpeg", ...)`) and the acceptance list requires it to come up via `docker compose`. Where the worker's *code* lives is a separate question from the fact that it runs as its own process. FFmpeg availability rides along: `Dockerfile.dev` currently installs only `procps` and `curl` (verified: `ffmpeg` is absent from the running container; the Debian 12 apt candidate is `7:5.1.9-0+deb12u1`). Because the whole test suite runs through `docker compose exec nestjs-api`, the FFmpeg binaries must exist in the API image too, not only in the worker's.

**Options:**

### Option A: Separate entrypoint inside `nestjs-project`
- `src/worker.main.ts` bootstraps via `NestFactory.createApplicationContext()` with a worker-specific module; a `video-worker` Compose service runs the same image with a different command. FFmpeg is installed by `apt` in `Dockerfile.dev` (before the `USER node` switch), so both services get the binaries from one image.
- **Pros:** Separate process and separate container — the diagram and the acceptance criterion are satisfied — while reusing TypeORM config, entities, env validation, domain exceptions and the existing test harness. One image to build, one dependency tree, one lint/tsc pass. Matches the challenge's "continuidade, não retrabalho" guidance.
- **Cons:** Worker and API share a dependency tree, so the worker image carries HTTP-layer packages it never uses. Scaling the worker independently means scaling the same image.

### Option B: Top-level `video-worker/` subproject
- A standalone Node project with its own `package.json`, `Dockerfile`, and TypeScript config.
- **Pros:** Minimal worker image; fully independent dependency and release lifecycle; clean conceptual separation.
- **Cons:** Duplicates entity definitions, TypeORM data source, env validation and test infrastructure — or requires extracting a shared package, which is a monorepo-tooling project of its own. A third subproject also multiplies the Definition of Done surface (another `tsc`, another lint, another suite) for one job handler.

### Option C: Nest monorepo mode (`apps/api`, `apps/worker`, `libs/`)
- Convert `nestjs-project` to Nest's monorepo layout with shared `libs/`.
- **Pros:** First-class framework support for exactly this shape; genuinely shared code without duplication; independent build targets.
- **Cons:** Restructures the entire existing project — every path, the Jest roots, the TypeORM CLI data-source path, both Dockerfiles and the Compose mounts — as a side effect of adding one worker. That is a refactor of Phases 01–02 inside a Phase 03 feature branch, which the project's Scope Limits rule forbids.

**Recommendation:** **Option A (separate entrypoint, same subproject)** — it delivers the two properties that are actually required (own process, own Compose service) at the lowest cost, and reuses the TypeORM/config/test foundation the earlier phases built. Option C is the better long-term structure but its blast radius makes it a dedicated refactoring task, not a line item in this phase. FFmpeg via `apt` in the shared `Dockerfile.dev` is recommended in all three options, since the test runner lives in the API container — which also means `library-refs.md` must pin the observed apt version (`ffmpeg -version` output), not only npm packages.

**Decision:** A (Separate entrypoint in `nestjs-project`) — same code and image as the API; the worker process boots only its own module via `createApplicationContext` (no HTTP server) and runs as its own Compose service
**Libraries:** ffmpeg

---

## TD-05: How the Worker Reads Video Bytes for Analysis

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** This is the phase's most consequential efficiency decision and the one most easily got wrong. The object is up to 10 GiB and lives in storage, while the worker needs only container headers (duration, dimensions, codecs) plus a single frame. How the worker reaches those bytes decides whether processing a 10 GiB upload costs seconds or a full 10 GiB transfer plus 10 GiB of local disk.

**Options:**

### Option A: Run `ffprobe`/`ffmpeg` directly against a presigned HTTP URL
- The worker signs a short-lived internal GET URL and passes it as the input to `ffprobe`. FFmpeg's native `http` protocol is range-capable and tunable: `seekable` (default `-1`, autodetect), `offset`/`end_offset`, `request_size`, `short_seek_size`, `multiple_requests`, and `reconnect_on_http_error` for transient 5xx. For a faststart MP4 the `moov` atom sits at the head, so probing reads a few MB; for `moov`-at-tail files FFmpeg seeks via a ranged request and still reads only the header region.
- **Pros:** Bytes read are proportional to what is needed, not to file size — the property that makes 10 GiB tractable. No local disk footprint, so the worker container needs no large volume. Retry/reconnect behaviour is configurable at the protocol level.
- **Cons:** Correctness now depends on the storage endpoint honouring Range requests (MinIO and S3 both do) and on the presigned URL outliving the operation. Pathological inputs with headers scattered across the file can trigger many small ranged requests, which `request_size`/`short_seek_size` exist to bound.

### Option B: Download the whole object to local disk first
- `GetObject` the full file to a temp path, run `ffprobe`/`ffmpeg` locally, then delete it.
- **Pros:** Simplest mental model; FFmpeg gets a fully seekable local file with no protocol subtleties; no signed-URL lifetime concerns.
- **Cons:** Moves 10 GiB over the network and requires 10 GiB of scratch disk per concurrent job to read a few megabytes of headers. Processing time scales with file size instead of with work done, and concurrency becomes disk-bound. This is the behaviour the phase's performance requirement exists to avoid.

### Option C: Stream the object into FFmpeg's stdin (`pipe:`)
- Pipe a `GetObject` body straight into `ffmpeg -i pipe:0`.
- **Pros:** No temp file, and bytes flow as they arrive.
- **Cons:** **A pipe is not seekable.** `moov`-at-tail MP4s cannot be probed at all, and `-ss` seeking for thumbnail extraction cannot work without decoding forward from the start — which for a 10 GiB file means streaming the whole object anyway. Trades Option B's disk cost for the same network cost plus a correctness hole.

**Recommendation:** **Option A (probe over a presigned HTTP URL)** — it is the only option whose cost is proportional to the work rather than to the file, and FFmpeg's HTTP protocol supports it as a first-class, tunable path rather than a trick. The dependency on Range support is satisfied by both MinIO and S3. Option C must be rejected on correctness, not just performance: seeking is required by both the probe and the thumbnail step.

**Decision:** A (`ffprobe` over presigned HTTP URL)

**Revisions:**
- 2026-12-06 — The presigned URL handed to `ffprobe`/`ffmpeg` is valid for 15 min (env-configurable, Joi default). Rationale: plan parameter set accepted by the project owner at `/plan-build`.

---

## TD-06: FFmpeg Invocation Layer

**Scope:** Backend

**Capability:** Transversal — covers: `Processamento automático do vídeo após upload (extração de duração e metadados)`, `Geração automática de thumbnail a partir de um frame do vídeo`

**Context:** FFmpeg is a system binary, not a library. Two calls are needed: `ffprobe` for metadata (JSON output) and `ffmpeg -ss <t> -frames:v 1` for a single thumbnail frame. How the Node process invokes them affects testability, the dependency footprint, and whether the pinned FFmpeg version is under the project's control.

**Options:**

### Option A: `child_process.execFile` behind an injectable runner
- A thin `FfmpegRunner` provider wraps `execFile` with an argv array; the metadata parser is a pure function over `ffprobe`'s JSON. The thumbnail JPEG is written to `pipe:1` and collected into a Buffer, avoiding a temp file.
- **Pros:** No dependency added. `execFile` with an argv array passes no shell, so a filename or URL cannot be interpreted as a command. Injectable runner keeps the parser unit-testable while integration tests exercise the real binary. Full access to every flag, including the `http` protocol options TD-05 depends on.
- **Cons:** Argument construction and error-output parsing are hand-written. Exit codes and stderr must be classified into domain errors by project code.

### Option B: `fluent-ffmpeg`
- A fluent JS wrapper (`ffmpeg(input).screenshots(...)`, `ffmpeg.ffprobe(...)`) over the same binaries.
- **Pros:** Ergonomic chainable API; `ffprobe` metadata arrives pre-parsed; well-known recipes for thumbnail extraction.
- **Cons:** **Formally deprecated on npm** — the registry returns "Package no longer supported" for `fluent-ffmpeg@2.1.3`, the latest release. Taking a deprecated package as a load-bearing dependency for the phase's core processing path is not defensible when the alternative is a ~30-line wrapper over a stdlib call. Also abstracts away protocol-level input options that TD-05 needs to reach.

### Option C: `ffmpeg-static` (npm-provided binaries)
- Install the FFmpeg binary as an npm package instead of via apt.
- **Pros:** Version pinned in `package.json` alongside everything else; no Dockerfile change; identical binary across machines.
- **Cons:** Ships `ffmpeg` only — `ffprobe` requires the separate `ffprobe-static` package, so metadata extraction needs a second dependency. Adds a large platform-specific binary to `node_modules` on every install, including in the API image. Does not remove the need for apt-level reasoning, since the binary's own codec build is fixed by the package author rather than the distribution.

**Recommendation:** **Option A (`execFile` behind an injectable runner)** — Option B's deprecation is decisive for a path this central, and Option A's cost is a small wrapper that in exchange yields no new dependency, shell-injection safety by construction, a cleanly unit-testable pure parser, and direct access to the FFmpeg HTTP options TD-05 relies on. The apt-installed version from TD-04 must then be recorded in `library-refs.md` as a system dependency, since it is no longer visible in `package.json`.

**Decision:** A (`execFile` behind injectable runner)

**Revisions:**
- 2026-12-06 — Metadata persisted as nine typed columns on the video row, with no raw-probe JSON field: duration, width, height, video codec, audio codec (null when there is no audio stream), container format, real byte size, frame rate and bitrate. Width and height are stored in display orientation (rotation metadata applied), so a portrait phone recording is not persisted as landscape. The failure reason stays in TD-10's `error_reason`; the probe's output and stderr go to the worker log together with the video id for troubleshooting, not to the database. Rationale: the project owner chose typed columns (queryable, testable, part of the API contract) over a schemaless field; frame rate and bitrate come from the same `ffprobe` call at no extra cost. (Resolves AMB-1 of the phase validation.)
- 2026-12-06 — Thumbnail frame taken at 10% of the probed duration (a single frame, seeking to that offset). The offset always falls inside the video, so short videos need no special case, and it usually skips black opening frames; no black-frame detection is attempted. Rationale: deterministic and assertable in tests, and it reuses the duration already probed; FFmpeg's representative-frame filter was rejected because it decodes a batch of frames over HTTP. (Resolves AMB-2 of the phase validation.)

---

## TD-07: Streaming Delivery

**Scope:** Backend

**Capability:** Reprodução via streaming (sem necessidade de download completo)

**Context:** Playback must start without downloading the whole file. Who may watch is decided in TD-14; under its recommended option, watching is anonymous. Constraint 2 is the binding input: the C4 diagram declares `Rel(frontend, storage, "Streams", "HTTPS")`, placing the API outside the playback byte path. There is a documentation tension worth recording: `docs/desafio.txt` illustrates the requirement as "ex.: requisições com range / 206 Partial Content", and a reviewer reading that literally might expect the `206` to originate from the API rather than from storage.

**Options:**

### Option A: Redirect to a presigned GET; storage answers Range requests
- `GET /videos/:public_id/stream` returns `302` to a short-lived presigned URL. The player issues Range requests against storage, which responds `206 Partial Content` with `Content-Range`.
- **Pros:** Matches the C4 relation exactly. 10 GiB of playback traffic never touches the API, so streaming cannot exhaust API workers. `206`/Range semantics come from the storage implementation rather than hand-written code. Provable in e2e by following the redirect from inside the container and asserting the `206` plus `Content-Range`.
- **Cons:** The `206` comes from storage, not the API — satisfying the requirement's substance while differing from the enunciado's illustrative wording. The presigned URL is a capability URL for its TTL (see TD-14).

### Option B: Range proxy in the API
- The API parses the `Range` header, fetches the matching byte range from storage, and returns `206` itself.
- **Pros:** The `206` and `Content-Range` originate from the API, matching the most literal reading of the enunciado. The URL stays under API control for its whole life, so access can be revoked mid-stream.
- **Cons:** Contradicts Constraint 2 — it puts the API back in the byte path for the heaviest traffic in the system. Every concurrent viewer occupies an API worker for the duration of playback, which is the same failure mode the upload strategy was designed to avoid.

### Option C: HLS transcoding into segments
- Transcode each upload into segmented renditions plus a manifest; the player fetches segments.
- **Pros:** The industry-standard approach; enables adaptive bitrate and fast seeking; segments are trivially cacheable.
- **Cons:** Transcoding 10 GiB costs hours of CPU per upload and multiplies stored bytes per rendition — against the project plan's explicit storage-growth concern. Requires an HLS-capable player, which is frontend work the phase excludes. Far beyond "reprodução via streaming".

**Recommendation:** **Option A (presigned redirect, storage serves `206`)** — Constraint 2 decides it: the architecture diagram the project owns places streaming between frontend and storage, and Option B would contradict the documented architecture to satisfy a parenthetical example. The requirement's substance ("sem exigir download completo") is met and directly assertable. Because the wording tension is real and the mitigation is cheap, this TD should also settle whether to ship a `VIDEO_STREAM_MODE=redirect|proxy` switch (default `redirect`), which makes the range-proxy available as roughly a dozen lines plus one e2e without compromising the diagram.

**Decision:** A (Presigned redirect; storage serves `206`) — without the `VIDEO_STREAM_MODE` proxy switch

**Revisions:**
- 2026-12-06 — The open question in the Recommendation is closed: no `VIDEO_STREAM_MODE` switch ships; streaming is redirect-only, as the Decision records. The stream URL is valid for 4 h (env-configurable, Joi default), long enough for a long video watched with seeks, since any Range request after expiry fails. Rationale: decided by the project owner in `/research`; TTL from the plan parameter set accepted at `/plan-build`.

---

## TD-08: Download Delivery

**Scope:** Backend

**Capability:** Download do vídeo pelo usuário

**Context:** Download is its own capability and its own acceptance item. Who may download is decided in TD-14; under its recommended option, unlike streaming, it requires authentication. The mechanism must also force a file-save rather than inline playback, and the same reasoning that keeps 10 GiB uploads out of the API applies to 10 GiB downloads.

**Options:**

### Option A: `302` to a presigned GET with `ResponseContentDisposition: attachment`
- After the JWT and ownership checks, the API signs a short-TTL GET URL carrying `response-content-disposition=attachment; filename="..."`. The SDK documents that response-header overrides are only honoured on a signed request, so the header cannot be injected by an anonymous caller.
- **Pros:** Bytes bypass the API entirely. The save-as behaviour is enforced by storage from signed parameters. Reuses the presigning machinery TD-02 and TD-07 already require. The auth gate stays in the API, where the JWT lives.
- **Cons:** The filename flows into a response header, making sanitization (path separators, CR/LF, quotes, length) a real injection surface — mitigated by a pure, unit-testable sanitizer. The signed URL remains usable for its TTL after issuance (see TD-14).

### Option B: Proxy the download through the API
- The API streams the object body to the client with its own `Content-Disposition`.
- **Pros:** The API controls the whole transfer and can enforce or revoke access per byte; no capability URL is exposed.
- **Cons:** Ties up an API worker for a multi-gigabyte transfer per concurrent download — the exact failure mode the phase is meant to avoid, arriving through the egress door instead of the ingress one.

### Option C: Reuse the streaming URL unchanged
- Point download at the same presigned URL as playback.
- **Pros:** No additional code at all.
- **Cons:** Without `attachment` the browser plays the file inline instead of saving it, so the capability is not actually delivered. It also discards the authentication gate that distinguishes download from watching under TD-14's recommended model.

**Recommendation:** **Option A (`302` with signed `attachment` disposition)** — symmetric with the upload decision (large payloads never traverse the API) and with the streaming decision (storage serves the bytes), while keeping whatever access gate TD-14 settles at the only layer that can enforce it (the API, where the JWT lives). Option C fails the requirement outright; Option B reintroduces the byte-path problem on egress.

**Decision:** A (`302` + signed `attachment` disposition)

**Revisions:**
- 2026-12-06 — The download URL is valid for 15 min (env-configurable, Joi default); it only has to start the transfer, which continues past expiry. Rationale: plan parameter set accepted by the project owner at `/plan-build`.

---

## TD-09: Unique Public URL Identifier

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Every video needs a public identifier for its URL that never collides. The project plan adds a qualitative goal — "uma URL curta e única" (§4) — so the raw primary key is not automatically the answer. Two stack facts constrain the options: the project is CommonJS (`typeorm-ts-node-commonjs`, ts-jest with CommonJS), and both `nanoid@6.0.2` and `uuid@14.0.3` now publish as ESM-only (`"type": "module"`). Existing precedent matters too: `ChannelsService` already handles unique-constraint collisions by retrying on Postgres error `23505` (`src/channels/channels.service.ts:6`).

**Options:**

### Option A: Expose the internal UUID as the public identifier
- Use the entity's `@PrimaryGeneratedColumn('uuid')` value (the pattern `Channel` already uses) directly in URLs.
- **Pros:** Zero additional code, column, or dependency. Uniqueness is already guaranteed by the primary key. No second identifier to keep in sync.
- **Cons:** 36 characters — the opposite of the "URL curta" goal. Couples the public URL to the internal key, so the storage-key derivation and the public identifier can no longer evolve independently, and the internal key becomes externally enumerable surface.

### Option B: Short base64url token from `crypto.randomBytes`, `UNIQUE` column, retry on `23505`
- A dedicated `public_id` column holds a short URL-safe token generated from Node's built-in `crypto`. A `UNIQUE` index enforces uniqueness; an insert that trips `23505` regenerates and retries, exactly as `ChannelsService.createChannel` already does.
- **Pros:** Short and URL-safe, meeting the project plan's goal. No dependency, so the CommonJS/ESM problem never arises. **The guarantee comes from the `UNIQUE` index plus the retry, not from entropy** — a deterministic database constraint rather than a probabilistic claim. Reuses an established project pattern. Keeps the internal key private.
- **Cons:** An extra column, an extra index, and a generation helper to write and test. Two identifiers per video to reason about.

### Option C: `nanoid`
- The canonical short-id library, with a well-known alphabet and collision maths.
- **Pros:** Battle-tested generator; configurable alphabet and length; widely recognized.
- **Cons:** `nanoid@6` is ESM-only against a CommonJS project. Node 25 can `require()` an ESM graph, but routing a load-bearing dependency through that interop path — including under ts-jest — invites exactly the kind of module-resolution breakage that is expensive to debug. It also buys only the generator, while the `UNIQUE` index and retry (the part that actually guarantees uniqueness) still have to be written.

### Option D: Per-channel slug derived from the title
- Human-readable slug, scoped unique per channel.
- **Pros:** Readable, SEO-friendly URLs.
- **Cons:** Needs deduplication suffixes, must be derived from user-controlled text, and must either break or persist stale slugs when a title is edited in Phase 04. Substantially more behaviour than "URL única, sem conflito" requires, and not actually shorter.

**Recommendation:** **Option B (short `crypto` token + `UNIQUE` + `23505` retry)** — it satisfies both the hard requirement and the project plan's shortness goal, adds no dependency (sidestepping the ESM/CommonJS mismatch entirely), and reuses a collision-retry pattern already proven in this codebase. Worth stating explicitly in the plan: uniqueness is guaranteed by the database constraint, with entropy only reducing retry frequency — this distinction separates a real guarantee from a probabilistic assertion.

**Decision:** B (`crypto` token + `UNIQUE` + `23505` retry)

---

## TD-10: Video Status Lifecycle and Failure Semantics

**Scope:** Backend

**Capability:** Transversal — covers: `Pré-cadastro automático do vídeo como rascunho ao iniciar o upload`, `Processamento automático do vídeo após upload (extração de duração e metadados)`

**Context:** The acceptance list requires the status cycle "rascunho → processando → pronto/erro" to be reflected in the database, and the persistence note requires a status column. Two things ride on getting the state set right the first time: Phase 04 builds its draft→publication flow on top of these states, and a Postgres `ENUM` column can only gain values later via a manual `ALTER TYPE ... ADD VALUE`. The decision also has to define what happens when processing fails — including how that reconciles with the project rule in `.claude/rules/nestjs-services.md` that every `catch` must rethrow.

**Options:**

### Option A: Four states — `draft` → `processing` → `ready` | `error`
- The row is created `draft` at upload initiation, moves to `processing` on `complete`, and ends `ready` or `error`. An `error_reason` column stores a domain error code (not a stack trace).
- **Pros:** Exactly the cycle the acceptance criterion names, with no interpretation needed. Minimal state set, so fewer invalid transitions to guard. `draft` carries the pre-registration requirement directly.
- **Cons:** Does not distinguish "draft, bytes not yet uploaded" from "draft, bytes uploaded but not finalized" — a distinction the reconciliation sweep then has to infer from the multipart upload's own state rather than read from the row.

### Option B: Five states — add `uploading` between `draft` and `processing`
- `draft` on pre-registration, `uploading` once parts begin arriving, then as above.
- **Pros:** Makes transfer-in-progress explicit, so a status endpoint can distinguish "never started" from "in flight" and the sweep has a cheaper signal.
- **Cons:** Nothing can set `uploading` reliably — the API is deliberately out of the byte path (TD-02), so the transition depends on the client self-reporting progress, producing a state that is frequently wrong. Adds a value beyond the named cycle, inviting a mismatch with the acceptance wording.

### Option C: Three states — `processing` → `ready` | `error`, with draft implied by null fields
- No `draft` value; an unfinalized row is recognized by its empty metadata.
- **Pros:** Fewest values; no enum migration concerns around the draft state.
- **Cons:** Fails the explicit requirement that pre-registration be recorded as a draft, and replaces an explicit state with an implicit convention that every query must re-derive.

**Recommendation:** **Option A (four states)** — it maps one-to-one onto the acceptance criterion and avoids Option B's unmaintainable state. The remaining semantics this TD must settle alongside the state set: (i) **failure classification** — deterministic failures (corrupt file, no video stream) short-circuit retries, while transient ones (storage 5xx, network) rethrow so the queue retries with backoff; retrying a corrupt file three times is pure waste. (ii) **The three-layer `catch` split** that satisfies `nestjs-services.md`: the processing *service* never swallows; the queue *processor* catches only to classify and **rethrows**, because the queue needs the throw to drive retry; and only the *terminal-failure listener* logs without rethrowing — rethrowing there would take down the worker. That listener is precisely the rule's documented "background task / event handler" carve-out, and recording it here keeps a reviewer from reading it as a violation. (iii) **Column representation** — a `varchar` + check constraint evolves more cheaply than a Postgres `ENUM` given Phase 04's upcoming visibility states, and the migration's `down()` must drop the type if an enum is chosen. (iv) **Reconciliation sweep** — closes the two gaps no client closes: orphan drafts (abort the multipart, remove the row) and `processing` rows stranded by an API crash between commit and enqueue (re-enqueue). This is the net that makes TD-01 Option A's lost-job window acceptable, and it is the first item to cut if the phase runs long — in which case the gaps become documented limitations rather than silent bugs.

**Decision:** A (Four states: draft/processing/ready/error)

**Revisions:**
- 2026-12-06 — Boundary with Phase 04: `status` carries only the processing lifecycle; `draft` is the challenge's "rascunho" (pre-registered, upload not finished). Phase 04's draft→publication flow and public/unlisted visibility will live in a separate field, never as new values of `status`; the varchar + check note in (iii) applies to the lifecycle only. Rationale: Phase 04 is outside this challenge, and keeping the two axes apart avoids overloading the word "rascunho". (Resolves AMB-3 of the phase validation.)
- 2026-12-08 — (iv) revised: a `processing` row stranded for 30 min with no pending `process-video` job (waiting/delayed/active) is marked `error` with `PROCESSING_FAILED` instead of being re-enqueued; the original is kept and purged after the 7-day retention like any non-deterministic failure (TD-16). Rationale: a file that kills the worker before it can mark the video would otherwise loop forever through re-enqueues. Trade-off accepted: a job lost between committing `processing` and enqueueing is still recovered if the client retries `complete` (it re-enqueues; a duplicate `jobId` is ignored), but once the sweep runs the video ends in `error` instead of being recovered — the sweep now bounds TD-01 Option A's lost-job window with a visible failure rather than closing it. Decided by the project owner during `/implement` of SI-03.17.

---

## TD-11: Bucket and Key Organization

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The phase stores two asset classes with different access profiles: video files, which must stay private and be reached only through signed URLs, and thumbnails, which are not sensitive and will be requested in bulk by the Phase 04/07 listing grids. The project plan also flags storage growth as a first-class concern, so the key layout should not foreclose lifecycle policies later.

**Options:**

### Option A: Single bucket with prefixes (`videos/`, `thumbnails/`)
- One bucket; asset class distinguished by key prefix.
- **Pros:** One bucket to create and configure; simplest bootstrap. MinIO supports per-prefix anonymous policies (`mc anonymous set download alias/bucket/prefix`), so differentiated access is still reachable.
- **Cons:** Access policy, lifecycle rules and metrics are all expressed as prefix conditions rather than bucket-level settings, which is easier to get subtly wrong. A policy mistake exposes video objects, not just thumbnails.

### Option B: Two buckets — private videos, anonymous-download thumbnails
- Videos in a bucket with no anonymous access; thumbnails in a bucket set to `mc anonymous set download`.
- **Pros:** The security boundary is the bucket itself, so the blast radius of a policy error is limited to non-sensitive assets. Thumbnails get **stable, cacheable URLs** with no signature — which the Phase 04/07 grids need, and which keeps e2e assertions free of signature noise. Lifecycle and retention policies can differ per asset class without prefix conditions.
- **Cons:** Two buckets to create and keep in sync at bootstrap; two names in configuration and in the env schema.

### Option C: Keys partitioned by channel (`<channel_id>/<video_id>/...`)
- Hierarchical keys grouping objects by owner.
- **Pros:** Listing a channel's objects is a single prefix query; per-tenant policies become expressible later.
- **Cons:** Solves an operational problem the phase does not have — `storage_key` and `thumbnail_key` are columns, so lookups never scan storage. It also bakes ownership into the key, so a future channel transfer would require moving objects. Orthogonal to the bucket question anyway.

**Recommendation:** **Option B (two buckets)** — the differing access profiles are the point: thumbnails need unsigned cacheable URLs for future listing pages, while video objects must never be anonymously readable, and expressing that as a bucket boundary rather than a prefix condition makes the failure mode of a policy mistake far less severe. Two points the plan should fix regardless of the option chosen: object keys are derived from the internal UUID and **never** from user-supplied text (title or filename), and `storage_key`/`thumbnail_key` are persisted columns treated as the source of truth — never recomputed from other fields.

**Decision:** B (Two buckets: private videos, public thumbnails)

**Revisions:**
- 2026-12-06 — Key layout fixed within Option B: videos bucket `<channel-id>/<video-id>/original`, thumbnails bucket `<channel-id>/<video-id>/thumbnail.jpg`, both ids internal UUIDs (never user-supplied text). The thumbnails bucket's anonymous policy grants only `s3:GetObject` (read a known key), never listing. Rationale: the project owner chose to group objects by owning channel for readability and for removing a channel's objects by prefix; the transfer cost noted under Option C does not apply because a channel is 1:1 with its user and not transferable. Exposing the channel UUID in stream and thumbnail URLs grants no access (every permission is checked by the API, video objects are private), and the GetObject-only policy prevents enumerating a channel's videos through the public bucket.

---

## TD-12: S3 Client Library and Endpoint Configuration

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The storage layer needs multipart lifecycle operations (create/presign-part/complete/abort), `headObject`, `putObject` for thumbnails, and presigned GET with response-header overrides. One non-obvious constraint shapes all of it: SigV4 signs the `Host` header, so a URL signed for the Compose-internal host `minio:9000` fails with `SignatureDoesNotMatch` when a browser on the host machine requests it at `localhost:9000`. The project rule that service hosts are always Compose service names (never `localhost`) interacts directly with this, since presigned URLs are consumed *outside* the Compose network.

**Options:**

### Option A: `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`
- The official AWS v3 SDK. Verified from the docs: `forcePathStyle: true` with a custom `endpoint` puts the bucket in the URL path, which is what MinIO requires; `getSignedUrl` supports `UploadPart` and `GetObject` with `ResponseContentDisposition`; `CompletedPart` requires the `ETag` returned by each part upload.
- **Pros:** The canonical S3 API surface, so swapping MinIO for real S3 in production is configuration only — exactly the portability the project plan assumes. Modular packages keep the installed surface to the S3 client plus the presigner. Documented support for every operation the phase needs, including signed response-header overrides.
- **Cons:** Verbose command-object API. The AWS SDK's own dependency tree is sizeable. Path-style and dual-endpoint behaviour must be configured deliberately — neither is the default.

### Option B: `minio` JavaScript SDK
- MinIO's first-party client (`minio@8.0.7`).
- **Pros:** Purpose-built for MinIO with a more concise API; path-style addressing is the default, so one class of misconfiguration disappears.
- **Cons:** Couples the storage layer to a MinIO-shaped client when the stated production target is S3, undermining the swap the project plan assumes. Multipart presigning and response-header overrides follow MinIO's API shape rather than S3's, so a later migration is a rewrite rather than a config change.

### Option C: `s3-lite-client`
- A dependency-free lightweight S3 client.
- **Pros:** Very small footprint; S3-compatible surface; no transitive dependency tree.
- **Cons:** Materially smaller ecosystem and support surface than the official SDK for a load-bearing component. Coverage of the specific combination this phase needs — presigned `UploadPart` plus signed response-header overrides — would have to be verified feature by feature, and a gap discovered mid-implementation is expensive.

**Recommendation:** **Option A (`@aws-sdk/client-s3` + `s3-request-presigner`)** — it is the only option that keeps "MinIO in dev, S3 in production" a configuration change rather than a rewrite, and its support for every operation the phase requires is documented rather than assumed. Whichever client is chosen, the dual-endpoint split must be explicit in the config namespace and the Joi schema: an **internal** endpoint (the Compose service name, used by API and worker for server-side calls) and a **public** endpoint used when signing URLs that clients outside the network will fetch. Both default to the Compose service name per the project's Docker rule — which is also what lets the e2e suite, running inside the network, actually `PUT` to a presigned URL.

**Decision:** A (`@aws-sdk/client-s3` + `s3-request-presigner`)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

---

## TD-13: Storage Service Abstraction and Test Strategy

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** There is a direct conflict to resolve here, which is why this is a decision and not an implementation detail. The project's own testing guide (`.claude/skills/testing-guide-nestjs-project/references/external-systems.md:40-48`) prescribes "Object Storage — Local Filesystem": a `StorageService` abstraction with a local-filesystem driver for development and tests, S3 only in production. The challenge contract requires the opposite posture — "Infra real, testada. Fila, worker e storage precisam subir no Compose e ser exercitados pelos testes: não simule o que dá para rodar de verdade." The technical fact that breaks the tie is that a filesystem driver **cannot presign**, and presigned URLs are the entire mechanism of TD-02, TD-07 and TD-08.

**Options:**

### Option A: S3-only service, tested against the Compose MinIO
- A single `StorageService` speaking S3 via the chosen client. Integration tests run against the real `minio` service, with a small part size (5 MiB, the S3 minimum) so a real two-part multipart upload completes in under a second.
- **Pros:** Tests exercise the mechanism that actually ships — signature correctness, path-style addressing, Range/`206` behaviour and multipart assembly are all properties no mock reproduces. Satisfies the challenge's infra-real requirement directly. No dead driver to maintain.
- **Cons:** Storage integration tests require the Compose stack to be up, so they cannot run in a bare checkout. Contradicts the current testing-guide reference, which must then be updated within this phase (see Recommendation).

### Option B: Driver abstraction with local-filesystem and S3 drivers (current guide)
- Keep the guide's shape: an interface with a `local` driver used in tests and an `s3` driver in production.
- **Pros:** Tests run with no external service and no cleanup beyond a temp directory; fast and hermetic. Matches existing project documentation, so nothing needs rewriting.
- **Cons:** The local driver cannot presign, so every test of the upload, streaming and download paths would exercise a fabricated URL rather than the real contract — the signature, path-style and Range behaviours most likely to break would be exactly the untested parts. It also means maintaining a second driver that never runs in production, and it conflicts with the challenge's explicit instruction not to simulate what can be run for real.

### Option C: S3-only service tested against Testcontainers-managed MinIO
- As Option A, but tests start their own MinIO container rather than using the Compose service.
- **Pros:** Tests are self-contained and isolated per run; no dependence on an already-running stack.
- **Cons:** Adds a container-orchestration dependency and Docker-socket access to the test environment, and the project's established pattern is already to test against the Compose services (the nine existing `*.integration-spec.ts` files run against the Compose `db`). Diverging for storage alone adds a second testing idiom for no gain the Compose service does not already provide.

**Recommendation:** **Option A (S3-only against the Compose MinIO)** — the presigning requirement makes the local driver not merely weaker but structurally unable to exercise the phase's core contract, and the challenge explicitly asks for real infrastructure in the tests. It also follows the project's existing precedent of integration-testing against Compose services rather than introducing a second mechanism. This decision supersedes the guidance in the testing guide's `external-systems.md` for object storage. The project owner set the precedence: `docs/desafio.txt` is the evaluation contract and governs where it conflicts with the repository's skills. If this option is decided, the phase plan carries the update of `.claude/skills/testing-guide-nestjs-project/references/external-systems.md` (object storage: test against the Compose MinIO, no local-filesystem driver) as an explicit deliverable of its closing SI, for two reasons: (i) the skill is loaded automatically whenever tests are written, so leaving it unchanged would keep steering later work toward a fake storage that the challenge forbids; (ii) `docs/desafio.txt` requires the AI documentation to be consistent with the code at delivery. The skill is not edited before this TD is decided.

**Decision:** A (S3-only against Compose MinIO)

---

## TD-14: Authorization Model for Video Endpoints

**Scope:** Backend

**Capability:** Transversal — covers: `Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance`, `Pré-cadastro automático do vídeo como rascunho ao iniciar o upload`, `Reprodução via streaming (sem necessidade de download completo)`, `Download do vídeo pelo usuário`

**Context:** The plan's Authorization Matrix needs a source for who may call each video endpoint. Two inputs bound it. `CLAUDE.md` describes the platform as "Anonymous users can watch freely; social features (comments, subscriptions, likes) require authentication", and Phase 02 already ships a global JWT guard with `@Public()` as the opt-out. Videos belong to a channel (1:1 with its user), so producing endpoints need an ownership check on top of authentication. The project owner expressed a preference for Option A while scoping the phase; it is recorded here as the recommendation and is confirmed at `/plan-resolve` like every other TD.

**Options:**

### Option A: Open consumption, closed production; download authenticated
- Producing (`POST /videos`, part-URL re-issuance, `POST .../upload/complete`, `DELETE /videos/:id`) and the owner's status view (`GET /videos/:public_id/status`) require authentication **and** channel ownership. Public metadata (`GET /videos/:public_id`, only `ready`) and streaming (`GET /videos/:public_id/stream`) are `@Public()`. Download (`GET /videos/:public_id/download`) requires authentication, but not ownership.
- **Pros:** Matches `CLAUDE.md` ("Anonymous users can watch freely"). Uses the existing guard model as-is: global JWT plus `@Public()` on the two read routes. Download behind login gives a product gate at a cheap cost (short TTL + `attachment`).
- **Cons:** Because streaming is served directly from storage (Constraint 2), a presigned URL is a *capability URL*: whoever holds it can read for its TTL. "Download requires login" is therefore a product gate at URL-issuance time, not a cryptographic boundary over the bytes, since the same content is already publicly readable via streaming. This must be stated in the plan so it is not read as an authorization defect.

### Option B: Everything authenticated
- Every video endpoint, including metadata and streaming, requires a JWT.
- **Pros:** Single rule, no `@Public()` routes in the module; smallest attack surface.
- **Cons:** Contradicts `CLAUDE.md` ("Anonymous users can watch freely") and the later public-viewing phases (Phase 05's video page and Phase 07's home page/search) that build on these endpoints. It would have to be reverted then.

### Option C: Fully open consumption (download also anonymous)
- As Option A, but download is also `@Public()`.
- **Pros:** Consistent with the capability-URL reality above: if streaming is public, download adds no new exposure. One fewer authenticated path to test.
- **Cons:** The capability "Download do vídeo pelo usuário" loses the distinction between a viewer and a signed-in user that Option A keeps, and with it the product hook (future quotas, audit, per-user limits) that only exists when the caller is identified.

**Rules common to all options** (to be carried into the plan's Authorization Matrix whatever option is chosen): a video owned by another channel yields **404, never 403**, so existence is not leaked; public metadata returns only `ready` videos, and every other status yields 404; the inherited global throttler (Constraint 3, `ttl: 60000, limit: 10`) needs per-route overrides — an elevated `@Throttle` on status polling and part-URL re-issuance, `@SkipThrottle()` on streaming.

**Recommendation:** **Option A (open consumption, closed production)** — it matches the platform behaviour `CLAUDE.md` already documents (anonymous watching), fits the Phase 02 guard model without new mechanisms (global JWT, `@Public()` on metadata and stream only), and keeps download a signed-in action as the project owner indicated. Endpoint matrix under this option: producing endpoints (`POST /videos`, part-URL re-issuance, `POST .../upload/complete`, `DELETE /videos/:id`) and `GET .../status` → authenticated + channel owner; `GET /videos/:public_id` (only `ready`) and `GET .../stream` → `@Public()`; `GET .../download` → authenticated. Other-channel access yields 404, not 403. Throttling: the inherited global limit of 10 req/min would break status polling, part-URL re-issuance and streaming, so those routes get per-route overrides (elevated `@Throttle`, `@SkipThrottle()` on stream). The plan must record that, with streaming served directly from storage, presigned URLs are capability URLs for their TTL, so authenticated download is a product gate at URL issuance (JWT + short TTL + `attachment`) rather than a cryptographic boundary.

**Decision:** A (Open consumption, closed production; download authenticated) — watching is open to anyone: public metadata of `ready` videos and streaming require no login

**Revisions:**
- 2026-12-06 — Phase 03 boundary: a `ready` video is watchable by anyone holding its link (this phase ships no listing, so access is link-only in practice); publication and visibility belong to Phase 04 and will gate on a separate field (see the TD-10 revision). `DELETE /videos/:id` ships in this phase (authenticated channel owner; removes the video's prefix in both buckets per TD-16). Editing video information (title, description, category, custom thumbnail) is Phase 04; the title is supplied at `POST /videos`. Rationale: the project owner confirmed that Phase 04 is outside this challenge and kept the endpoint matrix and TD-16's deletion rule as decided. (Resolves AMB-3 of the phase validation.)
- 2026-12-06 — The delete route is `DELETE /videos/:public_id`, aligned with every other video route, so the client only needs the public id. Throttling values: `GET /videos/:public_id/status` and part-URL re-issuance 60 req/min; stream `@SkipThrottle()`; every other route keeps the inherited 10 req/min. Rationale: the project owner chose route consistency over the literal `:id` of the endpoint matrix, and accepted the plan parameter set at `/plan-build`.

---

## TD-15: Accepted Input Formats and Browser Playback Compatibility

**Scope:** Backend

**Capability:** Transversal — covers: `Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance`, `Processamento automático do vídeo após upload (extração de duração e metadados)`, `Reprodução via streaming (sem necessidade de download completo)`

**Context:** Raised by `/plan-validate` as MD-1. TD-07 streams the stored file as-is, and the phase has no transcoding step (`docs/desafio.txt` defines processing as "extração de duração e metadados" plus a thumbnail). So whatever the user uploads is exactly what the browser receives, and a video can only be watched if the browser can decode it. Browsers do not play everything FFmpeg reads. Per MDN's container guide, MP4 and WebM are the containers supported across browsers, QuickTime (MOV) is listed only for Safari, and Matroska (MKV) and AVI are not listed at all. Per caniuse, HEVC/H.265 is "partial" in Chrome, Edge and Firefox (hardware- and OS-dependent) because it "is complex and expensive to license", and per MDN AV1 in Safari needs recent Apple hardware. H.264 plays in every major browser. A detail that shapes the check: FFmpeg's `mov/mp4` demuxer reports MOV and MP4 under the same `format_name`, and its `matroska` handling covers both MKV and WebM, so the container alone cannot tell them apart; the codecs can. Without a policy, `ready` would mean "processed" but not necessarily "watchable", which weakens the streaming deliverable.

**Options:**

### Option A: Accept any file FFmpeg can read; stream it as-is
- No format gate. If `ffprobe` can read the file and the thumbnail can be extracted, the video becomes `ready`. Container and codecs are recorded as metadata.
- **Pros:** Nothing new to build or test. No upload is refused. Strictly within the challenge's literal processing scope.
- **Cons:** `ready` does not guarantee playback: an MKV, AVI or HEVC upload becomes a `ready` video that fails to play in some or all browsers, and nothing tells the owner why. The streaming deliverable ("o vídeo deve começar a ser reproduzido", `docs/project-plan.md` §4) holds only for files that happen to be compatible.

### Option B: Allowlist of browser-playable formats, checked twice (declared at upload start, verified by `ffprobe`)
- At `POST /videos` the client declares the file's MIME type and the API accepts only `video/mp4` and `video/webm`; the declared type is set as the object's `Content-Type` when the multipart upload is created, so storage serves it correctly on stream. The declaration is client-controlled, so it is only a cheap early refusal, not the gate. The gate is in the worker, which reuses the `ffprobe` result it already fetches (TD-05/TD-06) and checks the actual streams against the allowlist: MP4 family with H.264 video and AAC or MP3 audio, or WebM family with VP8/VP9 video and Opus or Vorbis audio; audio may be absent. Anything else ends in `error` with a domain code such as `UNSUPPORTED_FORMAT`, classified as a deterministic failure (no retry, per TD-10).
- **Pros:** `ready` means "plays in Chrome, Firefox, Safari and Edge". No extra CPU or storage: the check is a pure function over a probe that already happens. Fits TD-10's failure classification and is easy to unit-test from `ffprobe` JSON fixtures. The early MIME check refuses the obvious mismatch before 10 GiB moves.
- **Cons:** Refuses uploads users expect to work, notably iPhone recordings, which commonly use HEVC in a MOV container. A file that lies about its MIME type is still caught only after the full upload. The allowlist needs one explicit judgment call: HEVC and AV1 are excluded because their support depends on hardware, not on the browser alone.

### Option C: Transcode every upload into an H.264/AAC MP4 rendition
- The worker re-encodes each upload into a browser-safe MP4 (with `+faststart`), streams that rendition, and keeps the original for download.
- **Pros:** Any format FFmpeg can decode becomes watchable everywhere. The most robust user experience.
- **Cons:** Re-encoding up to 10 GiB costs hours of CPU per upload, and storing a second rendition roughly doubles storage, against the explicit storage-growth concern in `docs/project-plan.md` §4 ("vídeos grandes consomem muito espaço"). It also adds a requirement that no source names: the challenge defines processing as metadata plus thumbnail, and `docs/desafio.txt` forbids inventing requirements ("Não invente requisitos, decisões ou comportamentos sem origem identificável").

### Option D: Remux only (change the container, never the codecs)
- Accept compatible codecs in any container (for example H.264/AAC inside MOV or MKV) and rewrite them into MP4 with `-c copy -movflags +faststart`, without re-encoding.
- **Pros:** Widens the accepted containers at low CPU cost, since no decoding happens.
- **Cons:** The worker must read and write the entire file, which contradicts TD-05's choice that processing cost scales with the work, not the file size. It needs local scratch space or a streamed multipart re-upload, plus a second object or a replace-in-place step. It still refuses HEVC, so it does not solve the iPhone case, and it is also absent from the challenge's processing scope.

**Recommendation:** **Option B (allowlist, declared at upload start and verified by `ffprobe`)** — it makes `ready` mean "watchable in every major browser" at no extra CPU or storage, by reusing the `ffprobe` call the phase already makes (TD-05/TD-06) and routing rejections through TD-10's deterministic-failure path. Option A leaves the streaming deliverable dependent on luck; Options C and D add whole-file processing that `docs/project-plan.md` §4's storage concern argues against and that no source of this phase asks for. The cost is recorded, not hidden: HEVC/MOV uploads such as iPhone recordings are refused with `UNSUPPORTED_FORMAT`, and transcoding stays a documented upgrade path for a later phase. Allowlist under this option: MP4 family with H.264 video plus AAC or MP3 audio, or WebM family with VP8/VP9 video plus Opus or Vorbis audio, audio optional; HEVC and AV1 excluded because their browser support is hardware-dependent.

**Decision:** B (Allowlist declared at upload start, verified by `ffprobe`)

---

## TD-16: Storage Retention and Cleanup

**Scope:** Backend

**Capability:** Transversal — covers: `Serviço de armazenamento de arquivos (vídeos e thumbnails)`, `Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance`

**Context:** `docs/project-plan.md` §4 Pontos de Atenção: "vídeos grandes consomem muito espaço. É importante planejar o crescimento e os custos de armazenamento desde o início." Each video can hold up to 10 GiB, so every object that outlives its usefulness is expensive. Four object fates have to be covered. (1) **Abandoned uploads:** the parts of an unfinished multipart occupy space invisibly. Storage cannot clean them up by itself here: per MinIO's S3-compatibility reference, MinIO does not support the `AbortIncompleteMultipartUpload` lifecycle action, and its `ListMultipartUploads` requires the exact object name as a prefix, so the application must abort each upload using the `uploadId` stored in the video row (the reconciliation sweep of TD-10). (2) **Originals of videos that end in `error`:** a deterministic failure (unreadable file, `UNSUPPORTED_FORMAT` per TD-15) leaves up to 10 GiB that can never become playable; a failure after exhausted transient retries might succeed if reprocessed. (3) **Deleted videos:** their original and thumbnail must go too; whether deletion ships in this phase is AMB-3, but the rule is needed by whichever phase ships it. (4) **`ready` videos** are product data and are kept indefinitely. All objects of one video share one key prefix (TD-11), so removing a video's objects is a single prefix deletion in each bucket.

**Options:**

### Option A: Clean up at the event, with the sweep as catch-up
- The worker deletes the original right after a deterministic failure; the row stays as `error` with its `error_reason`, so the owner still sees why. After exhausted transient retries, the original is kept and the sweep deletes it after a grace period. The sweep aborts abandoned multiparts and removes their rows (TD-10). Deleting a video removes its prefix in both buckets. If a deletion fails (storage unavailable), the sweep retries it later.
- **Pros:** Space is reclaimed as soon as a file is known to be useless. Uses only mechanisms the phase already builds (worker, sweep, S3 client), so it is portable between MinIO and S3 and testable against the Compose MinIO. Each rule is a direct, assertable effect.
- **Cons:** Deleting a deterministic-failure original immediately removes the chance to inspect it. Cleanup correctness becomes application code to test, including the failure-to-delete path.

### Option B: Sweep-only, with a grace period for every `error`
- No deletion at the event. The sweep removes originals of `error` videos older than N days, aborts abandoned multiparts and removes deleted videos' prefixes.
- **Pros:** One place owns all cleanup. Keeps every failed file for N days, leaving room for diagnosis.
- **Cons:** Holds up to 10 GiB per failed video for the whole grace period, even when the failure is known to be permanent. Cleanup latency equals the sweep interval plus the grace period.

### Option C: Storage-native lifecycle rules
- Bucket lifecycle rules expire objects by prefix or tag (for example, tag the original of an `error` video and expire it after N days via `mc ilm rule add` / `PutBucketLifecycle`).
- **Pros:** Storage enforces retention even if application code has a bug. Rules are declarative.
- **Cons:** Does not remove the sweep: MinIO cannot abort incomplete multiparts through lifecycle, so the application still owns case (1). Rules live in the storage bootstrap rather than in code, and they run on the storage's own schedule, which makes them hard to assert deterministically in tests. Tag-based filtering would need to be verified on MinIO before relying on it.

### Option D: No cleanup beyond abandoned uploads
- Only the TD-10 sweep runs; `error` originals and deleted videos' objects stay in storage, recorded as a known limitation.
- **Pros:** Least work.
- **Cons:** Contradicts §4's "desde o início": failed 10 GiB uploads accumulate with no bound.

**Recommendation:** **Option A (clean up at the event, sweep as catch-up)** — a deterministic failure can never become playable, so keeping its original has no product value; the row keeps the reason the owner needs. Space is reclaimed immediately where the outcome is certain, and kept for a grace period only where reprocessing could still succeed. It relies only on mechanisms this phase already builds, stays portable between MinIO and S3, and every rule is assertable against the Compose MinIO. Option C cannot replace the sweep on MinIO, and Option D leaves §4 unaddressed. Grace period and sweep interval are plan parameters.

**Decision:** A (Clean up at the event, sweep as catch-up)

**Revisions:**
- 2026-12-06 — Sweep parameters fixed for the plan: the sweep runs every 15 min; a `draft` without `complete` for 24 h is an orphan (multipart aborted, row removed); a `processing` row with no job for 30 min is re-enqueued; the original of a transient-exhausted failure is kept 7 days, then deleted. All values env-configurable with Joi defaults. Rationale: plan parameter set accepted by the project owner at `/plan-build`.
- 2026-12-08 — Stuck-processing parameter changed: a `processing` row with no pending job for 30 min is no longer re-enqueued; it is marked `error` with `PROCESSING_FAILED`, and its original follows the 7-day retention of transient-exhausted failures. The other sweep parameters (15 min interval, 24 h orphan draft, 7-day retention) are unchanged. Rationale: see the 2026-12-08 revision of TD-10 (iv) — a file that kills the worker would otherwise loop through re-enqueues.

---

## Decision Dependencies

- **TD-03** presupposes TD-02 — the completion signal only makes sense once the upload protocol is fixed (and is near-forced by Option A).
- **TD-05** presupposes TD-11 and TD-12 — probing over a signed URL requires the key layout and a client capable of presigning GET.
- **TD-07** and **TD-08** presuppose TD-11 and TD-12 for the same reason.
- **TD-10** presupposes TD-01 — retry policy, DLQ semantics and the reconciliation sweep are shaped by the queue's native capabilities.
- **TD-13** presupposes TD-02 — the abstraction's shape is determined by whether presigning is part of the contract.
- **TD-06** presupposes TD-04 — how FFmpeg is invoked depends on how the binary reaches the image.
- **TD-07** and **TD-08** presuppose TD-14 — the access gate on streaming and download is set there; the delivery mechanisms only carry it out.
- **TD-15** presupposes TD-05 and TD-06 — the format check reuses the `ffprobe` result they produce — and feeds TD-10, whose deterministic-failure path carries the `UNSUPPORTED_FORMAT` rejection. It also bounds TD-07: streaming serves the stored file unchanged, so the formats accepted here are the formats played.
- **TD-16** presupposes TD-10 (the sweep it extends), TD-11 (the per-video key prefix that makes deletion one operation per bucket) and TD-15 (which failures are deterministic).

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Queue Technology | A (BullMQ + Redis via `@nestjs/bullmq`) | A (BullMQ + Redis) |
| TD-02 | Backend | 10GB Upload Strategy | A (Presigned multipart, direct to storage) | A (Presigned multipart) |
| TD-03 | Backend | How the API Learns the Upload Finished | A (Client `POST .../upload/complete`) | A (Client `complete`, API verifies parts) |
| TD-04 | Backend | Worker Topology and FFmpeg Availability | A (Separate entrypoint in `nestjs-project`) | A (Separate entrypoint in `nestjs-project`) |
| TD-05 | Backend | How the Worker Reads Video Bytes | A (`ffprobe` over presigned HTTP URL) | A (`ffprobe` over presigned URL) |
| TD-06 | Backend | FFmpeg Invocation Layer | A (`execFile` behind injectable runner) | A (`execFile` runner) |
| TD-07 | Backend | Streaming Delivery | A (Presigned redirect; storage serves `206`) | A (Presigned redirect, no proxy switch) |
| TD-08 | Backend | Download Delivery | A (`302` + signed `attachment` disposition) | A (`302` + `attachment`) |
| TD-09 | Backend | Unique Public URL Identifier | B (`crypto` token + `UNIQUE` + `23505` retry) | B (`crypto` token + `UNIQUE` + retry) |
| TD-10 | Backend | Video Status Lifecycle and Failure Semantics | A (Four states: draft/processing/ready/error) | A (Four states) |
| TD-11 | Backend | Bucket and Key Organization | B (Two buckets: private videos, public thumbnails) | B (Two buckets) |
| TD-12 | Backend | S3 Client Library and Endpoint Configuration | A (`@aws-sdk/client-s3` + `s3-request-presigner`) | A (AWS SDK v3) |
| TD-13 | Backend | Storage Abstraction and Test Strategy | A (S3-only against Compose MinIO) | A (S3-only against Compose MinIO) |
| TD-14 | Backend | Authorization Model for Video Endpoints | A (Open consumption, closed production; download authenticated) | A (Open consumption, closed production) |
| TD-15 | Backend | Accepted Input Formats and Browser Playback Compatibility | B (Allowlist declared at upload start, verified by `ffprobe`) | B (Format allowlist) |
| TD-16 | Backend | Storage Retention and Cleanup | A (Clean up at the event, sweep as catch-up) | A (Event cleanup + sweep) |
