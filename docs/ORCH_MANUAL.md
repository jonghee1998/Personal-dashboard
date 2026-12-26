# 오케스트레이터 운영 매뉴얼

2026-12-26부터 허브의 새 엔진(`engine/`)을 씁니다. 호출 파일은 `.github/workflows/orch.yml` 하나이고, 쓰는 법은 [허브 engine/README.md](https://github.com/jonghee1998/ai-orchestrator/blob/engine-live/engine/README.md)에 있습니다. 시작은 카드 Issue에 `orch:go`, 멈추기는 `orch:human`, 그만두기는 `orch:cancel`, 사진 확인은 `orch:screen-ok`입니다. 옛 엔진으로 되돌리려면 "새 엔진으로 옮김" 커밋을 되돌립니다(호출 파일·CLAUDE.md·impact-map.json·메모를 맞춰 보던 시험이 함께 돌아옵니다).

이 저장소만의 차이: 공개 저장소라 실데이터 금지(CLAUDE.md), CI에 개인정보 검사(허브 `engine/secrets.mjs`), CI `db` 잡(CI 안 PostgreSQL, 운영 DB 접근 없음).

CI `screens` 잡의 스크린샷 업로드(`actions/upload-artifact@v4`)는 `.screens/`가 숨김 폴더라 `include-hidden-files: true`가 있어야 남습니다(빠지면 "No files were found"로 사진 0장, 2026-12-18 고침, 허브 엔진 2.104.1 — 허브 설정 점검 6번이 빠지면 알려 줌).

## 이 저장소 설정

이 저장소에서 쓰는 이름입니다(값은 쓰지 않음).

| 이름 | 종류 · 설정 위치 | 쓰는 곳 | 없거나 틀리면 |
| --- | --- | --- | --- |
| `CLAUDE_CODE_OAUTH_TOKEN`·`BOT_PAT` | Secret · 이 저장소 | 엔진 | 카드가 멈추고 어디에 넣을지 알려 줌 |
| `ORCH_PAUSED` | Variable · 이 저장소(`on`이면 모두 멈춤) | 엔진 | 멈추지 않음 |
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
