---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-08T10:20:20-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-08T10:20:20-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-08T10:18:44-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-11-09T19:58:23-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver, in `nestjs-project/`, upload de vídeos de até 10GB sem impacto na performance (direct-to-storage presigned multipart, resumable), pré-cadastro automático do vídeo como rascunho ao iniciar o upload, processamento automático em segundo plano (filas) com extração de duração e metadados e geração automática de thumbnail a partir de um frame do vídeo, URL única por vídeo sem conflito, reprodução via streaming sem download completo e download do vídeo pelo usuário — backed by an object storage service for videos and thumbnails and a worker process running in Docker Compose.

---

## Step Implementations

### SI-03.1 — Infra: MinIO, Redis, FFmpeg e configuração

**Description:** Sobe a infraestrutura que a fase usa (storage de objetos, fila, FFmpeg) e o namespace de configuração validado por Joi. É infraestrutura pura e não muda nenhum comportamento.

**Technical actions:**

1. Em `compose.yaml`, adicionar os serviços `minio` (com healthcheck e volume), `minio-init` e `redis` (com healthcheck). `minio-init` usa `mc` para criar os buckets `videos` e `thumbnails` e aplica em `thumbnails` uma policy JSON anônima que concede **só** `s3:GetObject` em `thumbnails/*`, sem listagem; a policy canned `download` não serve porque inclui listagem. `nestjs-api` passa a depender de `minio-init` (concluído) e de `redis` (saudável). Hosts sempre pelo nome do serviço Compose (per `phase-03-videos/TD-11`, `phase-03-videos/TD-13`, `phase-03-videos/TD-01`).
2. Em `nestjs-project/Dockerfile.dev`, acrescentar `ffmpeg` à linha `apt install` existente; registrar a saída de `ffmpeg -version` no `progress.md` (per `phase-03-videos/TD-04`).
3. Instalar `@nestjs/bullmq@^12.0.2`, `bullmq@^6.7.13`, `@aws-sdk/client-s3@^3.1185.0` e `@aws-sdk/s3-request-presigner@^3.1185.0`, nas versões do `library-refs.md`.
4. Criar `src/config/storage.config.ts`, `src/config/queue.config.ts` e `src/config/video.config.ts` com `registerAs`, e estender `src/config/env.validation.ts`, `.env` e `.env.example` (per `phase-01-configuracao-base/TD-03`, `phase-03-videos/TD-12`). Variáveis e defaults Joi:
   - storage: `STORAGE_ENDPOINT=http://minio:9000`, `STORAGE_PUBLIC_ENDPOINT=http://minio:9000`, `STORAGE_REGION=us-east-1`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_VIDEOS_BUCKET=videos`, `STORAGE_THUMBNAILS_BUCKET=thumbnails`;
   - fila: `QUEUE_HOST=redis`, `QUEUE_PORT=6379`;
   - vídeo: `VIDEO_MAX_SIZE_BYTES=10737418240`, `VIDEO_PART_SIZE_BYTES=67108864` (mínimo 5 MiB), `VIDEO_UPLOAD_URL_TTL_SECONDS=3600`, `VIDEO_STREAM_URL_TTL_SECONDS=14400`, `VIDEO_DOWNLOAD_URL_TTL_SECONDS=900`, `VIDEO_WORKER_URL_TTL_SECONDS=900`, `VIDEO_JOB_ATTEMPTS=3`, `VIDEO_JOB_BACKOFF_MS=5000`, `VIDEO_WORKER_CONCURRENCY=2`, `VIDEO_FFMPEG_TIMEOUT_MS=120000`, `VIDEO_SWEEP_INTERVAL_MS=900000`, `VIDEO_ORPHAN_DRAFT_HOURS=24`, `VIDEO_STUCK_PROCESSING_MINUTES=30`, `VIDEO_STUCK_CLEANUP_MINUTES=30`, `VIDEO_FAILED_ORIGINAL_RETENTION_DAYS=7`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `env.validation.ts` | Integration: defaults aplicados quando as variáveis faltam; `VIDEO_PART_SIZE_BYTES` abaixo de 5 MiB rejeitado | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` deixa `minio` e `redis` saudáveis, `minio-init` termina com código 0 e os buckets `videos` e `thumbnails` existem
- Um `GET` anônimo de um objeto conhecido em `thumbnails` retorna `200`; um `GET` anônimo de listagem de `thumbnails` e um `GET` anônimo de objeto em `videos` retornam `403`
- `docker compose exec nestjs-api ffmpeg -version` e `ffprobe -version` respondem com a versão 5.1.x
- A API sobe sem nenhuma das novas variáveis definidas e usa os defaults listados
- A API recusa subir com `VIDEO_PART_SIZE_BYTES` menor que 5 MiB

---

### SI-03.2 — StorageModule: cliente S3 com endpoints interno e público

**Description:** Encapsula todo acesso ao storage num único serviço com dois clientes S3, um interno e outro só para assinar URLs. As demais SIs nunca falam com o SDK diretamente.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` (exporta `StorageService`) e `src/storage/storage.service.ts` com dois `S3Client` (`forcePathStyle: true`). O cliente **interno** usa `STORAGE_ENDPOINT` e executa as operações; o cliente **de assinatura** usa `STORAGE_PUBLIC_ENDPOINT` e só gera URLs (per `phase-03-videos/TD-12`).
2. Operações de multipart: `createMultipartUpload(key)`, `presignUploadPart(key, uploadId, partNumber, ttl)`, `listParts(key, uploadId)` (segue `IsTruncated`/`NextPartNumberMarker` até o fim), `completeMultipartUpload(key, uploadId, parts)` e `abortMultipartUpload(key, uploadId)`, que tolera `NoSuchUpload` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`).
3. Operações de objeto: `headObject(bucket, key)`, `presignGetObject(bucket, key, ttl, { attachmentFilename?, signer: 'public' | 'internal' })`, `putObject(bucket, key, body, contentType)`, `deleteObject(bucket, key)`, `deletePrefix(bucket, prefix)` (`ListObjectsV2` + `DeleteObjects` em lotes) e `publicObjectUrl(bucket, key)`, que monta a URL não assinada (per `phase-03-videos/TD-08`, `phase-03-videos/TD-11`, `phase-03-videos/TD-16`).
4. Criar o helper `src/test/storage.ts` para os testes de integração: um prefixo único por teste, limpo no `afterEach` com `deletePrefix`, contra o MinIO do Compose. Nenhum driver de storage local (per `phase-03-videos/TD-13`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration (MinIO do Compose): `PUT` em URL de parte com `Content-MD5` correto aceito e com MD5 errado rejeitado (`400 BadDigest`); multipart completo com `listParts` e `complete`; `presignGetObject` com `attachmentFilename` devolve `Content-Disposition: attachment`; `deletePrefix` remove tudo sob o prefixo; `abortMultipartUpload` repetido não falha | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilação do módulo | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1 — MinIO, buckets e config `storage` precisam existir

**Acceptance criteria:**

- Uma parte enviada por `PUT` à URL pré-assinada com o `Content-MD5` correto é aceita, e com um `Content-MD5` que não confere é rejeitada com `400 BadDigest`
- Uma URL de leitura pré-assinada com `attachmentFilename` faz o storage responder com `Content-Disposition: attachment; filename="<nome>"`
- As URLs geradas usam o host de `STORAGE_PUBLIC_ENDPOINT` e as chamadas de servidor usam `STORAGE_ENDPOINT`
- Depois de `deletePrefix(bucket, '<a>/<b>/')`, nenhum objeto com esse prefixo continua listado no bucket
- Abortar um multipart já abortado não lança erro

---

### SI-03.3 — Entidade Video e migration CreateVideos

**Description:** Cria a tabela `videos` conforme o Data Model, com o ciclo de status protegido por CHECK, e liga `Channel` a seus vídeos.

**Technical actions:**

1. Criar `src/videos/video.constants.ts`:
   - `VIDEO_STATUSES` (`draft`, `processing`, `ready`, `error`) e o tipo `VideoStatus`;
   - `VIDEO_ERROR_REASONS` (`UNSUPPORTED_FORMAT`, `NO_VIDEO_STREAM`, `CORRUPT_FILE`, `UPLOAD_SIZE_MISMATCH`, `PROCESSING_FAILED`, `UNKNOWN_PROCESSING_ERROR`);
   - `DETERMINISTIC_ERROR_REASONS`, com todos os motivos exceto `PROCESSING_FAILED` e `UNKNOWN_PROCESSING_ERROR`.

   Fonte: `phase-03-videos/TD-10`, `phase-03-videos/TD-15`.
2. Criar `src/videos/entities/video.entity.ts` (`@Entity('videos')`) com cada campo de `### Data Model → Video`:
   - transformer `bigint`/`numeric` → `number`;
   - `@DeleteDateColumn` em `deleted_at`;
   - `@ManyToOne(() => Channel)` + `@JoinColumn({ name: 'channel_id' })`.

   Fonte: `phase-03-videos/TD-06`, `phase-03-videos/TD-09`, `phase-03-videos/TD-11`.
3. Em `src/channels/entities/channel.entity.ts`, adicionar o lado inverso `@OneToMany(() => Video, (video) => video.channel)`.
4. Criar a migration `src/database/migrations/<timestamp>-CreateVideos.ts` em SQL cru, seguindo as migrations existentes (`TIMESTAMP`, `ON DELETE NO ACTION`):
   - `CHECK` nomeado em `status`;
   - índice único em `public_id`, índice em `channel_id` e índice em `(status, status_changed_at)`;
   - `down()` remove a tabela.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: `status` default `draft`; CHECK rejeita status fora da lista; `public_id` duplicado viola unique (`23505`); FK rejeita `channel_id` inexistente; `declared_size` de 10 GiB volta como `number`; linha com `deleted_at` some de `find` e aparece com `withDeleted` | `src/videos/entities/video.entity.integration-spec.ts` |
| `CreateVideos` | Integration: `up` cria a tabela com constraints e índices; `down` remove | `src/database/migrations.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- Inserir um vídeo sem `status` persiste `status = 'draft'` e `status_changed_at` preenchido
- Inserir `status = 'published'` falha pela constraint CHECK
- Inserir um segundo vídeo com o mesmo `public_id` falha com `23505`
- Um `declared_size` de `10737418240` é lido de volta como o número `10737418240`
- Um vídeo com `deleted_at` preenchido não aparece numa consulta comum do repositório
- `npm run migration:revert` depois de `migration:run` remove a tabela `videos` sem erro

---

### SI-03.4 — Endpoint POST /videos (pré-cadastro + início do upload)

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-create.plan.md`
**Authorization:** Authenticated (cria no canal do próprio usuário)

**Description:** Ao iniciar o upload, o vídeo é pré-cadastrado como rascunho e o cliente recebe as URLs pré-assinadas das partes. Os bytes vão direto do cliente ao storage, sem passar pela API.

**Technical actions:**

1. Criar `src/videos/public-id.ts` — `generatePublicId()`: 8 bytes de `crypto.randomBytes`, codificados em base64url, resultando em 11 caracteres (per `phase-03-videos/TD-09`).
2. Adicionar `ChannelsService.findByUserId(userId)` em `src/channels/channels.service.ts`. A busca do canal fica no módulo dono da entidade.
3. Criar `src/videos/videos.service.ts`, método `createUpload(userId, dto)`:
   - resolver o canal;
   - calcular `part_size` (config) e `part_count`;
   - gerar `id` (`randomUUID()`) e `storage_key`;
   - chamar `createMultipartUpload`;
   - inserir a linha `draft`, refazendo com novo `public_id` em `23505` nessa coluna (padrão `isPgUniqueViolationOnColumn`);
   - se o insert falhar por outro motivo, chamar `abortMultipartUpload` e relançar;
   - pré-assinar uma URL por parte com o TTL de upload.

   Fonte: `phase-03-videos/TD-02`, `phase-03-videos/TD-09`, `phase-03-videos/TD-11`; contrato em `### API Contracts → POST /videos`.
4. Criar `src/videos/dto/create-video.dto.ts`:
   - `title`: `@IsString`, `@Length(1, 100)`;
   - `size_bytes`: `@IsInt`, `@Min(1)`, `@Max(10737418240)`;
   - `content_type`: `@IsIn(['video/mp4','video/webm'])`.

   Criar também `src/videos/dto/create-video-response.dto.ts`, e `src/videos/videos.controller.ts` com `POST /videos` → `201`, com `@ApiOperation`/`@ApiResponse` (per `phase-02-auth/TD-06`, `openapi-docs-nestjs/TD-01`).
5. Criar `src/videos/videos.module.ts` (`TypeOrmModule.forFeature([Video])`, `StorageModule`, `ChannelsModule`) e registrá-lo em `AppModule`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: 11 caracteres no alfabeto base64url | `src/videos/public-id.spec.ts` |
| `VideosService.createUpload` | Unit: cálculo de `part_count` (exato, com resto, 10 GiB = 160); nova tentativa em colisão de `public_id`; abort do multipart quando o insert falha | `src/videos/videos.service.spec.ts` |
| `VideosService.createUpload` | Integration (DB + MinIO): cria a linha `draft` com `upload_id` e `storage_key`; o multipart existe no storage; um `PUT` numa URL devolvida é aceito | `src/videos/videos.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: encontra o canal do usuário; devolve `null` para usuário sem canal | `src/channels/channels.service.integration-spec.ts` |
| `VideosModule` | Unit: compilação do módulo | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.2 (StorageService), SI-03.3 (entidade Video)

**Acceptance criteria:**

- `POST /videos` autenticado com `{ title, size_bytes: 150000000, content_type: "video/mp4" }` retorna `201` com `status: "draft"`, `part_size: 67108864`, `part_count: 3`, três itens em `parts` e `url_expires_at` cerca de 1 h à frente
- Depois dessa chamada existe uma linha em `videos` com `status = 'draft'`, `channel_id` do canal do usuário e `upload_id` não nulo
- `POST /videos` com `size_bytes: 10737418241` ou `content_type: "video/quicktime"` retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos` sem token retorna `401`
- Dois vídeos criados em sequência recebem `public_id` diferentes, cada um com 11 caracteres
- A resposta não expõe o `id` interno nem o `upload_id`

---

### SI-03.5 — Endpoint GET /videos/:public_id/upload (retomada do upload)

**Route:** GET /videos/:public_id/upload
**Test Specs:** see `nestjs-project/specs/videos-upload-state.plan.md`
**Authorization:** Owner (outro canal → 404)

**Description:** Permite retomar um upload interrompido. A API consulta no storage quais partes já chegaram e emite URLs novas só para as que faltam.

**Technical actions:**

1. Criar `src/videos/videos.errors.ts` com os códigos `VIDEO_NOT_FOUND` (404) e `UPLOAD_NOT_IN_PROGRESS` (409), lançados como `DomainException` (per `phase-02-auth/TD-07`; ver `### Error Catalog`).
2. Adicionar `VideosService.findOwned(userId, publicId)`: busca filtrando pelo canal cujo `user_id` é o do token e ignora linhas com `deleted_at`. A ausência e o canal alheio dão o mesmo `VIDEO_NOT_FOUND` (per `phase-03-videos/TD-14`). As SIs seguintes de rotas do dono reutilizam esta busca.
3. Adicionar `VideosService.getUploadState(userId, publicId)`:
   - `status ≠ draft` → `UPLOAD_NOT_IN_PROGRESS`;
   - chamar `listParts`;
   - separar `uploaded_parts` (tamanho conforme o plano) de `missing_parts` (ausentes ou com tamanho errado);
   - pré-assinar URLs só para as faltantes.

   Fonte: `phase-03-videos/TD-02`; contrato em `### API Contracts → GET /videos/:public_id/upload`.
4. Em `VideosController`, criar `GET /videos/:public_id/upload` → `200` com `@Throttle({ default: { limit: 60, ttl: 60000 } })`, response DTO e decorators OpenAPI. Confirmar a assinatura de `@Throttle` do `@nestjs/throttler` v6 via context7 (per `phase-02-auth/TD-08`, `phase-03-videos/TD-14`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getUploadState` | Unit: separação entre enviadas e faltantes, com parte de tamanho errado tratada como faltante; `UPLOAD_NOT_IN_PROGRESS` fora de `draft` | `src/videos/videos.service.spec.ts` |
| `VideosService.getUploadState` / `findOwned` | Integration (DB + MinIO): com 2 de 3 partes enviadas, devolve 2 em `uploaded_parts` e 1 em `missing_parts`; um vídeo de outro canal dá `VIDEO_NOT_FOUND` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.4 (criação do vídeo e do multipart)

**Acceptance criteria:**

- Com 2 das 3 partes enviadas, `GET /videos/:public_id/upload` pelo dono retorna `200` com `uploaded_parts` = partes 1 e 2 e `missing_parts` = parte 3 com uma URL nova
- Uma parte enviada pela URL nova de `missing_parts` é aceita pelo storage
- `GET /videos/:public_id/upload` de um vídeo de outro canal retorna `404` com `error: "VIDEO_NOT_FOUND"`, igual a um `public_id` inexistente
- `GET /videos/:public_id/upload` de um vídeo em `processing` retorna `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`
- A 61ª chamada no mesmo minuto retorna `429`, e a 11ª não

---

### SI-03.6 — Fila de vídeos: conexão BullMQ e produtor de jobs

**Description:** Liga a aplicação ao Redis e cria o produtor dos jobs `process-video` e `cleanup-video`, com ids determinísticos e a política de retry. É a fundação compartilhada por API e worker.

**Technical actions:**

1. Criar `src/queue/queue.module.ts` com `BullModule.forRootAsync` lendo `QUEUE_HOST`/`QUEUE_PORT` do namespace `queue`, e registrá-lo em `AppModule` (per `phase-03-videos/TD-01`; padrão em `library-refs.md → @nestjs/bullmq`).
2. Criar `src/video-jobs/video-jobs.constants.ts` com a fila `videos` e os jobs `process-video`, `cleanup-video` e `reconcile-videos`, e `src/video-jobs/video-jobs.module.ts` com `BullModule.registerQueue({ name: 'videos' })`, exportando o produtor. Este módulo não declara `@Processor`, então a API não consome jobs (per `phase-03-videos/TD-04`).
3. Criar `src/video-jobs/video-jobs.producer.ts`:
   - `enqueueProcess(videoId)` → `jobId = videoId`;
   - `enqueueCleanup(videoId)` → `jobId = cleanup-<videoId>`;
   - ambos com `attempts`/`backoff` do namespace `video` e `removeOnComplete: true`, `removeOnFail: 1000`;
   - `requeue(name, jobId, data)`: devolve `false` se já houver job pendente (`waiting`/`delayed`/`active`); se houver um job terminal, remove-o antes, porque o BullMQ ignora `add` com `jobId` repetido; então adiciona de novo.

   Fonte: `phase-03-videos/TD-01`, `phase-03-videos/TD-10`; ver `### Events/Messages`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoJobsProducer` | Integration (Redis do Compose): `enqueueProcess` cria o job com `jobId`, `attempts: 3` e backoff exponencial de 5000 ms; um segundo `enqueueProcess` com o mesmo id não duplica; `requeue` substitui um job falho e não mexe num job pendente | `src/video-jobs/video-jobs.producer.integration-spec.ts` |
| `QueueModule` / `VideoJobsModule` | Unit: compilação dos módulos | `src/video-jobs/video-jobs.module.spec.ts` |

**Dependencies:** SI-03.1 (Redis e config `queue`/`video`)

**Acceptance criteria:**

- Depois de `enqueueProcess(id)`, a fila `videos` tem exatamente um job `process-video` com `jobId` igual a `id` e `data = { videoId: id }`
- Chamar `enqueueProcess(id)` de novo com o job ainda pendente mantém um só job
- `requeue` sobre um job em estado `failed` deixa um job novo em `waiting` com o mesmo `jobId`
- `requeue` sobre um job em `waiting` não altera a fila e devolve `false`
- A API sobe conectada ao Redis pelo host `redis`, sem nenhum worker consumindo a fila no processo da API

---

### SI-03.7 — Endpoint POST /videos/:public_id/upload/complete

**Route:** POST /videos/:public_id/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner (outro canal → 404)

**Description:** O cliente avisa que terminou. A API confere no storage se todas as partes estão lá com o tamanho certo, monta o arquivo, confirma o tamanho, passa o vídeo para `processing` e enfileira o processamento.

**Technical actions:**

1. Acrescentar a `src/videos/videos.errors.ts` os códigos `UPLOAD_INCOMPLETE` (409, a mensagem lista os números das partes) e `UPLOAD_SIZE_MISMATCH` (409) (ver `### Error Catalog`).
2. Adicionar `VideosService.completeUpload(userId, publicId)`, seguindo os passos 1–5 de `### API Contracts → POST /videos/:public_id/upload/complete`:
   - retentativa idempotente em `processing`/`ready`;
   - `listParts` comparado com o plano;
   - `completeMultipartUpload` com as ETags lidas do storage;
   - `headObject`, comparado com `declared_size`;
   - transição condicional `UPDATE … WHERE status = 'draft'` e depois `enqueueProcess`.

   Fonte: `phase-03-videos/TD-03`, `phase-03-videos/TD-02`.
3. No ramo de `UPLOAD_SIZE_MISMATCH`, gravar `status = 'error'` e `error_reason = 'UPLOAD_SIZE_MISMATCH'`, apagar o original e gravar `storage_key = null` antes de lançar a exceção (per `phase-03-videos/TD-16`).
4. Em `VideosController`, criar `POST /videos/:public_id/upload/complete` → `202` (`@HttpCode(202)`), com response DTO e decorators OpenAPI; importar `VideoJobsModule` em `VideosModule`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.completeUpload` | Unit: retentativa em `processing` chama `enqueueProcess` de novo; `ready` devolve 202 sem efeitos; `error` → `UPLOAD_NOT_IN_PROGRESS`; parte faltante → `UPLOAD_INCOMPLETE` sem `complete`; tamanho divergente → `UPLOAD_SIZE_MISMATCH` com status `error`; `UPDATE` sem linhas afetadas não enfileira | `src/videos/videos.service.spec.ts` |
| `VideosService.completeUpload` | Integration (DB + MinIO + Redis): upload real de 2 partes → `complete` → linha em `processing`, `upload_id` nulo, objeto montado com `declared_size` bytes e job `process-video` na fila | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.5 (`findOwned` e códigos de erro), SI-03.6 (produtor de jobs)

**Acceptance criteria:**

- Com todas as partes enviadas, `POST /videos/:public_id/upload/complete` retorna `202` com `status: "processing"`; o objeto `<channel-id>/<video-id>/original` existe com `declared_size` bytes e há um job `process-video` com `jobId` igual ao id do vídeo
- Com a parte 2 de 3 ausente, retorna `409` com `error: "UPLOAD_INCOMPLETE"` e a mensagem cita a parte `2`; o vídeo continua `draft` e o upload pode ser retomado
- Repetir a chamada depois do sucesso retorna `202` e a fila continua com um único job para o vídeo
- Chamar para um vídeo em `error` retorna `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`
- Chamar para um vídeo de outro canal retorna `404` com `error: "VIDEO_NOT_FOUND"`
- Duas chamadas simultâneas resultam em um único job enfileirado e ambas retornam `202`

---

### SI-03.8 — Análise de mídia: runner FFmpeg, parser do ffprobe e allowlist

**Description:** Isola as chamadas a `ffprobe`/`ffmpeg` atrás de um runner injetável e transforma a saída num resultado tipado: os 9 metadados, o veredito da allowlist e a classificação de falha. A lógica pura fica testável sem binário.

**Technical actions:**

1. Criar `src/video-processing/ffmpeg-runner.ts` — `FfmpegRunner` injetável (token `FFMPEG_RUNNER`) que chama `execFile`, nunca shell. Usa o timeout `VIDEO_FFMPEG_TIMEOUT_MS` (2 min), devolve `stdout` como `Buffer` e `stderr` como texto, e lança `FfmpegExecutionError` com `stderr`, código de saída e flag de timeout (per `phase-03-videos/TD-06`).
2. Criar `src/video-processing/probe-parser.ts` — `parseProbe(json)`, função pura que extrai `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `container_format`, `size_bytes`, `frame_rate` e `bitrate`:
   - ignora streams com `disposition.attached_pic`;
   - aplica a rotação (side data display matrix ou tag `rotate`; com 90/270, troca `width` e `height`);
   - sem stream de vídeo → `NO_VIDEO_STREAM`;
   - duração ausente ou ≤ 0 → `CORRUPT_FILE`.

   Fonte: `phase-03-videos/TD-06`.
3. Criar `src/video-processing/format-allowlist.ts` — `assertAllowed(metadata, contentType)`. Aceita MP4 (`format_name` contém `mp4`) com `h264` e áudio `aac`/`mp3`, ou WebM (`webm`) com `vp8`/`vp9` e áudio `opus`/`vorbis`; áudio opcional. Qualquer outra combinação, ou contêiner diferente do `content_type` declarado → `UNSUPPORTED_FORMAT` (per `phase-03-videos/TD-15`).
4. Criar `src/video-processing/processing-failure.ts` com:
   - `VideoProcessingFailure` (`reason`, `deterministic`);
   - `classifyFfmpegError(error)`: `stderr` com "Invalid data found when processing input" ou "moov atom not found" → `CORRUPT_FILE`, determinística; erro HTTP/rede ou timeout reconhecido → transitória com motivo `PROCESSING_FAILED`; qualquer caso não reconhecido → transitória com motivo `UNKNOWN_PROCESSING_ERROR`.

   Fonte: `phase-03-videos/TD-10` (i).
5. Criar `src/video-processing/media-probe.service.ts`:
   - `probe(url)`: `ffprobe -v error -print_format json -show_format -show_streams`, mais as opções HTTP de reconexão confirmadas em `ffmpeg -h protocol=http` no 5.1;
   - `extractFrame(url, atSeconds)`: `-ss` antes de `-i`, `-frames:v 1`, JPEG em `pipe:1`.

   Fonte: `phase-03-videos/TD-05`; `library-refs.md → ffmpeg / ffprobe`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `parseProbe` | Unit (fixtures JSON): paisagem; retrato com rotação 90 → `width < height`; sem áudio → `audio_codec` nulo; só capa (`attached_pic`) → `NO_VIDEO_STREAM`; duração ausente → `CORRUPT_FILE` | `src/video-processing/probe-parser.spec.ts` |
| `assertAllowed` | Unit: as combinações aceitas; HEVC, AV1 e MOV recusados; WebM declarado como `video/mp4` recusado | `src/video-processing/format-allowlist.spec.ts` |
| `classifyFfmpegError` | Unit: dado inválido → determinística `CORRUPT_FILE`; HTTP 5xx, conexão recusada e timeout → transitória `PROCESSING_FAILED`; `stderr` desconhecido → transitória `UNKNOWN_PROCESSING_ERROR` | `src/video-processing/processing-failure.spec.ts` |
| `MediaProbeService` | Integration (ffmpeg real + MinIO): clipes curtos gerados no setup com `ffmpeg -f lavfi` (MP4 H.264/AAC, WebM VP9/Opus, MP4 retrato rotacionado), lidos por URL pré-assinada → metadados corretos; `extractFrame` devolve bytes JPEG (`FF D8`); bytes aleatórios → erro classificado `CORRUPT_FILE` | `src/video-processing/media-probe.service.integration-spec.ts` |

**Dependencies:** SI-03.1 (ffmpeg no container), SI-03.2 (URLs pré-assinadas para o teste de integração)

**Acceptance criteria:**

- Um MP4 H.264/AAC de 3 s, 320×240, analisado por URL pré-assinada produz `duration_seconds ≈ 3`, `width = 320`, `height = 240`, `video_codec = 'h264'`, `audio_codec = 'aac'` e `frame_rate`, `bitrate` e `size_bytes` > 0
- Um MP4 gravado em retrato com metadado de rotação de 90° produz `width < height`
- Um WebM VP9 sem áudio é aceito pela allowlist com `audio_codec` nulo
- Um MP4 HEVC é recusado com `UNSUPPORTED_FORMAT`
- Um arquivo de bytes aleatórios resulta em `CORRUPT_FILE`, classificado como determinístico
- A extração no instante de 10% da duração devolve uma única imagem JPEG

---

### SI-03.9 — Serviço de processamento: metadados, thumbnail e estados finais

**Description:** Executa o processamento de um vídeo do início ao fim: analisa, valida, gera a thumbnail e marca `ready`. Também grava o estado `error` quando o worker pede, apagando o original nas falhas definitivas.

**Technical actions:**

1. Criar `src/video-processing/video-processing.service.ts`, `process(videoId)`, seguindo os passos 1–5 de `### Events/Messages → process-video`:
   - carregar com `withDeleted`; se não estiver em `processing` ou estiver apagado, sair sem fazer nada;
   - URL interna pré-assinada (TTL do worker);
   - `probe`, `parseProbe` e `assertAllowed`;
   - `extractFrame` em 10% da duração;
   - `putObject` da thumbnail (`image/jpeg`);
   - `UPDATE … WHERE status = 'processing' AND deleted_at IS NULL` com os 9 metadados, `thumbnail_key` e `status_changed_at`;
   - se o update afetar 0 linhas, apagar a thumbnail recém-gravada.

   O serviço nunca engole erros. Fonte: `phase-03-videos/TD-05`, `phase-03-videos/TD-06`, `phase-03-videos/TD-15`.
2. Adicionar `VideoProcessingService.markFailed(videoId, reason)`:
   - grava `status = 'error'`, `error_reason` e `status_changed_at` (só se ainda estiver em `processing`);
   - se `reason` estiver em `DETERMINISTIC_ERROR_REASONS`, apaga o original e grava `storage_key = null`;
   - se apagar o original falhar, registra no log e não relança, porque a varredura refaz a remoção.

   Fonte: `phase-03-videos/TD-10`, `phase-03-videos/TD-16`.
3. Criar `src/video-processing/video-processing.module.ts` (`TypeOrmModule.forFeature([Video])`, `StorageModule`, provider de `FFMPEG_RUNNER`, `MediaProbeService`, `VideoProcessingService`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingService` | Unit (runner e storage mockados na fronteira): linha que não está em `processing` → sem efeitos; update com 0 linhas → thumbnail apagada; `markFailed` determinístico apaga o original e `PROCESSING_FAILED`/`UNKNOWN_PROCESSING_ERROR` mantêm | `src/video-processing/video-processing.service.spec.ts` |
| `VideoProcessingService` | Integration (DB + MinIO + ffmpeg real): MP4 válido → `ready` com os 9 metadados e objeto `thumbnail.jpg` no bucket `thumbnails`; vídeo apagado durante o processamento → nenhuma thumbnail sobra; `markFailed('UNSUPPORTED_FORMAT')` → `error` e original removido | `src/video-processing/video-processing.service.integration-spec.ts` |
| `VideoProcessingModule` | Unit: compilação do módulo | `src/video-processing/video-processing.module.spec.ts` |

**Dependencies:** SI-03.3 (entidade Video), SI-03.8 (análise de mídia)

**Acceptance criteria:**

- Processar um vídeo `processing` com um MP4 H.264/AAC válido deixa a linha em `ready`, com os 9 metadados preenchidos, `thumbnail_key = '<channel-id>/<video-id>/thumbnail.jpg'` e esse objeto legível sem autenticação no bucket `thumbnails`
- Processar um vídeo que já está `ready` não altera a linha nem o storage
- Se o vídeo for apagado (`deleted_at`) antes do update final, a linha não vira `ready` e não fica thumbnail no bucket
- `markFailed` com `UNSUPPORTED_FORMAT` deixa `status = 'error'`, `error_reason = 'UNSUPPORTED_FORMAT'`, `storage_key` nulo e o original ausente do bucket `videos`
- `markFailed` com `PROCESSING_FAILED` ou `UNKNOWN_PROCESSING_ERROR` deixa `status = 'error'` e mantém o original e o `storage_key`

---

### SI-03.10 — Worker: entrypoint, processor da fila e serviço no Compose

**Description:** Cria o processo separado que consome a fila `videos` na mesma imagem da API, classifica falhas e aplica a política de retentativa.

**Technical actions:**

1. Criar `src/worker.main.ts`, que sobe `NestFactory.createApplicationContext(WorkerModule)` com `enableShutdownHooks()` e sem HTTP. Adicionar os scripts `start:worker` (`node dist/worker.main`) e `start:worker:dev` (`nest start --entryFile worker.main --watch`), confirmando `--entryFile` no Nest CLI via context7 (per `phase-03-videos/TD-04`).
2. Criar `src/worker/worker.module.ts`:
   - `ConfigModule` (mesmo schema Joi);
   - `TypeOrmModule.forRootAsync` reutilizando `databaseConfig`;
   - `QueueModule`, `VideoJobsModule` e `VideoProcessingModule`;
   - o processor.

   Só este módulo declara `@Processor`. Fonte: `phase-01-configuracao-base/TD-03`, `phase-03-videos/TD-04`.
3. Criar `src/worker/video-jobs.processor.ts` — `@Processor('videos', { concurrency: VIDEO_WORKER_CONCURRENCY })` (2), estendendo `WorkerHost`, com despacho por `job.name`. Em `process-video`:
   - chama `VideoProcessingService.process`;
   - captura só para classificar e sempre relança;
   - `VideoProcessingFailure` determinística → `markFailed(reason)` e `UnrecoverableError(reason)`;
   - transitória na última tentativa (`attemptsMade + 1 >= attempts`) → `markFailed` com o motivo da classificação (`PROCESSING_FAILED` ou `UNKNOWN_PROCESSING_ERROR`) e relança;
   - nome de job desconhecido → `UnrecoverableError`.

   Fonte: `phase-03-videos/TD-10` (i)–(ii).
4. No processor, `@OnWorkerEvent('failed')` registra no log o id do vídeo, o motivo, a tentativa e o `stderr` do FFmpeg, e nunca relança (per `phase-03-videos/TD-10` (ii)).
5. Em `compose.yaml`, adicionar o serviço `nestjs-worker`: mesmo build e `.env` da API, comando `npm run start:worker:dev`, `depends_on` em `db`, `redis` e `minio-init` (per `phase-03-videos/TD-04`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoJobsProcessor` | Unit (serviço mockado na fronteira): falha determinística → `markFailed` com o motivo e `UnrecoverableError`; falha transitória antes da última tentativa → relança sem `markFailed`; na última → `markFailed` com `PROCESSING_FAILED` (rede/timeout) ou `UNKNOWN_PROCESSING_ERROR` (não reconhecida) e relança; o listener `failed` não lança | `src/worker/video-jobs.processor.spec.ts` |
| `WorkerModule` | Unit: compilação do módulo | `src/worker/worker.module.spec.ts` |
| Pipeline do worker | Integration (DB + MinIO + Redis + ffmpeg): sobe o `WorkerModule` no processo de teste, enfileira `process-video` de um vídeo com MP4 válido e aguarda via `QueueEvents` (sem `sleep`) → `ready`; com bytes aleatórios → `error`/`CORRUPT_FILE` com uma única tentativa | `src/worker/video-pipeline.integration-spec.ts` |

**Dependencies:** SI-03.6 (fila e produtor), SI-03.9 (serviço de processamento)

**Acceptance criteria:**

- `docker compose up -d` sobe `nestjs-worker`, que conecta no Redis e no Postgres sem expor porta HTTP
- Com o worker rodando, um vídeo cujo upload foi completado chega a `ready` sem nenhuma outra ação
- Um arquivo corrompido termina em `error` com `error_reason = 'CORRUPT_FILE'` depois de uma única tentativa
- Uma falha de rede ou timeout persistente termina em `error` com `error_reason = 'PROCESSING_FAILED'` depois de 3 tentativas, com o original preservado
- Uma falha não reconhecida do FFmpeg termina em `error` com `error_reason = 'UNKNOWN_PROCESSING_ERROR'` depois de 3 tentativas, com o original preservado
- Cada falha terminal gera uma linha de log com o id do vídeo e o motivo, e o worker continua consumindo os jobs seguintes

---

### SI-03.11 — Endpoint GET /videos/:public_id/status

**Route:** GET /videos/:public_id/status
**Test Specs:** see `nestjs-project/specs/videos-status.plan.md`
**Authorization:** Owner (outro canal → 404)

**Description:** O dono acompanha o progresso do processamento por polling. É a única rota que mostra `draft`, `processing` e `error` com o motivo.

**Technical actions:**

1. Adicionar `VideosService.getStatus(userId, publicId)`, que usa `findOwned` e devolve `public_id`, `status` e `error_reason` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-14`).
2. Em `VideosController`, criar `GET /videos/:public_id/status` → `200` com `@Throttle({ default: { limit: 60, ttl: 60000 } })`, response DTO e decorators OpenAPI (per `phase-03-videos/TD-14`; contrato em `### API Contracts → GET /videos/:public_id/status`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getStatus` | Integration (DB): devolve `error_reason` de um vídeo em `error`; `VIDEO_NOT_FOUND` para outro canal e para vídeo apagado | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.5 (`findOwned`)

**Acceptance criteria:**

- `GET /videos/:public_id/status` pelo dono de um vídeo recém-criado retorna `200` com `{ public_id, status: "draft", error_reason: null }`
- Para um vídeo em `error` por formato, retorna `status: "error"` e `error_reason: "UNSUPPORTED_FORMAT"`
- Para um vídeo de outro canal, retorna `404` com `error: "VIDEO_NOT_FOUND"`
- Sem token, retorna `401`
- 60 chamadas em um minuto passam e a 61ª retorna `429`

---

### SI-03.12 — Endpoint GET /videos/:public_id (metadados públicos)

**Route:** GET /videos/:public_id
**Test Specs:** see `nestjs-project/specs/videos-details.plan.md`
**Authorization:** Anonymous (`@Public()`)

**Description:** Expõe a URL única do vídeo. Qualquer pessoa com o link vê título, metadados, thumbnail e canal de um vídeo `ready`.

**Technical actions:**

1. Adicionar `VideosService.findReady(publicId)`: busca por `public_id` com `status = 'ready'`, ignorando apagados e carregando `channel`; caso contrário, `VIDEO_NOT_FOUND`. As rotas de stream e download reutilizam esta busca (per `phase-03-videos/TD-14`).
2. Adicionar `VideosService.getPublicDetails(publicId)`, que monta a resposta de `### API Contracts → GET /videos/:public_id`, com `thumbnail_url = StorageService.publicObjectUrl(thumbnails, thumbnail_key)` e `channel: { nickname, name }` (per `phase-03-videos/TD-11`).
3. Em `VideosController`, criar `GET /videos/:public_id` com `@Public()` → `200`, response DTO e decorators OpenAPI (per `phase-02-auth/TD-02`, `openapi-docs-nestjs/TD-01`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getPublicDetails` / `findReady` | Integration (DB): vídeo `ready` → os 9 metadados, `thumbnail_url` e canal; `draft`/`processing`/`error`/apagado → `VIDEO_NOT_FOUND` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.4 (`VideosController`/`VideosModule`)

**Acceptance criteria:**

- `GET /videos/:public_id` sem token, para um vídeo `ready`, retorna `200` com `title`, `status: "ready"`, os 9 metadados, `thumbnail_url` e `channel.nickname`
- Um `GET` anônimo em `thumbnail_url` retorna `200` com `Content-Type: image/jpeg`
- Para um vídeo em `processing`, a rota retorna `404` com `error: "VIDEO_NOT_FOUND"`, inclusive quando quem chama é o dono autenticado
- A resposta não contém `storage_key`, `upload_id`, `id` interno nem `channel_id`

---

### SI-03.13 — Endpoint GET /videos/:public_id/stream

**Route:** GET /videos/:public_id/stream
**Test Specs:** see `nestjs-project/specs/videos-stream.plan.md`
**Authorization:** Anonymous (`@Public()`), sem throttle

**Description:** Reprodução por streaming: a API só autoriza e redireciona. O storage entrega os bytes por Range, então o player começa sem baixar o arquivo inteiro.

**Technical actions:**

1. Adicionar `VideosService.getStreamUrl(publicId)`, que usa `findReady` e pré-assina um `GetObject` do original com o cliente **público** e TTL de `VIDEO_STREAM_URL_TTL_SECONDS` (4 h) (per `phase-03-videos/TD-07`, `phase-03-videos/TD-12`).
2. Em `VideosController`, criar `GET /videos/:public_id/stream` com `@Public()` e `@SkipThrottle()`, respondendo `302` com `Location` igual à URL; documentar o `302` no OpenAPI (per `phase-03-videos/TD-07`, `phase-03-videos/TD-14`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getStreamUrl` | Integration (DB + MinIO): a URL devolvida aceita `Range: bytes=0-99` e responde `206` com 100 bytes; vídeo não `ready` → `VIDEO_NOT_FOUND` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.12 (`findReady`)

**Acceptance criteria:**

- `GET /videos/:public_id/stream` sem token, para um vídeo `ready`, retorna `302` com `Location` apontando para o host de `STORAGE_PUBLIC_ENDPOINT`
- Um `GET` na `Location` com `Range: bytes=0-1023` retorna `206` com `Content-Range` e 1024 bytes
- A URL de `Location` expira cerca de 4 h depois de emitida (`X-Amz-Expires=14400`)
- Para um vídeo `draft`, `processing` ou `error`, retorna `404` com `error: "VIDEO_NOT_FOUND"`
- Mais de 10 chamadas no mesmo minuto continuam retornando `302`, nunca `429`

---

### SI-03.14 — Endpoint GET /videos/:public_id/download

**Route:** GET /videos/:public_id/download
**Test Specs:** see `nestjs-project/specs/videos-download.plan.md`
**Authorization:** Authenticated (qualquer usuário logado)

**Description:** Download do vídeo por usuário autenticado. A API emite uma URL curta que força o navegador a salvar o arquivo, e o storage entrega os bytes.

**Technical actions:**

1. Adicionar `VideosService.getDownloadUrl(publicId)`, que usa `findReady` e pré-assina um `GetObject` do original com o cliente **público**, TTL de `VIDEO_DOWNLOAD_URL_TTL_SECONDS` (15 min) e `attachmentFilename = <public_id>.mp4` (ou `.webm` quando `content_type = 'video/webm'`) (per `phase-03-videos/TD-08`).
2. Em `VideosController`, criar `GET /videos/:public_id/download` (protegido pelo guard global) respondendo `302` com `Location`; documentar o `302` e o `401` no OpenAPI (per `phase-03-videos/TD-14`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getDownloadUrl` | Integration (DB + MinIO): um `GET` na URL devolve `Content-Disposition: attachment; filename="<public_id>.webm"` para um WebM; vídeo não `ready` → `VIDEO_NOT_FOUND` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.12 (`findReady`)

**Acceptance criteria:**

- `GET /videos/:public_id/download` autenticado por um usuário que não é o dono, para um vídeo `ready`, retorna `302`
- Um `GET` na `Location` retorna `200` com `Content-Disposition: attachment; filename="<public_id>.mp4"` e o arquivo inteiro
- A URL de `Location` expira cerca de 15 min depois de emitida (`X-Amz-Expires=900`)
- Sem token, retorna `401`
- Para um vídeo que não está `ready`, retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.15 — Limpeza de vídeo excluído no worker (cleanup-video)

**Description:** Consumidor do job `cleanup-video`. Remove do storage tudo o que pertence a um vídeo excluído e só então apaga a linha, de forma idempotente.

**Technical actions:**

1. Criar `src/video-maintenance/video-cleanup.service.ts`, `cleanup(videoId)`:
   - carregar com `withDeleted`; sair sem fazer nada se a linha não existir;
   - se `upload_id` não for nulo, `abortMultipartUpload`;
   - `deletePrefix('<channel-id>/<video-id>/')` nos buckets `videos` e `thumbnails`;
   - apagar a linha por último.

   Fonte: `phase-03-videos/TD-16`, `phase-03-videos/TD-11`; ver `### Events/Messages → cleanup-video`.
2. Criar `src/video-maintenance/video-maintenance.module.ts` (`TypeOrmModule.forFeature([Video])`, `StorageModule`, `VideoJobsModule`) e importá-lo em `WorkerModule`.
3. Em `VideoJobsProcessor`, despachar `cleanup-video` → `VideoCleanupService.cleanup`. Falhas são relançadas e entram nas retentativas normais (per `phase-03-videos/TD-10` (ii)).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoCleanupService` | Integration (DB + MinIO): vídeo `ready` apagado → original e thumbnail removidos e linha apagada; vídeo `draft` com multipart aberto → multipart abortado; segunda execução sobre o mesmo id → sem erro | `src/video-maintenance/video-cleanup.service.integration-spec.ts` |
| `VideoJobsProcessor` | Unit: `cleanup-video` delega a `VideoCleanupService` | `src/worker/video-jobs.processor.spec.ts` |
| `VideoMaintenanceModule` | Unit: compilação do módulo | `src/video-maintenance/video-maintenance.module.spec.ts` |

**Dependencies:** SI-03.10 (worker e processor)

**Acceptance criteria:**

- Depois de `cleanup-video` para um vídeo `ready` apagado, nenhum objeto com prefixo `<channel-id>/<video-id>/` resta em `videos` nem em `thumbnails`, e a linha não existe mais, nem com `withDeleted`
- Para um vídeo `draft` com upload em andamento, o multipart deixa de aparecer na listagem de uploads pendentes do bucket
- Rodar `cleanup-video` duas vezes para o mesmo vídeo termina sem erro
- Objetos de outros vídeos do mesmo canal continuam intactos

---

### SI-03.16 — Endpoint DELETE /videos/:public_id

**Route:** DELETE /videos/:public_id
**Test Specs:** see `nestjs-project/specs/videos-delete.plan.md`
**Authorization:** Owner (outro canal → 404)

**Description:** O dono exclui o vídeo. Ele some de todas as rotas na hora, e a limpeza do storage fica com o worker.

**Technical actions:**

1. Adicionar `VideosService.delete(userId, publicId)`: usa `findOwned`, faz `softDelete` (preenche `deleted_at`) e chama `enqueueCleanup(video.id)`. Qualquer status pode ser excluído (per `phase-03-videos/TD-14`, `phase-03-videos/TD-16`).
2. Em `VideosController`, criar `DELETE /videos/:public_id` → `204` (`@HttpCode(204)`), com decorators OpenAPI (contrato em `### API Contracts → DELETE /videos/:public_id`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.delete` | Integration (DB + Redis): preenche `deleted_at`, enfileira `cleanup-<videoId>`; vídeo de outro canal → `VIDEO_NOT_FOUND` sem efeitos | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.5 (`findOwned`), SI-03.6 (`enqueueCleanup`), SI-03.15 (consumidor do job)

**Acceptance criteria:**

- `DELETE /videos/:public_id` pelo dono retorna `204`, e a fila passa a ter um job `cleanup-video` com `jobId = cleanup-<video-id>`
- Logo depois, `GET /videos/:public_id`, `/stream`, `/download` e `/status` retornam `404` com `error: "VIDEO_NOT_FOUND"`
- Repetir o `DELETE` retorna `404`
- `DELETE` de um vídeo de outro canal retorna `404` e o vídeo continua acessível
- Com o worker rodando, os objetos do vídeo somem dos dois buckets e a linha é removida

---

### SI-03.17 — Varredura de reconciliação (reconcile-videos)

**Description:** Rede de segurança periódica. Fecha os buracos que nenhum cliente fecha: rascunhos órfãos, vídeos presos em `processing`, originais de falhas a remover e exclusões que não terminaram.

**Technical actions:**

1. Criar `src/video-maintenance/video-reconciliation.service.ts`, `run(now)`, com as 4 passadas de `### Events/Messages → reconcile-videos`. Os limites vêm do namespace `video` (`VIDEO_ORPHAN_DRAFT_HOURS` 24 h, `VIDEO_STUCK_PROCESSING_MINUTES` 30 min, `VIDEO_STUCK_CLEANUP_MINUTES` 30 min, `VIDEO_FAILED_ORIGINAL_RETENTION_DAYS` 7 dias) e são medidos sobre `status_changed_at`/`deleted_at`:
   - (1) rascunhos órfãos → `abortMultipartUpload` e apagar a linha;
   - (2) `processing` preso → `requeue('process-video', …)`;
   - (3) originais em `error` → apagar e gravar `storage_key = null`;
   - (4) exclusões paradas → `requeue('cleanup-video', …)`.

   Uma falha num vídeo é registrada no log e não interrompe os demais da passada; a passada termina relançando um erro agregado para o job contar como falho. Fonte: `phase-03-videos/TD-10` (iv), `phase-03-videos/TD-16`.
2. No boot do worker (`OnApplicationBootstrap` do `VideoMaintenanceModule`), registrar o job scheduler `reconcile-videos` a cada `VIDEO_SWEEP_INTERVAL_MS` (15 min), de forma idempotente. A API exata do bullmq v6 (`upsertJobScheduler`) é confirmada via context7 (per `phase-03-videos/TD-16`).
3. Em `VideoJobsProcessor`, despachar `reconcile-videos` → `VideoReconciliationService.run(new Date())`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoReconciliationService` | Integration (DB + MinIO + Redis), com `status_changed_at` retroativo nas linhas semeadas: rascunho de 25 h removido e de 23 h mantido; `processing` de 31 min sem job reenfileirado e com job pendente intocado; original de `UNSUPPORTED_FORMAT` removido na hora; `PROCESSING_FAILED` de 8 dias removido e de 6 dias mantido; exclusão de 31 min sem job reenfileirada | `src/video-maintenance/video-reconciliation.service.integration-spec.ts` |
| Registro do scheduler | Integration (Redis): depois do bootstrap, a fila lista um job scheduler `reconcile-videos` com intervalo de 900000 ms; bootstrap repetido não cria um segundo | `src/video-maintenance/video-maintenance.module.integration-spec.ts` |
| `VideoJobsProcessor` | Unit: `reconcile-videos` delega a `VideoReconciliationService.run` | `src/worker/video-jobs.processor.spec.ts` |

**Dependencies:** SI-03.10 (worker), SI-03.15 (`VideoMaintenanceModule` e `cleanup-video`)

**Acceptance criteria:**

- Um `draft` sem `complete` há mais de 24 h é removido pela varredura e o multipart dele é abortado; um `draft` de 23 h continua intacto
- Um vídeo em `processing` há mais de 30 min sem job na fila volta a ter um job `process-video` e termina `ready` com o worker rodando
- O original de um vídeo em `error` por motivo determinístico é removido e `storage_key` fica nulo; o de um `PROCESSING_FAILED` ou `UNKNOWN_PROCESSING_ERROR` só é removido depois de 7 dias
- Um vídeo excluído há mais de 30 min, ainda com linha e sem job de limpeza, ganha um novo `cleanup-video`
- Reiniciar o worker mantém um único agendamento `reconcile-videos`

---

### SI-03.18 — Fechamento: documentação da IA, arquitetura e OpenAPI

**Description:** Alinha a documentação lida pela IA e pelas pessoas com o que a fase entregou, como o `docs/desafio.txt` exige: CLAUDE.md, diagrama C4, a skill de testes e o spec OpenAPI exportado.

**Technical actions:**

1. Atualizar o `CLAUDE.md` da raiz e `nestjs-project/CLAUDE.md`:
   - em Architecture, trocar a fila "TBD" por BullMQ + Redis;
   - descrever o worker como segunda entrada da mesma imagem;
   - listar os novos serviços Compose (`minio`, `minio-init`, `redis`, `nestjs-worker`), os módulos novos (`storage`, `queue`, `video-jobs`, `videos`, `video-processing`, `video-maintenance`, `worker`) e os scripts `start:worker`/`start:worker:dev`;
   - registrar que os testes de integração exigem MinIO, Redis e ffmpeg do Compose.
2. Atualizar `docs/diagrams/software-arch.mermaid`: o container da fila passa de "TBD" para Redis (BullMQ), e o Video Worker roda como `nestjs-worker`, com a mesma imagem da API.
3. Atualizar `.claude/skills/testing-guide-nestjs-project/references/external-systems.md`: object storage é testado contra o MinIO do Compose, sem driver de filesystem local, e a fila contra o Redis do Compose. Registrar o motivo: `docs/desafio.txt` prevalece sobre a skill (per `phase-03-videos/TD-13`).
4. Enriquecer `src/openapi-export.integration-spec.ts` com a verificação das rotas `/videos`, rodar `npm run openapi:export` e versionar o `openapi.json` regenerado (per `openapi-docs-nestjs/TD-02`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `exportSpec` | Integration: o documento exportado contém as 8 operações de `/videos` com seus códigos de resposta (`201`, `200`, `202`, `204`, `302`, `404`, `409`) | `src/openapi-export.integration-spec.ts` |

**Dependencies:** SI-03.1 a SI-03.17 — documenta o estado final da fase

**Acceptance criteria:**

- Nenhum arquivo de `CLAUDE.md`, `docs/diagrams/software-arch.mermaid` ou da skill de testes menciona a fila como "TBD" ou recomenda storage local para testes
- O `openapi.json` versionado lista `POST /videos`, `GET /videos/{public_id}/upload`, `POST /videos/{public_id}/upload/complete`, `GET /videos/{public_id}/status`, `GET /videos/{public_id}`, `GET /videos/{public_id}/stream`, `GET /videos/{public_id}/download` e `DELETE /videos/{public_id}`
- Os serviços e scripts citados nos `CLAUDE.md` existem no `compose.yaml` e no `package.json`
- O diagrama C4 mostra o worker consumindo a fila Redis e lendo e escrevendo no storage

---

### SI-03.19 (amendment of SI-03.17) — Varredura: `processing` preso vira `error` com `PROCESSING_FAILED`

**Description:** Emenda do SI-03.17 conforme as revisões de 2026-12-08 de `phase-03-videos/TD-10` (iv), `phase-03-videos/TD-16` e `phase-03-videos/TD-01`. A passada 2 da varredura não reenfileira mais um vídeo preso em `processing`: depois de 30 min sem job `process-video` pendente, o vídeo vai para `error` com `PROCESSING_FAILED` e mantém o original, que a passada 3 apaga após 7 dias. Evita que um arquivo que derruba o worker entre em loop de reenfileiramento. Um job perdido entre gravar `processing` e enfileirar ainda se recupera se o cliente repetir o `complete`. O comportamento já foi implementado durante o SI-03.17 (desvio registrado no `progress.md`); este SI registra a mudança no plano e confere o código.

**Technical actions:**

1. Em `VideoJobsProducer`, expor `hasPendingJob(jobId)`: `true` quando existe job com esse id em `waiting`, `delayed` ou `active`; `requeue` reutiliza a mesma checagem.
2. Em `VideoReconciliationService`, a passada 2 seleciona `status = 'processing'` com `status_changed_at` anterior a `now - VIDEO_STUCK_PROCESSING_MINUTES` e, para cada vídeo sem job pendente (`hasPendingJob(processJobId(id))` falso), chama `VideoProcessingService.markFailed(id, 'PROCESSING_FAILED')`. Nenhum job é adicionado. O resumo da varredura troca `processingRequeued` por `stuckProcessingFailed`. Fonte: `### Events/Messages → reconcile-videos` (passada 2), `phase-03-videos/TD-10` (iv), `phase-03-videos/TD-16`.
3. `VideoMaintenanceModule` importa `VideoProcessingModule`: `markFailed` é o único ponto que leva um vídeo a `error`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoReconciliationService` | Integration (DB + MinIO + Redis), com `status_changed_at` retroativo: `processing` de 31 min sem job vira `error`/`PROCESSING_FAILED`, mantém o original e o `storage_key`, e nenhum job é adicionado; com job pendente fica intocado | `src/video-maintenance/video-reconciliation.service.integration-spec.ts` |

**Dependencies:** SI-03.17 (varredura de reconciliação)

**Acceptance criteria:**

- Um vídeo em `processing` há mais de 30 min sem job `process-video` pendente termina em `error` com `error_reason = 'PROCESSING_FAILED'`, com o original e o `storage_key` preservados, e a fila não ganha job novo
- Um vídeo em `processing` há mais de 30 min com job pendente (`waiting`/`delayed`/`active`) não é alterado
- O original desse vídeo segue a retenção de 7 dias da passada 3
- Repetir `POST /videos/:public_id/upload/complete` num vídeo em `processing` enfileira `process-video` de novo (um `jobId` duplicado é ignorado)

---

## Technical Specifications

### Data Model

#### Video (table `videos`)

| Field | Type | Constraints | Notes |
|-------|------|-------------|-------|
| id | uuid | PK | Generated by the service (`randomUUID()`) **before** the multipart upload is created, because the storage key embeds it (phase-03-videos/TD-11) |
| public_id | varchar(11) | unique, not null | 8 random bytes from `crypto`, base64url-encoded → 11 characters. Uniqueness is guaranteed by the constraint; entropy only makes retries rare. A collision (`23505` on `public_id`) regenerates and retries, reusing the pattern in `ChannelsService` (phase-03-videos/TD-09) |
| channel_id | uuid | FK → `channels.id`, not null, ON DELETE NO ACTION | Owning channel |
| title | varchar(100) | not null | Supplied at `POST /videos`; editing is Phase 04 (phase-03-videos/TD-14) |
| status | varchar(20) | not null, default `'draft'`, CHECK `status IN ('draft','processing','ready','error')` | Processing lifecycle only (phase-03-videos/TD-10). Phase 04 publication/visibility will be a separate column, never new values here |
| error_reason | varchar(50) | null | Set only when `status = 'error'`; values in § Error Catalog → Processing failure reasons |
| content_type | varchar(50) | not null | Declared at `POST /videos`: `video/mp4` or `video/webm` (phase-03-videos/TD-15) |
| declared_size | bigint | not null | Declared byte size, 1 to 10 737 418 240 (10 GiB, phase-03-videos/TD-02) |
| part_size | integer | not null | Bytes per part (64 MiB by default). Persisted so that a config change never breaks an upload already in flight |
| part_count | integer | not null | `ceil(declared_size / part_size)`, at most 160 |
| upload_id | varchar(255) | null | S3 multipart `UploadId`. Set at creation; set to null once the upload is completed or aborted. Not null ⇔ a multipart upload is open |
| storage_key | varchar(255) | null | `<channel-id>/<video-id>/original` in the videos bucket. Set at creation; set to null once the original is deleted (phase-03-videos/TD-16). Source of truth, never recomputed (phase-03-videos/TD-11) |
| thumbnail_key | varchar(255) | null | `<channel-id>/<video-id>/thumbnail.jpg` in the thumbnails bucket. Set when processing succeeds |
| duration_seconds | numeric(12,3) | null | Probed duration |
| width | integer | null | Display orientation: rotation metadata applied, so a portrait recording is stored as portrait |
| height | integer | null | Display orientation (as `width`) |
| video_codec | varchar(20) | null | `ffprobe` `codec_name`: `h264`, `vp8` or `vp9` |
| audio_codec | varchar(20) | null | `aac`, `mp3`, `opus` or `vorbis`; null when there is no audio stream |
| container_format | varchar(50) | null | `ffprobe` `format_name` |
| size_bytes | bigint | null | Real byte size of the stored original |
| frame_rate | numeric(8,3) | null | Average frame rate of the video stream |
| bitrate | bigint | null | Overall bitrate, bits per second |
| status_changed_at | timestamp | not null, default now() | Updated on every status transition; the reconciliation sweep measures its thresholds from it (phase-03-videos/TD-16) |
| deleted_at | timestamp | null | Soft-delete marker set by `DELETE /videos/:public_id` (`@DeleteDateColumn`, so ordinary reads skip deleted rows); the cleanup job hard-deletes the row |
| created_at | timestamp | not null, default now() | |
| updated_at | timestamp | not null, default now() | |

The nine metadata columns (`duration_seconds` … `bitrate`, phase-03-videos/TD-06) stay null until the video becomes `ready`, then are written in the same update as the `ready` transition. `audio_codec` is the only one that may stay null on a `ready` video. Postgres returns `bigint` and `numeric` as strings; the entity maps them to `number` with a column transformer. 10 GiB fits within `Number.MAX_SAFE_INTEGER`.

**Relations:** `Channel` has many `Video` (one-to-many); `Video` belongs to `Channel` through `channel_id` (`@ManyToOne` + `@JoinColumn`).
**Indexes:** unique on `public_id`; index on `channel_id`; index on `(status, status_changed_at)` for the reconciliation sweep.
**Migration:** `CreateVideos`, raw SQL following the existing migrations (`TIMESTAMP`, `ON DELETE NO ACTION`, named constraints); `down()` drops the table.

#### Object storage layout (phase-03-videos/TD-11)

| Bucket | Key | Access | Written by | Deleted by |
|--------|-----|--------|------------|------------|
| videos | `<channel-id>/<video-id>/original` | Private; reachable only through presigned URLs | Client, via presigned multipart (`PUT` per part) | Worker, on a deterministic failure; sweep, 7 days after a transient failure; cleanup job, on delete |
| thumbnails | `<channel-id>/<video-id>/thumbnail.jpg` | Anonymous `s3:GetObject` only (read a known key, never list) | Worker (`PutObject`, `image/jpeg`) | Cleanup job, on delete |

Keys are built only from internal UUIDs, never from user-supplied text. The service calls storage through the **internal** endpoint (Compose service name); it signs URLs that clients fetch with the **public** endpoint (phase-03-videos/TD-12). The worker's URL for `ffprobe`/`ffmpeg` is signed with the internal endpoint, because the worker reads from inside the Compose network.

### API Contracts

No global route prefix. Every route below lives in `VideosController`. `:public_id` is the 11-character public id; an id that does not match any row is a `404`, not a validation error.

#### POST /videos (SI-03.4)

**Request headers:**
- Authorization: Bearer `<access_token>`
- Content-Type: application/json

**Request body:**
- title: string, required — 1 to 100 characters
- size_bytes: integer, required — 1 to 10737418240
- content_type: string, required — one of `video/mp4`, `video/webm`

**Response 201:**
- public_id: string
- status: `"draft"`
- part_size: integer (bytes)
- part_count: integer
- parts: array of `{ part_number: integer (1-based), url: string }` — one presigned `UploadPart` URL per part
- url_expires_at: string (ISO-8601) — URLs are valid for 1 h

**Client upload contract:** the client sends each part with `PUT` to its `url`. Every part except the last carries exactly `part_size` bytes; the last carries the remainder. Each request includes `Content-MD5: <base64 MD5 of the part>`, and storage rejects a mismatching part (`400 BadDigest`). The client keeps no ETags and no per-part state (phase-03-videos/TD-02).

**Side effects:** generates `id` and `public_id`, then creates the multipart upload at `storage_key`, then inserts the row (`status = 'draft'`). If the insert fails, the service aborts the multipart upload and rethrows. The owning channel is resolved from the JWT `sub` through `ChannelsService`; every user has exactly one channel from registration.

**Error responses:**
- 400 VALIDATION_ERROR: the body fails validation
- 401: missing or invalid access token

---

#### GET /videos/:public_id/upload (SI-03.5)

Resume endpoint: it reports which parts storage already holds and issues new URLs for the missing ones.

**Request headers:**
- Authorization: Bearer `<access_token>`

**Response 200:**
- public_id: string
- status: `"draft"`
- part_size: integer
- part_count: integer
- uploaded_parts: array of `{ part_number: integer, size: integer }` — read from storage with `ListParts` (following its pagination), never from the client
- missing_parts: array of `{ part_number: integer, url: string }` — fresh presigned URLs (1 h). A part whose stored size differs from the plan is listed here, and re-uploading it overwrites it
- url_expires_at: string (ISO-8601)

With at most 160 parts, one response carries every missing-part URL.

**Error responses:**
- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown, deleted, or owned by another channel
- 409 UPLOAD_NOT_IN_PROGRESS: `status` is not `draft`

---

#### POST /videos/:public_id/upload/complete (SI-03.6)

**Request headers:**
- Authorization: Bearer `<access_token>`

**Request body:** none.

**Response 202:**
- public_id: string
- status: `"processing"` (or the current status on an idempotent retry)

**Behavior (phase-03-videos/TD-03):**
1. `status` is `processing`: add `process-video` again and return 202. BullMQ ignores a duplicate `jobId`, so this only recovers a job lost between commit and enqueue. `status` is `ready`: return 202 with no side effects. `status` is `error`: 409 UPLOAD_NOT_IN_PROGRESS. Otherwise (`draft`), continue.
2. `ListParts` from storage. Every part number from 1 to `part_count` must be present with its planned size: `part_size`, or `declared_size − (part_count − 1) × part_size` for the last part. Otherwise return 409 UPLOAD_INCOMPLETE naming the missing or wrong-sized parts. The video stays `draft`, so the client can resume.
3. `CompleteMultipartUpload` with the part list (part numbers + ETags) read from storage.
4. `HeadObject`: `ContentLength` must equal `declared_size`. If it does not, the video moves to `error` with `error_reason = 'UPLOAD_SIZE_MISMATCH'`, the original is deleted, and the response is 409 UPLOAD_SIZE_MISMATCH. Step 2 makes this unreachable unless storage misbehaves; TD-03 requires the confirmation.
5. Conditional transition `draft → processing` (`UPDATE … WHERE status = 'draft'`), together with `upload_id = null` and `status_changed_at = now()`, then add `process-video` (`jobId` = video id). If the update affects 0 rows, a concurrent call already won: return 202 with the current status. If the enqueue fails after the commit, the error propagates (500); a retry of this endpoint (step 1) re-enqueues; otherwise the sweep marks the video `error`/`PROCESSING_FAILED` after 30 min (phase-03-videos/TD-10 (iv), revision 2026-12-08).

**Error responses:**
- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown, deleted, or owned by another channel
- 409 UPLOAD_INCOMPLETE: parts missing or with the wrong size in storage
- 409 UPLOAD_NOT_IN_PROGRESS: `status` is `error`
- 409 UPLOAD_SIZE_MISMATCH: the assembled object's size differs from `declared_size`

---

#### GET /videos/:public_id/status (SI-03.9)

**Request headers:**
- Authorization: Bearer `<access_token>`

**Response 200:**
- public_id: string
- status: `"draft" | "processing" | "ready" | "error"`
- error_reason: string | null

**Error responses:**
- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown, deleted, or owned by another channel

---

#### GET /videos/:public_id (SI-03.9)

Public (`@Public()`).

**Response 200:**
- public_id: string
- title: string
- status: `"ready"`
- duration_seconds: number
- width: integer
- height: integer
- video_codec: string
- audio_codec: string | null
- container_format: string
- size_bytes: integer
- frame_rate: number
- bitrate: integer
- thumbnail_url: string — unsigned URL on the public endpoint: `<public endpoint>/<thumbnails bucket>/<thumbnail_key>`
- channel: `{ nickname: string, name: string }`
- created_at: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown, deleted, or `status` is not `ready`. This applies to the owner too; the owner follows progress through `GET /videos/:public_id/status`

---

#### GET /videos/:public_id/stream (SI-03.9)

Public (`@Public()`), `@SkipThrottle()`.

**Response 302:** `Location` is a presigned `GetObject` URL on the original, signed with the public endpoint and valid for 4 h (phase-03-videos/TD-07). Storage answers the player's `Range` requests with `206`, so playback never requires the whole file.

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown, deleted, or `status` is not `ready`

---

#### GET /videos/:public_id/download (SI-03.9)

Any authenticated user, not only the owner (phase-03-videos/TD-14).

**Request headers:**
- Authorization: Bearer `<access_token>`

**Response 302:** `Location` is a presigned `GetObject` URL valid for 15 min, signed with `ResponseContentDisposition: attachment; filename="<public_id>.mp4"` (`.webm` when `content_type` is `video/webm`) (phase-03-videos/TD-08).

**Error responses:**
- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown, deleted, or `status` is not `ready`

---

#### DELETE /videos/:public_id (SI-03.10)

**Request headers:**
- Authorization: Bearer `<access_token>`

**Response 204:** No content. Sets `deleted_at` and adds `cleanup-video`. From that moment the video is gone from every endpoint; storage cleanup runs in the worker (phase-03-videos/TD-16). Any status can be deleted.

**Error responses:**
- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown, already deleted, or owned by another channel

### Authorization Matrix

| Endpoint | Anonymous | Authenticated (other channel) | Owner | Throttle |
|----------|-----------|-------------------------------|-------|----------|
| POST /videos | ✗ 401 | ✓ (creates in the caller's own channel) | — | 10/min (inherited) |
| GET /videos/:public_id/upload | ✗ 401 | ✗ 404 | ✓ | 60/min |
| POST /videos/:public_id/upload/complete | ✗ 401 | ✗ 404 | ✓ | 10/min (inherited) |
| GET /videos/:public_id/status | ✗ 401 | ✗ 404 | ✓ | 60/min |
| GET /videos/:public_id | ✓ | ✓ | ✓ | 10/min (inherited) |
| GET /videos/:public_id/stream | ✓ | ✓ | ✓ | none (`@SkipThrottle()`) |
| GET /videos/:public_id/download | ✗ 401 | ✓ | ✓ | 10/min (inherited) |
| DELETE /videos/:public_id | ✗ 401 | ✗ 404 | ✓ | 10/min (inherited) |

- Authentication reuses the global `JwtAuthGuard`; only metadata and stream carry `@Public()` (phase-03-videos/TD-14).
- Ownership is checked in the service: owner-only lookups filter by the channel whose `user_id` is the JWT `sub`. "Does not exist" and "belongs to someone else" both yield `404 VIDEO_NOT_FOUND`, so the response never reveals another channel's video.
- The 60/min limits use `@Throttle()` on the route, overriding the global `ThrottlerModule` limit of 10/min.
- With streaming served directly from storage, presigned URLs are **capability URLs** for their TTL: whoever holds one can read the object until it expires. The authenticated download is therefore a product gate applied when the URL is issued (JWT + 15 min TTL + `attachment`), not a cryptographic boundary.

### Error Catalog

**Error response format:** inherited from phase-02-auth: `{ statusCode, error, message }`, with the domain code in `error` (`DomainException` + `DomainExceptionFilter`).

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| VIDEO_NOT_FOUND | 404 | Video not found | Any `/videos/:public_id` route when the id is unknown or deleted; on owner-only routes, also when it belongs to another channel; on metadata, stream and download, also when `status` is not `ready` |
| UPLOAD_NOT_IN_PROGRESS | 409 | Upload is not in progress | `GET /videos/:public_id/upload` when `status` is not `draft`; `POST /videos/:public_id/upload/complete` when `status` is `error` |
| UPLOAD_INCOMPLETE | 409 | Upload is incomplete; missing or invalid parts: `<part numbers>` | `POST /videos/:public_id/upload/complete` when storage is missing a part or holds one with the wrong size |
| UPLOAD_SIZE_MISMATCH | 409 | Uploaded file size does not match the declared size | `POST /videos/:public_id/upload/complete` when the assembled object's size differs from `declared_size` |
| VALIDATION_ERROR | 400 | array of field messages | Inherited `ValidationExceptionFilter`: `POST /videos` with an invalid body |
| — | 401 | Unauthorized | Inherited `JwtAuthGuard`: a protected route without a valid access token |
| — | 429 | ThrottlerException: Too Many Requests | Inherited `ThrottlerGuard`: the route's limit exceeded |

#### Processing failure reasons (`error_reason`)

Persisted on the row and exposed by `GET /videos/:public_id/status`; never returned as HTTP errors (phase-03-videos/TD-10, TD-15, TD-16).

| error_reason | Class | Trigger | Original file |
|--------------|-------|---------|---------------|
| UNSUPPORTED_FORMAT | deterministic | Container, video codec or audio codec outside the allowlist (MP4 + H.264 + AAC/MP3, or WebM + VP8/VP9 + Opus/Vorbis, audio optional), or the probed container disagrees with the declared `content_type` | Deleted immediately |
| NO_VIDEO_STREAM | deterministic | `ffprobe` finds no video stream (cover art attached as a picture does not count) | Deleted immediately |
| CORRUPT_FILE | deterministic | `ffprobe` cannot parse the input, the duration is missing or ≤ 0, or no frame can be extracted for the thumbnail | Deleted immediately |
| UPLOAD_SIZE_MISMATCH | deterministic | Set by the API at upload complete (see above) | Deleted immediately |
| PROCESSING_FAILED | transient, retries exhausted | A recognized storage 5xx, network error or timeout persisting through every attempt, or a `processing` row stranded for 30 min with no pending job (marked by the sweep) | Kept 7 days, then deleted by the sweep |
| UNKNOWN_PROCESSING_ERROR | transient, retries exhausted | An `ffprobe`/`ffmpeg` failure the classifier does not recognize, persisting through every attempt; the `stderr` in the worker log tells what happened | Kept 7 days, then deleted by the sweep |

### Events/Messages

All jobs go through a single BullMQ queue named `videos` on the Compose `redis` service (phase-03-videos/TD-01). The worker is a separate entrypoint of the same project and image, booted with `createApplicationContext` and running as its own Compose service (phase-03-videos/TD-04). One processor on `videos` dispatches on `job.name`. BullMQ ignores an `add` whose `jobId` already exists, so every re-enqueue first removes the terminal job with that id.

#### process-video

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId` = `videoId`; `attempts: 3`; `backoff: { type: 'exponential', delay: 5000 }` (env-configurable, phase-03-videos/TD-01).
**Producer:** `VideosService` on `POST /videos/:public_id/upload/complete`; the reconciliation sweep for stranded `processing` rows (per phase-03-videos/TD-03, TD-10).
**Consumer:** the video processor in the worker (per phase-03-videos/TD-04).
**Trigger:** the video moved from `draft` to `processing`.
**Steps:**
1. Load the row, including deleted rows. If it is missing, deleted, or not `processing`, finish as a no-op.
2. Presign a `GetObject` URL on `storage_key` (internal endpoint, 15 min, phase-03-videos/TD-05).
3. Run `ffprobe` (JSON: format + streams) on the URL through the injectable `execFile` runner, which never uses a shell (phase-03-videos/TD-06). A pure parser extracts the nine metadata fields, applies the rotation to `width`/`height`, and checks the allowlist (phase-03-videos/TD-15).
4. Run `ffmpeg` with input seek `-ss <10% of duration>` before `-i <url>`, `-frames:v 1`, JPEG to `pipe:1`, then `PutObject` the result to the thumbnails bucket at `thumbnail_key`.
5. Conditional update to `ready` with the metadata, `thumbnail_key` and `status_changed_at` (`WHERE status = 'processing' AND deleted_at IS NULL`). If it affects 0 rows, the video was deleted meanwhile: delete the thumbnail just written.

**Failure handling (phase-03-videos/TD-10 (i)–(ii)):** the processing service never swallows errors. The processor catches only to classify, then rethrows:
- **Deterministic** (`UNSUPPORTED_FORMAT`, `NO_VIDEO_STREAM`, `CORRUPT_FILE`): move to `error` with the reason, delete the original and set `storage_key = null`, then throw `UnrecoverableError`, so BullMQ skips the remaining attempts. If deleting the original fails, the failure is logged and the sweep retries it.
- **Transient** (recognized network/storage errors and timeouts → `PROCESSING_FAILED`; unrecognized `ffprobe`/`ffmpeg` failures → `UNKNOWN_PROCESSING_ERROR`, since keeping the original is the safe default): rethrow so BullMQ retries. On the last attempt (`attemptsMade + 1 >= attempts`), first move to `error` with that reason; the original is kept.
- The terminal-failure listener (the worker's `failed` event) logs the video id, the reason and the `ffprobe`/`ffmpeg` stderr, and never rethrows.

**Delivery semantics:** at-least-once; the consumer is idempotent through the status guard in step 1 and the conditional update in step 5 (per phase-03-videos/TD-01).

#### cleanup-video

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId` = `cleanup-<videoId>`; same attempts and backoff as `process-video`.
**Producer:** `VideosService` on `DELETE /videos/:public_id`; the reconciliation sweep for stalled deletes (per phase-03-videos/TD-14, TD-16).
**Consumer:** the video processor in the worker.
**Trigger:** the video was soft-deleted.
**Steps:** load the row, including deleted rows; finish as a no-op if it is gone. If `upload_id` is not null, `AbortMultipartUpload` (an upload that no longer exists is tolerated). Delete every object under `<channel-id>/<video-id>/` in both buckets (list + batch delete). Hard-delete the row last, so a failure before that point leaves the row for a retry.
**Delivery semantics:** at-least-once; every step is idempotent.

#### reconcile-videos

**Payload:**

```json
{}
```

**Schedule:** BullMQ job scheduler with id `reconcile-videos`, every 15 min, registered by the worker on boot (phase-03-videos/TD-16). The exact bullmq v6 scheduler API is confirmed with context7 at implementation.
**Producer:** the worker's scheduler. **Consumer:** the video processor in the worker.
**Passes** (each one idempotent; thresholds are env-configurable with Joi defaults):
1. **Orphan drafts:** `status = 'draft'` and `status_changed_at` older than 24 h → `AbortMultipartUpload`, then delete the row.
2. **Stranded processing:** `status = 'processing'`, `status_changed_at` older than 30 min, and no waiting, delayed or active job with `jobId` = video id → move to `error` with `PROCESSING_FAILED`; the original is kept (7-day retention, pass 3). No job is added, so a file that kills the worker cannot loop (phase-03-videos/TD-10 (iv), TD-16, revisions 2026-12-08).
3. **Original retention:** `status = 'error'`, `storage_key` not null, and either a deterministic `error_reason` or `status_changed_at` older than 7 days → delete the original and set `storage_key = null`.
4. **Stalled deletes:** `deleted_at` older than 30 min (`VIDEO_STUCK_CLEANUP_MINUTES`, its own variable), row still present, and no pending `cleanup-<videoId>` job → remove the terminal job, if any, and add `cleanup-video` again.

**Delivery semantics:** best-effort periodic; a missed run is covered by the next one.

---

## Dependency Map

```
SI-03.1 (root — infra: MinIO, Redis, FFmpeg, config)
├── SI-03.2 — depends on SI-03.1 (storage precisa do MinIO e da config)
│   ├── SI-03.4 — depends on SI-03.2 + SI-03.3 (cria multipart e linha draft)
│   │   ├── SI-03.5 — depends on SI-03.4 (retomada sobre o vídeo criado)
│   │   │   ├── SI-03.7 — depends on SI-03.5 + SI-03.6 (findOwned + produtor de jobs)
│   │   │   ├── SI-03.11 — depends on SI-03.5 (findOwned)
│   │   │   └── SI-03.16 — depends on SI-03.5 + SI-03.6 + SI-03.15 (findOwned + enqueueCleanup + consumidor)
│   │   └── SI-03.12 — depends on SI-03.4 (controller/módulo existentes)
│   │       ├── SI-03.13 — depends on SI-03.12 (findReady)
│   │       └── SI-03.14 — depends on SI-03.12 (findReady)
│   └── SI-03.8 — depends on SI-03.1 + SI-03.2 (ffmpeg + URLs pré-assinadas)
│       └── SI-03.9 — depends on SI-03.3 + SI-03.8 (entidade + análise de mídia)
│           └── SI-03.10 — depends on SI-03.6 + SI-03.9 (fila + serviço de processamento)
│               ├── SI-03.15 — depends on SI-03.10 (processor do worker)
│               └── SI-03.17 — depends on SI-03.10 + SI-03.15 (worker + VideoMaintenanceModule)
│                   └── SI-03.19 — depends on SI-03.17 (emenda: passada 2 marca PROCESSING_FAILED)
└── SI-03.6 — depends on SI-03.1 (Redis e config da fila)
SI-03.3 (root — entidade Video + migration)
SI-03.18 — depends on SI-03.1 … SI-03.17 (documenta o estado final)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: MinIO, Redis, FFmpeg e configuração
- [ ] SI-03.2 — StorageModule: cliente S3 com endpoints interno e público
- [ ] SI-03.3 — Entidade Video e migration CreateVideos
- [ ] SI-03.4 — Endpoint POST /videos (pré-cadastro + início do upload)
- [ ] SI-03.5 — Endpoint GET /videos/:public_id/upload (retomada do upload)
- [ ] SI-03.6 — Fila de vídeos: conexão BullMQ e produtor de jobs
- [ ] SI-03.7 — Endpoint POST /videos/:public_id/upload/complete
- [ ] SI-03.8 — Análise de mídia: runner FFmpeg, parser do ffprobe e allowlist
- [ ] SI-03.9 — Serviço de processamento: metadados, thumbnail e estados finais
- [ ] SI-03.10 — Worker: entrypoint, processor da fila e serviço no Compose
- [ ] SI-03.11 — Endpoint GET /videos/:public_id/status
- [ ] SI-03.12 — Endpoint GET /videos/:public_id (metadados públicos)
- [ ] SI-03.13 — Endpoint GET /videos/:public_id/stream
- [ ] SI-03.14 — Endpoint GET /videos/:public_id/download
- [ ] SI-03.15 — Limpeza de vídeo excluído no worker (cleanup-video)
- [ ] SI-03.16 — Endpoint DELETE /videos/:public_id
- [ ] SI-03.17 — Varredura de reconciliação (reconcile-videos)
- [ ] SI-03.18 — Fechamento: documentação da IA, arquitetura e OpenAPI
- [ ] SI-03.19 (amendment of SI-03.17) — Varredura: `processing` preso vira `error` com `PROCESSING_FAILED`

**Full test suites:**

- [ ] Unit + integration tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation check passes (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`docker compose exec nestjs-api npm run build`) — gera `dist/main.js` e `dist/worker.main.js`
