---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.11
target_file: test/videos-status.e2e-spec.ts
---

# GET /videos/:public_id/status — Test Plan

## Application Overview

`GET /videos/:public_id/status` é a rota de acompanhamento do dono: devolve `{ public_id, status, error_reason }` em qualquer estado do ciclo (`draft`, `processing`, `ready`, `error`), para o cliente fazer polling enquanto o worker processa. Só o dono pode chamar; vídeo de outro canal, inexistente ou apagado responde `404 VIDEO_NOT_FOUND`. O limite é de 60 req/min, acima do global de 10/min, porque polling é o uso normal da rota.

## Test Scenarios

### 1. GET /videos/:public_id/status

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] })` reproduzindo de `main.ts` o `ValidationPipe` e os filtros `ValidationExceptionFilter` + `DomainExceptionFilter`; `afterAll`: `app.close()`. `beforeEach`: `cleanAllTables(dataSource)`, `throttlerStorage.storage.clear()`, `obliterate` da fila `videos`. `afterEach`: `abortMultipartUpload` dos uploads abertos e `deletePrefix` dos prefixos de canal criados. Dono e outro usuário via `registerConfirmAndLogin`. Vídeo de teste criado com `POST /videos`; estados `error` preparados com update direto na linha.

#### 1.1. rascunho-recem-criado

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Dono cria um vídeo com POST /videos
  2. GET /videos/:public_id/status como dono
    - expect: status `200` com body exatamente `{ public_id, status: "draft", error_reason: null }`

#### 1.2. erro-mostra-o-motivo

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Arrange: atualizar a linha para `status = 'error'`, `error_reason = 'UNSUPPORTED_FORMAT'`
  2. GET /videos/:public_id/status como dono
    - expect: status `200` com `status: "error"` e `error_reason: "UNSUPPORTED_FORMAT"`

#### 1.3. acesso-negado-sem-revelar-existencia

**Covers AC:** #3, #4
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. GET /videos/:public_id/status do vídeo do dono, autenticado como o outro usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. Arrange: preencher `deleted_at` no vídeo; GET /videos/:public_id/status como dono
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. GET /videos/:public_id/status sem token
    - expect: status `401`

#### 1.4. limite-de-60-por-minuto

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. Dono chama GET /videos/:public_id/status 60 vezes em sequência
    - expect: todas retornam `200`
  2. Dono faz a 61ª chamada no mesmo minuto
    - expect: status `429`
