# 피클AI 수신 규격 v2

상태: v2 전용(9단계 전환, 12단계에서 v1 제거 2026-11-25). `POST /api/ingest` 는 `lib/ingest-service.ts` 의 `handleIngestV2` 로 처리한다. 저장 처리는 v2 하나뿐이고, HTTP 입력 형식만 두 가지다: v2 본문(숫자 `version` 2)과 폰 단축어의 카드 문자 본문(`card_sms`, ⑫ — 서버가 v2 transactions 본문으로 바꿔 같은 `handleIngest` 로 저장). 활성 dataset 은 모두 v2 로 수신을 확인했다(2026-11-25).
모든 예시는 가짜 값이다(실제 가맹점·이름·금액 아님).

## ① 경로·인증·버전 구분

- 경로·인증: `POST /api/ingest`, `Authorization: Bearer <PICKLE_INGEST_TOKEN>`, `Content-Type: application/json`.
- `POST /api/ingest` 는 v2 본문(숫자 `version` 2) 또는 키가 `card_sms` 하나이고 값이 문자열인 카드 문자 본문(⑫, 서버가 v2 transactions 본문으로 바꿔 같은 `handleIngest` 로 저장)을 받는다.
- 410: 두 입력 분기(v2 본문·카드 문자 본문) 어디에도 해당하지 않는 유효한 JSON 본문(`version` 없음·문자열 `"2"`·`card_sms` 값이 문자열이 아님·`card_sms` 외 키가 섞이고 `version` 없음 등)은 DB 를 부르지 않고 `410 {"error":"v1 ingest removed","hint":"send version 2"}` 를 돌려준다(옛 v1 수신은 12단계에서 제거).
- `card_sms` 와 숫자 `version` 2 가 섞인 본문은 카드 문자가 아니라 v2 본문으로 보고 엄격한 스키마(②)로 검사하므로 `422 Ingest v2 validation failed`(DB 호출 없음)다.

## ② 본문 형식과 검사 규칙

형식 검사는 zod 4(`lib/ingest-v2.ts`, 2026-12-12 보안 알림으로 3 → 4)로 한다. 받는 형식·거절 규칙은 그대로다.

```text
{
  version: 2,                         // 리터럴 2
  run: {
    run_id: uuid,
    dataset: transactions | settlements | news | points | applications | subscriptions | tasks | events | journal,
    source_system: 문자열 1~100자,
    source_as_of: ISO 시각(오프셋 포함) | null,
    collected_at: ISO 시각(오프셋 포함),
    status: "success" | "failed",     // 생략 시 success
    error_code: /^[A-Z0-9_:-]{1,100}$/ | null   // 생략 시 null
  },
  items: [ 항목 스키마 ],              // 0~500개
  manifest: { item_count: 정수 ≥ 0, amount_total: 숫자 | null }
}
```

- 모든 객체는 strict: 알 수 없는 키가 있으면 형식 오류.
- 항목 스키마(`lib/ingest-v2.ts` 의 `ingestItemSchema`): `kind` 7종, `external_id` 1~180자, `title` 1~400자, `currency` 기본 `KRW`, `status` 기본 `active`, 구독 중단 상태는 `benefit`+`ai_subscription` 만, `metadata` 기본 `{}`.
- dataset → 항목 kind 대응: transactions→transaction, settlements→settlement, news→news, points→benefit+category `points`, subscriptions→benefit+category `ai_subscription`, applications→benefit+category 가 null 이거나 `points`·`ai_subscription` 이 아님, tasks→task, events→event, journal→journal.

아래 규칙은 모두 모아서 한 번에 돌려준다. 하나라도 걸리면 422 이고 아무것도 쓰지 않는다.

<!-- codes:start -->
| code | 조건 | field |
|---|---|---|
| `INVALID_FORMAT` | 형식(zod strict) 오류. 항목 501개 이상 포함 등(`version` 이 숫자 2 가 아닌 본문은 이 검사 전에 410, ①) | zod 경로 |
| `RUN_ID_MISMATCH` | `item.metadata.run_id` ≠ `run.run_id` | `metadata.run_id` |
| `SOURCE_SYSTEM_MISMATCH` | `item.metadata.source_system` ≠ `run.source_system` | `metadata.source_system` |
| `KIND_DATASET_MISMATCH` | 항목 kind·category 가 dataset 대응과 다름 | `kind` |
| `ITEM_COUNT_MISMATCH` | `manifest.item_count` ≠ 항목 수 | `manifest.item_count` |
| `AMOUNT_TOTAL_MISMATCH` | `amount_total` 이 null 이 아니고, amount 가 숫자인 항목 합과 소수 둘째 자리 반올림 값이 다름 | `manifest.amount_total` |
| `RUN_TIME_ORDER` | `source_as_of` > `collected_at`, 또는 `collected_at` > 서버 시각 + 5분 | `run.source_as_of` / `run.collected_at` |
| `ERROR_CODE_REQUIRED` | `status` failed 인데 `error_code` 없음 | `run.error_code` |
| `ITEMS_NOT_ALLOWED_FOR_FAILED` | `status` failed 인데 항목 1개 이상 | `items` |
| `ITEMS_REQUIRED` | `status` success 인데 항목 0개 | `items` |
| `DUPLICATE_BATCH_ID` | 같은 `kind:external_id` 가 두 번 | `external_id` |
<!-- codes:end -->

항목 관련 code 에는 `index`(items 배열 위치)가 붙는다. 위 규칙을 통과하면 항목마다 운영 무결성 검사(`lib/ingest-integrity.ts` 의 `validateProductionRecord`: `ENVIRONMENT_REQUIRED`, `SOURCE_NOT_ALLOWED`, `TIMESTAMP_ORDER` 등)를 돌리고, 위반이 있으면 422 다.

## ③ 처리: 전부 받거나 전부 거부

- 성공(`success`)하면 항목 upsert 와 `dashboard_sync_runs` 행을 **한 트랜잭션**에 쓴다. 일부만 쓰이는 일은 없다.
- `failed` 는 항목 없이 실행 기록만 남긴다.
- 검사할 때 본 행이 그사이 다른 쓰기로 바뀌었으면 아무것도 쓰지 않고 `409 CONCURRENT_CHANGE` 를 돌려준다. 같은 본문을 다시 보내면 된다.
- DB 함수가 `dashboard_items` 에 표 잠금(share row exclusive)을 잡으므로 다른 수신 요청과 `/api/items` 의 쓰기(할 일 추가 POST·상태 수정 PATCH·보관 DELETE)도 DB 가 순서를 정한다.

## ④ 실행 식별

- 실행 키는 `(run_id, dataset, source_system)` 이다. 옛 `/api/sync-runs`(12단계에서 제거)가 쓰던 키와 같다.
- 같은 `run_id` 라도 `dataset`·`source_system` 이 다르면 별개 실행이다.

## ⑤ 재전송

- v2 커밋이 만든 실행 기록에는 `commit_source = 'ingest_v2'` 가 붙는다(계획 ②의 마이그레이션).
- 같은 키의 실행 기록이 있으면, `commit_source` 가 `ingest_v2` 이고 `status`·`error_code`·`expected_count`(= `manifest.item_count`)·`payload_digest` 가 **모두 같을 때만** 재전송으로 본다. 다시 쓰지 않고 `200 {idempotent:true, upserted:0, items:[], run:<기록된 실행 요약>}` 을 돌려준다.
- 하나라도 다르면 `409 RUN_ID_CONFLICT`. 개수·금액 합이 같아도 항목 내용이 다르면 digest 가 달라 409 다.
- 옛 `/api/sync-runs`(12단계에서 제거)로 기록된 기존 실행(`commit_source = 'report'`, 행은 그대로 남아 있음)과 키가 겹치면 digest 가 같아도 409 다.
- 재전송 판정은 항목 상태 검사(`STALE_REPLAY`·`DELETE_TARGET_NOT_FOUND`·원천 거래 중복)보다 **먼저** 한다. 그래서 성공한 실행의 항목이 뒤 실행으로 바뀐 뒤 원본을 다시 보내도 200 idempotent(빈 items, upserted 0)다.
- 응답이 유실돼 다시 보내도 위 규칙으로 200 idempotent 다.
- 같은 run 을 동시에 보내면 DB 잠금으로 하나가 먼저 쓰고, 나머지는 재전송 규칙을 따른다.

`payload_digest` 계산: 받은 항목 배열(`rawItems`, 기본값을 채우지 않은 원본)을 정규화 JSON(객체 키를 재귀적으로 정렬, 배열 순서 유지, 공백 없음)으로 만든 UTF-8 의 sha256 hex(소문자 64자). 그래서 `currency` 를 생략한 항목과 `"currency":"KRW"` 를 명시한 항목은 digest 가 다르다.

## ⑥ 응답

| 상태 | 본문 |
|---|---|
| 200 | `{version:2, upserted, items:[{id,kind,external_id}], run:{run_id,dataset,source_system,status,accepted_count}, idempotent:false}` (재전송이면 `idempotent:true, upserted:0, items:[]`) |
| 400 | `Invalid JSON` |
| 401 | 토큰 없음·불일치 |
| 409 | `RUN_ID_CONFLICT` → `{error:"Run id conflict", code:"RUN_ID_CONFLICT"}`, `CONCURRENT_CHANGE` → `{error:"Concurrent change; retry", code:"CONCURRENT_CHANGE"}`, 항목 충돌(`STALE_REPLAY`·`DELETE_TARGET_NOT_FOUND` → `{error:"Production integrity conflict", violations}`, `DUPLICATE_SOURCE_TRANSACTION` → `{error:"Duplicate source transaction", violations}`) |
| 410 | v2 본문도 카드 문자 본문(⑫)도 아님(`version` 없음·문자열 등, `card_sms` 값이 문자열이 아님) → `{error:"v1 ingest removed", hint:"send version 2"}` (옛 v1 수신은 12단계에서 제거). `card_sms` 와 숫자 `version` 2 가 섞이면 v2 스키마 위반 422 |
| 422 | `{error:"Ingest v2 validation failed", violations:[{index?, code, field}]}` — ②의 code 와 항목 검증 code |
| 503 | 서버 설정 없음(`Server not configured`), DB 사용 불가(단계와 상관없이 `{error:"Ingest unavailable"}`) |

- 버전 판별 전 응답(401, 설정 없음 503, 400 `Invalid JSON`)에는 `Cache-Control` 헤더가 없다. 그 뒤의 v2 응답은 상태와 상관없이 모두 `Cache-Control: no-store` 다.

## ⑦ 필드 갱신

- 항목 JSON 에 **있는 키만** 갱신하고, 없는 키는 기존 값을 유지한다(새 행은 열 기본값).
- 명시적 `null` 은 null 로 쓴다.
- v2 는 `rawItems` 에 키가 있는지로 판단한다: 생략한 `currency`·`status` 는 행 JSON 에 넣지 않으므로 기존 값이 남는다(새 행은 `KRW`·`active`). `status` 를 생략하면 기존 행 metadata 의 `dashboard_deleted`·`subscription_status` 도 유지된다.
- (결정 A) 모든 저장은 DB 함수 `dashboard_ingest_commit` 으로 하고, 행마다 보낸 키만 갱신한다. 예전 PostgREST 일괄 upsert 처럼 한 배치에서 어떤 행만 보낸 키를 다른 행에서 null 로 쓰는 일은 없다.
- 선택 필드(`description`·`amount`·`category`·`source`·`event_date`·`due_date`·`url`)는 그 항목에 키가 있을 때만 갱신된다.
- 생략한 선택 필드는 기존 값이 남으므로, 기존 행을 읽은 뒤 저장될 실제 값(기존 행 + 받은 키, 예: 생략한 `category` 는 기존 값, `lib/ingest-service.ts` 의 `effectiveRecord`)으로 업무 규칙을 다시 검사하고 위반이면 422 를 낸다(분류별 규칙 우회 방지).

## ⑧ 운영 반영 조건(계획 ③ 인수 기준)

- (가) ②의 마이그레이션이 운영 DB 에 적용되고 ③이 배포된 뒤에만 v2 를 받는다(8단계 기록: 2026-11-25 운영 적용·배포 완료).
- (나) 수신은 이 DB 함수로만 쓴다. PostgREST 직접 upsert 는 금지한다.
- (다) `/api/items` 메모 수정은 v2 활성화 전에 현재 행에서 그 키만 바꾸는 원자적 갱신(`jsonb_set` 한 번의 UPDATE)으로 바꾼다(6-6).
- (라) v2 요청은 형식·인증 검사 뒤, 항목 상태 검사 전에 실행 기록으로 재전송·충돌을 먼저 판정하고, 기록이 없을 때만 항목 검사와 함수 호출을 한다. 함수도 잠금 안에서 같은 판정을 다시 한다.
- (마) ③ 인수 테스트: 성공한 실행 → 뒤 실행이 같은 항목 변경 → 원본 재요청 → 200·빈 items·upserted 0.
- (바) 행 만들기: `rawItems` 는 digest 와 '키가 왔는지'의 기준으로만 쓰고, 함수에 보내는 행은 업무 변환(`lib/ingest-service.ts` 의 `buildRowsV2`)을 거친다 — `normalizeIncomingStatus` 로 상태 정규화(deleted·구독 중단 상태를 DB 허용 상태로), 기존 거래 메모 보존, 정산·할 일의 완료 상태 보존, 보관(archived) 대상은 기존 업무 필드 유지. `metadata` 는 받은 metadata 에 보존할 키(memo 등)를 합친 값으로 보낸다. 인수 테스트: 기존 거래 메모 보존, status 생략 시 기존 상태 유지, deleted 요청 → archived 와 업무 필드 유지, 구독 중단 상태 정규화.
- (사) 항목 상태 충돌(`STALE_REPLAY`·`DELETE_TARGET_NOT_FOUND`·`DUPLICATE_SOURCE_TRANSACTION`)을 409 로 돌려주기 직전에 실행 기록을 한 번 더 조회해 (라)의 재전송·충돌 규칙을 먼저 적용한다. 인수 테스트: 첫 조회에 기록 없음 → 그사이 같은 실행 커밋과 후속 갱신이 커밋됨 → 200 idempotent.
- (아) 원천 거래 중복 검사(`strongTransactionKey`)는 실제로 저장될 유효 값으로 한다: `currency` 를 생략하면 기존 행의 통화(없으면 `KRW`), `status` 도 같은 방식. 인수 테스트: 기존 비KRW 행에 currency 를 생략해 갱신할 때 중복 판정이 저장 결과와 같은 키를 씀.
- (자) DB 사용 불가 503: 조회 응답의 next_after 키 누락·빈 문자열·문자열 아닌 값, 조회 페이지의 행 id 누락·id 오름차순 위반·next_after 가 마지막 행 id 와 다름(행 0개인데 next_after 있음 포함)·한 페이지 500행 초과(각각 invalid page·page id order·page cursor mismatch·invalid page, SQL 계약: rows 는 id 오름차순·페이지당 최대 500행(`INGEST_PAGE_SIZE`)·next_after 는 마지막 반환 행 id. 한 페이지에 위반이 겹치면 ① DB error 전달 ② 페이지·rows 모양 invalid page ③ 행 id 누락·500행 초과 invalid page ④ next_after 키 없음·문자열 아님·빈 문자열 invalid page cursor ⑤ 이미 본 커서 repeated page cursor(반복 커서가 id 순서·커서 불일치보다 먼저) ⑥ page id order ⑦ page cursor mismatch 순으로 앞의 것을 돌려주고, ⑧ next_after null 이면 종료(행 0개 종료 페이지도 정상). 끝은 행 개수로 판단하지 않는다(결정 E). fetchPage 예외는 잡지 않아 앞 페이지 rows 를 버리고 `unexpected`), 조회 행의 필수 필드(kind·external_id·updated_at·status·currency·metadata 와 기존 행의 선택 열 키 등) 누락, 중복 후보 행이 SQL 계약(kind transaction·status archived 아님)과 다른 경우, 실행 기록의 필수 필드(error_code 키 포함) 누락·타입 불일치는 DB 사용 불가와 같게 503 Ingest unavailable. 실행 기록의 run_id 는 UUID 대소문자를 무시하고 비교한다(`lib/ingest-service.ts` 의 `readAllPages`·`isValidExistingRow`·`isValidCandidateRow`·`isValidRunRecord`, 각각 `status_lookup`·`duplicate_lookup`·`run_lookup` 단계의 v2failure). deps 예외(AbortError 등)는 기존처럼 `unexpected` 단계의 v2failure(같은 503). 커밋 결과의 upserted·idempotent·run(run_id·dataset·source_system·status·accepted_count) 누락, 보낸 항목 수·kind·external_id 와 맞지 않는 items, 다른 실행의 run 은 503 Ingest unavailable (run_id 는 UUID 대소문자를 무시하고 비교). 판정은 방금 보낸 `p_rows`·`p_run` 으로 한다(`isValidCommitResult`, `write` 단계의 v2failure): 비멱등은 items 가 `p_rows` 순서·개수와 같고 upserted·run.accepted_count 가 items 개수와 같아야 하며, 멱등은 items []·upserted 0 이고 run.accepted_count 는 처음 실행 건수(0 이상 정수)다. 응답 본문의 run 은 DB 가 돌려준 값 그대로 담는다.

### ⑧ 근거

테스트 이름은 `tests/ingest-service.test.mjs` 의 `test('…')` 이름이다(따로 적은 것 제외).

- (가) **8단계 배포 조건: `20261124000000`·`20261124000100` 마이그레이션 운영 적용 후 배포**(8단계 기록, 완료). 현재 동작: `scripts/screens/api-ingest.mjs` ⓑ(빌드된 앱에서 v2 → 200, 판정 단위 테스트 `tests/api-ingest-screen.test.mjs`)와 `v2 (가) docs success 예시 → 200, commit p_run·digest 가 parse 결과와 같음`. 8단계 당시의 활성화 전 동작 근거(v1 테스트)는 12단계에서 제거했다.
- (나) `grep -c '\.upsert(' app/api/ingest/route.ts` → 0줄, 그리고 버전이 숫자 2 가 아닌 본문은 DB 를 부르지 않는다(카드 문자 본문(⑫)은 서버가 v2 로 바꿔 처리한다): `version 없음(옛 v1 본문) → 410 v1 ingest removed, deps 호출 0회`, `문자열 "2" → 410 v1 ingest removed, deps 호출 0회`, `숫자 2 가 아닌 version·배열·null·문자열 본문 → 410, deps 호출 0회`(screens 경우 k·l). 8단계 기록의 v1 commit 근거는 12단계에서 제거했다.
- (다) `tests/db/80_ingest_support.test.sql` 2부(메모 원자 갱신)와 `app/api/items/route.ts` 메모 수정의 `rpc('dashboard_item_set_memo')`(`tests/items-memo.test.mjs`).
- (라) `v2 (가) docs success 예시 → 200, commit p_run·digest 가 parse 결과와 같음`(실행 조회가 먼저), `v2 재전송: 다른 digest → 409 RUN_ID_CONFLICT, commit 0회`, `v2 commit_source 'report' 기록과 키 겹침 → 409 RUN_ID_CONFLICT`, `v2 failed 예시 → 200, commit p_rows [] (항목 검사 없음)`, `v2 DB 실패 → v2failure(run_lookup 첫·재조회, status_lookup, duplicate_lookup, write), deps 예외 → unexpected`, `v2 commit CONCURRENT_CHANGE → 409, 끼어든 쓰기도 409`, `readRun 최초 조회: 배열·문자열·true·{}·undefined·필수 필드 누락·다른 UUID 기록 → run_lookup, commit 0회`, `readRun conflictOr 재조회: x·{}·run_id 또는 accepted_count 누락 기록 → run_lookup(멱등 200 으로 새지 않음)`, `readRun error_code 키 누락·undefined 기록 → 최초·재조회 모두 run_lookup, 명시적 null 은 멱등 200`, `readRun run_id 는 UUID 대소문자 무시: 대문자 요청 + 소문자 기록 → 멱등 200, 한 글자 다른 UUID → run_lookup`, `deps 가 AbortError 를 던지면(readRun·readExisting·readCandidates) unexpected`, `commit 결과 (a)~(v) 누락·모순 → v2failure write, commit 1회`, `commit 결과 정상 대조군: (w) 기본 성공 200, (x) 최초 readRun null 에서 멱등 응답 200, (y) failed 실행 200`, `commit 결과 run_id 는 UUID 대소문자 무시: 대문자 요청 + 소문자 응답(최초·멱등) 200, 한 글자 다른 UUID 는 write`, `commit 이 AbortError 를 던지면 unexpected`.
- (마) `v2 (마) 성공 → 뒤 실행이 같은 항목 변경 → 원본 재요청 → 200·items []·upserted 0·idempotent, commit 0회`.
- (바) `v2 (바) 기존 거래 메모 보존, status 생략 시 행 JSON 에 status 없음·기존 상태 유지`, `v2 (바) deleted 요청 → archived + 업무 필드 유지 + dashboard_deleted true, 요청에 없던 metadata 키·memo 유지`, `v2 보관: 보관된 행에 status 생략·title 변경 → 행 JSON 에 status 없음, title 새 값, dashboard_deleted true 유지`, `v2 (바) 구독 중단(paused) → active + subscription_status, status 생략 갱신은 중단 표시 유지`, `buildRowsV2: rawItems 에 없는 키는 행 JSON 에 없음, 명시적 null 은 null`.
- (사) `v2 (사) 첫 readRun 없음 → STALE_REPLAY → 두 번째 readRun 에 같은 실행 기록 → 200 idempotent`.
- (아) `v2 (아) 기존 USD 행에 currency 생략 → 유효 통화 USD 로 중복 판정, 행 JSON 에 currency 없음`, `v2 원천 중복 공백: 기존 'apv-9' 와 새 항목 ' apv-9 ' → DUPLICATE_SOURCE_TRANSACTION, p_source_ids 에 'apv-9'`.
- (자) `readExisting 행 필수 필드(kind·external_id·updated_at·status·currency·metadata) 누락 → status_lookup, commit 0회`, `readExisting 행 선택 열(description·amount·category·source·event_date·due_date·url) 키 누락·undefined·타입 불일치 → status_lookup, 모두 명시적 null 은 정상`, `readCandidates 행 필수 필드 누락·SQL 계약(kind transaction·status archived 아님) 위반 → duplicate_lookup, commit 0회`(실행 기록 쪽은 (라) 줄).
- 최대 배치·키셋 페이지: screens ⓔ(500건, existing RPC 3회, `p_expected` 500개 모두 기존 `updated_at`), `readAllPages: next_after 키 누락·undefined·빈 문자열·숫자·둘째 페이지 누락 → data null·error`, `readAllPages: rows 원소가 null·배열·문자열·숫자면 invalid page, 명시적 next_after null 은 정상 종료`, `readAllPages: 같은 next_after 반복 → repeated page cursor, 중간 페이지 오류 → error`, `readAllPages: next_after 가 마지막 행 id 와 다름·역행·행 0개인데 커서 → page cursor mismatch`, `readAllPages: 페이지 안 id 역순·중복, 둘째 페이지 첫 id 가 after 이하 → page id order`, `readAllPages: 행 id 누락·빈 문자열·숫자 → invalid page`, `readAllPages: 501행 페이지는 next_after 가 null 이어도·커서여도 invalid page`, `readAllPages: 정상 대조군 — 행 0개 null 종료, 짧은 페이지 + 정상 커서는 계속, 500행 + null 통과`, `readAllPages: 검사 우선순위 — 반복 커서 > id 순서 > 커서 불일치, id 누락 > 커서 불일치, 커서 키 없음 > id 역순`, `readAllPages: fetchPage 예외(첫·둘째 페이지·AbortError)는 원래 예외로 거절, 부분 결과 없음`, `handleIngest: readExisting 페이지 커서 불일치·501행 → status_lookup, readCandidates 는 duplicate_lookup, commit 0회`, `handleIngest: readExisting·readCandidates 페이지 예외(첫·중간) → unexpected, err 원래 예외, commit 0회`.

## ⑨ 예시

성공(거래 2건):

<!-- example:success -->
```json
{
  "version": 2,
  "run": {
    "run_id": "00000000-0000-4000-8000-000000000001",
    "dataset": "transactions",
    "source_system": "samsungcard",
    "source_as_of": "2026-01-01T09:00:00+09:00",
    "collected_at": "2026-01-01T09:10:00+09:00",
    "status": "success",
    "error_code": null
  },
  "items": [
    {
      "kind": "transaction",
      "external_id": "txn-000001",
      "title": "합성가맹점A",
      "amount": 1000,
      "event_date": "2026-01-01",
      "metadata": {
        "environment": "production",
        "is_synthetic": false,
        "source_system": "samsungcard",
        "verification_source": "card_approval_ledger",
        "source_record_id": "apv-000001",
        "as_of": "2026-01-01T09:00:00+09:00",
        "verified_at": "2026-01-01T09:05:00+09:00",
        "run_id": "00000000-0000-4000-8000-000000000001"
      }
    },
    {
      "kind": "transaction",
      "external_id": "txn-000002",
      "title": "합성가맹점B",
      "amount": 2500,
      "event_date": "2026-01-01",
      "metadata": {
        "environment": "production",
        "is_synthetic": false,
        "source_system": "samsungcard",
        "verification_source": "card_approval_ledger",
        "source_record_id": "apv-000002",
        "as_of": "2026-01-01T09:00:00+09:00",
        "verified_at": "2026-01-01T09:05:00+09:00",
        "run_id": "00000000-0000-4000-8000-000000000001"
      }
    }
  ],
  "manifest": {"item_count": 2, "amount_total": 3500}
}
```

실패 보고(항목 없음):

<!-- example:failed -->
```json
{
  "version": 2,
  "run": {
    "run_id": "00000000-0000-4000-8000-000000000002",
    "dataset": "transactions",
    "source_system": "samsungcard",
    "source_as_of": null,
    "collected_at": "2026-01-01T09:10:00+09:00",
    "status": "failed",
    "error_code": "SOURCE_TIMEOUT"
  },
  "items": [],
  "manifest": {"item_count": 0, "amount_total": null}
}
```

충돌 응답(409, 같은 실행 키에 다른 내용):

<!-- example:conflict-response -->
```json
{
  "error": "Run id conflict",
  "code": "RUN_ID_CONFLICT"
}
```

## ⑩ 관련 문서

- [AI_COLLABORATION.md](AI_COLLABORATION.md) Integration API 절(v2 전용, 옛 /api/sync-runs 는 12단계에서 제거)
- [DIAGNOSIS.md](DIAGNOSIS.md) (2)절 — 읽기·쓰기 사이 경쟁 문제
- [SYNC_AUDIT_CONTRACT.md](SYNC_AUDIT_CONTRACT.md) — 실행 기록 계약(옛 /api/sync-runs 는 12단계에서 제거)
- [CARD_BILL.md](CARD_BILL.md) — 카드 명세서(청구 기준) 형식과 결제월 금액 계산

## ⑪ 전환 확인 절차 (9단계, 운영자)

피클AI 를 옛 v1 본문에서 v2 본문으로 바꾼 뒤 운영 수신이 제대로 되는지 사람이 확인하는 절차다(9단계 완료 2026-11-25, 옛 v1 수신은 12단계에서 제거). (3) 판정은 새 dataset·새 수집기를 붙일 때도 그대로 쓴다.

### (1) 선행 조건

- [DEPLOY.md](DEPLOY.md#3-배포-후-확인-운영자) (3) 배포 후 확인이 끝난 운영에서만 한다.

### (2) 사람이 하는 일

- 피클AI 설정을 v2 본문(①·②)으로 바꾼다. 경로는 같은 `POST /api/ingest`, 토큰도 같은 Bearer 토큰을 쓴다.
- v2 는 항목과 실행 기록을 한 번에 저장하므로(③·⑤), 피클AI 의 별도 실행 보고는 끈다 — 완료(2026-11-25), 서버의 `/api/sync-runs` 는 12단계에서 제거.
- 같은 실행 키가 옛 `/api/sync-runs` 로 먼저 기록돼 있으면(기존 `commit_source` 'report' 행) v2 는 `409 RUN_ID_CONFLICT` 가 된다(⑤). 빌드된 앱 수신 검사(`scripts/screens/api-ingest.mjs` 경우 i)가 가짜 Supabase 서버의 'report' 기록(run_id f7)으로 이 409 를 확인한다.

### (3) 첫 v2 수신 판정

상태별 응답 모양은 [⑥ 응답](#⑥-응답) 표를 본다. 판정 항목은 한 줄에 하나씩 적는다.

- ⓐ 성공 실행(`run.status` 'success'): 200·`idempotent:false`·`upserted` = `manifest.item_count`(1 이상)·`run.status` 'success' → 전환 통과.
- ⓑ 실패 보고(`run.status` 'failed'): 200·`upserted` 0 → 실패 실행 기록이 저장됐다는 뜻일 뿐 항목 저장은 확인하지 못했으므로 전환 완료가 아니다. 다음 성공 실행의 ⓐ 를 확인한 뒤 완료한다.
- ⓒ 응답 유실로 같은 본문을 다시 보냄: 200·`idempotent:true`·`upserted:0`·`items []` → 정상(⑤). 저장 확인은 처음 응답 대신 이것으로 하지 않는다.
- ⓓ 400 `Invalid JSON` → 본문 JSON 형식을 고친다. 410 `v1 ingest removed` → 서버는 본문 최상위의 `version` 이 숫자 2 일 때만 v2 로 처리하고(카드 문자 본문(⑫)은 서버가 v2 로 바꿔 처리한다) 그 밖(`version` 없음, `"2"` 같은 문자열 등)은 옛 v1 본문으로 보고 DB 를 부르지 않고 이 410 을 낸다(12단계에서 v1 수신 제거, `lib/ingest-service.ts` 70행 `isIngestV2Body`, 71행). 그러므로 실제로 보낸 본문의 최상위 `version` 이 따옴표 없는 숫자 2 인지 확인해 고친다. 빌드된 앱 수신 검사(`scripts/screens/api-ingest.mjs` 경우 k)가 문자열 `"2"` 본문의 이 410 을 확인한다.
- ⓔ 401 → 토큰을 확인한다(DEPLOY.md).
- ⓕ 422 → `violations` 의 `code`·`field` 만 보고 본문을 고친다.
- ⓖ 409 `RUN_ID_CONFLICT` → 같은 실행 키에 이미 다른 기록이 있다는 뜻이다. 바로 새 `run_id` 로 바꾸지 말고 먼저 확인한다: (i) 앞서 같은 실행을 보냈다가 응답을 잃고 본문을 다시 만들어 보낸 경우라면(⑤ 재전송 계약) 원래 보냈던 본문을 바이트 그대로 다시 보낸다 — 이미 저장된 실행이면 200 idempotent 가 나온다; (ii) 옛 `/api/sync-runs` 기록(`commit_source` 'report')과 키가 겹친 경우라면 새 `run_id` 를 쓴다; (iii) 정말 별개의 실행을 보내야 할 때만 새 `run_id` 를 발급하고, `run.run_id` 와 모든 `items[].metadata.run_id` 를 함께 바꾼다(한쪽만 바꾸면 422 `RUN_ID_MISMATCH`, ⑥).
- ⓗ 409 `CONCURRENT_CHANGE` → 같은 본문을 다시 보낸다.
- ⓘ 409 항목 충돌(`Production integrity conflict`·`Duplicate source transaction`) → `violations` 의 `code`·`field` 로 원인을 확인한다. 그대로 재전송하지 않는다.
- ⓙ 503 `Ingest unavailable` → 잠시 뒤 같은 본문을 다시 보낸다. 서버에 서비스 키(`SUPABASE_SERVICE_ROLE_KEY`)가 없을 때도 같은 503 `Ingest unavailable` 이 나오므로, 같은 본문 재전송이 계속 실패하면 운영 서비스 키 설정을 점검한다(DEPLOY.md).
- ⓚ 503 `Server not configured`(또는 `Server configuration error`) → 재전송하지 말고 운영 환경변수 설정을 점검한다(DEPLOY.md).

### (4) 기록 규칙

- 통과 여부·HTTP 상태·`code` 만 적는다.
- 금액·가맹점·카드번호 등 본문 값과 운영 주소·토큰은 Issue·PR·로그에 적지 않는다.

### (5) 되돌리기

- 되돌리기: 일반 장애는 [DEPLOY.md](DEPLOY.md#4-되돌리기) (4) 되돌리기와 같이 Vercel 배포 목록(Deployments)에서 직전 정상 배포를 골라 Instant Rollback 한다(사람).
- v1·`/api/sync-runs` 는 12단계 제거(2026-11-25) 전 배포를 고를 때만 돌아온다(제거 전 배포). 지금 피클AI 는 v2 로 보내므로 그 배포로 돌아갈 일은 없다.
- 지금 서버는 v2 만 받으므로 피클AI 설정만 바꿔서는 되돌릴 수 없다.

### (6) 자동 검사 근거

- 빌드된 앱 검사 `scripts/screens/api-ingest.mjs` 의 (f)·(g)·(h) 가 최초 전송·동일 재전송·같은 실행 키 다른 본문을 가짜 데이터로 확인한다.
- 같은 검사의 (i) 는 같은 실행 키가 옛 `/api/sync-runs` 별도 보고(`commit_source` 'report', 12단계에서 제거)로 먼저 기록돼 있으면 `409 RUN_ID_CONFLICT` 가 되는지(선점 409, (2)), (j) 는 실패 보고(`run.status` 'failed'·`items []`)가 200·`upserted` 0 이고 항목 없이 실행 기록만 commit 되는지((3) ⓑ)를 가짜 데이터로 확인한다.
- 이 절의 필수 내용은 `tests/ingest-v2-cutover-doc.test.mjs` 가 확인한다.

## ⑧ 전송 일정과 '지연' 표시

- 피클AI 수집 시각(서울): 카드 거래 **전날 22:00**, 포인트(삼성카드·네이버페이)·혜택·뉴스 **07:00**. 대시보드 반영(`POST /api/ingest`)은 모두 **매일 07:20** 한 번(dataset 마다 실행 1건, `run.source_as_of` 는 실제 수집 시각).
- 화면의 원본 상태(`lib/dashboard-freshness.ts` `SYNC_SCHEDULE`·`monitoredSources.lagDays`·`sourceHealth`): **08:00 전**에는 전날 반영분까지 정상, **08:00 이후**에는 오늘 반영분이 있어야 정상이다(포인트·뉴스는 오늘 원본, 카드 거래는 전날 밤 원본). 그 밖에는 '아침 07:20 동기화 미도착 · 마지막 저장값 유지'로 표시한다. 수집 실패·부분 실패는 시각과 상관없이 '최근 수집 실패/불완전'이다.
- 일정을 바꾸면 이 절, `SYNC_SCHEDULE`(구조 탭 00 수집 일정 표가 이 값을 씀), 그 테스트, `docs/architecture.json` 00 수집 일정·02 요약(`tests/architecture-content.test.mjs`가 화면 표와 대조), `docs/PM_HANDOFF.md`를 함께 고친다. 피클AI 쪽 일정 변경은 사람이 피클에게 전달한다(이 저장소 밖).


## ⑫ 카드 문자 수신 (폰 단축어, 2026-12-11)

피클AI 는 카드 거래를 전날 밤에 모아 아침에 보낸다. 그 사이 결제는 폰(아이폰 단축어 자동화)이 삼성카드 승인 알림 문자를 받자마자 같은 경로로 보내 채운다.

- 경로·인증: `POST /api/ingest`, `Authorization: Bearer <PICKLE_INGEST_TOKEN>`(피클AI 와 같은 토큰·같은 검사), `Content-Type: application/json`.
- 본문: 키가 `card_sms` 하나인 객체 `{"card_sms": "<문자 원문>"}`. 다른 키가 있으면 일반 v2 본문으로 본다(그래서 `version` 이 없으면 410, 숫자 `version` 2 가 있으면 v2 스키마 위반 422). `card_sms` 값이 문자열이 아니어도 카드 문자로 보지 않는다(410).
- 처리(`lib/card-sms.ts`): 원문에서 금액(`누적` 금액은 건너뜀)·`MM/DD HH:MM` 승인 시각·그 뒤 가맹점·일시불/할부를 뽑아 v2 본문(`transactions` 실행 1건, 항목 1개)을 만들고 ①~⑦과 같은 `handleIngest` 로 저장한다. 원문·카드번호 끝자리·이름·누적 금액은 저장하지 않는다.
  - `run.source_system`·`metadata.source_system` = `samsungcard_sms`, `metadata.verification_source` = `card_sms`(`lib/ingest-integrity.ts` 가 거래에만 허용).
  - `external_id`·`source_record_id` = `sms-` + 지문 앞 32자, `run_id` = 지문에서 만든 고정 UUID. 지문은 `[Web발신]` 과 모든 공백을 뺀 원문의 sha256 이다. 그래서 같은 문자를 다시 보내면(줄바꿈이 달라도) ⑤ 재전송 규칙으로 200 `idempotent:true`, 저장 0건이다. 같은 가맹점·금액·분의 두 결제는 `누적` 이 달라 다른 건이 된다.
  - 취소 문자(`삼성NNNN취소` / `-N원`, 또는 `승인취소`)는 음수 금액 항목(`metadata.sms_type` `cancel`)으로 저장한다. 승인거절·실패 문자는 저장하지 않는다.
  - 연도는 문자에 없으므로 서울 오늘 기준 올해로 보고, 내일보다 뒤 날짜면 작년으로 본다.
- 인식 실패: 422 `{"error":"Unrecognized card SMS","code":...}`(DB 호출 없음). code: `EMPTY`·`TOO_LONG`(2000자 초과)·`NOT_SAMSUNG_CARD`·`NOT_APPROVAL`·`FOREIGN_CURRENCY`(원화 금액 없음)·`NO_AMOUNT`·`NO_DATETIME`·`NO_MERCHANT`.
- 피클AI 와 겹침 방지(`lib/card-sms-merge.ts`, `/api/dashboard` 응답에서만, DB 는 그대로): 짝 후보는 피클AI `samsungcard` 승인 거래뿐이다(명세서 줄, 다른 출처, 출처 없는 거래는 제외). 문자 거래는 ① 날짜·금액이 같은 후보와 1:1 로 짝지어지면 빠진다. 짝짓기 순서는 문자 입력 순서와 상관없이 전체 후보 쌍을 점수(시각 차이, 같은 가맹점) 순으로 1:1 배정하고, 동점은 문자 승인 시각 → 문자 as_of → 문자 id → 원장 id → 원장 시각 → 제목 → 메모 → 행 내용(rowKey) 순이다(비교는 문자열 대소 비교, id 가 없으면 빈 문자열). 점수는 승인 시각 차이(분)×2 에 같은 가맹점이 아니면 1 을 더한 값이다(시각을 모르면 차이 720분). 같은 가맹점은 결제 취소 묶기와 같은 기준이다(`lib/card-cancel.ts` `sameMerchant`: 법인 표기·기호·공백을 뺀 이름이 같거나, 짧은 쪽이 2글자 이상이면서 한쪽이 다른 쪽을 포함하면 같은 가맹점이고, 이름이 비어 있으면 같은 가맹점이 아니며, 앞 글자만 같은 이름은 다른 가맹점). 이름이 달라도 날짜·금액이 같은 후보가 하나뿐이면 짝짓는다(회귀 테스트 `tests/card-sms.test.mjs`). ② 짝이 없어도 승인 시각이 피클AI 카드 거래의 마지막 원본 시각(`metadata.as_of`) 이전이면 빠진다. 그래서 피클AI 가 같은 결제를 가져온 뒤에는 한 번만 센다. 숨긴 문자 거래의 메모는 짝지은 피클AI 거래에 메모가 없을 때 화면에 이어서 보인다.
- 결제 취소 묶기(`lib/card-cancel.ts`, `/api/dashboard` 응답에서 겹침 방지 다음에, DB 는 그대로): 카드 거래(`samsungcard`·`samsungcard_sms`, 명세서 줄 제외) 중 음수인 취소를 같은 가맹점(법인 표기·기호·공백을 뺀 이름이 같거나 한쪽이 다른 쪽을 포함, 앞 글자만 같은 이름은 다른 가맹점)·취소 시각 이전 180일 안·아직 안 취소된 금액이 취소 금액 이상인 결제와 묶는다(남은 금액이 딱 맞는 것, 그다음 가까운 결제 먼저, 그래도 같으면 id 순(id 가 없으면 금액·제목·메모·카테고리 순), 취소도 시각이 같으면 id 순 — 입력 순서와 상관없음). 묶은 결과는 `metadata.cancel_link`(`full`·`partial` + 취소된 금액, 취소 행은 `matched` + 원래 결제일)로 붙는다. 수신 metadata 에 cancel_link 가 들어 있어도 쓰지 않는다. 응답을 계산할 때 지우고 이번 조회에서 묶은 값만 붙인다. 모양이 틀린 연결 값은 없는 것으로 본다.
  - 일별 합계·달력·카테고리·메모 검색 합계: 원래 결제는 취소된 만큼 빼서(전체 취소면 0, 할부는 뺀 금액으로 월 납부액 계산), 묶인 취소 행은 0 으로 센다. 원래 결제를 못 찾은 취소(예: 승인 문자를 받기 전 결제)는 음수 그대로 세서 합계가 줄어든다. 목록에는 `취소됨, 합계 제외`·`N원 취소됨`·`M.D 결제 취소, 합계 제외`·`취소` 설명이 붙는다.
  - 월별 청구 예상은 원래 금액을 그대로 더한다: 승인과 취소가 같은 결제 주기면 0, 다른 주기면 카드사처럼 취소한 주기 청구에서 빠진다. 회귀 테스트 `tests/card-cancel.test.mjs`.
- 지원 형식(회귀 테스트 `tests/card-sms.test.mjs`, 값은 가짜): 삼성카드 승인 알림(카카오 알림톡, 2026-12-11 사용자 확인)의 4줄 `삼성NNNN승인 이름` / `N원 일시불` / `MM/DD HH:MM 가맹점` / `누적N원`. SMS 의 `[Web발신]`·한 줄로 붙은 문자·CRLF·여분 공백도 같은 건으로 본다. 다른 형식의 실제 문자가 422 를 받으면 그 형식을 이 테스트에 가짜 값으로 더하고 파서를 고친다.

## ⑬ 카드 명세서 수신 (청구 기준, 2026-12-11)

피클AI 가 매달 9일 이후 삼성카드 결제예정 명세서를 같은 경로(`transactions` 실행, `source_system` `samsungcard`)로 보낸다. 줄마다 `verification_source` `card_statement`, `amount_basis` `statement_billed`, `billing_month`, `statement_as_of`, `statement_total`, `line_type` 을 붙인다. 형식·예시·화면 계산은 `docs/CARD_BILL.md`.

- 수신 검사는 다른 거래와 같다(①~⑦). 명세서 줄은 승인이 아니므로 화면 일별 집계·달력·카테고리·메모 검색과 ⑫ 카드 문자 짝짓기·`as_of` 기준에서 빠지고, 결제월 확정액·예상액 계산에만 쓰인다.
