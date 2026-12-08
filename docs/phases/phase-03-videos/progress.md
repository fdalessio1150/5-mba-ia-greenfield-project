# phase-03-videos — Progress

**Status:** completed
**SIs:** 19/19 completed

### SI-03.1 — Infra: MinIO, Redis, FFmpeg e configuração
- **Status:** completed
- **Tests:** 8 passing (`env.validation.integration-spec.ts`); `tsc --noEmit` clean
- **Observations:**
  - As imagens oficiais `minio/minio` e `minio/mc` não estão mais publicadas (Docker Hub e quay.io negam o pull; a MinIO distribui a edição comunitária só como fonte). Por decisão do usuário, o Compose usa `cgr.dev/chainguard/minio` e `cgr.dev/chainguard/minio-client:latest-dev` (MinIO compilado do fonte, RELEASE.2026-11-23), fixados por digest porque o plano gratuito só oferece `latest`. O TD-13 (MinIO do Compose) continua válido; o motivo está comentado no `compose.yaml` e vai para o CLAUDE.md na SI-03.18.
  - A imagem do servidor não tem shell nem curl, então não há healthcheck nela; o `minio-init` (`docker/minio/init.sh`) tenta `mc alias set` em loop até o servidor responder, e a API depende do `minio-init` concluído.
  - A policy anônima de `thumbnails` é um JSON próprio (`docker/minio/thumbnails-policy.json`) só com `s3:GetObject`; verificado: objeto conhecido em `thumbnails` → 200, listagem de `thumbnails` → 403, objeto em `videos` → 403.
  - `ffmpeg -version` no container: `5.1.9-0+deb12u1`.
  - Versões instaladas: `@nestjs/bullmq` 12.0.2, `bullmq` 6.7.13, `@aws-sdk/client-s3` 3.1185.0, `@aws-sdk/s3-request-presigner` 3.1185.0.
  - `STORAGE_ACCESS_KEY`/`STORAGE_SECRET_KEY` são obrigatórias no Joi (credenciais sem default, como `DB_USERNAME`/`DB_PASSWORD`); todas as demais variáveis novas têm default.

### SI-03.2 — StorageModule: cliente S3 com endpoints interno e público
- **Status:** completed
- **Tests:** 10 passing (1 unit `storage.module.spec.ts` + 9 integration `storage.service.integration-spec.ts` contra o MinIO do Compose); `tsc --noEmit` e eslint limpos
- **Observations:**
  - Os dois clientes S3 usam `requestChecksumCalculation`/`responseChecksumValidation: 'WHEN_REQUIRED'`. Com o default do SDK (`WHEN_SUPPORTED`) um checksum CRC32 seria assinado na URL de parte, conflitando com o `Content-MD5` por parte do cliente (TD-02). O teste de `BadDigest` confirma que o MinIO confere o MD5.
  - O helper `src/test/storage.ts` monta o `StorageService` com `new` sobre `storageConfig()` (com override opcional), para o teste do endpoint público fictício; também expõe `uniqueTestPrefix`/`cleanupTestPrefix`/`putPart`/`contentMd5`, reusados pelos SIs seguintes.
  - `npm run test:integration -- <arquivo>` não filtra um arquivo só (o `--testRegex` do script engole o caminho); para rodar um arquivo isolado usar `npx jest --runInBand <arquivo>`. Fora do escopo deste SI.
  - O context7 serve a documentação "current" do AWS SDK v3, não a 3.1185.0 instalada; as opções usadas (`forcePathStyle`, checksum `WHEN_REQUIRED`, `getSignedUrl`) existem na versão instalada (tsc limpo).

### SI-03.3 — Entidade Video e migration CreateVideos
- **Status:** completed
- **Tests:** 10 passing (7 integration `video.entity.integration-spec.ts` + 3 em `migrations.integration-spec.ts`); suíte unit+integration completa 26/26 suites, 166 testes; e2e 52/52; `tsc --noEmit` limpo; eslint sem erros (23 warnings antigos `no-unsafe-argument` em `auth.service*.spec.ts`)
- **Observations:**
  - Migration gerada pelo CLI (`migration:generate`), como manda `typeorm-migrations.md`, em vez de escrita à mão. CHECK, unique e índices têm nome fixo no entity (`@Check`/`@Unique`/`@Index`), então o `synchronize` dos testes de integração e a migration produzem o mesmo schema.
  - O lado inverso `Channel.videos` obriga todo DataSource que carrega `Channel` a carregar `Video`: `Video` foi adicionado ao `ALL_ENTITIES` das 10 suítes existentes, e `cleanAllTables` passou a apagar `videos` primeiro (FK para `channels`).
  - Pelo mesmo motivo, a aplicação (`autoLoadEntities`) precisa de `Video` registrado: criado `src/videos/videos.module.ts` mínimo (só `TypeOrmModule.forFeature([Video])`) e registrado no `AppModule`; o SI-03.4 completa o módulo (`StorageModule`, `ChannelsModule`, service, controller).
  - O teste de migration que revertia a última migration agora confere a remoção de `videos` (antes conferia as tabelas de token, que deixaram de ser a última migration).
  - Transformer `bigint`/`numeric` → `number` em `src/database/numeric.transformer.ts` (reutilizável fora de vídeos).
  - Banco de dev migrado: `migration:run` → `migration:revert` → `migration:run` sem erro.

### SI-03.4 — Endpoint POST /videos (pré-cadastro + início do upload)
- **Status:** completed
- **Tests:** 20 passing (unit: 2 `public-id.spec.ts` + 9 `videos.service.spec.ts` + 1 `videos.module.spec.ts`; integration: 2 `videos.service.integration-spec.ts` + 2 `findByUserId` em `channels.service.integration-spec.ts`; e2e: 4 `test/videos-create.e2e-spec.ts`); e2e completo 56/56; `tsc --noEmit` e eslint limpos (1 correção: acesso `any` em mock no spec unitário)
- **Observations:**
  - `isPgUniqueViolationOnColumn` era privada em `channels.service.ts`; extraída para `src/database/pg-errors.ts` e reusada por `ChannelsService` e `VideosService` (evita duplicar a função).
  - Helper e2e compartilhado `test/support/e2e-app.ts` (`createE2eApp`, `registerConfirmAndLogin` devolvendo token + ids de usuário e canal, `cleanupVideoStorage` que aborta multiparts abertos e apaga os prefixos dos canais) para os 8 specs de vídeo. O `test/auth.e2e-spec.ts` mantém a cópia local dele — unificar é tarefa separada.
  - O setup do spec `videos-create.plan.md` cita `obliterate` da fila `videos`; a fila só existe a partir do SI-03.6, então o passo entra nos specs quando ela existir.
  - O limite de 10 GiB do DTO usa a constante `VIDEO_MAX_SIZE_BYTES` (decorator é estático, como o plano pede: `@Max(10737418240)`); a variável `VIDEO_MAX_SIZE_BYTES` do config não é consultada pela validação.
  - Usuário sem canal lança `Error` (500): é invariante quebrada, já que todo usuário ganha canal no cadastro; o plano não define código de domínio para isso.

### SI-03.5 — Endpoint GET /videos/:public_id/upload (retomada do upload)
- **Status:** completed
- **Tests:** 14 passing (unit: 7 `getUploadState` em `videos.service.spec.ts`; integration: 2 em `videos.service.integration-spec.ts`; e2e: 5 `test/videos-upload-state.e2e-spec.ts`); `src/videos` 30/30; e2e completo 61/61 após a correção; `tsc --noEmit` e eslint limpos
- **Observations:**
  - `@Throttle({ default: { limit: 60, ttl: 60000 } })` confirmado no context7 e no `.d.ts` do `@nestjs/throttler` 6.5.0 instalado.
  - A regra "tamanho da parte conforme o plano" ficou em `src/videos/upload-plan.ts` (`expectedPartSize`, `classifyParts`), para o `complete` do SI-03.7 conferir as partes com a mesma regra.
  - `signPartUrls` passou a receber a lista de números de parte (no SI-03.4 recebia a contagem), para servir à criação e à retomada.
  - 1 correção (tentativa 1/3): o e2e afirmava que a URL reemitida da parte 3 era diferente da original, mas uma URL pré-assinada é determinística e o `X-Amz-Date` tem precisão de segundo — assinada no mesmo segundo, sai idêntica. A asserção foi removida; o que o spec exige (a URL nova é aceita pelo storage) segue coberto pelo `PUT` do passo 3.
  - O teste de integração do serviço passou a usar partes de 5 MiB (override do `videoConfig`), para uploads reais pequenos; o teste de criação do SI-03.4 agora espera 29 partes para 150 MB.

### SI-03.6 — Fila de vídeos: conexão BullMQ e produtor de jobs
- **Status:** completed
- **Tests:** 7 passing (6 integration `video-jobs.producer.integration-spec.ts` contra o Redis do Compose + 1 `video-jobs.module.spec.ts`); suíte unit+integration completa 32/32 suites, 198 testes; e2e 61/61; Jest sai limpo (sem open handles); `tsc --noEmit`, `npm run lint` (0 erros; 23 warnings antigos `no-unsafe-argument` em auth) e `npm run build` limpos
- **Observations:**
  - **Versão do `@nestjs/bullmq` trocada (decisão do usuário):** a 12.x do plano é publicada só como ESM (`"type": "module"`, assim como `@nestjs/bull-shared@12`) e o Jest do projeto (CJS, ts-jest) não carrega — quebrava toda suíte que importa o `AppModule`. Fixado `@nestjs/bullmq@^11.0.5` (CJS), que aceita `bullmq ^6` e Nest `^10 || ^11`. A nota do `library-refs.md` dizendo que a 11.0.5 limitava o `bullmq` a `^5` estava errada e foi corrigida.
  - **`ioredis` adicionado como dependência direta:** no BullMQ 6 ele é peer opcional, então o npm não instala e criar uma `Queue` falha. Usado `ioredis@^5.11.1`, que atende o `>=5` do BullMQ e o peer opcional `^5.0.4` do TypeORM 0.3.28 (a 6.x conflita). Registrado no `library-refs.md`.
  - `VideoJobsModule` já é importado pelo `VideosModule` (o SI-03.7 usa o produtor), para a API registrar a fila `videos` e conectar ao `redis`. Por isso os testes que compilam o `VideosModule` passaram a importar `QueueModule`, e os e2e de vídeo ganharam o `obliterate` da fila no `beforeEach`, como os specs pedem.
  - Nenhum `@Processor`/`Worker` no código da API; o único `new Worker` é o do teste de integração, que falha um job de propósito (com `UnrecoverableError`) para testar o `requeue`.
  - O `requeue` trata `active` como pendente (o BullMQ não remove job travado) e não chama `remove` se o job sumiu entre a leitura e o estado (`unknown`).
  - O `npm run lint --fix` só reformatou uma linha de `src/config/env.validation.integration-spec.ts` (do SI-03.1), sem mudança de comportamento.

### SI-03.7 — Endpoint POST /videos/:public_id/upload/complete
- **Status:** completed
- **Tests:** 16 passing (unit: 9 `completeUpload` em `videos.service.spec.ts`; integration: 1 em `videos.service.integration-spec.ts` com upload real de 2 partes, DB + MinIO + Redis; e2e: 6 `test/videos-upload-complete.e2e-spec.ts`, rodado 3 vezes seguidas por causa do teste de concorrência); unit+integration 32/32 suites, 208 testes; e2e 6/6 suites, 67 testes; `tsc --noEmit` e eslint limpos; sem nenhuma correção
- **Observations:**
  - **Chamadas simultâneas (AC #6):** o `UPDATE … WHERE status = 'draft'` garante um único enfileiramento, mas a segunda chamada pode chegar ao storage depois que a primeira já montou o arquivo, e aí o multipart não existe mais (`NoSuchUpload`). Nesse caso a chamada confere com `HeadObject` se o objeto já está montado e segue para a transição condicional; quem perde a transição responde `202` com o status atual. Se o multipart sumiu e o objeto também não existe (upload abortado), o erro original é propagado.
  - **Ordem no `UPLOAD_SIZE_MISMATCH`:** primeiro grava `status = 'error'` com o motivo (condicional em `draft`), depois apaga o original e por fim zera `storage_key`. Se o delete falhar, a linha fica em `error` com `storage_key` preenchido e motivo determinístico, que é exatamente o que a varredura (passo 3, SI-03.17) apaga.
  - Os helpers de erro do storage (`hasStorageErrorName`, `isNoSuchUpload`) saíram do `StorageService` para `src/storage/storage-errors.ts`, para o `VideosService` reconhecer `NoSuchUpload` sem duplicar a lógica.
  - O `VideoJobsModule` já estava importado no `VideosModule` desde o SI-03.6; este SI só passou a injetar o `VideoJobsProducer` no serviço.

### SI-03.8 — Análise de mídia: runner FFmpeg, parser do ffprobe e allowlist
- **Status:** completed
- **Tests:** 48 passing (unit: 16 `probe-parser.spec.ts`, 15 `format-allowlist.spec.ts`, 10 `processing-failure.spec.ts`; integration: 7 `media-probe.service.integration-spec.ts` com ffmpeg real + MinIO, clipes gerados no `beforeAll`); unit+integration 36/36 suites, 256 testes; `tsc --noEmit` e eslint limpos; sem nenhuma correção
- **Observations:**
  - **Opções HTTP conferidas no ffmpeg 5.1.9 do container** (`ffmpeg -h protocol=http`): existem `reconnect`, `reconnect_on_network_error`, `reconnect_on_http_error`, `reconnect_streamed` e `reconnect_delay_max`; **não** existem `reconnect_max_retries`, `reconnect_delay_total_max` nem `respect_retry_after` (só nas docs 7.x/8.x). Usadas: `-reconnect 1 -reconnect_on_network_error 1 -reconnect_on_http_error 5xx -reconnect_delay_max 10`; o teto total segue sendo o timeout do runner (2 min).
  - **Rotação no 5.1:** o ffprobe expõe `side_data_list[].rotation` (90 para `-metadata:s:v:0 rotate=90`); o parser também lê a tag legada `rotate` e troca largura/altura para ±90/270.
  - **Classificador baseado no `stderr` real do 5.1:** "Invalid data found when processing input" / "moov atom not found" → `CORRUPT_FILE` determinístico; "Server returned …", "Connection refused/reset/timed out", "Failed to resolve hostname", "Network is unreachable" e timeout → `PROCESSING_FAILED` transitório. Sinais de rede vencem sinais de arquivo corrompido quando aparecem juntos. Um 403 (URL expirada) e um 404 contam como transitórios, conservando o original.
  - **MOV x MP4:** o ffprobe dá o mesmo `format_name` (`mov,mp4,m4a,3gp,3g2,mj2`) para os dois; a allowlist recusa MOV pelo `major_brand` `qt`. Já WebM e Matroska também compartilham `format_name` (`matroska,webm`) e não são distinguidos — um MKV com VP8/VP9 + Opus/Vorbis passaria; os codecs continuam restritos.
  - `MediaProbeService` converte `FfmpegExecutionError` em `VideoProcessingFailure` classificada, e um `extractFrame` sem bytes vira `CORRUPT_FILE` (catálogo: "no frame can be extracted"). O `VideoProcessingModule` fica para o SI-03.9, como no plano.

### SI-03.9 — Serviço de processamento: metadados, thumbnail e estados finais
- **Status:** completed
- **Tests:** 16 unit (`video-processing.service.spec.ts`) + 6 integration (`video-processing.service.integration-spec.ts`, DB + MinIO + ffmpeg real) + 1 module compilation (`video-processing.module.spec.ts`); full suites green (unit 279, integration 127, e2e 67); `tsc --noEmit` clean; lint 0 errors (23 warnings pre-existing in `src/auth`)
- **Observations:**
  - Storage key builders (`videoStoragePrefix`, `originalStorageKey`, `thumbnailStorageKey`) moved to `src/videos/video-storage-keys.ts` so the API service and the processing service share one source; `videos.service.ts` now imports `originalStorageKey` from there.
  - New test helper `src/test/media-fixtures.ts` generates a 3 s 320×240 H.264/AAC MP4 with ffmpeg (lavfi) in a temp dir — reused by later worker/e2e SIs.
  - `markFailed` catches and logs (no rethrow) only the deletion of the original after a deterministic failure: it runs in worker context (`.claude/rules/nestjs-services.md` background exception), the video is already `error` and `storage_key` stays set so the sweep (SI-03.17) retries the delete.
  - `VideoProcessingModule` is not registered in `AppModule` — it is wired only by the worker entry point in SI-03.10.
  - Mid-processing delete is covered by a spy on `putObject` that restores itself, performs the real upload and soft-deletes the row; the conditional update then matches nothing and the thumbnail is removed.

### SI-03.10 — Worker: entrypoint, processor da fila e serviço no Compose
- **Status:** completed
- **Tests:** 11 unit (`video-jobs.processor.spec.ts`) + 1 module compilation (`worker.module.spec.ts`) + 2 integration (`video-pipeline.integration-spec.ts`, WorkerModule in-process with DB + MinIO + Redis + ffmpeg, settled via `QueueEvents`) + 1 unit for stderr redaction (`processing-failure.spec.ts`); full suites green (unit 165, integration 129, e2e 67) with the Compose `nestjs-worker` running; `tsc --noEmit` clean; lint 0 errors (23 warnings pre-existing in `src/auth`); `npm run build` emits `dist/main.js` and `dist/worker.main.js`
- **Observations:**
  - **Test isolation from the Compose worker (user decision):** tests and dev share Postgres and Redis, so the always-on `nestjs-worker` would take the jobs the suites enqueue. New `QUEUE_PREFIX` (default `bull`, validated by Joi, in `.env.example`) passed to `BullModule.forRootAsync`; `src/test/setup-env.ts` forces `QUEUE_PREFIX=test` in the unit/integration and e2e Jest configs (`@nestjs/config` never overrides a variable already set). Verified: during the full e2e run the Compose worker logged no job.
  - `ConfigModule.forRoot` options and the TypeORM connection factory were extracted to `src/config/config-module.options.ts` and `src/database/typeorm-options.ts`, so `AppModule` and `WorkerModule` share one source (refactor of `AppModule`, no behavior change).
  - `WorkerModule` registers `TypeOrmModule.forFeature([Channel, User])`: with `autoLoadEntities` the worker only sees `Video`, whose relation graph (Video → Channel ↔ User) must be known for the metadata to build.
  - Concurrency: `@Processor` options are evaluated at import time, before `.env` is loaded, so `VIDEO_WORKER_CONCURRENCY` is applied in `onApplicationBootstrap` (`worker.concurrency = …`, supported at runtime by BullMQ) instead of the decorator literal in the plan.
  - Errors outside ffprobe/ffmpeg (storage, database) are classified as transient `PROCESSING_FAILED`, per the Error Catalog ("recognized network/storage errors"); `UNKNOWN_PROCESSING_ERROR` stays reserved for unrecognized ffprobe/ffmpeg failures. The `UnrecoverableError` of a deterministic failure carries the classified failure as `cause`, so the `failed` log line still has reason and stderr.
  - **Security fix in SI-03.8 code:** ffprobe echoes its input URL in stderr, so the presigned query string (a bearer credential) reached the worker log and the `failedReason` kept in Redis. `FfmpegExecutionError` now redacts URL query strings (`redactUrlQueries`), with a unit test.
  - The `cleanup-video` and `reconcile-videos` job names fall into the unknown-job branch (`UnrecoverableError`) until SI-03.15 and SI-03.17 add their handlers.
  - The 3-attempt transient paths (`PROCESSING_FAILED`, `UNKNOWN_PROCESSING_ERROR`) are covered by the unit tests; the plan's integration test covers only `ready` and `CORRUPT_FILE`.
  - Acceptance checked by hand against the Compose worker (dev DB, default prefix, throwaway script, data removed afterwards): valid MP4 → `ready` with thumbnail; random bytes → `error`/`CORRUPT_FILE` after 1 attempt with the original deleted; container has no published port.

### SI-03.11 — Endpoint GET /videos/:public_id/status
- **Status:** completed
- **Tests:** 3 integration (`videos.service.integration-spec.ts` → `getStatus`: error reason, other channel, deleted) + 4 e2e (`test/videos-status.e2e-spec.ts`, scenarios 1.1–1.4 of `specs/videos-status.plan.md`); full suites green (unit 165, integration 132, e2e 71); `tsc --noEmit` clean; lint 0 errors (23 warnings pre-existing in `src/auth`)
- **Observations:**
  - New `VideoStatusResponseDto` (`status` and `error_reason` typed by the enums of `video.constants.ts`); the route also documents `429` in OpenAPI.
  - The integration test for a deleted video aborts its multipart upload before the soft delete, because the suite's `afterEach` only sees live rows and would leave the upload open in MinIO.

### SI-03.12 — Endpoint GET /videos/:public_id (metadados públicos)
- **Status:** completed
- **Tests:** 5 integration (`videos.service.integration-spec.ts` → `getPublicDetails`/`findReady`: ready with the 9 metadata, thumbnail URL and channel; draft/processing/error; deleted) + 3 e2e (`test/videos-details.e2e-spec.ts`, scenarios 1.1–1.3 of `specs/videos-details.plan.md`); full suites green (unit 165, integration 137, e2e 74); `tsc --noEmit` clean; lint 0 errors (23 warnings pre-existing in `src/auth`)
- **Observations:**
  - New shared e2e fixture `test/support/videos.ts` → `seedReadyVideo(app, owner)` (original MP4 + JPEG thumbnail in storage, `ready` row with the metadata in `READY_VIDEO_METADATA`), generated once per file; the stream, download and delete specs (SI-03.13, 03.14, 03.16) reuse it. `generateSampleJpeg()` added to `src/test/media-fixtures.ts`.
  - `getPublicDetails` treats a missing metadata field or `thumbnail_key` on a `ready` row as a broken invariant (plain `Error` → 500), so the DTO keeps the non-null types of the contract.

### SI-03.13 — Endpoint GET /videos/:public_id/stream
- **Status:** completed
- **Tests:** 2 integration (`videos.service.integration-spec.ts` → `getStreamUrl`: URL honors `Range: bytes=0-99` with `206` and the exact bytes, `X-Amz-Expires=14400`; not ready → `VIDEO_NOT_FOUND`) + 4 e2e (`test/videos-stream.e2e-spec.ts`, scenarios 1.1–1.4 of `specs/videos-stream.plan.md`); full suites green (unit 165, integration 139, e2e 78); `tsc --noEmit` clean; lint 0 errors (23 warnings pre-existing in `src/auth`)
- **Observations:**
  - The route uses `@Redirect()` and returns `HttpRedirectResponse` (`{ url, statusCode: 302 }`), per the Nest docs (context7), instead of `@Res()`, so it stays inside Nest's response handling and filters; `302` and the `Location` header are documented in OpenAPI.
  - `VideosService.requireStorageKey` treats a `ready` row without `storage_key` as a broken invariant (500), the same rule as `getPublicDetails`; SI-03.14 (download) reuses it.
  - The `saveVideo` helper of `videos.service.integration-spec.ts` moved up to the suite scope so the details and stream tests share it.

### SI-03.14 — Endpoint GET /videos/:public_id/download
- **Status:** completed
- **Tests:** 2 integration (`videos.service.integration-spec.ts` → `getDownloadUrl`: WebM URL returns `Content-Disposition: attachment; filename="<public_id>.webm"` with the whole file and `X-Amz-Expires=900`; not ready → `VIDEO_NOT_FOUND`) + 3 e2e (`test/videos-download.e2e-spec.ts`, scenarios 1.1–1.3 of `specs/videos-download.plan.md`); full suites green (unit 165, integration 141, e2e 81); `tsc --noEmit` clean; lint 0 errors (23 warnings pre-existing in `src/auth`)
- **Observations:**
  - New `VIDEO_FILE_EXTENSIONS` in `video.constants.ts` (`satisfies Record<VideoContentType, string>`), so a new accepted format fails compilation until it gets an extension.
  - Same `@Redirect()` + `HttpRedirectResponse` pattern as the stream route; the download route stays under the global JWT guard and the default throttle (10/min), since the plan sets no other limit for it.
  - Kept, at the user's request, the `requireStorageKey` invariant check (500 on a `ready` row without `storage_key`) discussed after SI-03.13; a DB `CHECK` constraint was offered as a separate task and not taken.

### SI-03.15 — Limpeza de vídeo excluído no worker (cleanup-video)
- **Status:** completed
- **Tests:** 4 integration (`video-cleanup.service.integration-spec.ts`: deleted ready video → original, thumbnail and row gone while another video of the channel stays intact; deleted draft → multipart aborted (`listParts` → `NoSuchUpload`); second run → no error; live video → untouched) + 1 module compilation (`video-maintenance.module.spec.ts`) + 2 unit in `video-jobs.processor.spec.ts` (`cleanup-video` delegates; failure is rethrown for retries); full suites green (unit 168, integration 145, e2e 81); `tsc --noEmit` clean; lint 0 errors (23 warnings pre-existing in `src/auth`)
- **Observations:**
  - `cleanup` is a no-op (with a warning log) for a row whose `deleted_at` is null: only soft-deleted videos are ever enqueued (Events/Messages → Trigger), and a stray job must never wipe a live video. Not in the plan's steps; added as a guard.
  - The Compose `nestjs-worker` reloaded through watch mode with `VideoMaintenanceModule` and no compile errors.

### SI-03.16 — Endpoint DELETE /videos/:public_id
- **Status:** completed
- **Tests:** 2 integration (`videos.service.integration-spec.ts` → `delete`: sets `deleted_at` and enqueues `cleanup-<id>` with `{ videoId }`; other channel → `VIDEO_NOT_FOUND` with no row change and no job) + 3 e2e (`test/videos-delete.e2e-spec.ts`, scenarios 1.1–1.3 of `specs/videos-delete.plan.md`); full suites green (unit 168, integration 147, e2e 84); `tsc --noEmit` clean; lint 0 errors (23 warnings pre-existing in `src/auth`)
- **Observations:**
  - Order is soft delete, then enqueue: if the enqueue fails the request errors but the video is already hidden, and the sweep's stalled-delete pass (SI-03.17) re-enqueues the cleanup.
  - AC #5 (worker removes objects and row) checked by hand against the Compose `nestjs-worker` with a throwaway script on the dev DB and default prefix (soft delete + `cleanup-video`, as `delete` does): row, original and thumbnail all gone; test data removed afterwards. The automated coverage of that step is SI-03.15's integration test.

### SI-03.17 — Varredura de reconciliação (reconcile-videos)
- **Status:** completed
- **Tests:** 5 integration (`video-reconciliation.service.integration-spec.ts`, retroactive `status_changed_at`/`deleted_at`: draft 25 h removed with upload aborted and 23 h kept; `processing` 31 min without job marked `error`/`PROCESSING_FAILED` with the original kept and no job added, and with a delayed job untouched; `UNSUPPORTED_FORMAT` original purged at once, `PROCESSING_FAILED` 8 days purged and 6 days kept; delete stalled 31 min requeued and 29 min not; one failing video does not stop the pass and the run rejects with `AggregateError`) + 1 integration (`video-maintenance.module.integration-spec.ts`: two boots → a single `reconcile-videos` scheduler, `every` 900000) + 1 unit in `video-jobs.processor.spec.ts`; full suites green (unit 169, integration 153, e2e 84), re-run after the stuck-processing change: unit + integration 322/322, e2e 84/84 with `--runInBand`; `tsc --noEmit` clean; lint 0 errors after one fix (23 warnings pre-existing in `src/auth`); `npm run build` clean
- **Observations:**
  - BullMQ scheduler API: context7 has no index for bullmq 6.7.13 (served current docs); the signature `upsertJobScheduler(id, { every }, { name, data, opts })` and `getJobSchedulers()` were confirmed against the installed typings. The scheduler is registered through `VideoJobsProducer.scheduleReconcile` (queue writes stay in the producer), called from `VideoMaintenanceModule.onApplicationBootstrap`; only the worker imports that module, so the API never schedules. A failed sweep is not retried (attempts 1): the next run covers it. BullMQ runs the first iteration right after the upsert.
  - `VideoJobsProducer` queue type widened to `VideoJobData | ReconcileJobData` (`ReconcileJobData = Record<string, never>`); `RECONCILE_SCHEDULER_ID` added to `video-jobs.constants.ts`.
  - Orphan-draft pass also deletes the video's prefix in the `videos` bucket (idempotent): closes the case of a `complete` that assembled the original but crashed before moving the row to `processing`. Not in the plan's steps.
  - Row writes in the sweep are conditional (`delete … status = 'draft'`, `update … status = 'error'`) to avoid clobbering a concurrent transition; passes 1–3 only see live rows, deleted ones are left to pass 4 / `cleanup-video`.
  - Lint fix: the failure-isolation test first used `storage.abortMultipartUpload.bind(storage)` (typed `any` → 3 lint errors); it now calls a second, typed `StorageService` from `createTestStorageService()`.
  - Acceptance checked by hand against the Compose `nestjs-worker` (dev DB, default prefix, throwaway script, data removed afterwards): one `reconcile-videos` scheduler before and after `docker compose restart nestjs-worker`; a `processing` video 31 min old with a valid original and no job → a one-off `reconcile-videos` marked it `error`/`PROCESSING_FAILED`, `storage_key` kept, no `process-video` job created. (A first check, before the change below, had requeued such a video and it reached `ready`.)
  - **Deviation from plan TD-10 (iv), user decision:** a video stuck in `processing` (more than 30 min, no waiting/delayed/active `process-video` job) is no longer requeued; it is marked failed as `PROCESSING_FAILED` through `VideoProcessingService.markFailed` (the one place that moves a video to `error`). Reason: a file that always kills the worker would loop forever through requeues. The original stays and pass 3 purges it after 7 days like any non-deterministic failure. `VideoJobsProducer.hasPendingJob(jobId)` holds the pending-job check (`requeue` reuses it); `VideoMaintenanceModule` imports `VideoProcessingModule`; the summary field is `stuckProcessingFailed`.
  - **Storage lifecycle (production note, user decision):** S3/MinIO expiration rules (e.g. `mc ilm rule add --expire-days`, by prefix or tag) could expire stale originals without app code, but MinIO does not support `AbortIncompleteMultipartUpload` and its scanner may run late, so the sweep stays the mechanism here. To be recorded in the SI-03.18 docs as an option for production.

### SI-03.18 — Fechamento: documentação da IA, arquitetura e OpenAPI
- **Status:** completed
- **Tests:** 1 integration added to `src/openapi-export.integration-spec.ts` (the exported document has exactly the 8 `/videos` operations, each with its response codes: `201`, `200`, `202`, `204`, `302`, `400`, `401`, `404`, `409`); final full run: unit + integration 46 suites / 323 tests, e2e 11 suites / 84 tests (`--runInBand`), `tsc --noEmit` clean, lint 0 errors (23 warnings pre-existing in `src/auth` specs), `npm run build` clean; Compose: `nestjs-api`, `nestjs-worker`, `db`, `redis`, `minio`, `mailpit` up and `minio-init` exited 0
- **Observations:**
  - `openapi.json` regenerated with `npm run openapi:export`: only additions (the 8 `/videos` operations and their DTO schemas).
  - Root `CLAUDE.md`: queue is Redis + BullMQ, the worker is the `nestjs-worker` service (second entry point of the API image), storage is S3-compatible with MinIO in Compose. The API line now says it signs storage URLs instead of "uploads to storage", since clients upload and stream directly.
  - `nestjs-project/CLAUDE.md`: readiness checks for Redis and `minio-init`; note that `docker compose up -d` also starts the worker; new services (with the Chainguard MinIO image note), worker scripts, the integration-test dependencies (MinIO, Redis, ffmpeg) and `QUEUE_PREFIX=test`; the two entry points; a table of the video modules; the storage lifecycle note for production (from SI-03.17).
  - C4 diagram: queue `Redis (BullMQ)`; worker `Nest.js + FFmpeg (nestjs-worker)` consuming the queue (`Rel(worker, queue, "Consumes jobs")`, direction flipped to match how BullMQ workers pull jobs) and reading/writing storage; API → storage relabelled "Multipart upload, signed URLs".
  - Testing skill: `references/external-systems.md` storage and queue sections rewritten around the real helpers (`src/test/storage.ts`, `setup-env.ts`, obliterate order, `QueueEvents`), with the reason (`docs/desafio.txt` prevails, `phase-03-videos/TD-13`). Beyond the plan's single file, the local-storage recommendations in `SKILL.md` (2 lines) and `artifacts/services.md` (2 lines) were also replaced, because the acceptance criterion covers the whole skill.
  - Possible improvement (user decision, not now): make integration and e2e tests self-contained — each test creates its own unique data (no fixed e-mails such as `user@example.com`) and removes only what it created, instead of `cleanAllTables` wiping whole tables; asserts on whole-queue or whole-table state (`getJobs()`, sweep totals) then look only at the test's own ids. Parallel runs would follow from it but are not the goal. A database per Jest worker was considered and rejected.
  - Fix after the phase closed: `npm test` and `npm run test:e2e` run as written (the challenge's acceptance wording) failed, 13 and 9 suites, because Jest ran files in parallel against the shared DB; `nestjs-project/CLAUDE.md` claimed e2e was "already configured". Both scripts in `package.json` now pass `--runInBand` (like `test:integration` already did); run as written: unit + integration 46 suites / 323 tests, e2e 11 suites / 84 tests. `nestjs-project/CLAUDE.md` command comments updated to match.
  - Out of scope, noted: `artifacts/future-types.md` still describes queue processors as a future type. `mailpit` is missing from the services list in `nestjs-project/CLAUDE.md` (pre-existing).
  - Fix after the phase closed: the queue section of `artifacts/future-types.md` now documents the processor in use (`VideoJobsProcessor`): what to test, the layer of each test (unit processor with a hand-built `Job`, producer and pipeline integration against Redis with `QueueEvents`, module compilation, scheduler registration) and a unit setup taken from `video-jobs.processor.spec.ts`. The `mailpit` note above is still open.

### SI-03.19 (amendment of SI-03.17) — Varredura: `processing` preso vira `error` com `PROCESSING_FAILED`
- **Status:** completed
- **Tests:** 5 integration passing (`video-reconciliation.service.integration-spec.ts`, including "should fail processing stuck for 31 min with no job, keep its original, and leave a pending one alone": `error`/`PROCESSING_FAILED`, original and `storage_key` kept, no job added, a delayed job and a 29-min row untouched)
- **Observations:**
  - Appended by /plan-build append-mode on 2026-12-08; tracks delta from phase-03-videos/TD-10, TD-16 and TD-01 Revisions 2026-12-08.
  - No code written in this SI: the three technical actions (`VideoJobsProducer.hasPendingJob`, pass 2 calling `markFailed(id, 'PROCESSING_FAILED')` with `stuckProcessingFailed` in the summary, `VideoMaintenanceModule` importing `VideoProcessingModule`) and the test were already implemented during SI-03.17 (deviation recorded there). This SI verified them against the plan.
  - AC coverage: ACs 1–2 by the test above; AC 3 (7-day retention) by "should purge originals of deterministic failures at once and of transient ones after 7 days" in the same file; AC 4 (repeating `complete` re-enqueues) by the e2e scenario `repeticao-e-idempotente` (`test/videos-upload-complete.e2e-spec.ts`).
