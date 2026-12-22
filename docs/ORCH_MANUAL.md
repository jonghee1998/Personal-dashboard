# 오케스트레이터 운영 매뉴얼

이 저장소는 [ai-orchestrator](https://github.com/jonghee1998/ai-orchestrator) 엔진을 그대로 씁니다. 운영 방법(계획 Issue, `orch:go`, ON/OFF, 승인, 멈췄을 때)은 원본 매뉴얼을 따릅니다: https://github.com/jonghee1998/ai-orchestrator/blob/main/docs/ORCH_MANUAL.md

이 저장소만의 차이: 공개 저장소라 실데이터 금지(CLAUDE.md), CI에 개인정보 검사(허브 엔진 `pii-scan`), 사용량 측정·아이디어함은 ai-orchestrator에서만 합니다.

엔진 전환(2026-12-11, 허브 엔진 2.23.2): 옛 엔진 복사본 `scripts/orch/`를 지우고 허브 엔진을 `@engine-stable` 호출 파일로 부릅니다(허브 카나리를 통과한 엔진만 옵니다). CI의 `doc-sync`·`pii-scan`·`screens-needed`는 허브 엔진 액션으로 받습니다. 화면 파일 경로는 `docs/impact-map.json` `uiPaths`(바꾼 스텝은 impeccable 필수, 엔진 2.20.0), 화면과 무관한 경로는 `screensSkipPaths`(그것만 바뀐 PR은 화면 테스트를 건너뜀, 엔진 2.18.0). 화면 테스트는 바탕 갈래(main·통합 브랜치)에 따라 범위를 바꾸지 않으므로 `screensSameForAnyBase: true`를 켜 둡니다 — 스텝 1개 계획이고 그사이 main이 그대로면 마지막 정리 PR에서 화면 테스트를 다시 기다리지 않고 스텝 결과를 씁니다(허브 엔진 2.128.0, 2026-12-19). 동시 실행은 엔진 기본 2라 이 저장소에 변수를 넣지 않습니다(끄려면 Variable `ORCH_PARALLEL`=1, 엔진 2.23.3 — 허브 매뉴얼 8장). 토큰 점검은 순찰이 함(엔진 2.23.2).

CI `screens` 잡의 스크린샷 업로드(`actions/upload-artifact@v4`)는 `.screens/`가 숨김 폴더라 `include-hidden-files: true`가 있어야 남습니다(빠지면 "No files were found"로 사진 0장, 2026-12-18 고침, 허브 엔진 2.104.1 — 허브 설정 점검 6번이 빠지면 알려 줌).

엔진 2.15.1(2026-12-11): 선행 계획을 기다리던(`orch:wait`) 계획을 취소하면 취소 상태를 남겨, 그 계획을 `after`로 기다리던 계획이 바로 시작합니다. 취소했던 계획에 `orch:go`를 다시 붙이면 처음 시작과 똑같이 선행 계획 확인과 대기 순서를 거칩니다.

엔진 2.15.0(2026-12-11): 대체 검수가 판정 없이 끝나면 한 번 자동으로 다시 요청하고(일시정지·작업 시간대 밖이면 기다림), 재개(`orch:go`) 뒤에는 이번 요청 이후의 판정만 읽어 예전 오류로 바로 다시 멈추지 않습니다. 자동 모드에서 새 계획은 저장소마다 하나씩 시작합니다(저장소 잠금 `refs/orch-lock/start`). 검수 워크플로가 엔진을 깨울 때 실행 번호(`review_run`)를 넘겨, 오래된 실패 알림은 무시합니다. 자세한 내용은 [허브 매뉴얼](https://github.com/jonghee1998/ai-orchestrator/blob/main/docs/ORCH_MANUAL.md)의 '대체 검수가 판정 없이 끝났을 때'.

## 자동 모드 (`ORCH_AUTO`)

상황판(ai-orchestrator) AI 팀 탭의 **자동 모드** 스위치로 켜고 끕니다. 켜면 계획 감사 OK → 바로 시작, 수정 필요 → PM(Claude)이 자동 반영(마지막 라운드는 반영 뒤 바로 시작), 최종 PR → 위험 등급과 상관없이 CI 통과 후 자동 반영입니다. 자세한 규칙은 [ai-orchestrator 매뉴얼 5장 '자동 모드'](https://github.com/jonghee1998/ai-orchestrator/blob/main/docs/ORCH_MANUAL.md#자동-모드-orch_auto-상황판-ai-팀-탭-스위치)를 따릅니다.

## Codex 개발 대체 (`ORCH_CODEX_DEV`)

상황판 AI 팀 탭 **Codex 개발 대체** 스위치(기본 on). Claude 사용량 한도면 기다리지 않고 Codex가 같은 스텝의 구현·수정과 계획 작성(PM)을 이어서 합니다. Codex가 만든 스텝은 한도가 풀리면 Claude가 검수합니다. 같은 스텝이 2번 떨어지면 Codex가 근본 원인을 먼저 분석합니다. 자세한 내용은 [ai-orchestrator 매뉴얼 6장](https://github.com/jonghee1998/ai-orchestrator/blob/main/docs/ORCH_MANUAL.md#6-멈췄을-때).

## 이 저장소 설정

공통 설정(엔진 Secrets·스위치 Variables·상황판)은 [허브 매뉴얼 8장](https://github.com/jonghee1998/ai-orchestrator/blob/main/docs/ORCH_MANUAL.md#8-처음-한-번-설정-저장소마다) 표를 따릅니다. 아래는 이 저장소에서 쓰는 이름 전체입니다(값은 쓰지 않음). CI `doc-sync`가 코드·워크플로가 읽는 이름이 이 표에 모두 있는지 확인합니다. 구조 변경 규칙은 `docs/impact-map.json`과 [허브 매뉴얼 11장](https://github.com/jonghee1998/ai-orchestrator/blob/main/docs/ORCH_MANUAL.md#11-구조정책-변경은-하나의-작업).

| 이름 | 종류 · 설정 위치 | 쓰는 곳 | 없거나 틀리면 |
| --- | --- | --- | --- |
| `CLAUDE_CODE_OAUTH_TOKEN`·`BOT_PAT`·`CODEX_AUTH_KEY` | Secret · 이 저장소 | 엔진 | 허브 8장 |
| `ORCH_SONNET`·`ORCH_OPUS`·`ORCH_FABLE`·`ORCH_CODEX`·`ORCH_PAUSED`·`ORCH_CODEX_DEV`·`ORCH_AUTO`·`ORCH_WINDOW`·`ORCH_DAILY_PLANS` | Variable · 이 저장소(상황판 스위치가 씀) | 엔진 | 허브 4장 기본값 |
| `ORCH_PARALLEL` | Variable · 선택(넣지 않음 — 엔진 기본 2, 끄려면 1) | 엔진(동시 실행 스텝 수) | 허브 8장 |
| `NEXT_PUBLIC_SUPABASE_URL`·`NEXT_PUBLIC_SUPABASE_ANON_KEY` | Vercel `private-dashboard` · 공개값 | 브라우저·서버 Supabase 연결(`lib/supabase.ts`) | 화면 데이터 없음 |
| `SUPABASE_SERVICE_ROLE_KEY` | Vercel · 서버 비밀 | 서버 저장·조회(`lib/supabase-server.ts`) | 키 누락 시 `/api/items` POST(로그인·입력 검사를 통과한 요청) → 500 `Create failed`; `/api/ingest` v2 본문(카드 문자 포함)의 첫 DB 호출 → 503 `Ingest unavailable`(no-store). 토큰·사용자 ID·JSON·v1(410)·카드 문자 형식(422) 검사는 DB 전에 끝나 키가 없어도 그 응답이 먼저 나옴. 키 값이 틀려 DB가 오류를 돌려주면 `/api/items` 는 400 `Create failed` 일 수 있어 항상 500 은 아님 |
| `PICKLE_INGEST_TOKEN` | Vercel · 서버 비밀 | 피클AI 수신 인증(`lib/collector-auth.ts`) | 수신 401 |
| `DASHBOARD_USER_ID` | Vercel · 서버 | 수신 데이터의 사용자 ID | 없거나 UUID 가 아니면 `/api/ingest` 503 `Server not configured` |
| `BACKFILL_APPLY_ENABLED` | Vercel · 없어야 함(일회성 API 삭제됨) | 없음 — [DEPLOY.md](DEPLOY.md)가 비어 있는지 확인 | — |
| `PW_APT_CACHE` | 워크플로 env · `.github/workflows/ci.yml` screens 잡 "Playwright 브라우저 설치" 단계(값 `~/.orch-apt`, 바로 앞 "시스템 패키지 보관함" 단계의 `actions/cache`가 보관) | 엔진 `pw-install.sh`(허브 엔진 2.178.0, 브라우저용 시스템 패키지 .deb 보관) | 없거나 엔진이 2.178.0 전이면 매번 미러에서 받음(미러가 느리면 화면 검사가 실패할 수 있음) |

연결 관계: 피클AI(v2 본문)·폰 단축어(카드 문자 `card_sms`, 같은 토큰) → `POST /api/ingest`(`PICKLE_INGEST_TOKEN`) → Supabase(서비스 키, 운영 프로젝트 'JH personal dashboard') → 화면. 운영 값 확인·변경은 사람 몫이며 절차는 [DEPLOY.md](DEPLOY.md).

화면 검사 시스템 패키지 보관(2026-12-23, 허브 엔진 2.178.0): 설치 앞에서 `actions/cache`로 `~/.orch-apt`를 열고(열쇠 `orch-apt-<ImageOS>-<ImageVersion>-<arch>-wk-<package-lock 해시>`, 같은 이미지 보관본도 꺼냄, 실패해도 계속) 설치 단계에 `PW_APT_CACHE: ~/.orch-apt`를 넘깁니다. `pw-install.sh`가 보관한 .deb를 넣고 설치가 되면 받은 .deb를 모읍니다. 계기: 퀀트 #671 화면 검사가 미러 약 100KB/s로 webkit용 140MB를 두 번 다 못 받아 실패. 지키는 테스트: 허브 `scripts/orch/pw-install.test.mjs`.

## 보안 헤더 (2026-12-12)

`next.config.ts`의 `headers()`가 모든 경로(`/:path*`)에 기본 보안 헤더 네 가지를 붙입니다: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: SAMEORIGIN`(같은 사이트만 틀(iframe)에 넣을 수 있음), `Permissions-Policy: camera=(), microphone=(), geolocation=()`. 허브와 같은 목록이고, 허브 매일 점검 S3가 이 네 이름을 확인하며 `tests/security-headers.test.mjs`가 값을 확인합니다. 화면을 깨뜨릴 수 있는 콘텐츠 보안 정책(CSP)은 쓰는 외부 주소를 확인한 뒤 사람이 정합니다.
