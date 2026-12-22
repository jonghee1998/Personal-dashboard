# PM 인수인계

_마지막 갱신: 2026-12-18 (카드 문자 수신·카드 명세서 반영)_

## 현재 상태
- 2026-12-18 조회·저장 순서 경합 방지 — 조회 중 쓰기가 시작·끝나면 그 응답은 버리고 쓰기가 다 끝난 뒤 다시 조회(자동 재조회는 저장 실패 안내를 지우지 않음), 추가 응답은 같은 id 를 두 번 붙이지 않음(lib/dashboard-read-guard.ts·components/dashboard/use-dashboard-data.ts, tests/dashboard-read-guard.test.mjs·tests/items-actions.test.mjs, 화면 경계 ⑨).
- 2026-12-18 정기결제 대신하기 금액 가까운 순 1:1 — 여러 정기결제 줄·새 결제가 겹치면 차이 → 줄 이름 → 줄 금액 → 새 결제 id → 새 결제 금액 순으로 짝, 입력 순서와 상관없음(lib/card-bill.ts, tests/card-bill.test.mjs).
- 2026-12-18 문자 겹침 방지 전체 점수 순 배정·취소 묶기 id·내용 동점(시각 같으면 id → 금액 → 제목 → 메모 → 카테고리 → 행 내용) — 입력 순서와 상관없음(lib/card-sms-merge.ts·lib/card-cancel.ts, tests/card-sms.test.mjs·tests/card-cancel.test.mjs).
- 2026-12-18 문자 겹침 방지 보완: samsungcard 원장 승인 거래만 짝 후보, 앞 세 글자 비교를 없애고 sameMerchant 로 가맹점 비교, 동점이면 id 순(lib/card-sms-merge.ts, tests/card-sms.test.mjs).
- 2026-12-18 취소 묶기 보완: 앞 세 글자만 같은 다른 가맹점은 묶지 않음, 받은 metadata.cancel_link 는 지우고 이번 조회 값만 씀, 모양이 틀린 연결 값은 무시(lib/card-cancel.ts, tests/card-cancel.test.mjs).
- 2026-12-12 리뷰 지적 손질(테스트만): `tests/ingest-v2-cutover-doc.test.mjs`가 (5) 되돌리기 제목을 끝까지 맞추고(`되돌리기 삭제됨` 등은 실패), card_sms 혼합 본문 422 줄에 숫자 `version` 2를 확인. 가짜 Supabase 실행 조회(`scripts/screens/api-auth.mjs`)는 user_id·dataset·source_system·run_id를 `eq.`로만 받음(앱과 같음). 테스트 `tests/api-ingest-screen.test.mjs`.
- 2026-12-12 보안 알림 대응: GitHub 보안 알림(Dependabot alerts)을 켜자 postcss 4건(높음 2, Next가 묶어 쓰는 8.4.31)과 zod 1건(높음, 큰 배열 검사 때 메모리 고갈)이 뜸. postcss는 `package.json` `overrides`로 8.5.35, zod는 3.25.76 → 4.6.7(큰 버전). 코드 변경은 `lib/ingest-v2.ts` 두 곳(zod 4 문법: `z.record(z.string(), …)`, `code:'custom'`). 테스트 `tests/dependency-floor.test.mjs`(잠금 파일의 postcss 8.5.23·zod 4.6.6 이상).
- 2026-12-12 보안 헤더: `next.config.ts` `headers()`로 모든 경로에 기본 네 가지(허브 상황판 2.41.0·점검 S3와 같음). 테스트 `tests/security-headers.test.mjs`. CSP는 사람이 정함.
- 진행 단계 1~12단계 완료. 11단계(디자인)는 #104(화이트·블루 새 디자인)와 Run #119(통합 검수·옛 CSS 정리)로 끝냈다.
- 12단계(정리, 2026-11-25): 서버의 v1 수신·`/api/sync-runs`·백필 마이그레이션을 제거해 `/api/ingest` 의 저장은 v2 전용이다(입력은 v2 본문과 카드 문자, `docs/INGEST_V2.md` ⑫).
- #163(2026-12-11): 카드 문자 수신 — 폰 단축어가 보낸 삼성카드 승인 문자(`card_sms`)를 서버가 v2 거래로 바꿔 저장(`docs/INGEST_V2.md` ⑫).
- #164(2026-12-11): 결제월 금액을 카드사 청구 기준으로 — 명세서 확정액, 주기 첫날부터 예상액(`docs/CARD_BILL.md`).
- 7단계 완료: #56(화면 검사를 로그인한 / 로 이전), #57(데모 삭제), #58·#60(useDashboardData 훅·셸·탭 분리, 이름 정리), #61(최종 반영). 7-6 조회 최적화는 선택이라 미뤘다(화면이 느리다는 보고가 있을 때 측정).
- 6단계는 계획 다섯 개로 나눠 반영했다.
  - ① #23: 수집기 토큰 검사 공통화(`lib/collector-auth.ts`), 401·5xx 원인 로그(`lib/api-log.ts`, 값 없이 코드만).
  - ② #28: v2 규격(`docs/INGEST_V2.md`, `lib/ingest-v2.ts`), 수신 커밋 DB 함수(`20261124000000_ingest_commit.sql`).
  - ③ #32: `/api/ingest` v1·v2가 함수로만 저장(`lib/ingest-service.ts`). 메모는 원자적으로 갱신하고, 조회는 RPC 페이지로 하며, 원천 ID 공백을 정규화(`20261124000100_ingest_support.sql`). v1도 이제 행별로 "보낸 키만 갱신"한다.
  - ④ #37: `/api/items` 옛 형식 삭제, 상태 수정은 정산·할 일의 pending/done만. `/api/sync-runs` GET 삭제. 예시 v1·v2(`examples/`).
  - ⑤ #42: 일회성 API 4개 삭제. 당시 백필 없이 동작을 확인하던 `tests/db/90`은 12단계에서 백필 마이그레이션과 함께 제거했다.
- 엔진: 자동 모드(`ORCH_AUTO`)가 켜져 있다. 시작·감사 지적 반영·최종 반영·다음 계획 작성(`plan-next`)을 모두 자동으로 한다. Claude 사용량 한도에 걸리면 풀리는 시각까지 기다린다. 사람만 할 수 있는 일은 "사람 할 일 (자동 모드)" Issue(`orch:human`)에 쌓는다.
- 2026-12-11: 엔진 2.24.0 호출 파일·공통 도구 맞춤(허브 `sync-engine`): .claude/agents/, .claude/skills/tdd-workflow, .claude/skills/verification-loop. 엔진 본문은 허브 @engine-stable.
- 2026-12-12: 엔진 2.30.0 호출 파일·공통 도구 맞춤(허브 `sync-engine`): orchestrator.yml. 엔진 본문은 허브 @engine-stable.

## 운영 상태 (중요)
- 운영 배포는 새 저장소 main 에 연결된 Vercel 에서 된다(2026-11-25 8단계 완료). **main 반영이 곧 운영 배포**이고, 6단계 이후 변경도 운영에 들어갔다. 되돌리기는 Vercel Deployments → Instant Rollback(사람).
- 피클AI 는 2026-11-25 부터 v2 본문으로 `/api/ingest` 에 보낸다(9단계, 첫 v2 수신 200 확인, `/api/sync-runs` 보고 끔). 다른 dataset 의 첫 v2 도 2026-11-25 전체 갱신으로 확인했다(모두 200·run success). 서버의 v1 수신과 `/api/sync-runs` 는 12단계에서 제거했다(활성 dataset 모두 v2 확인 후, 2026-11-25). 수집기 토큰은 2026-11-24 에 교체했다.
- 운영 Supabase는 무료 플랜이라 일주일 쓰지 않으면 일시정지된다. 계정 전체에서 활성 프로젝트는 2개까지다(ai-orchestrator, 운영). 개발용 프로젝트는 일시정지 상태다.
- 2026-11-24 확인: 운영 DB에 `dashboard_backfill_batches` 표가 없었다. `BACKFILL_APPLY_ENABLED`는 없다. 피클AI는 일회성 4개 경로를 부르지 않는다.

## 장애·원인
- 2026-12-18: CI 화면 테스트 스크린샷이 매번 "No files were found"로 안 남음 → 원인: upload-artifact@v4가 숨김 폴더(`.screens/`)를 기본으로 뺌. 조치: ci.yml 업로드에 `include-hidden-files: true` (허브 엔진 2.104.1, 재발 방지: 허브 workflow-lint 테스트 + 설정 점검 6번).
- 2026-12-19: 화면 테스트가 탭 첫 화면을 사파리(WebKit) 390·360으로도 찍음(`tab-<id>-webkit-<폭>.png`, 비교 목록 expected.mjs에는 안 넣음). 아이폰은 사파리 엔진이라 크롬만으로는 못 잡는 모양이 있음. ci.yml에 webkit 설치, 엔진 사진 확인(`screens-proof.mjs`, 엔진 기준 사파리 390·360·크롬 390이 없으면 실패), PR에서 사진을 잡 로그에 남김(`screens-log.mjs out`). 엔진 2.141.0.
- 2026-12-23: 화면 검사 브라우저 설치를 엔진 공통 `pw-install.sh`로(엔진 2.170.0): 6분에 끊고, 끊긴 설치가 남긴 apt-get·dpkg를 최대 2분 기다린 뒤 정리해 한 번 더 깖. 단계 제한 15분, 화면 잡 25분. 엔진이 그 전 판이면 예전 명령(`npx playwright install --with-deps chromium webkit`). 계기: 허브 #847에서 첫 설치가 끊기면 두 번째가 잠금에 걸려 실패, 이 저장소는 시간 제한·다시 깔기가 없어 멈추면 잡 20분을 다 썼음. 재발 방지는 허브 `pw-install.test`.
- 2026-12-23: 화면 검사 브라우저용 시스템 패키지(.deb)를 `~/.orch-apt`에 보관(엔진 2.178.0, `actions/cache` 러너 이미지별 열쇠 + 설치에 `PW_APT_CACHE`): 우분투 미러가 느려도(퀀트 #671 약 100KB/s, webkit용 140MB) 받기를 건너뜀, 못 꺼내도 설치는 그대로. 재발 방지: 허브 `pw-install.test`.
- 2026-12-11: `orchestrator`·`pm-merge`가 `pull_request_target`으로 깰 때마다 startup_failure(2026-12-03부터). 원인: GitHub이 2026-12-02부터 공개 저장소에서 이 이벤트를 막음. 조치: 허브 엔진 2.23.4에 맞춰 호출 파일에서 뺌(반영은 push(main)로 바로, 반영 없이 닫은 최종 PR은 다음 순찰이 취소). 재발 방지: 허브 `check-projects` E2가 이 트리거를 쓰면 ❌.
- 2026-11-24: 운영 Supabase 무료 플랜 활성 2개 한도로 개발 프로젝트 일시정지 → 개발 DB 검증을 CI Postgres(`db` 잡)로 대체.
- (멈춤·실패가 생기면 날짜·증상·원인·조치를 한 줄씩 더한다 — 허브 NEW_PROJECT 4장 3번)

## 지금 진행 중

- **1~12단계 모두 완료(12단계 정리 2026-11-25).** 12단계 통합 검수의 문서·구조 탭 정리는 Run #142(PR #148)로 반영됐다.
  - 검수에서 확인한 사실: `/api/ingest` 의 저장은 v2 전용(입력은 v2 본문과 카드 문자, `docs/INGEST_V2.md` ⑫), 운영 DB 마이그레이션 4→5 는 2026-11-25 운영자가 적용(supabase/README.md), 개발 DB 확인은 CI Postgres(`db` 잡), 피클AI 는 매일 07:20 전송·화면 지연 경계는 08:00(`docs/INGEST_V2.md` ⑧).
  - 지금 돌고 있는 Run 의 진행 상태는 이 문서에 적지 않고 오케스트레이터(orch Issue·상황판)를 본다.
- 문서 정리(2026-12-11): 로드맵 0.5 엔진 표기를 @engine-stable 방식으로 고쳤고, 수신 규격(`docs/INGEST_V2.md`)의 백필·되돌리기 문구도 현재 쓰기 경로에 맞췄다. ci.yml 의 옛 atomic-backfill 분기는 보호 경로(.github/)라 PM PR 몫으로 남김.
- 2026-12-12 12단계 검수 지적(운영 매뉴얼 환경변수 오류 응답) 반영 — 서비스 키 누락은 items POST 500 `Create failed`·ingest v2 503 `Ingest unavailable`, 사용자 ID 누락은 503 `Server not configured`, 검사는 tests/ops-docs-consistency.test.mjs.
- 아래는 11단계 마무리 기록.
  - #104(11단계 새 디자인): 사용자가 디자인 캔버스에서 시안·톤(화이트·블루)을 확정했고, 운영에 반영됐다. 사양 대조표는 `docs/DESIGN_V2.md`.
  - Run #119(11단계 마무리): Step 1 통합 검수·보완, Step 2 화면 비교 도구, Step 3 옛 테마 CSS 정리(화면 비교 통과), Step 4 done 표시·이 문서 정리.
- 사용자 결정: 최종 반영은 **자동 배포**(자동 모드 유지). 계획 안의 '자동 모드 끄기·수동 승인' 문구는 따르지 않는다.
- 되돌리기: Vercel Deployments → Instant Rollback(사람). main 반영 = 운영 배포라는 점은 위 '운영 상태' 참고.

### 막혔을 때 푸는 법 (PM)
1. Issue 상태 확인: 본문 끝 `<!-- orch-state:v1 {...} -->` 의 status·reason, 최근 `orch:log` 댓글, 스텝 PR 의 리뷰 지적.
2. 원인별:
   - 구현 AI 명령 제한(허용: npm·npx·node·ls·cat·mkdir·git status/diff/log/add/rm/commit) → 필요한 일을 `package.json` 스크립트로 만드는 PR 을 main 에 올리고, 통합 브랜치 `orch/run-<n>` 에 main 을 merge 해서 push.
   - 같은 스텝 검수 3회 실패 → 지적들의 공통 원인을 찾아 계획 JSON 의 해당 스텝 task 끝에 `[PM 지시]` 문장을 더한다(Issue 본문 수정).
   - 파일·자산이 없어 BLOCKED → PM 이 main 에 PR 로 넣고 통합 브랜치에 merge.
3. Issue 에 `<!-- orch:pm-resume -->` 로 원인 한두 줄 댓글 → `orch:go` 라벨 → 재개(같은 스텝 새로 구현).
4. Claude 사용량 한도: 엔진이 Codex 로 구현을 넘기고(ORCH_CODEX_DEV), 그 스텝은 최종 반영 전 **Claude(Opus) 재검수**를 기다린다(status `rechecking`, 한도 풀리는 시각에 자동 재개). Opus 가 꺼져 있으면 재검수가 멈추니 상황판에서 Opus 를 켠다.

### 하지 말 것
- `.github/` 를 통합 브랜치에서 고치지 않는다(PR 로 main 에). 엔진 본문은 허브에만 있고 이 저장소는 `@engine-stable` 호출 파일만 둔다(2026-12-11 전환).
- 운영 DB·운영 키 접근, 실데이터(실명·금액·가맹점)를 코드·Issue·PR 에 쓰기.
- ORCH_* 스위치 변경(사용자 몫).

## 결정한 것
- 2026-12-11: 허브 엔진 `@engine-stable` 전환 — 옛 복사본 `scripts/orch/` 삭제, 호출 파일 13개(허브 `sync-engine`), CI의 doc-sync·pii-scan·screens-needed는 허브 엔진 액션. `impact-map.json`에 `uiPaths`(화면 파일, impeccable 필수)·`screensSkipPaths`(화면 무관 경로) 추가, 옛 '엔진 버전' 규칙 삭제. 동시 실행은 엔진 기본 2(변수 없음, 2.23.3). 토큰은 사용자가 모든 저장소·만료 없음 토큰 하나로 통일(BOT_PAT).
- 2026-12-11: 엔진 2.23.7 호출 파일 맞춤 — `orchestrator.yml`이 Claude·Codex 비밀값을 엔진에 넘기고 엔진은 그 값을 쓰지 않고 **있음/없음만** 확인(`check_secrets: true`). 순찰(G5)이 빠진 비밀값·라벨·필수 검사·등록을 `[설정] 빠진 설정 점검` Issue 하나로 알림(허브 #496).
- PM PR 자동 반영(2026-12-05, 엔진 2.11.0): PM이 올린 PR에는 라벨 `orch:pm`을 붙인다. CI 통과 + 그 커밋의 Codex 검수 지적 없음이면 엔진 `pm-merge`가 squash 반영한다. 운영 DB 마이그레이션·주문·매매 실행 코드가 든 PR은 건너뛰고 사람 반영 댓글을 남긴다.
- 2026-12-03: 피클AI 전송 일정을 밤 22:00 → **매일 07:20**으로 바꿈(수집: 카드 거래 전날 22:00, 포인트·혜택·뉴스 07:00). 화면 '지연'은 08:00 기준(그 전엔 어제 원본도 정상) — `docs/INGEST_V2.md` ⑧. 구조 탭 맨 위 00 '수집 일정'에 데이터별 수집·반영 시각 표.
- 공개 저장소다. 실데이터는 Supabase에만 둔다. AI는 운영 DB에 접근하지 않는다. 화면 구성은 유지하고 디자인은 바꿀 수 있다.
- **디자인(DIAGNOSIS 7-5)은 사용자가 요청할 때 한다.** 자동 모드는 11단계를 고르지 않는다. 7단계는 화면 모양을 바꾸지 않는 코드 정리만 한다.
- 5단계의 개발 DB는 CI Postgres로 대체했다(무료 한도 때문). 2026-11-25: 개발 Supabase 는 계속 쓰지 않고 CI Postgres 를 개발 DB 확인 근거로 삼는다.
- 보호 경로(`.github/`) 변경은 PM이 브랜치 → PR로 올린다.
- 반영 권한(2026-12-03 확정, 11-25 결정 반영): PM이 올린 PR(보호 경로·엔진 포함)은 CI 통과 + Codex(불가 시 Opus) 검수 지적 없음이면 **PM이 직접 반영**한다. 사용자가 반영하는 경우는 (1) 세션 권한 설정이 반영을 막을 때(PM이 링크 제공), (2) 실전 매매·주문 코드 변경, (3) 운영 DB 적용·운영 배포 되돌리기처럼 저장소 밖 운영 작업뿐이다. PR에 커밋을 더 올리기 전에 이미 반영됐는지 먼저 확인한다.
- private_dashboard는 8단계(Vercel 새 저장소 연결) 전까지 지우지 않는다. 2026-11-25 연결 완료 후 사용자가 삭제함(10단계 완료).
- 사람만 할 수 있는 일(운영 배포, 비밀값, Vercel·Supabase 콘솔, 피클AI 설정)은 자동 모드에서 끝났다고 가정하고, 사람 할 일 Issue에 적는다.
  - 8단계 운영 배포도 이렇게 사람이 했고(2026-11-24 사용자 전권 위임, 자동 모드는 끄지 않는다), 2026-11-25 배포·배포 후 확인까지 끝나 done 이다.

## 계획 작성 체크리스트
- 실제 코드 확인: 계획에 쓴 파일·함수·줄 번호를 직접 열어 확인한다.
- 기존 테스트 충돌: 바꾸는 동작을 단언하는 기존 테스트를 찾아 함께 고치도록 적는다.
- 기계로 확인할 수 있는 done_when: 명령·테스트·grep으로 적는다.
- 실패·경계 경우: 빈 값·권한 없음·형식 오류를 적는다.
- 보호 경로: `.github/` 변경은 PM PR로 한다.
- 보안·공개 저장소: 실데이터·운영 주소·키 금지, 운영 DB 접근 금지.

## 다음 할 일
1. 8단계(배포 분리): **완료(2026-11-25).** 운영 DB에 마이그레이션 4→5 적용·정의/권한 확인 통과(supabase/README.md·docs/DEPLOY.md 에 운영 적용 기록 반영), 백필 표 없음, BACKFILL_APPLY_ENABLED 없음, 운영 Vercel(private-dashboard 프로젝트)을 새 저장소 main 에 연결해 배포. 배포 후 확인 통과: 무로그인 / → 로그인, 탭 6개(구조 포함), 메모 저장, 피클AI v1 수집 200·upserted ≥ 1. check-env --compare 는 개발 Vercel 프로젝트가 없어 생략. 이제 main 반영이 곧 운영 배포다.
2. 9단계(피클AI 전환): **완료(2026-11-25).** 피클AI가 v2 본문으로 전송(별도 /api/sync-runs 보고 끔), 첫 v2 수신(transactions) 200·idempotent false·upserted = 항목 수·run success 확인. 다른 dataset 의 첫 v2 는 2026-11-25 사용자의 전체 갱신으로 확인했다(transactions 외 모든 dataset 200·run success, 이어 transactions 도 200·run success). 서버의 v1·/api/sync-runs 는 12단계에서 제거했다(활성 dataset 모두 v2 확인 후).
3. 10단계(옛 저장소 정리): **완료(2026-11-25).** 사용자가 private_dashboard 저장소를 삭제했다.
4. 11단계(디자인): **완료(2026-11-25).** #104 로 화이트·블루 새 디자인을 반영했고, Run #119 에서 사양 대조표(`docs/DESIGN_V2.md`)로 통합 검수·보완, 옛 테마 CSS 정리(셸 className `shell uiV2 uiTheme`, demoBanner·orbit·marine·refined 등 삭제), 커밋별 화면 비교 도구(`npm run screens:ref`·`npm run screens:compare`·`node scripts/screens/verify-same.mjs`)를 만들었다. 옛 CSS 정리 전후 화면 비교 통과.
5. 12단계(정리): 완료(2026-11-25)
→ 1~12단계가 모두 끝나 자동 모드의 다음 계획은 **쓰지 않는다**. 남은 일은 사용자와 정할 때만 한다.
