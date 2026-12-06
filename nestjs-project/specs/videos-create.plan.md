---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.4
target_file: test/videos-create.e2e-spec.ts
---

# POST /videos — Test Plan

## Application Overview

`POST /videos` inicia o upload de um vídeo. O usuário autenticado envia título, tamanho e tipo do arquivo; a API pré-cadastra o vídeo como rascunho (`status: "draft"`) no canal do usuário, abre um multipart upload no bucket `videos` e devolve uma URL pré-assinada por parte (64 MiB cada, até 160 partes para 10 GiB). Os bytes vão do cliente direto ao storage — a API nunca os recebe. A resposta expõe só o `public_id` (11 caracteres), nunca o id interno nem o `upload_id`.

## Test Scenarios

### 1. POST /videos

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] })`, reproduzindo de `main.ts` o `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) e os filtros `ValidationExceptionFilter` + `DomainExceptionFilter`; `afterAll`: `app.close()`. `beforeEach`: `cleanAllTables(dataSource)`, `throttlerStorage.storage.clear()` e `obliterate` da fila `videos` (`getQueueToken('videos')`). `afterEach`: `deletePrefix` do prefixo `<channel-id>/` de cada canal criado, nos buckets `videos` e `thumbnails`. Usuário autenticado via helper `registerConfirmAndLogin` (padrão de `test/auth.e2e-spec.ts`). `VIDEO_PART_SIZE_BYTES` no default (64 MiB).

#### 1.1. cria-rascunho-e-devolve-urls-das-partes

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. POST /videos com `Authorization: Bearer <access_token>` e body `{ "title": "Meu vídeo", "size_bytes": 150000000, "content_type": "video/mp4" }`
    - expect: status `201`
    - expect: body com `public_id` (string de 11 caracteres), `status: "draft"`, `part_size: 67108864`, `part_count: 3`
    - expect: `parts` com 3 itens, `part_number` 1, 2 e 3, cada um com `url` string apontando para o host de `STORAGE_PUBLIC_ENDPOINT`
    - expect: `url_expires_at` ISO-8601 entre 55 e 65 minutos à frente do instante da requisição
  2. Consultar a tabela `videos` pelo `public_id` devolvido
    - expect: uma linha com `status = 'draft'`, `title = 'Meu vídeo'`, `declared_size = 150000000`, `channel_id` igual ao canal do usuário, `upload_id` não nulo e `storage_key = '<channel-id>/<video-id>/original'`

#### 1.2. rejeita-body-invalido

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. POST /videos autenticado com `size_bytes: 10737418241` (1 byte acima de 10 GiB)
    - expect: status `400` com `error: "VALIDATION_ERROR"` e `message` (array) citando `size_bytes`
  2. POST /videos autenticado com `content_type: "video/quicktime"`
    - expect: status `400` com `error: "VALIDATION_ERROR"` e `message` citando `content_type`
  3. Contar linhas em `videos`
    - expect: nenhuma linha foi criada

#### 1.3. exige-autenticacao

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. POST /videos sem header `Authorization`, com body válido
    - expect: status `401`
    - expect: nenhuma linha em `videos`

#### 1.4. public-ids-unicos-e-sem-ids-internos

**Covers AC:** #5, #6
**Source:** auto
**Last sync:** 2026-12-06T22:05:10Z

**Steps:**
  1. POST /videos duas vezes seguidas, autenticado, com bodies válidos
    - expect: ambas `201`
    - expect: os dois `public_id` têm 11 caracteres no alfabeto base64url (`[A-Za-z0-9_-]`) e são diferentes entre si
  2. Inspecionar as chaves do body de uma das respostas
    - expect: o body não contém `id`, `upload_id`, `storage_key` nem `channel_id`
