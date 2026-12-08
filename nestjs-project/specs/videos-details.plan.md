---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.12
target_file: test/videos-details.e2e-spec.ts
---

# GET /videos/:public_id — Test Plan

## Application Overview

`GET /videos/:public_id` é a URL única do vídeo. É pública (`@Public()`): qualquer pessoa com o link vê título, os 9 metadados extraídos no processamento, a URL da thumbnail (não assinada, no bucket público `thumbnails`) e o canal (`nickname`, `name`) — desde que o vídeo esteja `ready`. Em qualquer outro estado, ou apagado, responde `404 VIDEO_NOT_FOUND` para todos, inclusive o dono (que acompanha pelo `/status`). A resposta nunca expõe identificadores internos.

## Test Scenarios

### 1. GET /videos/:public_id

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] })` reproduzindo de `main.ts` o `ValidationPipe` e os filtros `ValidationExceptionFilter` + `DomainExceptionFilter`; `afterAll`: `app.close()`. `beforeEach`: `cleanAllTables(dataSource)`, `throttlerStorage.storage.clear()`. `afterEach`: `deletePrefix` dos prefixos de canal criados nos dois buckets. Dono via `registerConfirmAndLogin`. Fixture `seedReadyVideo(owner)`: grava via `StorageService.putObject` um MP4 curto (gerado no setup com `ffmpeg -f lavfi`) em `<channel-id>/<video-id>/original` no bucket `videos` e um JPEG em `<channel-id>/<video-id>/thumbnail.jpg` no bucket `thumbnails`, e insere a linha com `status = 'ready'`, os 9 metadados e `thumbnail_key`.

#### 1.1. video-pronto-e-publico

**Covers AC:** #1, #4
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: `seedReadyVideo(owner)`
  2. GET /videos/:public_id sem header `Authorization`
    - expect: status `200`
    - expect: body com `public_id`, `title`, `status: "ready"`, `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `container_format`, `size_bytes`, `frame_rate`, `bitrate` (com os valores semeados), `thumbnail_url`, `channel: { nickname, name }` do canal do dono e `created_at` ISO-8601
    - expect: o body não contém `id`, `storage_key`, `thumbnail_key`, `upload_id` nem `channel_id`

#### 1.2. thumbnail-acessivel-sem-autenticacao

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: `seedReadyVideo(owner)` e GET /videos/:public_id
  2. `GET` anônimo (sem assinatura) em `thumbnail_url`
    - expect: status `200` com `Content-Type: image/jpeg` e corpo começando com os bytes `FF D8`

#### 1.3. nao-pronto-e-404-ate-para-o-dono

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: dono cria um vídeo e a linha é atualizada para `status = 'processing'`
  2. GET /videos/:public_id sem token
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. GET /videos/:public_id autenticado como o dono
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  4. Arrange: `seedReadyVideo(owner)` e preencher `deleted_at`; GET /videos/:public_id
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
