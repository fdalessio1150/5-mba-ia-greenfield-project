---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/:public_id/upload/complete — Test Plan

## Application Overview

`POST /videos/:public_id/upload/complete` é o aviso do cliente de que terminou de enviar as partes. Só o dono pode chamar. A API confere no storage (`ListParts`) se todas as partes estão presentes com o tamanho planejado, monta o arquivo (`CompleteMultipartUpload` com as ETags lidas do storage), confirma o tamanho final (`HeadObject` = `declared_size`), passa o vídeo de `draft` para `processing` numa atualização condicional e enfileira `process-video` com `jobId` = id do vídeo. A chamada é idempotente: repetir com o vídeo em `processing` responde `202` e só reenfileira se o job tiver se perdido (o BullMQ ignora `jobId` repetido); em `ready` responde `202` sem efeitos; em `error` responde `409 UPLOAD_NOT_IN_PROGRESS`.

## Test Scenarios

### 1. POST /videos/:public_id/upload/complete

**Setup:** `beforeAll`: `process.env.VIDEO_PART_SIZE_BYTES = '5242880'` antes de compilar o módulo; `Test.createTestingModule({ imports: [AppModule] })` reproduzindo de `main.ts` o `ValidationPipe` e os filtros `ValidationExceptionFilter` + `DomainExceptionFilter`; obter a fila via `app.get(getQueueToken('videos'))`; `afterAll`: `app.close()`. `beforeEach`: `cleanAllTables(dataSource)`, `throttlerStorage.storage.clear()`, `queue.obliterate({ force: true })`. `afterEach`: `abortMultipartUpload` dos uploads abertos e `deletePrefix` dos prefixos de canal criados. Dono e outro usuário via `registerConfirmAndLogin`. Helper `putPart(url, bytes)` com `Content-MD5`. Vídeo de teste: `POST /videos` com `size_bytes = 12582912` (3 partes). O worker **não** roda neste processo — os jobs ficam na fila para inspeção.

#### 1.1. completa-upload-e-enfileira-processamento

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Dono cria o vídeo e envia as 3 partes com `putPart`
  2. POST /videos/:public_id/upload/complete como dono
    - expect: status `202` com `{ public_id, status: "processing" }`
  3. Inspecionar banco, storage e fila
    - expect: a linha tem `status = 'processing'`, `upload_id` nulo e `status_changed_at` atualizado
    - expect: `HeadObject` em `<channel-id>/<video-id>/original` no bucket `videos` devolve `ContentLength = 12582912`
    - expect: a fila `videos` tem exatamente um job `process-video` com `jobId` igual ao id do vídeo e `data = { videoId }`

#### 1.2. parte-faltante-retorna-409-e-permite-retomar

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Dono cria o vídeo e envia só as partes 1 e 3
  2. POST /videos/:public_id/upload/complete como dono
    - expect: status `409` com `error: "UPLOAD_INCOMPLETE"` e `message` contendo `2`
    - expect: a linha continua `status = 'draft'` com `upload_id` não nulo; a fila está vazia
  3. GET /videos/:public_id/upload, `putPart` da parte 2 na URL de `missing_parts` e novo POST .../upload/complete
    - expect: status `202` com `status: "processing"`

#### 1.3. repeticao-e-idempotente

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Completar um upload com sucesso (como em 1.1)
  2. POST /videos/:public_id/upload/complete de novo, como dono
    - expect: status `202` com `status: "processing"`
    - expect: a fila continua com um único job para o `jobId` do vídeo
  3. Arrange: remover o job da fila (simula job perdido) e repetir o POST
    - expect: status `202` e a fila volta a ter um job `process-video` com o `jobId` do vídeo
  4. Arrange: atualizar a linha para `status = 'ready'` e repetir o POST
    - expect: status `202` com `status: "ready"`, sem novo job

#### 1.4. video-em-error-retorna-409

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: atualizar a linha de um vídeo do dono para `status = 'error'`, `error_reason = 'UNSUPPORTED_FORMAT'`
  2. POST /videos/:public_id/upload/complete como dono
    - expect: status `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`

#### 1.5. outro-canal-retorna-404

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. POST /videos/:public_id/upload/complete do vídeo do dono, autenticado como o outro usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
    - expect: a linha continua `draft` e a fila vazia
  2. Mesma chamada sem token
    - expect: status `401`

#### 1.6. chamadas-simultaneas-geram-um-job

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Dono cria o vídeo e envia as 3 partes
  2. Disparar dois POST /videos/:public_id/upload/complete em paralelo (`Promise.all`)
    - expect: as duas respostas têm status `202`
    - expect: a linha termina em `processing` e a fila tem exatamente um job para o vídeo
