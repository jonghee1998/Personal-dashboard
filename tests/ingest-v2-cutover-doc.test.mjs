// docs/INGEST_V2.md ⑪ 전환 확인 절차(9단계, 운영자)의 필수 내용을 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {apiIngestCases} from '../scripts/screens/api-ingest.mjs';

/** tests/ops-docs-consistency.test.mjs 의 integerPhases 와 같은 기준(테스트 파일을 import 하면 그 테스트가 다시 돌므로 복제). */
const integerPhases = (roadmap) => {
  const list = (roadmap.phases || []).filter((p) => /^\d+$/.test(String(p.id)));
  assert.ok(list.length > 0, 'docs/roadmap.json: 정수 단계 없음');
  return list;
};

const doc = readFileSync(new URL('../docs/INGEST_V2.md', import.meta.url), 'utf8');

const HEADING = /^## ⑪ 전환 확인 절차.*$/gm;

/** ⑪ 제목부터 다음 '## ' 제목 또는 파일 끝까지 */
const section = () => {
  const start = doc.search(/^## ⑪ 전환 확인 절차/m);
  assert.ok(start >= 0, '⑪ 제목이 없음');
  const rest = doc.slice(start);
  const next = rest.slice(1).search(/^## /m);
  return next < 0 ? rest : rest.slice(0, next + 1);
};

/** 줄 머리(앞의 '|'·'-'·'*'·공백 제외)가 mark 로 시작하는 줄들 */
const itemLines = (mark) =>
  section().split('\n').filter((line) => line.replace(/^[|\-*\s]+/, '').startsWith(mark));

test('⑪ 제목이 정확히 1개이고 ⑩ 뒤에 있다', () => {
  assert.equal((doc.match(HEADING) || []).length, 1);
  const s10 = doc.search(/^## ⑩/m);
  const s11 = doc.search(/^## ⑪ 전환 확인 절차/m);
  assert.ok(s10 >= 0, '⑩ 제목이 없음');
  assert.ok(s11 > s10, '⑪ 이 ⑩ 뒤에 있지 않음');
});

test('⑪ 절에 필수 용어가 모두 있다', () => {
  const s = section();
  for (const word of [
    'idempotent', 'RUN_ID_CONFLICT', 'RUN_ID_MISMATCH', 'metadata.run_id', 'CONCURRENT_CHANGE',
    'Production integrity conflict', 'Server not configured', 'failed', '400', '401', '422', '503',
    '/api/sync-runs', '12단계에서 제거', 'DEPLOY.md', '⑥',
  ]) assert.ok(s.includes(word), `⑪ 절에 '${word}' 가 없음`);
});

test('⑪ 절: 별도 보고·/api/sync-runs 는 제거됨, 옛 report 기록과의 409 설명은 남음', () => {
  const lines = section().split('\n');
  const mentions = lines.filter((l) => l.includes('/api/sync-runs'));
  assert.ok(mentions.length >= 1, "⑪ 절에 '/api/sync-runs' 언급이 없음");
  for (const l of mentions) {
    assert.ok(/제거|옛|되돌리기/.test(l), `'/api/sync-runs' 를 현재 경로처럼 쓰는 줄: ${l}`);
    assert.ok(!/다시 켠다|보고한다/.test(l), `'/api/sync-runs' 보고를 켜라는 줄: ${l}`);
  }
  assert.ok(
    lines.some((l) => l.includes("'report'") && l.includes('409 RUN_ID_CONFLICT')),
    "⑪ 절에 기존 'report' 기록과 키가 겹치면 409 RUN_ID_CONFLICT 라는 줄이 없음",
  );
  assert.ok(
    lines.some((l) => l.includes('되돌리기') && l.includes('Instant Rollback')),
    '⑪ 절 되돌리기가 Vercel Instant Rollback 을 안내하지 않음',
  );
  assert.ok(!lines.some((l) => l.includes('v1 본문으로 되돌')), '⑪ 절에 v1 본문으로 되돌리는 절차가 남아 있음');
});

test('도입부·① 는 v2 전용과 410 을 설명한다', () => {
  const head = doc.slice(0, doc.search(/^## ②/m));
  for (const word of ['v2 전용', '12단계에서 v1 제거', '410', 'v1 ingest removed', 'send version 2'])
    assert.ok(head.includes(word), `도입부·① 에 '${word}' 가 없음`);
  assert.ok(!head.includes('그 전까지 피클AI 는 v1'), '도입부에 옛 상태 줄이 남아 있음');
});

test('도입부·① 는 카드 문자(card_sms, ⑫) 예외를 적고 v2 본문만 받는다고 단정하지 않는다', () => {
  const head = doc.slice(0, doc.search(/^## ②/m));
  for (const word of ['card_sms', '⑫']) assert.ok(head.includes(word), `도입부·① 에 '${word}' 가 없음`);
  for (const line of head.split('\n')) {
    if (line.includes('본문만 받는다')) {
      assert.ok(line.includes('card_sms'), `카드 문자 예외 없이 '본문만 받는다' 고 단정하는 줄: ${line}`);
    }
  }
  assert.ok(!head.includes('숫자 `version` 2 본문만 받는다'), "도입부·① 에 '숫자 `version` 2 본문만 받는다' 가 남음");
  assert.equal(checkMixedBody(doc), true);
});

// card_sms + 숫자 version 2 혼합 본문 → v2 스키마 422. 숫자 2 를 그대로 적어야 한다(3 등으로 바뀌면 실패).
const MIXED_V2_RE = /숫자 `version` 2(?![\d.])/;
const isMixedBodyLine = (l) => l.includes('card_sms') && MIXED_V2_RE.test(l) && /(?<!\d)422(?!\d)/.test(l);

/** ① 의 410 설명 근처에 혼합 본문 422 줄이 있고, 문서에서 card_sms·version·422 를 함께 말하는 줄은 모두 숫자 version 2 를 적는다. */
const checkMixedBody = (text) => {
  const head = text.slice(0, text.search(/^## ②/m));
  const s1 = head.slice(head.search(/^## ①/m));
  const lines = s1.split('\n');
  const i410 = lines.findIndex((l) => l.includes('410'));
  assert.ok(i410 >= 0, '① 에 410 설명이 없음');
  const near = lines.slice(Math.max(0, i410 - 2), i410 + 3);
  assert.ok(near.some(isMixedBodyLine), '410 설명 근처에 card_sms 와 숫자 version 2 혼합 본문의 v2 스키마 422 설명이 없음');
  for (const l of text.split('\n'))
    if (l.includes('card_sms') && l.includes('version') && l.includes('422'))
      assert.ok(MIXED_V2_RE.test(l), `card_sms·version·422 를 말하는데 '숫자 \`version\` 2' 가 없는 줄: ${l}`);
  return true;
};

test('혼합 본문 검사: version 2 를 3 으로 바꾸거나 숫자를 빼면 실패', () => {
  const ok = [
    '## ① x', '',
    '- 410: 어디에도 해당하지 않는 본문은 410 을 돌려준다.',
    '- `card_sms` 와 숫자 `version` 2 가 섞인 본문은 v2 스키마(②)로 검사하므로 `422` 다.',
    '', '## ② y', '',
    '| 410 | ... `card_sms` 와 숫자 `version` 2 가 섞이면 v2 스키마 위반 422 |',
  ].join('\n');
  assert.equal(checkMixedBody(ok), true);
  assert.throws(() => checkMixedBody(ok.replace('숫자 `version` 2 가 섞인', '숫자 `version` 3 가 섞인')), /410 설명 근처/);
  assert.throws(() => checkMixedBody(ok.replace('숫자 `version` 2 가 섞인', '숫자 `version` 22 가 섞인')), /410 설명 근처/);
  assert.throws(() => checkMixedBody(ok.replace('숫자 `version` 2 가 섞인', '`version` 이 섞인')), /410 설명 근처/);
  // ① 은 맞아도 다른 절(표)에서 3 으로 바뀌면 실패
  assert.throws(() => checkMixedBody(ok.replace('숫자 `version` 2 가 섞이면', '숫자 `version` 3 가 섞이면')), /없는 줄/);
});

test('ORCH_MANUAL 연결 관계 줄에 폰 단축어(card_sms)가 있다', () => {
  const manual = readFileSync(new URL('../docs/ORCH_MANUAL.md', import.meta.url), 'utf8');
  const line = manual.split('\n').find((l) => l.startsWith('연결 관계'));
  assert.ok(line, "ORCH_MANUAL 에 '연결 관계' 줄이 없음");
  assert.ok(line.includes('단축어') || line.includes('card_sms'), `연결 관계 줄에 단축어·card_sms 가 없음: ${line}`);
});

test('PM_HANDOFF 현재 상태 절에 #163·#164 가 있다', () => {
  const handoff = readFileSync(new URL('../docs/PM_HANDOFF.md', import.meta.url), 'utf8');
  const lines = handoff.split('\n');
  const start = lines.findIndex((l) => l.trim() === '## 현재 상태');
  assert.ok(start >= 0, "PM_HANDOFF 에 '## 현재 상태' 가 없음");
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end < 0) end = lines.length;
  const sec = lines.slice(start + 1, end).join('\n');
  for (const pr of ['#163', '#164']) assert.ok(sec.includes(pr), `현재 상태 절에 '${pr}' 가 없음`);
});

test('roadmap 12단계는 done 이다', () => {
  const roadmap = JSON.parse(readFileSync(new URL('../docs/roadmap.json', import.meta.url), 'utf8'));
  const phase = integerPhases(roadmap).find((p) => String(p.id) === '12');
  assert.ok(phase, 'roadmap phases 에 id 12 가 없음');
  assert.equal(phase.status, 'done');
});

test('⑧ 근거는 삭제된 v1 테스트를 인수 근거로 쓰지 않는다', () => {
  const start = doc.search(/^### ⑧ 근거/m);
  assert.ok(start >= 0, '⑧ 근거 절이 없음');
  const rest = doc.slice(start + '### '.length);
  const end = rest.search(/^## /m);
  const s = end < 0 ? rest : rest.slice(0, end);
  assert.ok(s.includes('(가)') && s.includes('(아)'), '⑧ 근거 절을 제대로 자르지 못함');
  for (const old of ['v1 정상 2행', 'v1 전용 경로에 v2 본문', 'screens ⓐ'])
    assert.ok(!s.includes(old), `⑧ 근거에 삭제된 근거 '${old}' 가 남아 있음`);
  for (const word of ['410', "grep -c '\\.upsert(' app/api/ingest/route.ts"])
    assert.ok(s.includes(word), `⑧ 근거에 '${word}' 가 없음`);
});

test('ⓖ 판정 줄: 새 키 발급 전 원본 재전송 확인과 두 곳 동시 갱신', () => {
  const lines = itemLines('ⓖ');
  assert.equal(lines.length, 1, `ⓖ 로 시작하는 줄이 ${lines.length}개`);
  for (const word of ['RUN_ID_CONFLICT', '원래', 'run.run_id', 'metadata.run_id'])
    assert.ok(lines[0].includes(word), `ⓖ 줄에 '${word}' 가 없음`);
});

test('ⓓ 판정 줄: 배포 점검 전 본문 최상위 version 타입 확인', () => {
  const lines = itemLines('ⓓ');
  assert.equal(lines.length, 1, `ⓓ 로 시작하는 줄이 ${lines.length}개`);
  for (const word of ['v1 ingest removed', '410', 'version', '숫자', 'api-ingest.mjs', '경우 k'])
    assert.ok(lines[0].includes(word), `ⓓ 줄에 '${word}' 가 없음`);
});

test('ⓓ 판정 줄이 문자열 version 검사와 실제 소스 줄을 가리킨다', () => {
  const stringVersionCase = apiIngestCases().find(({id}) => id === 'k');
  assert.ok(stringVersionCase, '빌드된 앱 수신 검사에 경우 k가 없음');
  assert.equal(stringVersionCase.body.version, '2');

  const [line] = itemLines('ⓓ');
  const citation = line?.match(/(\d+)행 `isIngestV2Body`, (\d+)행/);
  assert.ok(citation?.[1] && citation?.[2], 'ⓓ 줄에 소스 인용 번호 두 개가 필요함');
  const sourceLines = readFileSync(new URL('../lib/ingest-service.ts', import.meta.url), 'utf8').split('\n');
  const versionLine = sourceLines[Number(citation[1]) - 1];
  const removedLine = sourceLines[Number(citation[2]) - 1];
  assert.match(versionLine ?? '', /isIngestV2Body/);
  assert.match(versionLine ?? '', /version===2/);
  assert.match(removedLine ?? '', /v1 ingest removed/);
});

test('ⓙ 판정 줄: 503 Ingest unavailable 이 서비스 키 누락에서도 나옴을 안내한다', () => {
  const lines = itemLines('ⓙ');
  assert.equal(lines.length, 1, `ⓙ 로 시작하는 줄이 ${lines.length}개`);
  for (const word of ['Ingest unavailable', 'SUPABASE_SERVICE_ROLE_KEY', 'DEPLOY.md'])
    assert.ok(lines[0].includes(word), `ⓙ 줄에 '${word}' 가 없음`);
});

test('ⓐ~ⓚ 판정 항목이 하나씩 있고 ⓖ 바로 다음 항목이 ⓗ 다', () => {
  const marks = [...'ⓐⓑⓒⓓⓔⓕⓖⓗⓘⓙⓚ'];
  for (const m of marks) assert.equal(itemLines(m).length, 1, `${m} 항목 수`);
  const order = section().split('\n')
    .map((line) => line.replace(/^[|\-*\s]+/, '').charAt(0))
    .filter((c) => marks.includes(c));
  assert.equal(order[order.indexOf('ⓖ') + 1], 'ⓗ');
});

test('⑪ 절에 운영 주소·토큰 모양 문자열이 없다', () => {
  const s = section();
  assert.doesNotMatch(s, /https:\/\//);
  for (const word of ['supabase.co', 'vercel.app', 'eyJ']) assert.ok(!s.includes(word), `⑪ 절에 '${word}' 가 있음`);
});

// ---- 백필·되돌리기 문구 검사(가짜 문자열로도 부를 수 있게 (text)=>… 형태) ----

/** '백필' 이 들어간 줄 중 '제거' 또는 '12단계' 가 없는 줄(현재 쓰기 경로처럼 쓰는 줄)들 */
const backfillViolations = (text) =>
  text.split('\n').filter((l) => l.includes('백필') && !/제거|12단계/.test(l));

/** '### (5) 되돌리기' 소절(다음 '### ' 또는 '## ' 제목 전까지). 없으면 throw */
const rollbackSection = (text) => {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^### \(5\) 되돌리기\s*$/.test(l));
  assert.ok(start >= 0, "'### (5) 되돌리기' 소절이 없음");
  let end = lines.findIndex((l, i) => i > start && /^##(#)? /.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n');
};

/** (5) 소절 검사: DEPLOY.md·Instant Rollback·직전 정상 배포, v1·/api/sync-runs 조각은 '제거 전' 포함 */
const checkRollbackSection = (text) => {
  const s = rollbackSection(text);
  for (const word of ['DEPLOY.md', 'Instant Rollback', '직전 정상 배포'])
    assert.ok(s.includes(word), `(5) 되돌리기 소절에 '${word}' 가 없음`);
  const pieces = s.split('\n').flatMap((l) => l.split('. '));
  for (const p of pieces) {
    if (p.includes('/api/sync-runs') || p.includes('v1'))
      assert.ok(p.includes('제거 전'), `v1·/api/sync-runs 를 '제거 전' 조건 없이 말하는 문장: ${p}`);
  }
  return true;
};

/** (5) 소절의 '되돌리기:' 로 시작하는 줄에 '직전 정상 배포' 가 있다 */
const checkRollbackLine = (text) => {
  const lines = rollbackSection(text).split('\n')
    .filter((l) => l.replace(/^[|\-*\s]+/, '').startsWith('되돌리기:'));
  assert.ok(lines.length >= 1, "(5) 소절에 '되돌리기:' 로 시작하는 줄이 없음");
  for (const l of lines) assert.ok(l.includes('직전 정상 배포'), `되돌리기 줄에 '직전 정상 배포' 가 없음: ${l}`);
  return true;
};

test('백필 줄은 모두 제거·12단계를 함께 적는다(현재 쓰기 경로로 열거하지 않음)', () => {
  assert.deepEqual(backfillViolations(doc), []);
  assert.equal(backfillViolations('- 다른 수신 요청·`/api/items` 수정·백필 등 다른 쓰기 경로와도 순서를 정한다.').length, 1);
  assert.equal(backfillViolations('- 백필 마이그레이션은 12단계에서 제거했다.').length, 0);
});

test('③ 절: /api/items 의 POST·PATCH·DELETE 쓰기와 표 잠금(share row exclusive)', () => {
  const start = doc.search(/^## ③/m);
  assert.ok(start >= 0, '③ 절이 없음');
  const rest = doc.slice(start + 3);
  const end = rest.search(/^## /m);
  const s3 = end < 0 ? rest : rest.slice(0, end);
  const line = s3.split('\n').find((l) => l.includes('share row exclusive'));
  assert.ok(line, '③ 절에 share row exclusive 표 잠금 줄이 없음');
  for (const word of ['/api/items', 'POST', 'PATCH', 'DELETE'])
    assert.ok(line.includes(word), `③ 절 표 잠금 줄에 '${word}' 가 없음: ${line}`);
});

test('(5) 되돌리기 소절: DEPLOY.md·Instant Rollback·직전 정상 배포, v1·/api/sync-runs 는 제거 전', () => {
  assert.equal(checkRollbackSection(doc), true);
  const wrap = (body, after = '') => `## ⑪ x\n\n- ⓔ 401 → 토큰을 확인한다(DEPLOY.md).${after}\n\n### (5) 되돌리기\n\n${body}\n\n### (6) 자동 검사 근거\n\n- v1 언급(다른 소절)\n`;
  const ok = '- 되돌리기: DEPLOY.md (4) 와 같이 Vercel Instant Rollback 으로 직전 정상 배포를 고른다(사람).';
  assert.equal(checkRollbackSection(wrap(ok)), true);
  // 조건 없는 v1·/api/sync-runs 문장
  assert.throws(() => checkRollbackSection(wrap(`${ok} v1·\`/api/sync-runs\` 가 있던 서버로 돌아간다.`)));
  assert.throws(() => checkRollbackSection(wrap('- 되돌리기: Vercel Instant Rollback 으로 이전 배포로 되돌리면 v1·`/api/sync-runs` 가 있던 서버로 돌아간다(사람). DEPLOY.md 직전 정상 배포.')));
  // 같은 문장이 소절 안 별도 줄에 있는 경우
  assert.throws(() => checkRollbackSection(wrap(`${ok}\n  v1·\`/api/sync-runs\` 가 있던 서버로 돌아간다.`)));
  // 같은 줄 다른 문장에만 '제거 전' 이 있는 경우
  assert.throws(() => checkRollbackSection(wrap(`${ok} 제거 전 배포가 있다. v1 서버로 돌아간다.`)));
  // DEPLOY.md 가 (5) 소절에는 없고 ⑪ 절 다른 곳(401 안내)에만 있는 경우
  assert.throws(() => checkRollbackSection(wrap('- 되돌리기: Vercel Instant Rollback 으로 직전 정상 배포를 고른다(사람).')));
  // 소절이 없는 경우
  assert.throws(() => checkRollbackSection('## ⑪ x\n\n- 되돌리기: DEPLOY.md Instant Rollback 직전 정상 배포\n'));
  // 제목 뒤에 다른 말이 붙은 경우(예: '되돌리기 삭제됨')는 그 소절로 보지 않는다
  assert.throws(() => checkRollbackSection(wrap(ok).replace('### (5) 되돌리기', '### (5) 되돌리기 삭제됨')), /소절이 없음/);
  assert.throws(() => checkRollbackSection(wrap(ok).replace('### (5) 되돌리기', '### (5) 되돌리기는 없앰')), /소절이 없음/);
  assert.equal(checkRollbackSection(wrap(ok).replace('### (5) 되돌리기', '### (5) 되돌리기  ')), true);
});

test("(5) 소절의 '되돌리기:' 줄에 직전 정상 배포가 있다", () => {
  assert.equal(checkRollbackLine(doc), true);
  const wrap = (body) => `### (5) 되돌리기\n\n${body}\n\n## 다음\n\n- 되돌리기: 직전 정상 배포\n`;
  assert.throws(() => checkRollbackLine(wrap('- 되돌리기: Vercel Instant Rollback 으로 이전 배포로 되돌린다(DEPLOY.md).')));
  assert.throws(() => checkRollbackLine(wrap('- 직전 정상 배포를 고른다.')));
  assert.equal(checkRollbackLine(wrap('- 되돌리기: DEPLOY.md 처럼 직전 정상 배포를 고른다.')), true);
});

test('기존 예시 마커가 그대로 1개씩 있다', () => {
  for (const name of ['success', 'failed', 'conflict-response']) {
    const n = doc.split(`<!-- example:${name} -->`).length - 1;
    assert.equal(n, 1, `example:${name} 마커 수`);
  }
});
