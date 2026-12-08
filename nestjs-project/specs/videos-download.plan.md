---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.14
target_file: test/videos-download.e2e-spec.ts
---

# GET /videos/:public_id/download — Test Plan

## Application Overview

`GET /videos/:public_id/download` é o download do vídeo, restrito a usuários autenticados — qualquer usuário logado, não só o dono. Para um vídeo `ready`, responde `302` com `Location` igual a uma URL `GetObject` pré-assinada, válida por 15 min, que força o navegador a salvar o arquivo (`Content-Disposition: attachment; filename="<public_id>.mp4"`, ou `.webm` para `video/webm`). O storage entrega os bytes. Sem token responde `401`; vídeo que não está `ready` responde `404 VIDEO_NOT_FOUND`.

## Test Scenarios

### 1. GET /videos/:public_id/download

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] })` reproduzindo de `main.ts` o `ValidationPipe` e os filtros `ValidationExceptionFilter` + `DomainExceptionFilter`; `afterAll`: `app.close()`. `beforeEach`: `cleanAllTables(dataSource)`, `throttlerStorage.storage.clear()`. `afterEach`: `deletePrefix` dos prefixos de canal criados nos dois buckets. Dono e outro usuário via `registerConfirmAndLogin`. Fixture `seedReadyVideo(owner)` (mesma de `videos-details.plan.md`, com `content_type = 'video/mp4'`). Supertest **sem** seguir redirects.

#### 1.1. usuario-logado-recebe-url-de-download

**Covers AC:** #1, #2, #3
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: `seedReadyVideo(owner)`
  2. GET /videos/:public_id/download autenticado como o **outro** usuário (não dono)
    - expect: status `302`
    - expect: query de `Location` com `X-Amz-Expires=900`
  3. `GET` na `Location`
    - expect: status `200`
    - expect: header `Content-Disposition: attachment; filename="<public_id>.mp4"`
    - expect: corpo idêntico, byte a byte, ao MP4 semeado

#### 1.2. exige-autenticacao

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: `seedReadyVideo(owner)`
  2. GET /videos/:public_id/download sem header `Authorization`
    - expect: status `401`

#### 1.3. nao-pronto-e-404

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: dono cria um vídeo e a linha é atualizada para `status = 'processing'`
  2. GET /videos/:public_id/download autenticado como o dono
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
