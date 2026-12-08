---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-08T10:20:20-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-08T10:18:44-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "TD-01 says the sweep closes the lost-job window; TD-10 2026-12-08 says it bounds it"
    resolved_by: phase-03-videos/TD-01
  - id: AMB-1
    status: resolved
    summary: "Which metadata 'extração de duração e metadados' must extract and persist"
    resolved_by: phase-03-videos/TD-06
  - id: AMB-2
    status: resolved
    summary: "Which frame becomes the thumbnail and how short/odd videos are handled"
    resolved_by: phase-03-videos/TD-06
  - id: AMB-3
    status: resolved
    summary: "Phase 04 boundary: public visibility of ready videos and delete/edit ops"
    resolved_by: phase-03-videos/TD-14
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

_None._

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

- **IC-1** _(resolved_by phase-03-videos/TD-01)_ — TD-01's claim that the sweep closes the lost-job window conflicted with TD-10's 2026-12-08 revision. Revision appended to TD-01 (2026-12-08): the window is now bounded by a visible failure — a lost job is recovered if the client retries `complete`, otherwise the sweep marks the video `error`/`PROCESSING_FAILED` after 30 min. Decision A unchanged.
- **AMB-1** _(resolved_by phase-03-videos/TD-06)_ — Metadata set fixed as nine typed columns, no raw-probe JSON: duration, width, height (display orientation, rotation applied), video codec, audio codec (null without audio), container format, real byte size, frame rate, bitrate. Failure reason stays in TD-10's `error_reason`; probe output goes to the worker log. Recorded as a revision of TD-06.
- **AMB-2** _(resolved_by phase-03-videos/TD-06)_ — Thumbnail frame at 10% of the probed duration; always inside the video, so no short-video special case; no black-frame detection. Recorded as a revision of TD-06.
- **AMB-3** _(resolved_by phase-03-videos/TD-14)_ — Phase 04 is outside this challenge. A `ready` video is watchable by anyone with its link (no listing in this phase); publication/visibility will be a separate field in Phase 04, never new `status` values (revision of TD-10). `DELETE /videos/:id` ships here (owner only, TD-16 prefix cleanup); editing video information is Phase 04; the title is supplied at `POST /videos` (revision of TD-14).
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
