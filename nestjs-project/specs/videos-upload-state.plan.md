---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: test/videos-upload-state.e2e-spec.ts
---

# GET /videos/:public_id/upload — Test Plan

## Application Overview

`GET /videos/:public_id/upload` permite retomar um upload interrompido. Só o dono do vídeo pode chamar. A API lê do storage (`ListParts`) quais partes já chegaram — nunca confia no cliente —, devolve as enviadas em `uploaded_parts` e emite URLs pré-assinadas novas (1 h) para as faltantes em `missing_parts`; uma parte com tamanho diferente do plano conta como faltante. Só vale enquanto o vídeo está em `draft`. Vídeo inexistente, apagado ou de outro canal responde o mesmo `404 VIDEO_NOT_FOUND`. A rota tem limite de 60 req/min.

## Test Scenarios

### 1. GET /videos/:public_id/upload

**Setup:** `beforeAll`: `process.env.VIDEO_PART_SIZE_BYTES = '5242880'` antes de compilar o módulo (partes de 5 MiB, o mínimo do S3, para uploads reais pequenos); `Test.createTestingModule({ imports: [AppModule] })` reproduzindo de `main.ts` o `ValidationPipe` e os filtros `ValidationExceptionFilter` + `DomainExceptionFilter`; `afterAll`: `app.close()`. `beforeEach`: `cleanAllTables(dataSource)`, `throttlerStorage.storage.clear()`, `obliterate` da fila `videos`. `afterEach`: `abortMultipartUpload` dos uploads abertos e `deletePrefix` dos prefixos de canal criados. Dois usuários (dono e outro) via `registerConfirmAndLogin`. Helper `putPart(url, bytes)`: `PUT` na URL pré-assinada com header `Content-MD5` (base64 do MD5 da parte). Vídeo de teste: `POST /videos` com `size_bytes = 12582912` (12 MiB → 3 partes: 5 MiB, 5 MiB, 2 MiB).

#### 1.1. lista-enviadas-e-reemite-faltantes

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Dono cria o vídeo e envia as partes 1 e 2 com `putPart`
    - expect: os dois `PUT` retornam `200`
  2. GET /videos/:public_id/upload autenticado como dono
    - expect: status `200` com `status: "draft"`, `part_size: 5242880`, `part_count: 3`
    - expect: `uploaded_parts` = `[{ part_number: 1, size: 5242880 }, { part_number: 2, size: 5242880 }]`
    - expect: `missing_parts` com um único item, `part_number: 3`, com `url` nova
  3. `putPart` da parte 3 (2 MiB) na `url` recebida em `missing_parts`
    - expect: o storage aceita com `200`
  4. GET /videos/:public_id/upload de novo
    - expect: `uploaded_parts` com as 3 partes e `missing_parts` vazio

#### 1.2. parte-com-tamanho-errado-conta-como-faltante

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Dono cria o vídeo e envia a parte 1 com 1 MiB (em vez de 5 MiB) pela URL dela
    - expect: o storage aceita o `PUT`
  2. GET /videos/:public_id/upload como dono
    - expect: `uploaded_parts` não contém a parte 1
    - expect: `missing_parts` contém as partes 1, 2 e 3

#### 1.3. outro-canal-e-inexistente-respondem-igual

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. GET /videos/:public_id/upload do vídeo do dono, autenticado como o outro usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. GET /videos/AAAAAAAAAAA/upload (`public_id` inexistente) autenticado como o dono
    - expect: status `404` com o mesmo body `{ statusCode: 404, error: "VIDEO_NOT_FOUND", message }`
  3. GET /videos/:public_id/upload sem token
    - expect: status `401`

#### 1.4. fora-de-draft-retorna-409

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: atualizar a linha do vídeo para `status = 'processing'` direto no banco
  2. GET /videos/:public_id/upload como dono
    - expect: status `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`

#### 1.5. limite-de-60-por-minuto

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Dono chama GET /videos/:public_id/upload 60 vezes em sequência
    - expect: todas retornam `200` (incluindo a 11ª, acima do limite global de 10/min)
  2. Dono faz a 61ª chamada no mesmo minuto
    - expect: status `429`
