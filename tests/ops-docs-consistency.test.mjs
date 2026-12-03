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

test('(e) 빈 문자열·제목 없는 문자열은 파일 이름이 든 메시지로 실패', () => {
  assert.throws(() => currentStateSection('', 'fake.md'), /fake\.md 이 비어 있음/);
  assert.throws(() => currentStateSection('  \n', 'fake.md'), /fake\.md/);
  assert.throws(() => currentStateSection('# 제목\n## 다른 절\n내용\n', 'fake.md'), /fake\.md 에 '## 현재 상태' 제목이 없음/);
  assert.throws(() => checkHandoff('', roadmap, 'fake.md'), /fake\.md/);
  assert.equal(currentStateSection('## 현재 상태\n- 가짜 줄\n## 다음\n- 무시\n', 'fake.md').trim(), '- 가짜 줄');
});
