# Personal Dashboard

모바일 다크모드 개인 대시보드. 개발은 [ai-orchestrator](https://github.com/jonghee1998/ai-orchestrator) 엔진(Claude PM·구현, Codex 검수)으로 하고, 피클AI가 수집한 데이터는 API로만 받아 Supabase에 저장합니다.

> **공개 저장소입니다.** 실명·금액·가맹점·카드/승인번호 등 실데이터를 코드·문서·Issue·PR에 절대 쓰지 마세요. 계획은 [docs/PROJECT_PLAN.md](docs/PROJECT_PLAN.md), 인수인계는 [docs/PM_HANDOFF.md](docs/PM_HANDOFF.md).

## 기능
- 홈: 카드 지출, 미정산, 포인트, 할 일, 뉴스
- 금융: 카테고리별 카드 지출 분석, 정산 N분의 1, 완료/백데이터 및 복원
- 뉴스, 혜택/체험단, 일정/일일기록
- 로그인: Supabase Auth 이메일/비밀번호
- 사용자 변경: `PATCH /api/items` (Supabase 세션 필수)
- 피클AI 쓰기: `POST /api/ingest` (전용 Bearer 토큰, Zod 유효성 검사)
- 클라이언트 데이터 갱신: 60초마다 재조회

## 설치
1. Supabase에서 프로젝트 생성 → DB 스키마 적용 ([supabase/README.md](supabase/README.md))
   - 빈 개발 DB: `supabase/migrations/` 의 파일을 이름순으로 전부 적용
   - 기존 운영 DB: 2026-11-25 운영자가 4→5 를 적용했다(기록은 `supabase/README.md`). 이후 새 파일은 운영자가 같은 대조 절차로 판단한 뒤 필요한 것만 적용(자동 재적용 금지, AI 의 운영 DB 접근 금지)
2. Supabase Authentication > Users에서 본인 로그인 계정 생성; UUID를 복사
3. Vercel에 이 GitHub 저장소를 import (Framework: Next.js)
4. Vercel Environment Variables에 `.env.example`의 5개 항목 설정
   - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`: Supabase Project Settings에서 확인
   - `SUPABASE_SERVICE_ROLE_KEY`: **서버 비밀키**, 공개/커밋 절대 금지
   - `DASHBOARD_USER_ID`: 위 로그인 사용자 UUID
   - `PICKLE_INGEST_TOKEN`: 랜덤 32자 이상의 비밀 문자열
5. Deploy → 생성된 https://...vercel.app 주소에서 로그인
6. 피클AI에 URL + 전용 ingest token + 수신 규격 전달 (비밀키는 공개 Issue에 올리지 않기): v2 본문 — `examples/pickle-payload.json`([docs/INGEST_V2.md](docs/INGEST_V2.md))

## 피클AI API

```http
POST /api/ingest
Authorization: Bearer <PICKLE_INGEST_TOKEN>
Content-Type: application/json
```

Body 입력 형식은 두 가지다(기준: [docs/INGEST_V2.md](docs/INGEST_V2.md) 첫 절과 ⑫ 절).
- v2 본문: 숫자 version 2 — `examples/pickle-payload.json`(루트 구조 `{version:2, run, items, manifest}` 는 [docs/INGEST_V2.md](docs/INGEST_V2.md) 참고).
- 카드 문자 본문(폰 단축어): `{"card_sms":"<문자 원문>"}` — 키가 `card_sms` 하나이고 값이 문자열. 서버가 v2 transactions 본문으로 바꿔 같은 저장 경로(`handleIngest`)로 저장한다([docs/INGEST_V2.md](docs/INGEST_V2.md) ⑫ 카드 문자 수신). 카드 문자로 인식했지만 문자 해석에 실패하면 422.

저장 처리는 v2 하나뿐이다(v2 전용, 옛 v1 수신은 12단계에서 제거, 2026-11-25).
토큰(401)·서버 설정(503)·JSON 파싱(400)을 통과한 요청 중 v2 본문도 카드 문자 본문도 둘 다 아닌 본문은 DB 호출 없이 `410 v1 ingest removed` 로 거부한다 — 예: `version` 없음, 문자열 `"2"`, 숫자 version 2 가 없을 때 `card_sms` 값이 문자열이 아니거나 `card_sms` 외 키가 섞인 본문(숫자 version 2 가 함께 있으면 v2 스키마 검사로 422).
예시는 형식 확인용 합성 값이며, 운영 전송 본문은 수집기가 실제로 검증한 원천 레코드로 만든다([examples/README.md](examples/README.md)).

`items`는 0~500개 배열(성공 실행은 1개 이상, 실패 보고는 0개). `kind`는 transaction / settlement / news / benefit / task / event / journal. `external_id`는 **종류별로 일관된 고유 ID**. 동일 ID 재전송 시 upsert. 항목과 실행 기록(`run`)은 한 트랜잭션으로 함께 저장된다. 모든 데이터는 설정된 `DASHBOARD_USER_ID`로 귀속.

포인트는 `kind:"benefit", category:"points"`, 지출은 `kind:"transaction", amount:양수`, 정산은 `kind:"settlement", amount:받을 금액`으로 표준화.

**완료 상태·메모 보존:** 피클AI가 과거 정산/할 일 상태를 재전송해도 기존 완료(done) 상태와 거래 메모(`metadata.memo`)는 유지된다(`lib/ingest-service.ts` 의 `buildRowsV2`). 저장은 DB 함수 `dashboard_ingest_commit` 이 표 잠금 안에서 검사 때 본 행이 그대로인지 확인한 뒤 하고, 그사이 바뀌었으면 `409 CONCURRENT_CHANGE` 로 거부하므로 동시 쓰기가 완료 상태·메모를 덮어쓰지 못한다. 화면의 메모 수정은 DB 함수 `dashboard_item_set_memo` 의 UPDATE 한 번으로 한다.

**보안:** Private repo여도 배포 URL은 공개될 수 있습니다. API 토큰 및 service role key는 Vercel 서버 환경변수에만 저장하고 피클AI에는 ingest token만 전달하세요. 이 시스템은 은행 자격증명 수집용이 아닙니다.

## 개발 상태
2026-11-25 부터 이 저장소 main 이 운영 Vercel 에 연결돼 main 반영이 곧 운영 배포다.
단위·화면 테스트와 CI Postgres(db 잡) DB 테스트가 CI 에서 돈다.
