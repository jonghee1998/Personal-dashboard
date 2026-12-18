# CLAUDE.md

이 저장소는 orchestrator가 Claude에게 스텝 단위로 일을 맡깁니다. 지시(prompt)에 적힌 작업 규칙이 이 파일보다 우선합니다.

- 지시받은 스텝만 구현합니다. 범위 밖 리팩터링은 하지 않습니다.
- 코드를 바꾸면 `npm run typecheck`와 `npm test`로 확인하고, 새 동작에는 테스트를 추가합니다 (CI는 `npm run build`와 개인정보 검사도 실행합니다).
- `.github/`와 `scripts/orch/`는 수정하지 않습니다(엔진 본문은 허브에만 있고, `scripts/orch/`를 새로 만들지도 않습니다). 수정하면 오케스트레이터가 푸시를 거부합니다.
- git push, 브랜치 생성, PR 생성은 하지 않습니다.
- 끝나면 `.orch/SUMMARY.md`에 변경 요약과 완료 기준 확인 결과를 적습니다.
- 진행할 수 없으면 `.orch/BLOCKED.md`에 이유를 적고 멈춥니다.

## 이 저장소 추가 규칙 (공개 저장소 · 개인 대시보드)

- 스택: Next.js 15 + TypeScript + Supabase(`lib/supabase*.ts`, `supabase/*.sql`) + Python 검증 스크립트(`scripts/*.py`, 표준 라이브러리만).
- **실데이터 금지**: 실명, 금액, 가맹점, 카드·승인번호, 전화번호, 계좌 등 실제 개인 데이터를 코드·테스트·문서·커밋 메시지·`.orch/SUMMARY.md`·로그 출력에 쓰지 않습니다. 이 저장소와 Actions 로그는 공개입니다. 예시·테스트는 `친구A`·`합성가맹점A`처럼 누가 봐도 가짜인 값만 씁니다.
- **운영 DB 접근 금지**: 운영 Supabase URL·키를 찾거나 쓰지 않습니다. DB가 필요한 테스트는 가짜 데이터·모의 객체 또는 지시에 명시된 개발용 DB로만 합니다.
- `SUPABASE_SERVICE_ROLE_KEY`는 서버 코드에서만 씁니다(클라이언트 컴포넌트·`NEXT_PUBLIC_` 금지). RLS 정책과 인증(`lib/supabase*.ts`, `app/login`, `app/api/*`의 인증 부분)은 지시에 명시된 경우에만 바꿉니다.
- 화면 구성(홈·금융·뉴스·혜택·기록 탭)은 유지합니다. 디자인은 지시가 있으면 바꿀 수 있습니다. 데모 기능을 새로 늘리지 않습니다.
- 운영 방식은 [docs/ORCH_MANUAL.md](docs/ORCH_MANUAL.md)를 따릅니다.
- **PM 세션(사람과 대화하는 Claude)**은 무엇보다 먼저 [허브 매뉴얼 0장 '새 PM 세션 시작'](https://github.com/jonghee1998/ai-orchestrator/blob/main/docs/ORCH_MANUAL.md#0-새-pm-세션-시작-필수-조회) 필수 조회를 합니다.

## 구조 변경 (모든 프로젝트 공통)

- 구조·스택·인증·환경변수·AI 팀 연결·디자인·배포·운영 정책을 바꾸는 스텝은 지시에 적힌 영향 문서(`docs/architecture.json`·`docs/roadmap.json`·이 파일·`docs/ORCH_MANUAL.md`·디자인 문서·`docs/PM_HANDOFF.md`·테스트)도 함께 고칩니다. 규칙은 `docs/impact-map.json`과 [허브 매뉴얼 11장](https://github.com/jonghee1998/ai-orchestrator/blob/main/docs/ORCH_MANUAL.md#11-구조정책-변경은-하나의-작업).
- 새 환경변수를 읽는 코드를 넣으면 `docs/ORCH_MANUAL.md`의 '이 저장소 설정' 표에 이름·위치·쓰는 곳을 더합니다(값은 쓰지 않음). CI의 엔진 `doc-sync`가 확인합니다.
- 정말 문서 영향이 없으면 그 커밋 메시지에 `Docs-Impact: none - 이유`를 남기고 SUMMARY에도 적습니다(면제는 그 커밋이 바꾼 파일에만 적용).

## 디자인 스킬 Impeccable (허브와 같은 내용)

1. 화면(UI) 스텝은 `.claude/skills/impeccable` 스킬을 따릅니다. 이 대시보드는 **Operate 모드**(훑어보기·일관성·모바일 우선)입니다.
2. 기존 화면을 고치는 스텝은 refinement입니다. 스텝에 '새 디자인'이 없으면 기존 색·컴포넌트·문구를 유지합니다. 지금 기준 규격은 `docs/DESIGN_V2.md`(화이트·블루, Pretendard)입니다.
3. `PRODUCT.md`·`DESIGN.md`가 아직 없습니다. 다음 화면 계획의 첫 스텝에서 Impeccable 형식으로 `docs/DESIGN_V2.md`와 코드(`app/globals.css`·`app/ui.css`)를 근거로 씁니다.
4. 엔진 실행 환경에서는 스킬의 실행 파일(`scripts/impeccable`)을 돌리지 않고 "Launcher unavailable" 절차를 따릅니다. 문서와 코드가 다르면 코드가 기준이고 SUMMARY에 적습니다.
