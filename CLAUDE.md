# CLAUDE.md

할 일은 카드(Issue) 한 장씩 오고, 카드에 적힌 것만 바꿉니다. 일하는 기준은 엔진(허브 `engine/scope.mjs`)이 카드와 함께 줍니다.

- `.github/`와 `.claude/`는 고치지 않습니다. 커밋·푸시·PR은 엔진이 합니다.
- 메모(.md)는 카드가 메모를 고치라고 할 때만 고칩니다.

## 이 저장소 추가 규칙 (공개 저장소 · 개인 대시보드)

- 스택: Next.js 15 + TypeScript + Supabase(`lib/supabase*.ts`, `supabase/*.sql`) + Python 검증 스크립트(`scripts/*.py`, 표준 라이브러리만).
- **실데이터 금지**: 실명, 금액, 가맹점, 카드·승인번호, 전화번호, 계좌 등 실제 개인 데이터를 코드·테스트·문서·커밋 메시지·PR 설명(`.orch/done.json`)·로그 출력에 쓰지 않습니다. 이 저장소와 Actions 로그는 공개입니다. 예시·테스트는 `친구A`·`합성가맹점A`처럼 누가 봐도 가짜인 값만 씁니다.
- **운영 DB 접근 금지**: 운영 Supabase URL·키를 찾거나 쓰지 않습니다. DB가 필요한 테스트는 가짜 데이터·모의 객체 또는 카드에 적힌 개발용 DB로만 합니다.
- `SUPABASE_SERVICE_ROLE_KEY`는 서버 코드에서만 씁니다(클라이언트 컴포넌트·`NEXT_PUBLIC_` 금지). RLS 정책과 인증(`lib/supabase*.ts`, `app/login`, `app/api/*`의 인증 부분)은 카드에 적힌 경우에만 바꿉니다.
- 화면 구성(홈·금융·뉴스·혜택·기록 탭)은 유지합니다. 디자인은 카드에 있으면 바꿀 수 있습니다. 데모 기능을 새로 늘리지 않습니다.
- 운영 방식과 환경 변수는 [docs/ORCH_MANUAL.md](docs/ORCH_MANUAL.md)에 있습니다.

## 디자인 스킬 Impeccable (허브와 같은 내용)

1. 화면(UI) 일은 `.claude/skills/impeccable` 스킬을 따릅니다. 이 대시보드는 **Operate 모드**(훑어보기·일관성·모바일 우선)입니다.
2. 기존 화면을 고치는 일은 refinement입니다. 카드에 '새 디자인'이 없으면 기존 색·컴포넌트·문구를 유지합니다. 지금 기준 규격은 `docs/DESIGN_V2.md`(화이트·블루, Pretendard)입니다.
3. `PRODUCT.md`·`DESIGN.md`가 아직 없습니다. 만들라는 카드가 오면 Impeccable 형식으로 `docs/DESIGN_V2.md`와 코드(`app/globals.css`·`app/ui.css`)를 근거로 씁니다.
4. 엔진 실행 환경에서는 스킬의 실행 파일(`scripts/impeccable`)을 돌리지 않고 "Launcher unavailable" 절차를 따릅니다. 문서와 코드가 다르면 코드가 기준입니다.
