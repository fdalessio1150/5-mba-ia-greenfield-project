---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 18
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-06T14:26:07-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-06T14:03:00-03:00"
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
    status: open
    summary: "No TD decides accepted input formats/codecs vs browser playback"
  - id: OQ-1
    status: open
    summary: "TD-01 pending — Queue Technology"
  - id: OQ-2
    status: open
    summary: "TD-02 pending — 10GB Upload Strategy"
  - id: OQ-3
    status: open
    summary: "TD-03 pending — How the API Learns the Upload Finished"
  - id: OQ-4
    status: open
    summary: "TD-04 pending — Worker Topology and FFmpeg Availability"
  - id: OQ-5
    status: open
    summary: "TD-05 pending — How the Worker Reads Video Bytes for Analysis"
  - id: OQ-6
    status: open
    summary: "TD-06 pending — FFmpeg Invocation Layer"
  - id: OQ-7
    status: open
    summary: "TD-07 pending — Streaming Delivery"
  - id: OQ-8
    status: open
    summary: "TD-08 pending — Download Delivery"
  - id: OQ-9
    status: open
    summary: "TD-09 pending — Unique Public URL Identifier"
  - id: OQ-10
    status: open
    summary: "TD-10 pending — Video Status Lifecycle and Failure Semantics"
  - id: OQ-11
    status: open
    summary: "TD-11 pending — Bucket and Key Organization"
  - id: OQ-12
    status: open
    summary: "TD-12 pending — S3 Client Library and Endpoint Configuration"
  - id: OQ-13
    status: open
    summary: "TD-13 pending — Storage Service Abstraction and Test Strategy"
  - id: OQ-14
    status: open
    summary: "TD-14 pending — Authorization Model for Video Endpoints"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1** — The capability "Processamento automático do vídeo após upload (extração de duração e metadados)" names duration explicitly but leaves "metadados" open. Nothing in scope or in the Decisions Index says which fields are extracted and persisted (e.g., width/height, codec, frame rate, bitrate, container, real byte size) or whether the raw probe output is kept. That set drives the Data Model columns and the processing tests, so `/plan-build` cannot derive them without asking. Explicit choice: fix the metadata set (first-class columns vs. a raw/semi-structured field) in `/plan-resolve`, recorded in the TD that owns processing output (TD-05/TD-06/TD-10).
- **AMB-2** — The capability "Geração automática de thumbnail a partir de um frame do vídeo" does not say which frame. It also leaves open the edge cases the choice implies: very short videos (shorter than the chosen offset), black or blank opening frames, and inputs without a video stream. Explicit choice: define the frame-selection rule and its fallback for short videos in `/plan-resolve`, and whether a missing video stream is a processing failure (ties to TD-10's failure semantics).
- **AMB-3** — Boundary with the neighbor "Fase 04 — Gerenciamento de Vídeos e Canal". Scope ends the lifecycle at "pronto" but does not say whether a `pronto` video is publicly watchable in this phase or only after a publication step that belongs to Phase 04 ("rascunho" is also the natural name of Phase 04's pre-publication state). Scope also does not say whether video removal or title/metadata editing ship here or in Phase 04. Explicit choice: state in `/plan-resolve` what Phase 03 exposes (readiness vs. publication, and which management operations, if any) and what is left to Phase 04, so the API Contracts and Authorization Matrix stop at the right edge.

### Missing Decisions

- **MD-1** — "Upload de vídeos com suporte a arquivos de até 10GB" and "Reprodução via streaming (sem necessidade de download completo)" together require a policy on which input formats/codecs are accepted and what is streamed. No TD in the Decisions Index decides whether the uploaded file is (a) accepted in any format and streamed as-is (browser playback not guaranteed, e.g. MKV or HEVC), (b) restricted at upload to browser-playable containers/codecs, or (c) transcoded by the worker into a playable rendition. The choice changes upload validation, worker work and storage. Explicit choice: run `/research phase-03-videos` (or record it via `/plan-resolve`) to add a TD covering accepted input formats and playback compatibility.

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

- **OQ-1** — TD-01 pending — Queue Technology. Resolution: fill the **Decision:** field of TD-01 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-2** — TD-02 pending — 10GB Upload Strategy. Resolution: fill the **Decision:** field of TD-02 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-3** — TD-03 pending — How the API Learns the Upload Finished. Resolution: fill the **Decision:** field of TD-03 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-4** — TD-04 pending — Worker Topology and FFmpeg Availability. Resolution: fill the **Decision:** field of TD-04 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-5** — TD-05 pending — How the Worker Reads Video Bytes for Analysis. Resolution: fill the **Decision:** field of TD-05 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-6** — TD-06 pending — FFmpeg Invocation Layer. Resolution: fill the **Decision:** field of TD-06 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-7** — TD-07 pending — Streaming Delivery. Resolution: fill the **Decision:** field of TD-07 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-8** — TD-08 pending — Download Delivery. Resolution: fill the **Decision:** field of TD-08 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-9** — TD-09 pending — Unique Public URL Identifier. Resolution: fill the **Decision:** field of TD-09 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-10** — TD-10 pending — Video Status Lifecycle and Failure Semantics. Resolution: fill the **Decision:** field of TD-10 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-11** — TD-11 pending — Bucket and Key Organization. Resolution: fill the **Decision:** field of TD-11 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-12** — TD-12 pending — S3 Client Library and Endpoint Configuration. Resolution: fill the **Decision:** field of TD-12 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-13** — TD-13 pending — Storage Service Abstraction and Test Strategy. Resolution: fill the **Decision:** field of TD-13 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-14** — TD-14 pending — Authorization Model for Video Endpoints. Resolution: fill the **Decision:** field of TD-14 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.

### UI Coverage Gaps

_None._ _(UI Inventory deferred — check not applicable.)_

## Resolved Issues

_No issues resolved yet._
