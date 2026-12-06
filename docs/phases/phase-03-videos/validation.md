---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 3
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-06T17:16:39-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-06T17:12:53-03:00"
issues:
  - id: AMB-1
    status: open
    summary: "Which metadata 'extração de duração e metadados' must extract and persist"
  - id: AMB-2
    status: open
    summary: "Which frame becomes the thumbnail and how short/odd videos are handled"
  - id: AMB-3
    status: open
    summary: "Phase 04 boundary: public visibility of ready videos and delete/edit ops"
  - id: MD-1
    status: resolved
    summary: "No TD decides accepted input formats/codecs vs browser playback"
    resolved_by: phase-03-videos/TD-15
  - id: OQ-1
    status: resolved
    summary: "TD-01 pending — Queue Technology"
    resolved_by: phase-03-videos/TD-01
  - id: OQ-2
    status: resolved
    summary: "TD-02 pending — 10GB Upload Strategy"
    resolved_by: phase-03-videos/TD-02
  - id: OQ-3
    status: resolved
    summary: "TD-03 pending — How the API Learns the Upload Finished"
    resolved_by: phase-03-videos/TD-03
  - id: OQ-4
    status: resolved
    summary: "TD-04 pending — Worker Topology and FFmpeg Availability"
    resolved_by: phase-03-videos/TD-04
  - id: OQ-5
    status: resolved
    summary: "TD-05 pending — How the Worker Reads Video Bytes for Analysis"
    resolved_by: phase-03-videos/TD-05
  - id: OQ-6
    status: resolved
    summary: "TD-06 pending — FFmpeg Invocation Layer"
    resolved_by: phase-03-videos/TD-06
  - id: OQ-7
    status: resolved
    summary: "TD-07 pending — Streaming Delivery"
    resolved_by: phase-03-videos/TD-07
  - id: OQ-8
    status: resolved
    summary: "TD-08 pending — Download Delivery"
    resolved_by: phase-03-videos/TD-08
  - id: OQ-9
    status: resolved
    summary: "TD-09 pending — Unique Public URL Identifier"
    resolved_by: phase-03-videos/TD-09
  - id: OQ-10
    status: resolved
    summary: "TD-10 pending — Video Status Lifecycle and Failure Semantics"
    resolved_by: phase-03-videos/TD-10
  - id: OQ-11
    status: resolved
    summary: "TD-11 pending — Bucket and Key Organization"
    resolved_by: phase-03-videos/TD-11
  - id: OQ-12
    status: resolved
    summary: "TD-12 pending — S3 Client Library and Endpoint Configuration"
    resolved_by: phase-03-videos/TD-12
  - id: OQ-13
    status: resolved
    summary: "TD-13 pending — Storage Service Abstraction and Test Strategy"
    resolved_by: phase-03-videos/TD-13
  - id: OQ-14
    status: resolved
    summary: "TD-14 pending — Authorization Model for Video Endpoints"
    resolved_by: phase-03-videos/TD-14
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1** — The capability "Processamento automático do vídeo após upload (extração de duração e metadados)" names duration explicitly but leaves "metadados" open. TD-05/TD-06 decide *how* the worker probes (`ffprobe` over a presigned URL, `execFile` behind an injectable runner) and TD-15 decides which container/codecs are *accepted*, but no TD says which probed fields are persisted on the video row (e.g., width/height, video/audio codec, frame rate, bitrate, container, real byte size) or whether the raw probe output is kept. That set drives the Data Model columns, the response shape of `GET /videos/:public_id` and the processing tests, so `/plan-build` cannot derive it without asking. Explicit choice: fix the metadata set — (a) first-class columns for a named field list, (b) a few first-class columns plus a semi-structured (`jsonb`) field for the rest, or (c) duration only plus the raw probe output — recorded in `/plan-resolve` as a revision of the TD that owns processing output (TD-05/TD-06).
- **AMB-2** — The capability "Geração automática de thumbnail a partir de um frame do vídeo" does not say which frame. The choice implies edge cases nothing in scope settles: videos shorter than the chosen offset, and black or blank opening frames. (A missing video stream is already settled: TD-15's allowlist requires a video stream and TD-10(i) classifies its absence as a deterministic failure.) Explicit choice: define the frame-selection rule (fixed offset, percentage of duration, or FFmpeg's representative-frame filter) and its fallback for short videos in `/plan-resolve`.
- **AMB-3** — Boundary with the neighbor "Fase 04 — Gerenciamento de Vídeos e Canal". Scope ends the lifecycle at `ready`, and TD-14 makes `GET /videos/:public_id` (only `ready`) and the stream `@Public()`, but scope does not say whether a `ready` video is publicly watchable already in this phase or only after a publication step owned by Phase 04 — and this phase's `draft` (upload not complete) collides with Phase 04's own "rascunho/publicação" vocabulary. Scope also does not say whether removal and title/metadata editing ship here: TD-14's endpoint matrix lists `DELETE /videos/:id` and TD-16's "deleting a video deletes its prefix in both buckets" depends on it, while Phase 04 lists video management. Explicit choice: state in `/plan-resolve` what Phase 03 exposes (readiness vs. publication; whether delete and/or edit ship here) and what is left to Phase 04, so the API Contracts and Authorization Matrix stop at the right edge.

### Missing Decisions

_None._ All nine capability bullets in `## Capability Coverage` map to ≥1 decided TD; grace period, sweep interval and URL TTLs are plan parameters, not strategic choices.

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._ TD-13 intentionally supersedes the testing guide's `external-systems.md` guidance for object storage and carries the skill update as a closing-SI deliverable; this is a recorded precedence (`docs/desafio.txt` governs), not a conflict with an inherited TD.

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._ _(UI Inventory deferred — check not applicable.)_

## Resolved Issues

- **MD-1** _(resolved_by phase-03-videos/TD-15)_ — Accepted input formats vs. browser playback. Decision **B (Allowlist declared at upload start, verified by `ffprobe`)**: MP4 + H.264 + AAC/MP3, or WebM + VP8/VP9 + Opus/Vorbis; audio optional; HEVC/AV1 excluded; rejection is a deterministic `UNSUPPORTED_FORMAT` failure.
- **OQ-1** _(resolved_by phase-03-videos/TD-01)_ — Decision **A (BullMQ + Redis via `@nestjs/bullmq`)**. Libraries: `@nestjs/bullmq`, `bullmq`.
- **OQ-2** _(resolved_by phase-03-videos/TD-02)_ — Decision **A (Presigned multipart, direct to storage)**, resumable via `ListParts`, checksum per part.
- **OQ-3** _(resolved_by phase-03-videos/TD-03)_ — Decision **A (Client `POST .../upload/complete`; the API verifies the parts against storage before assembling)**.
- **OQ-4** _(resolved_by phase-03-videos/TD-04)_ — Decision **A (Separate entrypoint in `nestjs-project`)**: same code and image, worker boots its own module via `createApplicationContext`, own Compose service. Libraries: `ffmpeg` (apt).
- **OQ-5** _(resolved_by phase-03-videos/TD-05)_ — Decision **A (`ffprobe` over presigned HTTP URL)**.
- **OQ-6** _(resolved_by phase-03-videos/TD-06)_ — Decision **A (`execFile` behind injectable runner)**.
- **OQ-7** _(resolved_by phase-03-videos/TD-07)_ — Decision **A (Presigned redirect; storage serves `206`)**, without the `VIDEO_STREAM_MODE` proxy switch.
- **OQ-8** _(resolved_by phase-03-videos/TD-08)_ — Decision **A (`302` + signed `attachment` disposition)**.
- **OQ-9** _(resolved_by phase-03-videos/TD-09)_ — Decision **B (`crypto` token + `UNIQUE` + `23505` retry)**.
- **OQ-10** _(resolved_by phase-03-videos/TD-10)_ — Decision **A (Four states)**: `draft`/`processing`/`ready`/`error`, deterministic vs. transient failures, reconciliation sweep.
- **OQ-11** _(resolved_by phase-03-videos/TD-11)_ — Decision **B (Two buckets)**, with the 2026-12-06 revision: keys `<channel-id>/<video-id>/...`, thumbnails bucket `GetObject`-only.
- **OQ-12** _(resolved_by phase-03-videos/TD-12)_ — Decision **A (AWS SDK v3, internal + public endpoints)**. Libraries: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`.
- **OQ-13** _(resolved_by phase-03-videos/TD-13)_ — Decision **A (S3-only against the Compose MinIO)**; closing SI updates `external-systems.md`.
- **OQ-14** _(resolved_by phase-03-videos/TD-14)_ — Decision **A (Open consumption, closed production; download authenticated)**.

_All decisions above were taken in the `/research` stage on 2026-12-06 (per `docs/desafio.txt`); TD-16 (storage retention) was added in the same stage and raised no issue._
