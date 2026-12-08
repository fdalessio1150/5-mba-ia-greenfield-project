---
libs:
  "@nestjs/bullmq":
    version: "^12.0.2"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-06T18:10:00-03:00"
  bullmq:
    version: "^6.7.13"
    context7_id: "/websites/bullmq_io"
    fetched_at: "2026-12-06T18:10:00-03:00"
  ffmpeg:
    version: "7:5.1.9-0+deb12u1 (apt, Debian 12 — base image node:25.6.0-slim)"
    context7_id: "/websites/ffmpeg_ffmpeg-all"
    fetched_at: "2026-12-06T18:10:00-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1185.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-06T18:10:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1185.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-06T18:10:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-08T10:18:44-03:00"
---

# phase-03-videos — Library References

Distilled docs for the libraries decided in this phase, pulled via Context7 on 2026-12-06. Versions are the latest published on npm at fetch time and are **not yet installed** — `nestjs-project/package.json` gains them in the SI that introduces each one. Re-fetch when the underlying TD changes.

**Version discrepancies flagged (CLAUDE.md "Library Documentation Lookup"):**

- **BullMQ** — Context7 has no version-indexed docs for 6.7.13; it served the current docs site. BullMQ 6.0.0 was released 2026-07-30 and 6.7.13 on 2026-12-06; the served pages include the v5→v6 migration guide, so they are taken as v6 docs. Re-check any API not shown below against `node_modules/bullmq` typings at install time.
- **@nestjs/bullmq** — Context7 has no version-indexed NestJS docs; the current docs were served. Peer range verified on npm instead (below).
- **FFmpeg** — the served reference is the current `ffmpeg-all` page (7.x/8.x series), while the apt candidate in the base image is **5.1.9**. Core flags used here (`ffprobe` JSON output, input `-ss`, `-frames:v`, `pipe:1`, HTTP `seekable`) exist in 5.1. The newer HTTP reconnect options (`reconnect_on_http_error`, `respect_retry_after`, `reconnect_max_retries`, `reconnect_delay_total_max`) must be confirmed with `ffmpeg -h protocol=http` inside the image before use; if absent, rely on the queue's retry (TD-10 transient failure) instead.

## @nestjs/bullmq

**Source:** `/nestjs/docs.nestjs.com` (Context7, High reputation) — `content/application/queues.md`. Maps to `phase-03-videos/TD-01` (A) and `TD-04` (worker entrypoint).

**Compatibility (npm, 2026-12-06, corrected during /implement SI-03.6):** use `@nestjs/bullmq@^11.0.5`. Its peers are `@nestjs/core` / `@nestjs/common` `^10 || ^11` and `bullmq` `^3 || ^4 || ^5 || ^6`, so it runs BullMQ 6 on the project's Nest 11, and it ships CommonJS. `12.x` (peers `^10 || ^11 || ^12`) is published as **ESM only** (`"type": "module"`, as is `@nestjs/bull-shared@12`), which the project's CommonJS Jest (ts-jest) cannot load. The earlier note claiming `11.0.5` capped `bullmq` at `^5` was wrong. Revisit 12.x when the project moves to Nest 12 or to ESM Jest.

### Root connection from ConfigService

```typescript
BullModule.forRootAsync({
  imports: [ConfigModule],
  useFactory: async (configService: ConfigService) => ({
    connection: {
      host: configService.get('QUEUE_HOST'), // Compose service name, never localhost
      port: configService.get('QUEUE_PORT'),
    },
  }),
  inject: [ConfigService],
});
```

`useExisting` / `useClass` (implementing `SharedBullConfigurationFactory.createSharedConfiguration()`) are also supported. Queues are registered with `BullModule.registerQueue({ name })`.

### Producer

```typescript
@Injectable()
export class AudioService {
  constructor(@InjectQueue('audio') private audioQueue: Queue) {}
}
```

The name passed to `@InjectQueue()` must match `registerQueue()`.

### Consumer (worker side)

```typescript
import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import type { Job } from 'bullmq';

@Processor('invoices')
export class InvoiceProcessor extends WorkerHost {
  constructor(private readonly renderer: InvoiceRenderer) {
    super();
  }

  async process(job: Job<{ orderId: string }>) {
    await this.renderer.render(job.data.orderId);
  }

  @OnWorkerEvent('active')
  onActive(job: Job) { /* ... */ }
}
```

- The consumer extends `WorkerHost` and implements `process()`; constructor injection requires `super()`.
- Worker event listeners (`@OnWorkerEvent('failed' | 'completed' | 'active' | ...)`) must live inside the `@Processor()` class. TD-10's terminal-failure listener is an `@OnWorkerEvent('failed')` handler that logs without rethrowing.
- TD-04: only the worker entrypoint (`createApplicationContext`) imports the module that declares the `@Processor`; the API imports only the queue registration (producer), so the API process does not consume jobs.

## bullmq

**Source:** `/websites/bullmq_io` (Context7, High reputation) — docs.bullmq.io. Maps to `phase-03-videos/TD-01` (A), `TD-03` (idempotent enqueue), `TD-10` (retry semantics).

**v5 → v6 breaking change seen in the served guide:** `Queue.resume()` is now asynchronous and must be awaited. BullMQ 6 also lists `pg`, `redis`, `ioredis` and `bullmq-otel` as **optional** peers (npm `peerDependenciesMeta`); this phase uses the Redis backend per TD-01. Because the peer is optional, npm does not install it: add `ioredis` as a direct dependency, otherwise creating a `Queue` from connection options throws "BullMQ could not load the optional 'ioredis' package". Use `ioredis@^5` (5.11.1): it satisfies BullMQ's `>=5.0.0` and TypeORM 0.3.28's optional peer `^5.0.4`, which conflicts with `ioredis@6` (corrected during /implement SI-03.6).

### Retry with exponential backoff

```typescript
await queue.add('process-video', data, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1000 }, // 1s, 2s, 4s
});
```

Without `attempts` a failed job is not retried; without `backoff` it is retried immediately. Delay formula: `2 ^ (attempts - 1) * delay`.

### Skip retries for deterministic failures (TD-10 i)

```typescript
import { UnrecoverableError } from 'bullmq';
throw new UnrecoverableError('UNSUPPORTED_FORMAT');
```

Throwing `UnrecoverableError` moves the job straight to failed, overriding `attempts`. Transient errors are rethrown as ordinary errors so the queue retries.

### Custom job id = idempotent enqueue (TD-03, TD-10 iv)

```typescript
await queue.add('process-video', data, { jobId: video.id });
```

The id must be unique within the queue; adding a job with an existing id **is ignored**. Custom ids must not contain `:` and must not consist only of digits (a UUID qualifies).

### Retention

```typescript
await queue.add('process-video', data, { removeOnComplete: true, removeOnFail: 1000 });
```

Caution: once a job is removed, the same `jobId` can be added again — the reconciliation sweep's re-enqueue relies on the row status, not on the job's presence.

### Connections

- Workers need ioredis `maxRetriesPerRequest: null`; BullMQ sets it by default when it creates the connection, and warns if a passed-in connection overrides it.
- A worker creates an extra blocking connection internally.

## ffmpeg / ffprobe (system binary)

**Source:** `/websites/ffmpeg_ffmpeg-all` (Context7, High reputation) — ffmpeg.org/ffmpeg-all.html. Maps to `phase-03-videos/TD-04` (apt in `Dockerfile.dev`), `TD-05` (probe over presigned URL), `TD-06` (`execFile` runner + revisions), `TD-15` (allowlist).

**Install:** add `ffmpeg` to the existing `apt install` line of `nestjs-project/Dockerfile.dev` (base `node:25.6.0-slim`, Debian 12.13). Candidate observed on 2026-12-06: `7:5.1.9-0+deb12u1`. Record the `ffmpeg -version` output in `progress.md` when the SI lands.

### Seeking (thumbnail at 10% of duration — TD-06 revision)

`-ss position` used as an **input** option (before `-i`) seeks the input to the closest seek point before `position`; when transcoding with `-accurate_seek` (default) the gap is decoded and discarded, so the frame is exact. Used as an output option it decodes and discards until the position — slower over HTTP. Use it as an input option. `position` follows the time-duration syntax (seconds as a decimal number are valid).

### Output to stdout

`pipe:1` (or `pipe:`) writes to stdout, so the thumbnail can be streamed to storage without a temp file. Some formats (typically MOV) need a seekable output and fail on a pipe; a single JPEG frame does not.

### HTTP protocol options relevant to TD-05

| Option | Meaning |
|---|---|
| `seekable` | `-1` autodetect (default), `1` force seekable, `0` not seekable. Presigned MinIO/S3 URLs support Range, so autodetect succeeds. |
| `reconnect` | Reconnect automatically when disconnected before EOF. |
| `reconnect_on_network_error` | Reconnect on TCP/TLS errors during connect. |
| `reconnect_delay_max` | Max delay (s) before giving up reconnecting. |
| `short_seek_size` / `request_size` / `initial_request_size` | Tune ranged reads; `initial_request_size` helps MOV/MP4 header parsing with frequent seeks. |
| `reconnect_on_http_error`, `reconnect_max_retries`, `reconnect_delay_total_max`, `respect_retry_after` | Present in current docs; **confirm availability in 5.1** (see discrepancy note). |

The JSON probe uses `ffprobe -v error -print_format json -show_format -show_streams <url>`; `format.format_name`, `format.duration`, `format.size`, `format.bit_rate`, and per-stream `codec_type`, `codec_name`, `width`, `height`, `avg_frame_rate` and the display-matrix rotation side data feed the nine columns of the TD-06 revision.

## @aws-sdk/client-s3

**Source:** `/aws/aws-sdk-js-v3` (Context7, High reputation). Maps to `phase-03-videos/TD-02`, `TD-03`, `TD-11`, `TD-12`, `TD-13`, `TD-16`.

### Client against MinIO

```typescript
const client = new S3Client({
  endpoint: 'http://minio:9000', // Compose service name (internal endpoint, TD-12)
  forcePathStyle: true,          // bucket in the path, required for MinIO
  region: 'us-east-1',
  credentials: { accessKeyId, secretAccessKey },
});
```

TD-12 requires two clients/configs: the **internal** endpoint for server-side calls and the **public** endpoint used only when signing URLs that clients outside the network fetch.

### Commands this phase uses

- `CreateMultipartUploadCommand` → `UploadId` (TD-02).
- `UploadPartCommand` input accepts `ContentLength`, `ContentMD5`, `ChecksumAlgorithm` (`CRC32`, `CRC32C`, `SHA1`, `SHA256`, `CRC64NVME`, ...) and the matching `Checksum*` value. For general-purpose buckets S3 checks `Content-MD5` against the part and returns an error on mismatch.
- `ListPartsCommand` → paginated (`IsTruncated`, `NextPartNumberMarker`); used for resume and for verification at `complete` (TD-02/TD-03).
- `CompleteMultipartUploadCommand` with the part list (`PartNumber`, `ETag`) built from `ListParts`; `AbortMultipartUploadCommand` for the sweep.
- `HeadObjectCommand` → `ContentLength` (real assembled size, TD-03).
- `GetObjectCommand` — response-header overrides (`ResponseContentDisposition`, `ResponseContentType`, ...) **require a signed request** (presigned URL or Authorization header); they cannot be used anonymously (TD-08).
- `DeleteObjectCommand` / `ListObjectsV2Command` (prefix) + `DeleteObjectsCommand` for prefix removal (TD-16).

## @aws-sdk/s3-request-presigner

**Source:** `/aws/aws-sdk-js-v3` — `packages/s3-request-presigner`. Maps to `phase-03-videos/TD-02`, `TD-05`, `TD-07`, `TD-08`.

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
const url = await getSignedUrl(client, new GetObjectCommand(params), { expiresIn: 3600 });
```

- `expiresIn` defaults to **900 seconds** when omitted.
- Works for any command, including `UploadPartCommand` and `GetObjectCommand`.
- **Integrity caveat for presigned parts (TD-02):** the presigner sets `X-Amz-Content-Sha256: UNSIGNED-PAYLOAD` and treats `content-type` as unsignable, so the body is **not** covered by the signature. Part integrity must come from a `Content-MD5` or `x-amz-checksum-*` header sent with the `PUT`.
- To force a signed `x-amz-*` header (e.g. `x-amz-checksum-sha256`) to be present on the request, pass it in `unhoistableHeaders` in the `getSignedUrl` options; the client must then send exactly that header.
