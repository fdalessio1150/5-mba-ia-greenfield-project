> Part of the `testing-guide-nestjs-project` skill (see `../SKILL.md`).

# External System Strategies

How each external system is handled in tests. These strategies were confirmed with the team.

---

## PostgreSQL — Real (Docker)

**Strategy:** Real database via the Docker `db` service (already in `compose.yaml`).

**Connection config for tests:**
```typescript
{
  type: 'postgres',
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? 'streamtube',
  password: process.env.DB_PASSWORD ?? 'streamtube',
  database: process.env.DB_DATABASE ?? 'streamtube',
  synchronize: true, // auto-create tables in test setup
}
```

**Test isolation:**
- Use `dataSource.query('DELETE FROM "table_name"')` to clean tables between tests
- Do NOT use `repository.delete({})` — throws `Empty criteria(s) are not allowed`
- Alternative: `repository.clear()` (truncates the table)
- For complex foreign key chains, delete in reverse dependency order or use `TRUNCATE ... CASCADE`
- Use `beforeEach` for cleanup to ensure each test starts with a clean state

**Entity setup:**
- Use `synchronize: true` in test DataSource to auto-create tables from entities
- For integration tests, import only the entities needed by the test — not all entities
- For E2E tests, import `AppModule` which includes all entities via their domain modules

---

## Object Storage — Real MinIO (Docker)

**Strategy:** the real `StorageService` against the Compose `minio` service (S3-compatible API). S3 in production. There is no local-filesystem driver and no storage mock in integration or e2e tests.

**Why not a local filesystem adapter:** `docs/desafio.txt` requires real object storage running in Compose, and it prevails over this skill (`phase-03-videos/TD-13`). The behaviour under test — multipart upload, presigned URLs signed for a given host, `Content-MD5` checks, prefix deletes — only exists in an S3-compatible server, so a filesystem adapter would test something else.

**Helpers (`src/test/storage.ts`):**
- `createTestStorageService(overrides?)` builds a `StorageService` from `storageConfig()` (env from `.env`: `STORAGE_ENDPOINT=http://minio:9000`, buckets `videos` and `thumbnails`, created by `minio-init`)
- `uniqueTestPrefix()` returns `test-<uuid>/`; each test writes only under its own prefix, so suites never collide on keys
- `cleanupTestPrefix(storage, prefix)` deletes that prefix in both buckets
- `putPart(url, bytes)` does the client's `PUT` of one part to a presigned URL
- Media fixtures (`src/test/media-fixtures.ts`) generate real MP4/JPEG bytes with the `ffmpeg` of the dev image

**Integration test:**
```typescript
import {
  cleanupTestPrefix,
  createTestStorageService,
  uniqueTestPrefix,
} from '../test/storage';

describe('StorageService (integration, Compose MinIO)', () => {
  const storage = createTestStorageService();
  let prefix: string;

  beforeEach(() => {
    prefix = uniqueTestPrefix();
  });

  afterEach(async () => {
    await cleanupTestPrefix(storage, prefix);
  });

  it('should store an object and report its size', async () => {
    const key = `${prefix}original`;
    await storage.putObject(storage.videosBucket, key, Buffer.from('abc'), 'video/mp4');

    expect(await storage.headObject(storage.videosBucket, key)).toBe(3);
  });
});
```

**Key points:**
- Use the Compose service name as host (`minio`), never `localhost` — the tests run inside the `nestjs-api` container
- A presigned URL is signed for its host: sign with the endpoint the caller will use
- To make a storage call fail in one test, `jest.spyOn` the method and restore it in the test; never replace the client

---

## Message Queue — Real Redis + BullMQ (Docker)

**Strategy:** BullMQ (`@nestjs/bullmq`) against the Compose `redis` service. The queue is `videos`; its jobs are `process-video`, `cleanup-video` and `reconcile-videos` (`src/video-jobs/video-jobs.constants.ts`).

**Isolation from the running worker:** the Compose `nestjs-worker` consumes the same Redis. `src/test/setup-env.ts` (a Jest `setupFiles` entry in every config) sets `QUEUE_PREFIX=test`; the worker uses the default prefix `bull`, so it never takes a job a test enqueues. Inside a suite, call `queue.obliterate({ force: true })` in `beforeEach`, and in `afterAll` **before** closing the module (after close the connection is gone).

**Producer test:**
```typescript
const module = await Test.createTestingModule({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [queueConfig, videoConfig] }),
    QueueModule,
    VideoJobsModule,
  ],
}).compile();
const producer = module.get(VideoJobsProducer);
const queue = module.get<Queue>(getQueueToken(VIDEOS_QUEUE));

it('should enqueue process-video with the video id as job id', async () => {
  await producer.enqueueProcess(videoId);

  const [job] = await queue.getJobs();
  expect(job.id).toBe(videoId);
  expect(job.data).toEqual({ videoId });
});
```

**Consumer tests:**
- The processor (`src/worker/video-jobs.processor.ts`) routes each job to a service; unit-test the routing and the retry/`UnrecoverableError` decisions with the services mocked
- The services it calls (`VideoProcessingService`, `VideoCleanupService`, `VideoReconciliationService`) get integration tests that call them directly with real DB, MinIO and ffmpeg — no queue in the way
- One pipeline test (`src/worker/video-pipeline.integration-spec.ts`) boots `WorkerModule`, enqueues real jobs and waits for completion through `QueueEvents` — never `sleep`
- To check behaviour after a job failed for good, run a throwaway `Worker` with the same `prefix` that rejects with `UnrecoverableError`

---

## Email — Mailpit (Real SMTP Capture)

**Strategy:** Mailpit — a local SMTP server that captures all emails for inspection via its API. No emails are actually delivered.

**Setup:**
- Add Mailpit to `compose.yaml`:
```yaml
mailpit:
  image: axllent/mailpit
  ports:
    - "1025:1025"   # SMTP
    - "8025:8025"   # Web UI / API
```

**NestJS configuration:**
```typescript
// In mail module or config
{
  transport: {
    host: process.env.SMTP_HOST ?? 'localhost',
    port: Number(process.env.SMTP_PORT ?? 1025),
  },
}
```

**Integration test:**
```typescript
describe('MailService (integration)', () => {
  beforeEach(async () => {
    // Clear all captured emails via Mailpit API
    await fetch('http://localhost:8025/api/v1/messages', { method: 'DELETE' });
  });

  it('should send confirmation email', async () => {
    await mailService.sendConfirmation('user@test.com', 'token-123');

    // Query Mailpit API for captured emails
    const response = await fetch('http://localhost:8025/api/v1/messages');
    const data = await response.json();

    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].To[0].Address).toBe('user@test.com');
    expect(data.messages[0].Subject).toContain('confirm');
  });
});
```

**Key points:**
- Mailpit captures ALL emails — no mocking, no side effects
- Use Mailpit's REST API (`http://localhost:8025/api/v1/messages`) to inspect sent emails
- Clear captured emails in `beforeEach` to ensure test isolation
- Web UI at `http://localhost:8025` for manual debugging
- Tests the full SMTP transport path — if the SMTP config is wrong, the test fails
