---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.16
target_file: test/videos-delete.e2e-spec.ts
---

# DELETE /videos/:public_id — Test Plan

## Application Overview

`DELETE /videos/:public_id` exclui um vídeo em qualquer status. Só o dono pode chamar. A API preenche `deleted_at` (soft delete) e enfileira `cleanup-video` com `jobId = cleanup-<video-id>`; a partir daí o vídeo some de todas as rotas. A remoção dos objetos nos dois buckets e da linha é feita pelo worker, de forma assíncrona. Vídeo de outro canal, inexistente ou já excluído responde `404 VIDEO_NOT_FOUND`.

## Test Scenarios

### 1. DELETE /videos/:public_id

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] })` reproduzindo de `main.ts` o `ValidationPipe` e os filtros `ValidationExceptionFilter` + `DomainExceptionFilter`; obter a fila via `app.get(getQueueToken('videos'))`; `afterAll`: `app.close()`. `beforeEach`: `cleanAllTables(dataSource)`, `throttlerStorage.storage.clear()`, `queue.obliterate({ force: true })`. `afterEach`: `deletePrefix` dos prefixos de canal criados nos dois buckets. Dono e outro usuário via `registerConfirmAndLogin`. Fixture `seedReadyVideo(owner)` (mesma de `videos-details.plan.md`). O worker **não** roda neste processo — a limpeza do storage é coberta pelo teste de integração de `VideoCleanupService` (SI-03.15).

#### 1.1. exclui-e-enfileira-limpeza

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: `seedReadyVideo(owner)`
  2. DELETE /videos/:public_id como dono
    - expect: status `204` sem corpo
    - expect: a linha (consultada com `withDeleted`) tem `deleted_at` preenchido
    - expect: a fila `videos` tem um job `cleanup-video` com `jobId = cleanup-<video-id>` e `data = { videoId }`

#### 1.2. video-some-de-todas-as-rotas

**Covers AC:** #2, #3
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: `seedReadyVideo(owner)` e DELETE /videos/:public_id como dono
  2. GET /videos/:public_id, GET /videos/:public_id/stream (sem token), GET /videos/:public_id/download e GET /videos/:public_id/status (como dono)
    - expect: os quatro retornam `404` com `error: "VIDEO_NOT_FOUND"`
  3. DELETE /videos/:public_id de novo, como dono
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`

#### 1.3. outro-canal-nao-exclui

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: `seedReadyVideo(owner)`
  2. DELETE /videos/:public_id autenticado como o outro usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
    - expect: a linha continua com `deleted_at` nulo e a fila sem job de limpeza
  3. GET /videos/:public_id sem token
    - expect: status `200`
  4. DELETE /videos/:public_id sem token
    - expect: status `401`
