// 인수인계·로드맵·복구 문서가 현재 운영 상태(12단계 완료, v2 전용, 백필 제거)와 맞는지 대조한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

const HANDOFF = 'docs/PM_HANDOFF.md';
const ROADMAP = 'docs/roadmap.json';
const CONTINUITY = 'docs/DATA_CONTINUITY_AND_DAILY_RECOVERY.md';

/** '## 현재 상태' 절(다음 '## ' 제목 전까지)을 돌려준다. 비었거나 제목이 없으면 파일 이름을 담아 throw. */
export function currentStateSection(text, fileName = HANDOFF) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new Error(`${fileName} 이 비어 있음`);
  }
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === '## 현재 상태');
  if (start < 0) throw new Error(`${fileName} 에 '## 현재 상태' 제목이 없음`);
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n');
}

/** phases 중 id 가 정수 문자열인 단계만. 없으면 throw. */
export function integerPhases(roadmap) {
  const list = (roadmap.phases || []).filter((p) => /^\d+$/.test(String(p.id)));
  if (list.length === 0) throw new Error(`${ROADMAP}: 정수 단계 없음`);
  return list;
}

/** 현재 상태 절이 로드맵 완료 단계와 맞는지 검사한다. 어긋나면 throw. */
export function checkHandoff(text, roadmap, fileName = HANDOFF) {
  const section = currentStateSection(text, fileName);
  const phases = integerPhases(roadmap);
  if (phases.every((p) => p.status === 'done')) {
    const max = Math.max(...phases.map((p) => Number(p.id)));
    if (!section.includes(`1~${max}단계 완료`)) {
      throw new Error(`${fileName} 현재 상태에 '1~${max}단계 완료' 가 없음`);
    }
    for (let n = 1; n < max; n++) {
      if (section.includes(`1~${n}단계 완료`)) {
        throw new Error(`${fileName} 현재 상태에 옛 표기 '1~${n}단계 완료' 가 남음`);
      }
    }
  }
  for (const line of section.split('\n')) {
    if (line.includes('tests/db/90') && !line.includes('제거')) {
      throw new Error(`${fileName} 현재 상태의 tests/db/90 줄에 '제거' 가 없음: ${line.trim()}`);
    }
  }
}

const roadmap = JSON.parse(read(ROADMAP));

test('(a)(b) PM_HANDOFF 현재 상태가 로드맵 완료 단계와 맞다', () => {
  const phases = integerPhases(roadmap);
  assert.ok(phases.length > 0, '정수 단계 없음');
  checkHandoff(read(HANDOFF), roadmap);
});

test('(a) 지금 로드맵 기준으로 1~12단계 완료이고 1~11단계 완료 표기가 없다', () => {
  const section = currentStateSection(read(HANDOFF));
  const phases = integerPhases(roadmap);
  if (phases.every((p) => p.status === 'done')) {
    const max = Math.max(...phases.map((p) => Number(p.id)));
    assert.ok(section.includes(`1~${max}단계 완료`), `${HANDOFF} 에 '1~${max}단계 완료' 가 없음`);
    if (max > 11) assert.ok(!section.includes('1~11단계 완료'), `${HANDOFF} 에 '1~11단계 완료' 가 남음`);
  }
});

test('(a) 정수 단계가 없으면 정수 단계 없음 으로 실패', () => {
  assert.throws(() => integerPhases({phases: [{id: '0.1', status: 'na'}]}), /정수 단계 없음/);
  assert.throws(() => integerPhases({}), /정수 단계 없음/);
});

test('(a)(b) 검사 함수가 가짜 문서의 어긋남을 잡는다', () => {
  const fake = {phases: [{id: '0.9', status: 'na'}, {id: '1', status: 'done'}, {id: '2', status: 'done'}]};
  const ok = '# 가짜\n## 현재 상태\n- 진행 단계 1~2단계 완료.\n- 예시 `tests/db/90` 은 제거했다.\n## 다른 절\n- 1~1단계 완료\n';
  assert.doesNotThrow(() => checkHandoff(ok, fake, 'fake.md'));
  assert.throws(() => checkHandoff('## 현재 상태\n- 1~1단계 완료\n', fake, 'fake.md'), /1~2단계 완료/);
  assert.throws(() => checkHandoff('## 현재 상태\n- 1~2단계 완료, 1~1단계 완료\n', fake, 'fake.md'), /옛 표기/);
  assert.throws(() => checkHandoff('## 현재 상태\n- 1~2단계 완료\n- `tests/db/90` 이 확인한다\n', fake, 'fake.md'), /tests\/db\/90/);
  const notDone = {phases: [{id: '1', status: 'done'}, {id: '2', status: 'todo'}]};
  assert.doesNotThrow(() => checkHandoff('## 현재 상태\n- 진행 중\n', notDone, 'fake.md'));
});

test('(c) 로드맵 phase note 에 호환 경로는 남김 이 없다', () => {
  for (const key of ['setup', 'expansion', 'phases']) {
    for (const p of roadmap[key] || []) {
      assert.ok(!String(p.note || '').includes('호환 경로는 남김'), `${ROADMAP} ${p.id} note 에 '호환 경로는 남김'`);
    }
  }
});

test('(d) 복구 문서에서 백필·호환 유지 과제가 빠지고 atomic publish 는 남는다', () => {
  const doc = read(CONTINUITY);
  assert.ok(doc.trim() !== '', `${CONTINUITY} 이 비어 있음`);
  assert.ok(!doc.includes('backfill with rollback'), `${CONTINUITY} 에 'backfill with rollback' 이 남음`);
  assert.ok(!doc.includes('compatible until a tested cutover'), `${CONTINUITY} 에 'compatible until a tested cutover' 가 남음`);
  assert.ok(doc.includes('atomic publish'), `${CONTINUITY} 에 'atomic publish' 가 없음`);
});

const SUPA_README = 'supabase/README.md';
const DEPLOY = 'docs/DEPLOY.md';

/** README 의 '## 운영 DB' 줄부터 '### 대조 절차' 줄 직전까지. 비었거나 제목이 없으면 파일 이름을 담아 throw. */
export function readmeOpsSection(text, fileName = SUPA_README) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error(`${fileName} 이 비어 있음`);
  const s = text.search(/^## 운영 DB/m);
  if (s < 0) throw new Error(`${fileName} 에 '## 운영 DB' 제목이 없음`);
  const rest = text.slice(s);
  const e = rest.search(/^### 대조 절차/m);
  if (e < 0) throw new Error(`${fileName} 에 '### 대조 절차' 제목이 없음`);
  return rest.slice(0, e);
}

/** README 운영 DB 절이 2026-11-25 적용 기록을 담는지 검사. 어긋나면 throw. */
export function checkReadmeOps(text, fileName = SUPA_README) {
  const sec = readmeOpsSection(text, fileName);
  for (const bad of ['적용 상태 미확인', '기록이 없어 미확인']) {
    if (sec.includes(bad)) throw new Error(`${fileName} 운영 DB 절에 '${bad}' 가 남음`);
  }
  const need = ['2026-11-25', '4→5', '적용', '정의', '권한'];
  if (!sec.split('\n').some((l) => need.every((w) => l.includes(w)))) {
    throw new Error(`${fileName} 운영 DB 절에 ${need.join('·')} 가 함께 든 줄이 없음`);
  }
  for (const [re, label] of [[/^### 대조 절차/m, '### 대조 절차'], [/to_regprocedure/, 'to_regprocedure'], [/^## 개발 DB/m, '## 개발 DB']]) {
    if (!re.test(text)) throw new Error(`${fileName} 에 '${label}' 가 없음`);
  }
  return sec;
}

/** DEPLOY 의 줄 시작 '⑤ 운영 DB 확인' 부터 줄 시작 '⑥' 직전까지. 없으면 파일 이름을 담아 throw. */
export function deployStep5Section(text, fileName = DEPLOY) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error(`${fileName} 이 비어 있음`);
  const s = text.search(/^⑤ 운영 DB 확인/m);
  if (s < 0) throw new Error(`${fileName} 에 줄 시작 '⑤ 운영 DB 확인' 이 없음`);
  const rest = text.slice(s);
  const e = rest.search(/^⑥/m);
  if (e < 0) throw new Error(`${fileName} 에 줄 시작 '⑥' 이 없음`);
  return rest.slice(0, e);
}

/** ⑤ 절에 적용 기록 줄이 표·경우별 판단보다 앞에 있는지 검사. 어긋나면 throw. */
export function checkDeployStep5(text, fileName = DEPLOY) {
  const sec = deployStep5Section(text, fileName);
  const lines = sec.split('\n');
  const idx = lines.findIndex((l) => l.includes('2026-11-25') && l.includes('4→5'));
  if (idx < 0) throw new Error(`${fileName} ⑤ 절에 2026-11-25·4→5 적용 기록 줄이 없음`);
  const line = lines[idx];
  for (const w of ['빈 DB', 'supabase/README.md', '1→2→4→5', '기준선']) {
    if (!line.includes(w)) throw new Error(`${fileName} ⑤ 적용 기록 줄에 '${w}' 가 없음`);
  }
  const table = lines.findIndex((l) => l.startsWith('| 순서 |'));
  // 기록 줄 자체도 '경우별 판단' 을 언급하므로 줄 시작만 본다.
  const cases = lines.findIndex((l) => l.startsWith('경우별 판단'));
  if (table < 0) throw new Error(`${fileName} ⑤ 절에 표 머리 '| 순서 |' 가 없음`);
  if (cases < 0) throw new Error(`${fileName} ⑤ 절에 '경우별 판단' 이 없음`);
  if (!(idx < table && idx < cases)) throw new Error(`${fileName} ⑤ 적용 기록 줄이 표·경우별 판단보다 앞이 아님`);
  return sec;
}

test('(a) supabase/README.md 운영 DB 절에 2026-11-25 적용 기록이 있고 미확인 문구가 없다', () => {
  const sec = checkReadmeOps(read(SUPA_README));
  assert.ok(!sec.includes('### 대조 절차'));
});

test('(b) docs/DEPLOY.md ⑤ 절에 적용 기록 줄이 표·경우별 판단보다 앞에 있다', () => {
  const sec = checkDeployStep5(read(DEPLOY));
  assert.ok(!/^⑥/m.test(sec));
});

test('(c) README 검사 함수는 빈 문자열·제목 없음·어긋남을 파일 이름과 함께 잡는다', () => {
  assert.throws(() => checkReadmeOps('', 'fake.md'), /fake\.md 이 비어 있음/);
  assert.throws(() => checkReadmeOps('# 가짜\n### 대조 절차\n', 'fake.md'), /fake\.md 에 '## 운영 DB' 제목이 없음/);
  assert.throws(() => checkReadmeOps('## 운영 DB — 기록\n- 가짜\n', 'fake.md'), /fake\.md 에 '### 대조 절차' 제목이 없음/);
  const tail = '### 대조 절차\nto_regprocedure\n';
  const good = '# 가짜\n## 개발 DB\n- 2026-11-25 다른 줄\n## 운영 DB — 적용 기록\n- 2026-11-25 가짜 운영자가 4→5 를 적용하고 정의·권한 확인 통과.\n' + tail;
  assert.doesNotThrow(() => checkReadmeOps(good, 'fake.md'));
  assert.throws(() => checkReadmeOps(good.replace('## 운영 DB — 적용 기록', '## 운영 DB — 적용 상태 미확인'), 'fake.md'), /적용 상태 미확인/);
  // 날짜가 절 밖에만 있으면 실패
  assert.throws(() => checkReadmeOps('## 개발 DB\n- 2026-11-25 4→5 적용 정의 권한\n## 운영 DB\n- 4→5 적용 정의 권한\n' + tail, 'fake.md'), /함께 든 줄이 없음/);
  // 단어가 서로 다른 줄에 흩어져 있으면 실패
  assert.throws(() => checkReadmeOps('## 개발 DB\n## 운영 DB\n- 2026-11-25 4→5\n- 적용 정의 권한\n' + tail, 'fake.md'), /함께 든 줄이 없음/);
  assert.throws(() => checkReadmeOps(good.replace('## 개발 DB', '## 다른 절'), 'fake.md'), /## 개발 DB/);
  assert.throws(() => checkReadmeOps(good.replace('to_regprocedure', 'x'), 'fake.md'), /to_regprocedure/);
});

test('(c) DEPLOY 검사 함수는 줄 시작 ⑤·⑥ 경계로만 자르고 어긋남을 잡는다', () => {
  const rec = '- 적용 기록: 2026-11-25 가짜 운영자가 4→5 를 적용하고 ⑥ 정의·권한 확인 통과. 아래 표·경우별 판단은 기준선 있는 DB 재확인용. 빈 DB 는 `supabase/README.md` 의 1→2→4→5 순서.\n';
  const body = '| 순서 | 파일 |\n|---|---|\n| 4 | 가짜 |\n\n경우별 판단:\n- 모두 있고 ⑥ 의 정의·권한 확인 통과 → 가짜\n';
  const good = '# 가짜\n④ 다른 절\n⑤ 운영 DB 확인:\n' + rec + body + '\n⑥ 최종 확인\n- 끝\n';
  const sec = checkDeployStep5(good, 'fake.md');
  assert.ok(sec.includes('| 순서 |') && sec.includes('경우별 판단'), '줄 중간 ⑥ 에서 잘림');
  assert.throws(() => checkDeployStep5('', 'fake.md'), /fake\.md 이 비어 있음/);
  assert.throws(() => checkDeployStep5(good.replace('⑤ 운영 DB 확인', '다섯째 운영 DB 확인'), 'fake.md'), /fake\.md 에 줄 시작 '⑤ 운영 DB 확인' 이 없음/);
  assert.throws(() => checkDeployStep5(good.replace('\n⑥ 최종 확인', '\n여섯째 최종 확인'), 'fake.md'), /fake\.md 에 줄 시작 '⑥' 이 없음/);
  // 기록 줄이 표 뒤에 있으면 실패
  assert.throws(() => checkDeployStep5('⑤ 운영 DB 확인:\n' + body + rec + '⑥ 끝\n', 'fake.md'), /앞이 아님/);
  // 빈 DB 안내가 빠지면 실패
  assert.throws(() => checkDeployStep5(good.replace('빈 DB', '새 DB'), 'fake.md'), /빈 DB/);
  assert.throws(() => checkDeployStep5(good.replace('1→2→4→5', '전체'), 'fake.md'), /1→2→4→5/);
  // 표·경우별 판단이 ⑥ 뒤에 있으면 절 안에 없으므로 실패
  assert.throws(() => checkDeployStep5('⑤ 운영 DB 확인:\n' + rec + '⑥ 끝\n' + body, 'fake.md'), /표 머리/);
});

// ---------------- 12단계 검수 잔여: 인수인계 진행 중 절·README·프로젝트 계획 ----------------

const README = 'README.md';
const PLAN = 'docs/PROJECT_PLAN.md';

/** 긍정 문장을 요구하는 줄에 있으면 안 되는 부정 표현. */
export const NEGATIONS = ['않', '아니', '못', '미적용', '미확인'];

/** '## <title>' 제목 줄 다음부터 다음 '## ' 제목 전까지. 비었거나 제목이 없으면 파일 이름과 제목을 담아 throw. */
export function sectionOf(text, title, fileName) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error(`${fileName} 이 비어 있음`);
  const lines = text.split('\n');
  const head = `## ${title}`;
  const start = lines.findIndex((l) => l.trim() === head);
  if (start < 0) throw new Error(`${fileName} 에 '${head}' 제목이 없음`);
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n');
}

const negationsIn = (line) => NEGATIONS.filter((n) => line.includes(n));

/** 인수인계 '## 지금 진행 중' 절: Run 번호와 '진행 중' 이 같은 줄에 없고, #148 완료 기록과 오케스트레이터 참조가 있는지. */
export function checkHandoffInProgress(text, fileName = HANDOFF) {
  const sec = sectionOf(text, '지금 진행 중', fileName);
  for (const line of sec.split('\n')) {
    if (/Run #\d+/.test(line) && line.includes('진행 중')) {
      throw new Error(`${fileName} 지금 진행 중 절에 Run 번호와 '진행 중' 이 같은 줄에 있음: ${line.trim()}`);
    }
  }
  if (!sec.includes('#148')) throw new Error(`${fileName} 지금 진행 중 절에 '#148' 완료 기록이 없음`);
  if (!sec.includes('오케스트레이터')) throw new Error(`${fileName} 지금 진행 중 절에 '오케스트레이터' 참조가 없음`);
  return sec;
}

/** 절 안에서 needles 를 모두 담은 첫 줄. 없으면 throw, 그 줄에 부정 표현이 있으면 throw. */
function positiveLine(sec, needles, fileName, label) {
  const line = sec.split('\n').find((l) => needles.every((w) => l.includes(w)));
  if (line === undefined) throw new Error(`${fileName} ${label} 절에 '${needles.join("'·'")}' 를 담은 줄이 없음`);
  const neg = negationsIn(line);
  if (neg.length) throw new Error(`${fileName} ${label} 절 줄에 부정 표현 '${neg.join("'·'")}' 가 있음: ${line.trim()}`);
  return line;
}

/** README 개발 상태·설치 절이 운영 기록(main=운영 배포, CI Postgres, 2026-11-25 4→5 적용)과 맞는지. */
export function checkReadmeDevStatus(text, fileName = README) {
  const dev = sectionOf(text, '개발 상태', fileName);
  if (dev.includes('아직 진행되지 않았')) throw new Error(`${fileName} 개발 상태 절에 '아직 진행되지 않았' 가 남음`);
  positiveLine(dev, ['main 반영이 곧 운영 배포'], fileName, '개발 상태');
  positiveLine(dev, ['CI Postgres', 'CI 에서 돈다'], fileName, '개발 상태');

  const setup = sectionOf(text, '설치', fileName);
  const line = setup.split('\n').find((l) => l.includes('기존 운영 DB'));
  if (line === undefined) throw new Error(`${fileName} 설치 절에 '기존 운영 DB' 줄이 없음`);
  const missing = ['2026-11-25', '4→5', '운영자', 'supabase/README.md'].filter((w) => !line.includes(w));
  if (missing.length) throw new Error(`${fileName} 설치 절 기존 운영 DB 줄에 '${missing.join("'·'")}' 가 없음`);
  if (!line.includes('2026-11-25 운영자가 4→5 를 적용했다')) {
    throw new Error(`${fileName} 설치 절 기존 운영 DB 줄에 '2026-11-25 운영자가 4→5 를 적용했다' 가 없음`);
  }
  const neg = negationsIn(line);
  if (neg.length) throw new Error(`${fileName} 설치 절 기존 운영 DB 줄에 부정 표현 '${neg.join("'·'")}' 가 있음`);

  for (const bad of ['원자성이 보장되는 상태는 아닙니다', '적용 상태 미확인']) {
    if (text.includes(bad)) throw new Error(`${fileName} 에 옛 문구 '${bad}' 가 남음`);
  }
}

/** 프로젝트 계획의 구조·원칙·단계 절이 현재 운영(CI Postgres, 로드맵 기준)과 맞는지. */
export function checkProjectPlan(text, roadmapObj, fileName = PLAN) {
  const struct = sectionOf(text, '구조', fileName);
  for (const w of ['목표', 'CI Postgres']) {
    if (!struct.includes(w)) throw new Error(`${fileName} 구조 절에 '${w}' 가 없음`);
  }
  const principle = sectionOf(text, '원칙', fileName);
  if (!principle.includes('운영 DB에 접근하지 않는다')) throw new Error(`${fileName} 원칙 절에 '운영 DB에 접근하지 않는다' 가 없음`);
  if (principle.includes('개발용 Supabase(가짜 데이터)로만')) {
    throw new Error(`${fileName} 원칙 절에 옛 문구 '개발용 Supabase(가짜 데이터)로만' 이 남음`);
  }
  const stages = sectionOf(text, '단계', fileName);
  for (const w of ['이사 당시', 'docs/roadmap.json']) {
    if (!stages.includes(w)) throw new Error(`${fileName} 단계 절에 '${w}' 가 없음`);
  }
  const phases = integerPhases(roadmapObj);
  if (phases.every((p) => p.status === 'done')) {
    const max = Math.max(...phases.map((p) => Number(p.id)));
    if (!stages.includes(`1~${max}단계 완료`)) throw new Error(`${fileName} 단계 절에 '1~${max}단계 완료' 가 없음`);
  }
}

test('(f) 실제 PM_HANDOFF·README·PROJECT_PLAN 이 진행 중·개발 상태·계획 검사를 통과한다', () => {
  const sec = checkHandoffInProgress(read(HANDOFF));
  assert.ok(sec.includes('#148') && sec.includes('오케스트레이터'));
  assert.doesNotThrow(() => checkReadmeDevStatus(read(README)));
  assert.doesNotThrow(() => checkProjectPlan(read(PLAN), roadmap));
});

test('(f) 세 검사 함수는 빈 문자열·제목 없음을 파일 이름과 함께 잡는다', () => {
  for (const [fn, title] of [
    [(t) => checkHandoffInProgress(t, 'fake.md'), '## 지금 진행 중'],
    [(t) => checkReadmeDevStatus(t, 'fake.md'), '## 개발 상태'],
    [(t) => checkProjectPlan(t, roadmap, 'fake.md'), '## 구조'],
  ]) {
    assert.throws(() => fn(''), /fake\.md 이 비어 있음/);
    assert.throws(() => fn('  \n'), /fake\.md 이 비어 있음/);
    assert.throws(() => fn('# 가짜\n## 다른 절\n- 가짜\n'), new RegExp(`fake\\.md 에 '${title}' 제목이 없음`));
  }
  assert.equal(sectionOf('## 가 절\n- 가짜\n## 나 절\n- 무시\n', '가 절', 'fake.md').trim(), '- 가짜');
});

const HO_OK = '# 가짜\n## 지금 진행 중\n- 1~2단계 완료. 정리는 Run #142(PR #148)로 반영됐다.\n  - Run #119(11단계 마무리): 가짜 기록\n  - Run 의 진행 상태는 오케스트레이터를 본다.\n## 다음\n- 가짜\n';

test('(f) checkHandoffInProgress 는 Run 진행 중 줄·#148·오케스트레이터 누락을 잡는다', () => {
  assert.doesNotThrow(() => checkHandoffInProgress(HO_OK, 'fake.md'));
  assert.throws(() => checkHandoffInProgress(HO_OK.replace(': 가짜 기록', ': 가짜 기록\n- 지금은 Run #142(합성 정리)만 진행 중이다.'), 'fake.md'), /fake\.md .*Run #142/);
  assert.throws(() => checkHandoffInProgress(HO_OK.replace(': 가짜 기록', ': 가짜 기록\n- 지금은 Run #999(합성)만 진행 중이다.'), 'fake.md'), /fake\.md .*Run #999/);
  assert.throws(() => checkHandoffInProgress(HO_OK.replace('(PR #148)', '(PR 합성)'), 'fake.md'), /fake\.md .*'#148'/);
  assert.throws(() => checkHandoffInProgress(HO_OK.replace('오케스트레이터', '상황'), 'fake.md'), /fake\.md .*'오케스트레이터'/);
  // #148·오케스트레이터가 다른 절에만 있으면 실패
  assert.throws(() => checkHandoffInProgress('## 지금 진행 중\n- 가짜\n## 다음\n- #148 오케스트레이터\n', 'fake.md'), /'#148'/);
});

const RM_DEV = '## 개발 상태\n2026-11-25 부터 이 저장소 main 이 운영 Vercel 에 연결돼 main 반영이 곧 운영 배포다.\n단위·화면 테스트와 CI Postgres(db 잡) DB 테스트가 CI 에서 돈다.\n';
const RM_LINE = '   - 기존 운영 DB: 2026-11-25 운영자가 4→5 를 적용했다(기록은 `supabase/README.md`). 이후 새 파일은 운영자가 판단';
const rm = (dev = RM_DEV, line = RM_LINE, extra = '') => `# 가짜\n## 설치\n1. 가짜\n${line}\n## 다른 절\n- 가짜${extra}\n${dev}`;

test('(f) checkReadmeDevStatus 는 개발 상태·설치 줄의 누락·다른 절·옛 문구를 잡는다', () => {
  assert.doesNotThrow(() => checkReadmeDevStatus(rm(), 'fake.md'));
  // 옛 개발 상태
  assert.throws(() => checkReadmeDevStatus(rm(RM_DEV + '통합 테스트는 아직 진행되지 않았습니다.\n'), 'fake.md'), /fake\.md .*아직 진행되지 않았/);
  // 'main' 만 있고 '운영 배포' 없음
  assert.throws(() => checkReadmeDevStatus(rm('## 개발 상태\nmain\n단위·화면 테스트와 CI Postgres(db 잡) DB 테스트가 CI 에서 돈다.\n'), 'fake.md'), /fake\.md .*main 반영이 곧 운영 배포/);
  // CI Postgres 가 다른 절에만 있음
  assert.throws(() => checkReadmeDevStatus(rm(RM_DEV.replace('CI Postgres(db 잡) ', ''), RM_LINE, '\nCI Postgres 테스트가 CI 에서 돈다.'), 'fake.md'), /fake\.md 개발 상태 절에 'CI Postgres'/);
  // 설치 줄 낱말 각각 누락
  for (const [w, r] of [['2026-11-25', '2026-합성'], ['4→5', '합성'], ['운영자', '합성인'], ['supabase/README.md', '합성.md']]) {
    assert.throws(() => checkReadmeDevStatus(rm(RM_DEV, RM_LINE.replaceAll(w, r)), 'fake.md'), new RegExp(`fake\\.md 설치 절 기존 운영 DB 줄에 .*${w.replace(/[.]/g, '\\.')}`), w);
    // 그 낱말이 설치 절이 아닌 다른 절에만 있음
    assert.throws(() => checkReadmeDevStatus(rm(RM_DEV, RM_LINE.replaceAll(w, r), `\n- 기존 운영 DB ${w}`), 'fake.md'), /설치 절 기존 운영 DB 줄에/, `${w} 다른 절`);
  }
  // 기존 운영 DB 줄이 설치 절에 없음
  assert.throws(() => checkReadmeDevStatus(rm(RM_DEV, '1. 가짜', `\n${RM_LINE}`), 'fake.md'), /fake\.md 설치 절에 '기존 운영 DB' 줄이 없음/);
  // 옛 설치 줄·원자성 문장
  assert.throws(() => checkReadmeDevStatus(rm(RM_DEV, '   - 기존 운영 DB: 적용 상태 미확인 — 운영자가 `supabase/README.md` 대조'), 'fake.md'), /fake\.md 설치 절/);
  assert.throws(() => checkReadmeDevStatus(rm(RM_DEV, RM_LINE, '\n적용 상태 미확인'), 'fake.md'), /옛 문구 '적용 상태 미확인'/);
  assert.throws(() => checkReadmeDevStatus(rm(RM_DEV, RM_LINE, '\n동시 쓰기에서 원자성이 보장되는 상태는 아닙니다.'), 'fake.md'), /fake\.md 에 옛 문구 '원자성이 보장되는 상태는 아닙니다'/);
});

test('(f) checkReadmeDevStatus 는 낱말은 있으나 뜻을 부정하는 줄과 긍정 문구 누락을 잡는다', () => {
  const dev2 = '\n단위·화면 테스트와 CI Postgres(db 잡) DB 테스트가 CI 에서 돈다.\n';
  // 긍정 문구 누락
  assert.throws(() => checkReadmeDevStatus(rm('## 개발 상태\nmain 반영은 운영 배포로 이어지지 않는다. CI 에서 돈다' + dev2), 'fake.md'), /'main 반영이 곧 운영 배포' 를 담은 줄이 없음/);
  // 낱말 다 있고 부정
  assert.throws(() => checkReadmeDevStatus(rm('## 개발 상태\nmain 반영이 곧 운영 배포가 아니다.' + dev2), 'fake.md'), /fake\.md 개발 상태 절 줄에 부정 표현 '아니'/);
  assert.throws(() => checkReadmeDevStatus(rm('## 개발 상태\nmain 반영이 곧 운영 배포다.\nCI Postgres(db 잡) DB 테스트는 CI 에서 돌지 않는다.\n'), 'fake.md'), /'CI Postgres'·'CI 에서 돈다' 를 담은 줄이 없음/);
  assert.throws(() => checkReadmeDevStatus(rm('## 개발 상태\nmain 반영이 곧 운영 배포다.\nCI Postgres(db 잡) DB 테스트가 CI 에서 돈다고 하나 확인하지 않았다.\n'), 'fake.md'), /부정 표현 '않'/);
  assert.throws(() => checkReadmeDevStatus(rm('## 개발 상태\nmain 반영이 곧 운영 배포다고 하나 아직 미확인.' + dev2), 'fake.md'), /부정 표현 '미확인'/);
  // 설치 줄: 적용하지 않았다(긍정 문구 없음)·미확인 덧붙임·긍정 문구 누락
  assert.throws(() => checkReadmeDevStatus(rm(RM_DEV, '- 기존 운영 DB: 2026-11-25 운영자가 4→5 를 적용하지 않았다(기록은 supabase/README.md)'), 'fake.md'), /'2026-11-25 운영자가 4→5 를 적용했다' 가 없음/);
  assert.throws(() => checkReadmeDevStatus(rm(RM_DEV, '- 기존 운영 DB: 2026-11-25 운영자가 4→5 를 적용했다(기록은 supabase/README.md)고 하나 아직 미확인'), 'fake.md'), /fake\.md 설치 절 기존 운영 DB 줄에 부정 표현 '미확인'/);
  assert.throws(() => checkReadmeDevStatus(rm(RM_DEV, '- 기존 운영 DB: 2026-11-25 운영자가 4→5 를 적용했다(기록은 supabase/README.md)고 볼 수 없다. 못 믿음'), 'fake.md'), /부정 표현 '못'/);
  assert.throws(() => checkReadmeDevStatus(rm(RM_DEV, '- 기존 운영 DB: 2026-11-25 4→5 는 운영자 판단(기록은 supabase/README.md)'), 'fake.md'), /'2026-11-25 운영자가 4→5 를 적용했다' 가 없음/);
});

const PL_OK = '# 가짜\n## 원칙\n- **AI는 운영 DB에 접근하지 않는다.** 가짜 데이터로만.\n## 구조\n목표 구조다. 지금은 CI Postgres 로 대체.\n## 단계\n이사 당시 계획 표다. 기준은 `docs/roadmap.json`, 지금 1~2단계 완료.\n| 1 | 가짜 |\n## 이사 당시 상태\n- 가짜\n';
const PL_RM = {phases: [{id: '1', status: 'done'}, {id: '2', status: 'done'}]};

test('(f) checkProjectPlan 은 구조·원칙·단계 절의 누락과 옛 문구를 잡는다', () => {
  assert.doesNotThrow(() => checkProjectPlan(PL_OK, PL_RM, 'fake.md'));
  assert.throws(() => checkProjectPlan(PL_OK.replace('목표 구조다', '구조다'), PL_RM, 'fake.md'), /fake\.md 구조 절에 '목표'/);
  assert.throws(() => checkProjectPlan(PL_OK.replace('CI Postgres', '합성 DB'), PL_RM, 'fake.md'), /fake\.md 구조 절에 'CI Postgres'/);
  assert.throws(() => checkProjectPlan(PL_OK.replace('운영 DB에 접근하지 않는다', '합성'), PL_RM, 'fake.md'), /fake\.md 원칙 절에 '운영 DB에 접근하지 않는다'/);
  assert.throws(() => checkProjectPlan(PL_OK.replace('가짜 데이터로만.', '테스트는 개발용 Supabase(가짜 데이터)로만 한다.'), PL_RM, 'fake.md'), /fake\.md 원칙 절에 옛 문구/);
  // 단계 절: 각각 누락(다른 절에 있어도 실패)
  assert.throws(() => checkProjectPlan(PL_OK.replace('이사 당시 계획', '옛 계획'), PL_RM, 'fake.md'), /fake\.md 단계 절에 '이사 당시'/);
  assert.throws(() => checkProjectPlan(PL_OK.replace('`docs/roadmap.json`', '로드맵'), PL_RM, 'fake.md'), /fake\.md 단계 절에 'docs\/roadmap\.json'/);
  assert.throws(() => checkProjectPlan(PL_OK.replace('지금 1~2단계 완료', '지금 1~1단계 완료') + '- 1~2단계 완료\n', PL_RM, 'fake.md'), /fake\.md 단계 절에 '1~2단계 완료'/);
  // 실제 로드맵(1~12 done)에 대해 '1~12단계 완료' 없는 단계 절
  assert.throws(() => checkProjectPlan(PL_OK, roadmap, 'fake.md'), /'1~12단계 완료' 가 없음/);
  // 로드맵이 끝나지 않았으면 완료 표기를 요구하지 않음
  assert.doesNotThrow(() => checkProjectPlan(PL_OK.replace('지금 1~2단계 완료', '진행'), {phases: [{id: '1', status: 'done'}, {id: '2', status: 'todo'}]}, 'fake.md'));
});

test('(e) 빈 문자열·제목 없는 문자열은 파일 이름이 든 메시지로 실패', () => {
  assert.throws(() => currentStateSection('', 'fake.md'), /fake\.md 이 비어 있음/);
  assert.throws(() => currentStateSection('  \n', 'fake.md'), /fake\.md/);
  assert.throws(() => currentStateSection('# 제목\n## 다른 절\n내용\n', 'fake.md'), /fake\.md 에 '## 현재 상태' 제목이 없음/);
  assert.throws(() => checkHandoff('', roadmap, 'fake.md'), /fake\.md/);
  assert.equal(currentStateSection('## 현재 상태\n- 가짜 줄\n## 다음\n- 무시\n', 'fake.md').trim(), '- 가짜 줄');
});

// ---------------- README 피클AI API 수신 계약: 저장 v2 전용, 입력 v2 본문·카드 문자 본문, 둘 다 아니면 410 ----------------

/** README '## 피클AI API' 절이 docs/INGEST_V2.md 의 수신 계약(저장 v2 전용·두 입력 형식·410 조건)과 맞는지. 어긋나면 throw. */
export function checkReadmeIngest(text, fileName = README) {
  const sec = sectionOf(text, '피클AI API', fileName);
  const missing = ['version', 'card_sms', '410', 'v1 ingest removed', 'docs/INGEST_V2.md'].filter((w) => !sec.includes(w));
  if (missing.length) throw new Error(`${fileName} 피클AI API 절에 '${missing.join("'·'")}' 가 없음`);
  const lines = sec.split('\n');
  if (!lines.some((l) => l.includes('v2 전용') || l.includes('v2 하나뿐'))) {
    throw new Error(`${fileName} 피클AI API 절에 저장 문구 'v2 전용' 또는 'v2 하나뿐' 을 담은 줄이 없음`);
  }
  for (const line of lines.filter((l) => l.includes('410'))) {
    const lack = [];
    if (!line.includes('둘 다 아닌')) lack.push('둘 다 아닌');
    if (!line.includes('card_sms') && !line.includes('카드 문자')) lack.push('card_sms 또는 카드 문자');
    if (!line.includes('401') && !line.includes('인증')) lack.push('401 또는 인증');
    if (lack.length) throw new Error(`${fileName} 피클AI API 절 410 줄에 '${lack.join("'·'")}' 가 없음: ${line.trim()}`);
    if (line.includes('card_sms') && line.includes('숫자 version 2') && !line.includes('422')) {
      throw new Error(`${fileName} 피클AI API 절 410 줄에 '숫자 version 2' 와 섞인 본문의 '422' 가 없음: ${line.trim()}`);
    }
  }
  return sec;
}

const IN_410 = '토큰(401)·서버 설정(503)·JSON 파싱(400)을 통과한 요청 중 v2 본문도 카드 문자 본문도 둘 다 아닌 본문은 DB 호출 없이 `410 v1 ingest removed` — 예: 숫자 version 2 가 없을 때 `card_sms` 값이 문자열이 아닌 본문(숫자 version 2 가 함께 있으면 422).';
const IN_OK = '# 가짜\n## 피클AI API\n- v2 본문: 숫자 `version` 2 ([docs/INGEST_V2.md](docs/INGEST_V2.md))\n- 카드 문자 본문: 키가 `card_sms` 하나인 합성 문자 본문\n저장 처리는 v2 하나뿐이다(v2 전용).\n'
  + IN_410 + '\n## 다음\n- 가짜\n';
const OLD_410 = '`version` 이 숫자 2 가 아닌 본문(옛 v1 형식)은 `410 v1 ingest removed` 로 거부한다.';

test('README 피클AI API 절이 수신 계약(v2 전용·card_sms·410 조건) 검사를 통과한다', () => {
  const sec = checkReadmeIngest(read(README));
  assert.ok(!sec.includes('`version` 이 숫자 2 가 아닌 본문(옛 v1 형식)은'));
  assert.ok(sec.includes('숫자 version 2 가 없을 때'));
  assert.doesNotThrow(() => checkReadmeIngest(IN_OK, 'fake.md'));
});

test('checkReadmeIngest 는 제목 없음·누락·옛 410 줄·잘못된 카드 문자 410·v2 전용 누락을 잡는다', () => {
  // (a) 절 제목 없음
  assert.throws(() => checkReadmeIngest(IN_OK.replace('## 피클AI API', '## 다른 API'), 'fake.md'), /fake\.md 에 '## 피클AI API' 제목이 없음/);
  // (b) card_sms 빠짐
  assert.throws(() => checkReadmeIngest(IN_OK.replaceAll('card_sms', '합성키'), 'fake.md'), /fake\.md 피클AI API 절에 'card_sms' 가 없음/);
  // (c) 카드 문자 언급 없는 옛 410 줄만 남음
  assert.throws(() => checkReadmeIngest(IN_OK.replace(IN_410, OLD_410), 'fake.md'), /fake\.md 피클AI API 절 410 줄에 '둘 다 아닌'·'card_sms 또는 카드 문자'·'401 또는 인증' 가 없음/);
  // (d) 빈 문자열
  assert.throws(() => checkReadmeIngest('', 'fake.md'), /fake\.md 이 비어 있음/);
  // (e) 카드 문자를 410 대상으로 잘못 포함(기준 표지 없음)
  const wrong = '숫자 version 2 가 아니면 카드 문자(card_sms)도 410 v1 ingest removed 이다(401 통과 후).';
  assert.throws(() => checkReadmeIngest(IN_OK.replace(IN_410, wrong), 'fake.md'), /fake\.md 피클AI API 절 410 줄에 '둘 다 아닌' 가 없음/);
  // (f) 올바른 410 줄과 모순되는 옛 410 줄이 함께 남음
  assert.throws(() => checkReadmeIngest(IN_OK.replace(IN_410, IN_410 + '\n' + OLD_410), 'fake.md'), /fake\.md 피클AI API 절 410 줄에 .*옛 v1 형식/);
  // (g) 저장 'v2 전용' 문구 빠짐
  assert.throws(() => checkReadmeIngest(IN_OK.replace('저장 처리는 v2 하나뿐이다(v2 전용).', '저장은 합성 경로로 한다.'), 'fake.md'), /fake\.md 피클AI API 절에 저장 문구 'v2 전용'/);
  // 숫자 version 2 와 섞인 card_sms 410 예시에 422 가 없으면 실패
  assert.throws(() => checkReadmeIngest(IN_OK.replace('(숫자 version 2 가 함께 있으면 422)', ''), 'fake.md'), /fake\.md .*'422' 가 없음/);
  // 410 줄이 다른 절에만 있으면 실패
  assert.throws(() => checkReadmeIngest(IN_OK.replace(IN_410 + '\n', '') + IN_410 + '\n', 'fake.md'), /fake\.md 피클AI API 절에 '410'·'v1 ingest removed' 가 없음/);
});

/** 로드맵 setup 0.5 항목: 정확히 1개, note 에 @engine-stable 이 있고 고정 엔진 버전 숫자가 없다. */
export function checkSetup05(roadmapObj, fileName = ROADMAP) {
  const items = ((roadmapObj && roadmapObj.setup) || []).filter((s) => String(s.id) === '0.5');
  if (items.length !== 1) throw new Error(`${fileName} setup 에 id '0.5' 항목이 ${items.length}개 (정확히 1개여야 함)`);
  const note = String(items[0].note || '');
  if (!note.includes('@engine-stable')) throw new Error(`${fileName} setup '0.5' note 에 '@engine-stable' 이 없음`);
  if (/\d+\.\d+\.\d+/.test(note)) throw new Error(`${fileName} setup '0.5' note 에 고정 엔진 버전 표기가 있음: ${note}`);
  return items[0];
}

test('checkSetup05: 실제 로드맵은 통과하고 어긋난 가짜 객체는 잡는다', () => {
  assert.doesNotThrow(() => checkSetup05(roadmap));
  assert.equal(checkSetup05(roadmap).status, 'done');
  const ok = {id: '0.5', note: '허브 @engine-stable 호출 파일'};
  const mk = (...setup) => ({setup});
  assert.doesNotThrow(() => checkSetup05(mk(ok), 'fake.json'));
  assert.throws(() => checkSetup05(mk({id: '0.4', note: '@engine-stable'}), 'fake.json'), /fake\.json .*'0\.5'/);
  assert.throws(() => checkSetup05({}, 'fake.json'), /'0\.5'/);
  assert.throws(() => checkSetup05(mk(ok, Object.assign({}, ok)), 'fake.json'), /'0\.5'/);
  assert.throws(() => checkSetup05(mk({id: '0.5', note: '엔진 2.9.0 (허브와 동일) @engine-stable'}), 'fake.json'), /고정 엔진 버전/);
  assert.throws(() => checkSetup05(mk({id: '0.5', note: '엔진(2.9.0) @engine-stable'}), 'fake.json'), /고정 엔진 버전/);
  assert.throws(() => checkSetup05(mk({id: '0.5', note: '엔진 2.9.0(허브와 동일)'}), 'fake.json'), /@engine-stable/);
});

// ---------------- 운영 매뉴얼 '이 저장소 설정' 표: 환경변수 누락 시 경로별 실제 응답 ----------------

const MANUAL = 'docs/ORCH_MANUAL.md';

/** 절에서 첫 칸에 `name` 이 든 표 행이 정확히 1개인지 보고, 4열 행의 4번째 칸(없거나 틀리면)을 돌려준다. */
function envFailureCell(sec, name, fileName) {
  const rows = sec.split('\n').filter((l) => l.trim().startsWith('|') && (l.split('|')[1] || '').includes(`\`${name}\``));
  if (rows.length !== 1) throw new Error(`${fileName} 이 저장소 설정 표에 ${name} 행이 ${rows.length}개 (정확히 1개여야 함)`);
  const cells = rows[0].trim().split('|');
  // 앞뒤 '|' 때문에 4열 행은 6조각
  if (cells.length !== 6) throw new Error(`${fileName} ${name} 행이 4열이 아님: ${rows[0].trim()}`);
  return cells[4].trim();
}

/** 칸을 '/api/items'·'/api/ingest' 가 시작하는 위치로 나눈 조각들. 경로 앞 머리말은 버린다. */
function routeFragments(cell) {
  const re = /\/api\/(items|ingest)/g;
  const starts = [];
  let m;
  while ((m = re.exec(cell)) !== null) starts.push({at: m.index, route: m[1]});
  return starts.map((s, i) => ({route: s.route, text: cell.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : cell.length)}));
}

/** 매뉴얼 설정 표의 서비스 키·사용자 ID·수신 토큰 행 '없거나 틀리면' 칸이 코드의 경로별 응답과 맞는지. 어긋나면 throw. */
export function checkManualEnvFailures(text, fileName = MANUAL) {
  const sec = sectionOf(text, '이 저장소 설정', fileName);
  const fail = (why) => { throw new Error(`${fileName} 이 저장소 설정 표: ${why}`); };

  const key = envFailureCell(sec, 'SUPABASE_SERVICE_ROLE_KEY', fileName);
  if (key === 'API 500') fail(`SUPABASE_SERVICE_ROLE_KEY 칸이 'API 500' 단독`);
  if (!key.startsWith('키 누락 시')) fail(`SUPABASE_SERVICE_ROLE_KEY 칸이 '키 누락 시' 로 시작하지 않음: ${key}`);
  if (key.includes('Server configuration error')) fail(`SUPABASE_SERVICE_ROLE_KEY 칸에 'Server configuration error' 가 있음(키 누락으로는 나오지 않음)`);
  const frags = routeFragments(key);
  const items = frags.filter((f) => f.route === 'items');
  const ingest = frags.filter((f) => f.route === 'ingest');
  if (items.length === 0) fail(`SUPABASE_SERVICE_ROLE_KEY 칸에 '/api/items' 가 없음`);
  if (ingest.length === 0) fail(`SUPABASE_SERVICE_ROLE_KEY 칸에 '/api/ingest' 가 없음`);
  for (const f of items) {
    for (const w of ['500', 'Create failed']) if (!f.text.includes(w)) fail(`SUPABASE_SERVICE_ROLE_KEY 칸의 /api/items 조각에 '${w}' 가 없음: ${f.text.trim()}`);
    for (const w of ['503', 'Ingest unavailable']) if (f.text.includes(w)) fail(`SUPABASE_SERVICE_ROLE_KEY 칸의 /api/items 조각에 '${w}' 가 있음: ${f.text.trim()}`);
  }
  for (const f of ingest) {
    for (const w of ['503', 'Ingest unavailable', 'no-store']) if (!f.text.includes(w)) fail(`SUPABASE_SERVICE_ROLE_KEY 칸의 /api/ingest 조각에 '${w}' 가 없음: ${f.text.trim()}`);
    if (f.text.includes('Create failed')) fail(`SUPABASE_SERVICE_ROLE_KEY 칸의 /api/ingest 조각에 'Create failed' 가 있음: ${f.text.trim()}`);
  }

  const user = envFailureCell(sec, 'DASHBOARD_USER_ID', fileName);
  for (const w of ['/api/ingest', '503', 'Server not configured']) if (!user.includes(w)) fail(`DASHBOARD_USER_ID 칸에 '${w}' 가 없음: ${user}`);

  const token = envFailureCell(sec, 'PICKLE_INGEST_TOKEN', fileName);
  if (!token.includes('401')) fail(`PICKLE_INGEST_TOKEN 칸에 '401' 이 없음: ${token}`);
  return {key, user, token};
}

const ENV_HEAD = '# 가짜\n## 이 저장소 설정\n\n| 이름 | 종류 · 설정 위치 | 쓰는 곳 | 없거나 틀리면 |\n| --- | --- | --- | --- |\n';
const ENV_KEY_OK = '키 누락 시 `/api/items` POST(합성 통과 요청) → 500 `Create failed`; `/api/ingest` 첫 DB 호출 → 503 `Ingest unavailable`(no-store). 키 값이 틀리면 `/api/items` 는 400 `Create failed` 일 수 있어 항상 500 은 아님';
const envDoc = (key = ENV_KEY_OK, user = '없거나 UUID 가 아니면 `/api/ingest` 503 `Server not configured`', token = '수신 401') => ENV_HEAD
  + `| \`SUPABASE_SERVICE_ROLE_KEY\` | 합성 | 합성 | ${key} |\n`
  + `| \`PICKLE_INGEST_TOKEN\` | 합성 | 합성 | ${token} |\n`
  + `| \`DASHBOARD_USER_ID\` | 합성 | 합성 | ${user} |\n\n## 다음 절\n- 가짜\n`;

test('checkManualEnvFailures: 실제 매뉴얼의 서비스 키·사용자 ID·토큰 행이 경로별 응답과 맞는다', () => {
  const doc = read(MANUAL);
  const {key, user, token} = checkManualEnvFailures(doc);
  assert.ok(!doc.includes('| API 500 |'), `${MANUAL} 에 '| API 500 |' 가 남음`);
  assert.ok(key.startsWith('키 누락 시'));
  const frags = routeFragments(key);
  assert.ok(frags.some((f) => f.route === 'items' && f.text.includes('500') && f.text.includes('Create failed')));
  assert.ok(frags.some((f) => f.route === 'ingest' && f.text.includes('503') && f.text.includes('Ingest unavailable') && f.text.includes('no-store')));
  assert.ok(user.includes('503') && user.includes('Server not configured'));
  assert.ok(token.includes('401'));
  assert.doesNotThrow(() => checkManualEnvFailures(envDoc(), 'fake.md'));
});

test('checkManualEnvFailures: 옛 표·잘못된 문구·상태 뒤바꿈·no-store 누락·행/제목 없음·빈 문자열은 throw', () => {
  // 옛 표
  assert.throws(() => checkManualEnvFailures(envDoc('API 500', '수신 실패'), 'fake.md'), /fake\.md .*'API 500' 단독/);
  assert.throws(() => checkManualEnvFailures(envDoc(ENV_KEY_OK, '수신 실패'), 'fake.md'), /fake\.md .*DASHBOARD_USER_ID 칸에 '\/api\/ingest' 가 없음/);
  // 키 누락으로 나오지 않는 문구
  assert.throws(() => checkManualEnvFailures(envDoc(ENV_KEY_OK + ', `/api/ingest` 503 `Server configuration error`'), 'fake.md'), /fake\.md .*Server configuration error/);
  // 상태 뒤바꿈
  const swapped = '키 누락 시 `/api/items` POST → 503 `Ingest unavailable`(no-store); `/api/ingest` 첫 DB 호출 → 500 `Create failed`';
  assert.throws(() => checkManualEnvFailures(envDoc(swapped), 'fake.md'), /fake\.md .*\/api\/items 조각/);
  // ingest 조각에 no-store 없음
  assert.throws(() => checkManualEnvFailures(envDoc(ENV_KEY_OK.replace('(no-store)', '')), 'fake.md'), /fake\.md .*\/api\/ingest 조각에 'no-store' 가 없음/);
  // ingest 조각에 Create failed 가 섞임
  assert.throws(() => checkManualEnvFailures(envDoc(ENV_KEY_OK.replace('(no-store).', '(no-store), 아니면 `Create failed`.')), 'fake.md'), /fake\.md .*\/api\/ingest 조각에 'Create failed'/);
  // '키 누락 시' 로 시작하지 않음
  assert.throws(() => checkManualEnvFailures(envDoc(ENV_KEY_OK.replace('키 누락 시 ', '')), 'fake.md'), /fake\.md .*'키 누락 시'/);
  // 토큰 행 401 없음
  assert.throws(() => checkManualEnvFailures(envDoc(ENV_KEY_OK, undefined, '수신 실패'), 'fake.md'), /fake\.md .*PICKLE_INGEST_TOKEN 칸에 '401'/);
  // 서비스 키 행 없음
  const noKey = envDoc().split('\n').filter((l) => !l.includes('SUPABASE_SERVICE_ROLE_KEY')).join('\n');
  assert.throws(() => checkManualEnvFailures(noKey, 'fake.md'), /fake\.md .*SUPABASE_SERVICE_ROLE_KEY 행이 0개/);
  // 서비스 키 행이 2개
  const twoKeys = envDoc().replace('| `PICKLE', `| \`SUPABASE_SERVICE_ROLE_KEY\` | 합성 | 합성 | ${ENV_KEY_OK} |\n| \`PICKLE`);
  assert.throws(() => checkManualEnvFailures(twoKeys, 'fake.md'), /SUPABASE_SERVICE_ROLE_KEY 행이 2개/);
  // 행이 다른 절에만 있으면 실패
  const otherSec = envDoc().replace('## 이 저장소 설정', '## 다른 설정') + '## 이 저장소 설정\n- 가짜\n';
  assert.throws(() => checkManualEnvFailures(otherSec, 'fake.md'), /행이 0개/);
  // 절 제목 없음·빈 문자열
  assert.throws(() => checkManualEnvFailures(envDoc().replace('## 이 저장소 설정', '## 합성 설정'), 'fake.md'), /fake\.md 에 '## 이 저장소 설정' 제목이 없음/);
  assert.throws(() => checkManualEnvFailures('', 'fake.md'), /fake\.md 이 비어 있음/);
});

test('매뉴얼에 적은 상태·문구가 코드에 실제로 있다(코드 읽기만)', () => {
  const squash = (s) => s.replace(/\s+/g, '');
  const items = squash(read('app/api/items/route.ts'));
  const ingest = squash(read('app/api/ingest/route.ts'));
  assert.ok(items.includes(`{error:'Create failed'},{status:500}`.replace(/\s+/g, '')), 'items route 에 500 Create failed 없음');
  assert.ok(ingest.includes(`{error:'Ingest unavailable'},{status:503,headers:{'Cache-Control':'no-store'}}`.replace(/\s+/g, '')), 'ingest route 에 503 Ingest unavailable no-store 없음');
  assert.ok(ingest.includes(`{error:'Server not configured'},{status:503`.replace(/\s+/g, '')), 'ingest route 에 503 Server not configured 없음');
  assert.ok(ingest.includes(`{error:'Unauthorized'},{status:401}`), 'ingest route 에 401 Unauthorized 없음');
});

/** '지금 진행 중' 절에서 atomic-backfill 과 'PM PR' 을 함께 담은 줄을 돌려준다. 없으면 throw. */
export function checkHandoffAtomicBackfill(text, fileName = HANDOFF) {
  const sec = checkHandoffInProgress(text, fileName);
  const line = sec.split('\n').find((l) => l.includes('atomic-backfill') && l.includes('PM PR'));
  if (line === undefined) throw new Error(`${fileName} 지금 진행 중 절에 'atomic-backfill'·'PM PR' 을 함께 담은 줄이 없음`);
  return line;
}

test('PM_HANDOFF 지금 진행 중 절에 atomic-backfill·PM PR 한 줄 기록이 있다', () => {
  const line = checkHandoffAtomicBackfill(read(HANDOFF));
  assert.ok(line.includes('@engine-stable'));
  const ok = HO_OK.replace('## 다음', '- ci.yml 의 atomic-backfill 분기는 PM PR 몫\n## 다음');
  assert.doesNotThrow(() => checkHandoffAtomicBackfill(ok, 'fake.md'));
  assert.throws(() => checkHandoffAtomicBackfill(HO_OK, 'fake.md'), /fake\.md .*atomic-backfill/);
  const split = HO_OK.replace('## 다음', '- atomic-backfill 분기\n- PM PR 몫\n## 다음');
  assert.throws(() => checkHandoffAtomicBackfill(split, 'fake.md'), /atomic-backfill/);
  const other = HO_OK.replace('## 다음\n- 가짜', '## 다음\n- atomic-backfill PM PR');
  assert.throws(() => checkHandoffAtomicBackfill(other, 'fake.md'), /atomic-backfill/);
});
