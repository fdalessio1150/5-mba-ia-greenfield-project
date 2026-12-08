---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.13
target_file: test/videos-stream.e2e-spec.ts
---

# GET /videos/:public_id/stream — Test Plan

## Application Overview

`GET /videos/:public_id/stream` é a reprodução por streaming. A rota é pública e sem limite de taxa (`@SkipThrottle()`): para um vídeo `ready`, responde `302` com `Location` igual a uma URL `GetObject` pré-assinada do original, assinada com o endpoint público e válida por 4 h. Os bytes saem direto do storage, que atende requisições `Range` com `206` — o player começa sem baixar o arquivo inteiro. Vídeo que não está `ready`, inexistente ou apagado responde `404 VIDEO_NOT_FOUND`.

## Test Scenarios

### 1. GET /videos/:public_id/stream

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] })` reproduzindo de `main.ts` o `ValidationPipe` e os filtros `ValidationExceptionFilter` + `DomainExceptionFilter`; `afterAll`: `app.close()`. `beforeEach`: `cleanAllTables(dataSource)`, `throttlerStorage.storage.clear()`. `afterEach`: `deletePrefix` dos prefixos de canal criados nos dois buckets. Dono via `registerConfirmAndLogin`. Fixture `seedReadyVideo(owner)` (mesma de `videos-details.plan.md`: MP4 curto no bucket `videos`, JPEG no `thumbnails`, linha `ready` com metadados). Supertest **sem** seguir redirects, para inspecionar o `302`.

#### 1.1. redireciona-para-url-assinada-publica

**Covers AC:** #1, #3
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: `seedReadyVideo(owner)`
  2. GET /videos/:public_id/stream sem token
    - expect: status `302`
    - expect: `Location` com o host de `STORAGE_PUBLIC_ENDPOINT`, caminho `/videos/<channel-id>/<video-id>/original` e query com `X-Amz-Signature`
    - expect: query de `Location` com `X-Amz-Expires=14400`

#### 1.2. storage-atende-range-com-206

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: `seedReadyVideo(owner)` e GET /videos/:public_id/stream para obter `Location`
  2. `GET` na `Location` com header `Range: bytes=0-1023`
    - expect: status `206`
    - expect: header `Content-Range: bytes 0-1023/<tamanho do original>`
    - expect: corpo com exatamente 1024 bytes, iguais aos primeiros 1024 bytes do MP4 semeado

#### 1.3. nao-pronto-e-404

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: para cada `status` em `draft`, `processing` e `error`, ajustar a linha de um vídeo do dono
  2. GET /videos/:public_id/stream sem token
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"` nos três casos
  3. GET /videos/AAAAAAAAAAA/stream (`public_id` inexistente)
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`

#### 1.4. sem-limite-de-taxa

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: `seedReadyVideo(owner)`
  2. GET /videos/:public_id/stream 15 vezes em sequência, sem token
    - expect: todas retornam `302`; nenhuma retorna `429`
