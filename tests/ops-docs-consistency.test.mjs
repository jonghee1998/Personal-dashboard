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

test('(e) 빈 문자열·제목 없는 문자열은 파일 이름이 든 메시지로 실패', () => {
  assert.throws(() => currentStateSection('', 'fake.md'), /fake\.md 이 비어 있음/);
  assert.throws(() => currentStateSection('  \n', 'fake.md'), /fake\.md/);
  assert.throws(() => currentStateSection('# 제목\n## 다른 절\n내용\n', 'fake.md'), /fake\.md 에 '## 현재 상태' 제목이 없음/);
  assert.throws(() => checkHandoff('', roadmap, 'fake.md'), /fake\.md/);
  assert.equal(currentStateSection('## 현재 상태\n- 가짜 줄\n## 다음\n- 무시\n', 'fake.md').trim(), '- 가짜 줄');
});
