import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {apiIngestCases, judgeIngestCase, pagedBody, noVersionBody, truncatedJsonBody, v2Body, v2ConflictBody, failedExample, PAGED_ITEMS, V1_REMOVED_BODY, cardSmsText, cardSmsResend} from '../scripts/screens/api-ingest.mjs';
import {
  FAKE_TOKEN, FAKE_USER_ID, INGEST_RUN_OK, INGEST_RUN_COMMIT_FAIL, INGEST_RUN_PAGED, INGEST_RUN_REPLAY, INGEST_RUN_REPORT, INGEST_RUN_FAILED, PAGED_UPDATED_AT, FAKE_PAGE_ROWS,
  fakeCommitResponse, fakeReportRun, fakeExistingPage, fakeSupabaseResponse, startFakeSupabase,
} from '../scripts/screens/api-auth.mjs';
import {parseIngestV2} from '../lib/ingest-v2.ts';
import {handleIngest, readAllPages} from '../lib/ingest-service.ts';
import {parseSamsungCardSms, cardSmsFingerprint, cardSmsIngestBody, isCardSmsBody} from '../lib/card-sms.ts';

const NOW = Date.parse('2026-01-02T00:00:00+09:00');
const cases = Object.fromEntries(apiIngestCases().map(c => [c.id, c]));

test('검사 목록 b~s(v1 경우 a 없음), run_id f3·f4·f5·f6·f7·f8', () => {
  assert.deepEqual(apiIngestCases().map(c => c.id), ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's']);
  // n~s: 카드 문자 본문. n 만 토큰 없음, p·q 는 같은 날짜 문자
  assert.ok(!cases.n.headers.authorization);
  for (const id of ['o', 'p', 'q', 'r', 's']) assert.equal(cases[id].headers.authorization, `Bearer ${FAKE_TOKEN}`, id);
  assert.equal(cases.n.body.card_sms, cases.p.body.card_sms);
  assert.equal(cases.q.body.card_sms, cardSmsResend(cases.p.body.card_sms));
  assert.deepEqual(cases.r.body, {card_sms: cases.p.body.card_sms, version: 2});
  assert.deepEqual(cases.s.body, {card_sms: cases.p.body.card_sms, memo: 'x'});
  // l: version 키 없는 옛 v1 모양, m: 인증된 깨진 JSON 문자열 원본
  assert.equal(cases.l.headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.ok(!Object.hasOwn(cases.l.body, 'version'));
  assert.deepEqual(cases.l.body, noVersionBody());
  assert.equal(cases.m.headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(cases.m.body, undefined);
  assert.equal(typeof cases.m.rawBody, 'string');
  assert.equal(cases.m.rawBody, truncatedJsonBody());
  assert.throws(() => JSON.parse(cases.m.rawBody), SyntaxError);
  assert.equal(cases.k.headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(typeof cases.k.body.version, 'string');
  assert.equal(cases.k.body.version, '2');
  assert.deepEqual({...cases.k.body, version: 2}, v2Body(INGEST_RUN_OK));
  // j: 문서 failed 예시 그대로, run_id 만 f8
  assert.equal(cases.j.headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(cases.j.body.run.run_id, INGEST_RUN_FAILED);
  assert.deepEqual(cases.j.body.items, []);
  assert.equal(cases.j.body.run.status, 'failed');
  assert.deepEqual(cases.j.body.manifest, {item_count: 0, amount_total: null});
  assert.deepEqual({...cases.j.body, run: {...cases.j.body.run, run_id: failedExample().run.run_id}}, failedExample());
  // i: f7 본문의 키가 가짜 서버의 report 기록과 같다
  assert.equal(cases.i.body.run.run_id, INGEST_RUN_REPORT);
  assert.equal(cases.i.headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(cases.i.body.run.source_system, fakeReportRun().source_system);
  assert.equal(cases.i.body.run.dataset, fakeReportRun().dataset);
  assert.equal(cases.b.body.run.run_id, INGEST_RUN_OK);
  assert.equal(cases.c.body.run.run_id, INGEST_RUN_COMMIT_FAIL);
  assert.equal(cases.e.body.run.run_id, INGEST_RUN_PAGED);
  assert.ok(!cases.d.headers.authorization);
  for (const id of ['f', 'g', 'h']) {
    assert.equal(cases[id].body.run.run_id, INGEST_RUN_REPLAY, id);
    assert.equal(cases[id].headers.authorization, `Bearer ${FAKE_TOKEN}`, id);
  }
  // g 는 f 와 같은 본문, h 는 title 만 다른 본문
  assert.deepEqual(cases.g.body, cases.f.body);
  assert.notDeepEqual(cases.h.body.items, cases.g.body.items);
  assert.equal(cases.g.body.items[0].title, '합성가맹점A');
  assert.equal(cases.h.body.items[0].title, '합성가맹점B');
  assert.deepEqual({...cases.h.body.items[0], title: '합성가맹점A'}, cases.g.body.items[0]);
});

test('v2 본문은 parseIngestV2 를 통과(1항목·500항목)', () => {
  for (const body of [v2Body(INGEST_RUN_OK), v2Body(INGEST_RUN_COMMIT_FAIL), pagedBody(), v2Body(INGEST_RUN_REPLAY), v2ConflictBody(), cases.i.body, cases.j.body]) {
    const r = parseIngestV2(structuredClone(body), NOW);
    assert.equal(r.ok, true, JSON.stringify(r.violations));
    assert.deepEqual(r.itemViolations, []);
    assert.equal(r.items.length, body.manifest.item_count);
    for (const x of body.items) assert.equal(x.metadata.run_id, body.run.run_id);
  }
  assert.equal(pagedBody().items.length, PAGED_ITEMS);
  assert.equal(new Set(pagedBody().items.map(x => x.metadata.source_record_id)).size, PAGED_ITEMS);
  assert.equal(v2Body(INGEST_RUN_OK).items.length, 1);
  assert.equal(parseIngestV2(structuredClone(cases.j.body), NOW).items.length, 0);
});

test('가짜 existing RPC: 500건을 200개씩 next_after 로 이어 3페이지', () => {
  const ids = pagedBody().items.map(x => x.external_id);
  const afters = [];
  let after = null, total = 0;
  for (;;) {
    afters.push(after);
    const page = fakeExistingPage({p_external_ids: ids, p_after: after});
    assert.ok(page.rows.length <= FAKE_PAGE_ROWS);
    total += page.rows.length;
    assert.ok(page.rows.every(r => r.updated_at === PAGED_UPDATED_AT));
    if (page.next_after === null) break;
    after = page.next_after;
  }
  assert.equal(afters.length, 3); assert.equal(total, PAGED_ITEMS);
  assert.deepEqual(fakeExistingPage({p_external_ids: ['txn-000001'], p_after: null}), {rows: [], next_after: null});
});

test('가짜 commit RPC: f4 는 503, p_run null 이면 run null', () => {
  assert.equal(fakeCommitResponse({p_run: {run_id: INGEST_RUN_COMMIT_FAIL}, p_rows: []}).status, 503);
  const v1 = fakeCommitResponse({p_run: null, p_rows: [{kind: 'transaction', external_id: 'txn-000001'}]});
  assert.equal(v1.status, 200); assert.equal(v1.body.run, null); assert.equal(v1.body.upserted, 1);
  const r = fakeSupabaseResponse('GET', '/rest/v1/dashboard_sync_runs', `select=*&user_id=eq.${FAKE_USER_ID}&run_id=eq.${INGEST_RUN_OK}`, 'application/json');
  assert.deepEqual(r, {status: 200, body: []});
  assert.deepEqual(fakeSupabaseResponse('POST', '/rest/v1/rpc/dashboard_ingest_candidates', '', '', {}), {status: 200, body: {rows: [], next_after: null}});
  // 다른 데이터 경로는 그대로 401
  assert.equal(fakeSupabaseResponse('GET', '/rest/v1/dashboard_items', 'select=*', 'application/json').status, 401);
});

test('가짜 서버는 요청 본문과 응답 상태를 calls 에 기록', async () => {
  const fake = await startFakeSupabase();
  try {
    const r = await fetch(`${fake.url}/rest/v1/rpc/dashboard_ingest_commit`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({p_run: {run_id: INGEST_RUN_COMMIT_FAIL}})});
    assert.equal(r.status, 503); await r.arrayBuffer();
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].status, 503); assert.equal(fake.calls[0].body.p_run.run_id, INGEST_RUN_COMMIT_FAIL);
    assert.deepEqual(fake.queries, [{method: 'POST', path: '/rest/v1/rpc/dashboard_ingest_commit', query: ''}]);
  } finally { await fake.close(); }
});

// 가짜 서버 응답 함수를 그대로 쓰는 deps 로 handleIngest 를 돌려, 앱이 보낼 호출 기록(calls)을 만든 뒤 판정한다.
// ctx.runs(Map) 를 넘기면 가짜 commit 이 f6 실행을 기억하고 readRun 이 그 기록을 돌려준다(f→g→h 를 같은 runs 로 차례 실행).
// mapRow(선택): readRun 이 돌려줄 기록을 테스트 안에서만 바꾼다(가짜 서버 기본 동작은 그대로).
async function simulate(c, runs, mapRow = row => row, now = NOW) {
  const calls = [];
  const ctx = runs ? {runs} : {};
  const rpc = (path, body) => { const out = fakeSupabaseResponse('POST', path, '', 'application/json', body, ctx); calls.push({method: 'POST', path, query: '', body, status: out.status}); return out; };
  const page = (fn, args) => readAllPages(async after => {
    const out = rpc(`/rest/v1/rpc/${fn}`, {...args, p_after: after, p_limit: 500});
    return out.status === 200 ? {data: out.body, error: null} : {data: null, error: out.body};
  });
  const deps = {
    readExisting: (u, ids) => page('dashboard_ingest_existing', {p_user: u, p_external_ids: ids}),
    readCandidates: (u, ids) => page('dashboard_ingest_candidates', {p_user: u, p_source_ids: ids}),
    readRun: async (u, k) => {
      const query = `select=*&user_id=eq.${u}&run_id=eq.${k.run_id}&dataset=eq.${k.dataset}&source_system=eq.${k.source_system}`;
      const out = fakeSupabaseResponse('GET', '/rest/v1/dashboard_sync_runs', query, 'application/json', undefined, ctx);
      calls.push({method: 'GET', path: '/rest/v1/dashboard_sync_runs', query, status: out.status});
      return out.status === 200 ? {data: mapRow(out.body[0] ?? null), error: null} : {data: null, error: out.body};
    },
    commit: async args => { const out = rpc('/rest/v1/rpc/dashboard_ingest_commit', structuredClone(args)); return out.status === 200 ? {data: out.body, error: null} : {data: null, error: out.body}; },
  };
  const out = await handleIngest(structuredClone(c.body), FAKE_USER_ID, now, deps);
  // route 와 같은 변환(결정 D)
  let status, body, cacheControl = null;
  if (out.kind === 'v2failure') { status = 503; body = {error: 'Ingest unavailable'}; cacheControl = 'no-store'; }
  else { status = out.status; body = out.body; cacheControl = 'no-store'; }
  return {status, bodyText: JSON.stringify(body), cacheControl, calls};
}

test('b·c·e: lib 처리 결과를 판정하면 통과(ⓔ existing 3회·p_expected 500개 고정 updated_at)', async () => {
  for (const id of ['b', 'c', 'e']) {
    const observed = await simulate(cases[id]);
    assert.deepEqual(judgeIngestCase(cases[id], observed), [], id);
  }
  const e = await simulate(cases.e);
  assert.equal(e.calls.filter(x => x.path.endsWith('dashboard_ingest_existing')).length, 3);
});

test('판정: 어긋난 관찰은 실패', async () => {
  const b = await simulate(cases.b);
  assert.ok(judgeIngestCase(cases.b, {...b, cacheControl: null}).length);
  assert.ok(judgeIngestCase(cases.b, {...b, calls: []}).length);
  assert.ok(judgeIngestCase(cases.b, {...b, calls: b.calls.filter(x => x.method !== 'GET')}).length);
  assert.ok(judgeIngestCase(cases.b, {...b, bodyText: JSON.stringify({version: 2, idempotent: true})}).length);
  const c = await simulate(cases.c);
  // 앞 단계(실행 조회 등)에서 503 이 난 경우: commit 기록이 없으므로 실패
  assert.ok(judgeIngestCase(cases.c, {...c, calls: c.calls.filter(x => !x.path.endsWith('dashboard_ingest_commit'))}).length);
  assert.ok(judgeIngestCase(cases.c, {...c, calls: c.calls.map(x => ({...x, status: 200}))}).length);
  assert.ok(judgeIngestCase(cases.c, {...c, cacheControl: null}).length);
  assert.deepEqual(judgeIngestCase(cases.d, {status: 401, bodyText: '{"error":"Unauthorized"}', cacheControl: null, calls: []}), []);
  assert.ok(judgeIngestCase(cases.d, {status: 401, bodyText: '', cacheControl: 'no-store', calls: []}).length);
  const e = await simulate(cases.e);
  const pages = e.calls.filter(x => x.path.endsWith('dashboard_ingest_existing'));
  assert.ok(judgeIngestCase(cases.e, {...e, calls: e.calls.filter(x => x !== pages[2])}).length);
  const commit = e.calls.find(x => x.path.endsWith('dashboard_ingest_commit'));
  const nulls = {...commit, body: {...commit.body, p_expected: commit.body.p_expected.map((x, i) => i === 0 ? {...x, updated_at: null} : x)}};
  assert.ok(judgeIngestCase(cases.e, {...e, calls: e.calls.map(x => x === commit ? nulls : x)}).length);
});

// f→g→h 를 같은 runs 로 차례 실행한 관찰
async function simulateReplay() {
  const runs = new Map();
  const f = await simulate(cases.f, runs);
  const g = await simulate(cases.g, runs);
  const h = await simulate(cases.h, runs);
  return {runs, f, g, h};
}

test('f·g·h: 같은 runs 로 f→g→h 차례 실행하면 판정 모두 통과', async () => {
  const {runs, f, g, h} = await simulateReplay();
  assert.equal(runs.size, 1);
  assert.deepEqual(judgeIngestCase(cases.f, f), [], 'f');
  assert.deepEqual(judgeIngestCase(cases.g, g), [], 'g');
  assert.deepEqual(judgeIngestCase(cases.h, h), [], 'h');
  // f 는 항목 상태 RPC 를 부르지만 g·h 의 calls 에는 섞이지 않는다
  assert.ok(f.calls.some(x => x.path.endsWith('dashboard_ingest_existing')));
  assert.ok(!g.calls.some(x => x.path.endsWith('dashboard_ingest_existing')));
  assert.ok(!h.calls.some(x => x.path.endsWith('dashboard_ingest_existing')));
  assert.equal(JSON.parse(g.bodyText).idempotent, true);
});

test('f·g·h 판정: 어긋난 관찰은 실패', async () => {
  const {f, g, h} = await simulateReplay();
  const commitCall = f.calls.find(x => x.path.endsWith('dashboard_ingest_commit'));
  const existingCall = f.calls.find(x => x.path.endsWith('dashboard_ingest_existing'));
  const candidatesCall = {method: 'POST', path: '/rest/v1/rpc/dashboard_ingest_candidates', query: '', body: {p_user: FAKE_USER_ID, p_source_ids: ['apv-000001']}, status: 200};
  const gBody = JSON.parse(g.bodyText);
  // g
  assert.ok(judgeIngestCase(cases.g, {...g, calls: [...g.calls, commitCall]}).length, 'g commit 1건');
  assert.ok(judgeIngestCase(cases.g, {...g, bodyText: JSON.stringify({...gBody, idempotent: false})}).length, 'g idempotent false');
  assert.ok(judgeIngestCase(cases.g, {...g, bodyText: JSON.stringify({...gBody, items: [{id: 'x'}]})}).length, 'g items 1개');
  const noDataset = g.calls.map(x => x.method === 'GET' ? {...x, query: x.query.split('&').filter(p => !p.startsWith('dataset=')).join('&')} : x);
  assert.ok(judgeIngestCase(cases.g, {...g, calls: noDataset}).length, 'g dataset 필터 누락');
  assert.ok(judgeIngestCase(cases.g, {...g, calls: [...g.calls, existingCall]}).length, 'g existing RPC 1건');
  assert.ok(judgeIngestCase(cases.g, {...g, calls: [...g.calls, candidatesCall]}).length, 'g candidates RPC 1건');
  // h
  assert.ok(judgeIngestCase(cases.h, {...h, status: 200}).length, 'h 200');
  assert.ok(judgeIngestCase(cases.h, {...h, calls: [...h.calls, commitCall]}).length, 'h commit 있음');
  assert.ok(judgeIngestCase(cases.h, {...h, calls: [...h.calls, existingCall]}).length, 'h existing RPC 있음');
  assert.ok(judgeIngestCase(cases.h, {...h, cacheControl: null}).length, 'h no-store 없음');
  // f 를 runs 가 이미 있는 상태(재전송)로 돌리면 실패
  const runs = new Map();
  await simulate(cases.f, runs);
  const fAgain = await simulate(cases.f, runs);
  assert.ok(judgeIngestCase(cases.f, fAgain).length, 'f 재전송 상태');
});

const countPath = (calls, name) => calls.filter(x => x.path.endsWith(name)).length;

test('i: simulate 판정 통과', async () => {
  const i = await simulate(cases.i);
  assert.deepEqual(judgeIngestCase(cases.i, i), []);
  assert.equal(i.status, 409);
  for (const name of ['dashboard_ingest_existing', 'dashboard_ingest_candidates', 'dashboard_ingest_commit']) {
    assert.equal(countPath(i.calls, name), 0, name);
  }
  // 대조군: f7 조회 응답의 commit_source 만 'ingest_v2' 로 바꾸면 같은 본문이 200 idempotent
  const ctl = await simulate(cases.i, undefined, row => (row && row.run_id === INGEST_RUN_REPORT ? {...row, commit_source: 'ingest_v2'} : row));
  assert.equal(ctl.status, 200);
  assert.equal(JSON.parse(ctl.bodyText).idempotent, true);
  assert.equal(countPath(ctl.calls, 'dashboard_ingest_commit'), 0);
});

test('i 판정: 어긋난 관찰은 실패', async () => {
  const i = await simulate(cases.i);
  const f = await simulate(cases.f, new Map());
  const commitCall = f.calls.find(x => x.path.endsWith('dashboard_ingest_commit'));
  const existingCall = f.calls.find(x => x.path.endsWith('dashboard_ingest_existing'));
  assert.ok(commitCall && existingCall);
  assert.ok(judgeIngestCase(cases.i, {...i, status: 200}).length, 'i 200');
  assert.ok(judgeIngestCase(cases.i, {...i, cacheControl: null}).length, 'i no-store 없음');
  assert.ok(judgeIngestCase(cases.i, {...i, bodyText: '{}'}).length, 'i 본문 {}');
  assert.ok(judgeIngestCase(cases.i, {...i, calls: [...i.calls, commitCall]}).length, 'i commit 1건');
  assert.ok(judgeIngestCase(cases.i, {...i, calls: [...i.calls, existingCall]}).length, 'i existing 1건');
  const noDataset = i.calls.map(x => x.method === 'GET' ? {...x, query: x.query.split('&').filter(p => !p.startsWith('dataset=')).join('&')} : x);
  assert.ok(judgeIngestCase(cases.i, {...i, calls: noDataset}).length, 'i dataset 필터 누락');
  const f6 = i.calls.map(x => x.method === 'GET' ? {...x, query: x.query.replace(`run_id=eq.${INGEST_RUN_REPORT}`, `run_id=eq.${INGEST_RUN_REPLAY}`)} : x);
  assert.ok(f6.some(x => x.query.includes(INGEST_RUN_REPLAY)));
  assert.ok(judgeIngestCase(cases.i, {...i, calls: f6}).length, 'i run_id f6');
});

test('j: simulate 판정 통과', async () => {
  const j = await simulate(cases.j);
  assert.deepEqual(judgeIngestCase(cases.j, j), []);
  assert.equal(j.status, 200);
  assert.equal(countPath(j.calls, 'dashboard_ingest_existing'), 0);
  assert.equal(countPath(j.calls, 'dashboard_ingest_candidates'), 0);
  assert.equal(countPath(j.calls, 'dashboard_ingest_commit'), 1);
  const body = JSON.parse(j.bodyText);
  assert.equal(body.upserted, 0); assert.deepEqual(body.items, []); assert.equal(body.run.status, 'failed');
});

test('j 판정: 어긋난 관찰은 실패', async () => {
  const j = await simulate(cases.j);
  const body = JSON.parse(j.bodyText);
  const commitCall = j.calls.find(x => x.path.endsWith('dashboard_ingest_commit'));
  const lookupCall = j.calls.find(x => x.method === 'GET');
  assert.ok(commitCall && lookupCall);
  const withCommit = f => j.calls.map(x => x === commitCall ? {...x, body: f(structuredClone(x.body))} : x);
  const existingCall = {method: 'POST', path: '/rest/v1/rpc/dashboard_ingest_existing', query: '', body: {p_user: FAKE_USER_ID, p_external_ids: ['txn-000001'], p_after: null}, status: 200};
  const bad = {
    'status 503': {...j, status: 503},
    'no-store 없음': {...j, cacheControl: null},
    '본문 upserted 1': {...j, bodyText: JSON.stringify({...body, upserted: 1})},
    '본문 run.status success': {...j, bodyText: JSON.stringify({...body, run: {...body.run, status: 'success'}})},
    'commit 0건': {...j, calls: j.calls.filter(x => x !== commitCall)},
    'commit 2건': {...j, calls: [...j.calls, commitCall]},
    'commit p_rows 1행': {...j, calls: withCommit(b => ({...b, p_rows: [{kind: 'transaction', external_id: 'txn-000001', title: '합성가맹점A'}]}))},
    'p_run.error_code null': {...j, calls: withCommit(b => ({...b, p_run: {...b.p_run, error_code: null}}))},
    'existing RPC 1건': {...j, calls: [...j.calls, existingCall]},
    '실행 조회 run_id f6': {...j, calls: j.calls.map(x => x.method === 'GET' ? {...x, query: x.query.replace(`run_id=eq.${INGEST_RUN_FAILED}`, `run_id=eq.${INGEST_RUN_REPLAY}`)} : x)},
  };
  for (const [name, observed] of Object.entries(bad)) assert.ok(judgeIngestCase(cases.j, observed).length, name);
  // 호출 순서만 바꿈: commit 을 실행 조회 앞으로 옮기고 내용은 그대로 → 순서 오류만으로 실패
  const reordered = [commitCall, ...j.calls.filter(x => x !== commitCall)];
  assert.equal(reordered.length, j.calls.length);
  assert.ok(reordered.indexOf(commitCall) < reordered.indexOf(lookupCall));
  const errs = judgeIngestCase(cases.j, {...j, calls: reordered});
  assert.equal(errs.length, 1, JSON.stringify(errs));
  assert.match(errs[0], /뒤|commit 보다/);
});

test('k·l: 문자열 version·version 없음은 410 v1 ingest removed(no-store, DB 호출 0), 숫자 version은 200', async () => {
  for (const id of ['k', 'l']) {
    const o = await simulate(cases[id]);
    assert.equal(o.status, 410, id);
    assert.deepEqual(JSON.parse(o.bodyText), V1_REMOVED_BODY, id);
    assert.deepEqual(V1_REMOVED_BODY, {error: 'v1 ingest removed', hint: 'send version 2'});
    assert.equal(o.cacheControl, 'no-store', id);
    assert.equal(o.calls.length, 0, id);
    assert.deepEqual(judgeIngestCase(cases[id], o), [], id);
  }

  const ctl = await simulate({...cases.k, body: {...cases.k.body, version: 2}});
  assert.equal(ctl.status, 200);
  assert.equal(JSON.parse(ctl.bodyText).version, 2);
});

test('k·l 판정: 어긋난 관찰은 실패', async () => {
  for (const id of ['k', 'l']) {
    const k = await simulate(cases[id]);
    const body = JSON.parse(k.bodyText);
    const bad = {
      '상태 200': {...k, status: 200},
      '상태 400': {...k, status: 400},
      '상태 422': {...k, status: 422},
      'Invalid JSON 오류': {...k, bodyText: JSON.stringify({error: 'Invalid JSON'})},
      'Invalid payload 오류': {...k, bodyText: JSON.stringify({error: 'Invalid payload', details: {}})},
      '본문 version 키': {...k, bodyText: JSON.stringify({...body, version: 2})},
      'hint 누락': {...k, bodyText: JSON.stringify({error: body.error})},
      'hint 다름': {...k, bodyText: JSON.stringify({...body, hint: 'send version 1'})},
      'Cache-Control 없음': {...k, cacheControl: null},
      'commit POST 1건': {...k, calls: [{method: 'POST', path: '/rest/v1/rpc/dashboard_ingest_commit'}]},
      '실행 조회 GET 1건': {...k, calls: [{method: 'GET', path: '/rest/v1/dashboard_sync_runs'}]},
      '빈 본문': {...k, bodyText: ''},
      'JSON이 아닌 본문': {...k, bodyText: 'v1 ingest removed'},
    };
    for (const [name, observed] of Object.entries(bad)) {
      assert.ok(judgeIngestCase(cases[id], observed).length, `${id} ${name}`);
    }
  }
});

// m 은 route 의 JSON 파싱 단계라 lib 로 흉내 낼 수 없다: 지금 route 그대로의 관찰(400·Invalid JSON·Cache-Control 없음·호출 0)
const mOk = {status: 400, bodyText: JSON.stringify({error: 'Invalid JSON'}), cacheControl: null, calls: []};

test('m: 인증된 깨진 JSON 정상 관찰은 통과(Cache-Control 은 요구하지 않음)', () => {
  assert.deepEqual(judgeIngestCase(cases.m, mOk), []);
  assert.deepEqual(judgeIngestCase(cases.m, {...mOk, cacheControl: 'no-store'}), []);
});

test('m 판정: 어긋난 관찰은 실패', () => {
  const bad = {
    '상태 410': {...mOk, status: 410},
    '상태 422': {...mOk, status: 422},
    '상태 200': {...mOk, status: 200},
    '본문 Invalid payload': {...mOk, bodyText: JSON.stringify({error: 'Invalid payload'})},
    '본문 v1 ingest removed': {...mOk, bodyText: JSON.stringify(V1_REMOVED_BODY)},
    '본문 필드 추가': {...mOk, bodyText: JSON.stringify({error: 'Invalid JSON', details: {}})},
    'DB 호출 1건(RPC)': {...mOk, calls: [{method: 'POST', path: '/rest/v1/rpc/dashboard_ingest_commit'}]},
    'DB 호출 1건(REST)': {...mOk, calls: [{method: 'GET', path: '/rest/v1/dashboard_sync_runs'}]},
  };
  for (const [name, observed] of Object.entries(bad)) assert.ok(judgeIngestCase(cases.m, observed).length, name);
});

// f6: 가짜 commit 이 받은 p_run 을 실행 기록으로 기억하고, 네 필터(user_id·run_id·dataset·source_system)로 조회한다.
const OTHER_USER = '00000000-0000-4000-8000-0000000000a2';
const replayRun = {run_id: INGEST_RUN_REPLAY, dataset: 'transactions', source_system: 'fake-source', status: 'succeeded',
  error_code: null, item_count: 2, payload_digest: 'f'.repeat(64), source_as_of: '2026-01-01T00:00:00+09:00', collected_at: '2026-01-01T00:01:00+09:00'};
const replayCommit = () => ({p_user: FAKE_USER_ID, p_rows: [{kind: 'transaction', external_id: 'txn-f6-1', title: '합성가맹점A'}, {kind: 'transaction', external_id: 'txn-f6-2', title: '합성가맹점B'}],
  p_expected: [], p_source_ids: [], p_known: [], p_run: {...replayRun}});
const runQuery = (o = {}) => {
  const f = {user_id: FAKE_USER_ID, run_id: INGEST_RUN_REPLAY, dataset: replayRun.dataset, source_system: replayRun.source_system, ...o};
  return ['select=*', ...Object.entries(f).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=eq.${encodeURIComponent(v)}`)].join('&');
};
const getRun = (q, ctx, accept = 'application/json') => fakeSupabaseResponse('GET', '/rest/v1/dashboard_sync_runs', q, accept, undefined, ctx);
const commitRun = (args, ctx) => fakeSupabaseResponse('POST', '/rest/v1/rpc/dashboard_ingest_commit', '', 'application/json', args, ctx);

test('f6: ctx.runs 없으면 commit 200 이지만 기록을 저장하지 않고 조회는 []', () => {
  const out = commitRun(replayCommit());
  assert.equal(out.status, 200); assert.equal(out.body.run.run_id, INGEST_RUN_REPLAY);
  assert.deepEqual(getRun(runQuery()), {status: 200, body: []});
  // ctx 는 있지만 runs 가 Map 이 아니어도 저장·반환 없음
  commitRun(replayCommit(), {items: []});
  assert.deepEqual(getRun(runQuery(), {items: []}), {status: 200, body: []});
});

test('f6: ctx.runs 가 있으면 commit 뒤 네 필터가 맞는 조회가 ingest_v2 기록 1개', () => {
  const runs = new Map();
  assert.deepEqual(getRun(runQuery(), {runs}), {status: 200, body: []}, 'commit 전에는 []');
  assert.equal(commitRun(replayCommit(), {runs}).status, 200);
  const r = getRun(runQuery(), {runs});
  assert.equal(r.status, 200); assert.equal(r.body.length, 1);
  assert.deepEqual(r.body[0], {
    user_id: FAKE_USER_ID, run_id: INGEST_RUN_REPLAY, dataset: 'transactions', source_system: 'fake-source', status: 'succeeded',
    error_code: null, expected_count: replayRun.item_count, payload_digest: replayRun.payload_digest, commit_source: 'ingest_v2',
    accepted_count: 2, source_as_of: replayRun.source_as_of, collected_at: replayRun.collected_at,
  });
  // Accept 가 객체면 객체
  assert.deepEqual(getRun(runQuery(), {runs}, 'application/vnd.pgrst.object+json').body, r.body[0]);
  // 이미 있으면 덮어쓰지 않는다
  commitRun({...replayCommit(), p_run: {...replayRun, payload_digest: 'e'.repeat(64), item_count: 1}}, {runs});
  assert.equal(runs.size, 1);
  assert.equal(getRun(runQuery(), {runs}).body[0].payload_digest, replayRun.payload_digest);
  assert.equal(getRun(runQuery(), {runs}).body[0].expected_count, 2);
});

test('f6: user_id·dataset·source_system 불일치는 각각 []', () => {
  const runs = new Map();
  commitRun(replayCommit(), {runs});
  for (const o of [{user_id: OTHER_USER}, {dataset: 'other-dataset'}, {source_system: 'other-source'}]) {
    assert.deepEqual(getRun(runQuery(o), {runs}), {status: 200, body: []}, JSON.stringify(o));
  }
});

test('f6: dataset·source_system·user_id 필터를 뺀 조회는 각각 []', () => {
  const runs = new Map();
  commitRun(replayCommit(), {runs});
  for (const k of ['dataset', 'source_system', 'user_id']) {
    assert.deepEqual(getRun(runQuery({[k]: undefined}), {runs}), {status: 200, body: []}, k);
    assert.deepEqual(getRun(runQuery({[k]: undefined}), {runs}, 'application/vnd.pgrst.object+json'), {status: 200, body: []}, k);
  }
});

test('f6: startFakeSupabase 로 HTTP commit 뒤 네 필터 GET 이 기록을 돌려주고, f3 은 여전히 []', async () => {
  const fake = await startFakeSupabase();
  const post = args => fetch(`${fake.url}/rest/v1/rpc/dashboard_ingest_commit`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(args)});
  try {
    assert.ok(fake.runs instanceof Map); assert.equal(fake.runs.size, 0);
    const c = await post(replayCommit());
    assert.equal(c.status, 200); await c.arrayBuffer();
    assert.equal(fake.runs.size, 1);
    const g = await fetch(`${fake.url}/rest/v1/dashboard_sync_runs?${runQuery()}`, {headers: {accept: 'application/vnd.pgrst.object+json'}});
    assert.equal(g.status, 200);
    const row = await g.json();
    assert.equal(row.commit_source, 'ingest_v2'); assert.equal(row.run_id, INGEST_RUN_REPLAY);
    assert.equal(row.expected_count, replayRun.item_count); assert.equal(row.payload_digest, replayRun.payload_digest);
    // f3 commit 뒤에도 f3 조회는 [] (f3 은 기억하지 않는다)
    const c3 = await post({...replayCommit(), p_run: {...replayRun, run_id: INGEST_RUN_OK}});
    assert.equal(c3.status, 200); await c3.arrayBuffer();
    assert.equal(fake.runs.size, 1);
    const g3 = await fetch(`${fake.url}/rest/v1/dashboard_sync_runs?${runQuery({run_id: INGEST_RUN_OK})}`);
    assert.equal(g3.status, 200); assert.deepEqual(await g3.json(), []);
  } finally { await fake.close(); }
});

// ---- 카드 문자 n~s ----
// route 와 같은 순서(토큰 → JSON → isCardSmsBody → parseSamsungCardSms → cardSmsIngestBody → handleIngest)를 흉내 낸다.
// 문자 날짜가 실제 '어제'라서 now 는 실제 시계를 쓴다(NOW 고정이면 collected_at 이 미래가 된다).
async function simulateCard(c, runs) {
  if (!c.headers.authorization) return {status: 401, bodyText: JSON.stringify({error: 'Unauthorized'}), cacheControl: null, calls: []};
  const now = new Date();
  let body = c.body;
  if (isCardSmsBody(body)) {
    const sms = parseSamsungCardSms(body.card_sms, now);
    if (!sms.ok) return {status: 422, bodyText: JSON.stringify({error: 'Unrecognized card SMS', code: sms.code}), cacheControl: 'no-store', calls: []};
    body = cardSmsIngestBody(sms.sms, now);
  }
  return simulate({...c, body}, runs, undefined, now.valueOf());
}

async function simulateCardAll() {
  const runs = new Map();
  const out = {runs};
  for (const id of ['n', 'o', 'p', 'q', 'r', 's']) out[id] = await simulateCard(cases[id], runs);
  return out;
}

test('n~s: route 흉내 관찰을 판정하면 모두 통과(p→q 차례, 같은 runs)', async () => {
  const o = await simulateCardAll();
  for (const id of ['n', 'o', 'p', 'q', 'r', 's']) assert.deepEqual(judgeIngestCase(cases[id], o[id]), [], id);
  assert.equal(o.runs.size, 1);
  assert.equal(countPath(o.p.calls, 'dashboard_ingest_commit'), 1);
  assert.equal(countPath(o.q.calls, 'dashboard_ingest_commit'), 0);
  assert.equal(JSON.parse(o.q.bodyText).run.run_id, o.p.calls.find(x => x.path.endsWith('dashboard_ingest_commit')).body.p_run.run_id);
  assert.equal(o.r.calls.length, 0); assert.equal(o.s.calls.length, 0);
  assert.equal(JSON.parse(o.o.bodyText).code, 'NOT_SAMSUNG_CARD');
});

test('n~s 판정: 어긋난 관찰은 실패', async () => {
  const o = await simulateCardAll();
  const commitCall = o.p.calls.find(x => x.path.endsWith('dashboard_ingest_commit'));
  const withRow = f => o.p.calls.map(x => x === commitCall ? {...x, body: {...x.body, p_rows: [f(structuredClone(x.body.p_rows[0]))]}} : x);
  const bad = [
    ['n', {...o.n, status: 200}, 'n 200'],
    ['n', {...o.n, calls: [{method: 'GET', path: '/rest/v1/dashboard_sync_runs'}]}, 'n 데이터 요청'],
    ['o', {...o.o, status: 410, bodyText: JSON.stringify(V1_REMOVED_BODY)}, 'o 410'],
    ['o', {...o.o, cacheControl: null}, 'o no-store 없음'],
    ['o', {...o.o, bodyText: JSON.stringify({error: 'Unrecognized card SMS'})}, 'o code 없음'],
    ['o', {...o.o, calls: [commitCall]}, 'o commit'],
    ['p', {...o.p, calls: o.p.calls.filter(x => x !== commitCall)}, 'p commit 0건'],
    ['p', {...o.p, calls: withRow(r => ({...r, metadata: {...r.metadata, raw: cases.p.body.card_sms}}))}, 'p 원문 포함'],
    ['p', {...o.p, calls: withRow(r => ({...r, metadata: {...r.metadata, note: '누적9,900원'}}))}, 'p 누적 포함'],
    ['p', {...o.p, calls: withRow(r => ({...r, metadata: {...r.metadata, name: '친*A'}}))}, 'p 이름 포함'],
    ['p', {...o.p, calls: withRow(r => ({...r, amount: 9900}))}, 'p 금액 다름'],
    ['p', {...o.p, calls: o.p.calls.map(x => x === commitCall ? {...x, body: {...x.body, p_run: {...x.body.p_run, source_system: 'samsungcard'}}} : x)}, 'p source_system'],
    ['p', {...o.p, bodyText: JSON.stringify({...JSON.parse(o.p.bodyText), idempotent: true})}, 'p idempotent true'],
    ['q', {...o.q, calls: [...o.q.calls, commitCall]}, 'q commit 1건'],
    ['q', {...o.q, bodyText: JSON.stringify({...JSON.parse(o.q.bodyText), idempotent: false})}, 'q idempotent false'],
    ['q', {...o.q, calls: o.q.calls.filter(x => x.method !== 'GET')}, 'q 실행 조회 없음'],
    ['r', {...o.r, status: 410, bodyText: JSON.stringify(V1_REMOVED_BODY)}, 'r 410'],
    ['r', {...o.r, calls: [commitCall]}, 'r commit'],
    ['s', {...o.s, status: 422, bodyText: JSON.stringify({error: 'Ingest v2 validation failed'})}, 's 422'],
    ['s', {...o.s, cacheControl: null}, 's no-store 없음'],
  ];
  for (const [id, observed, name] of bad) assert.ok(judgeIngestCase(cases[id], observed).length, name);
});

test('n~s 본문: parseSamsungCardSms·cardSmsFingerprint·isCardSmsBody', () => {
  const now = new Date();
  assert.equal(parseSamsungCardSms(cases.o.body.card_sms, now).ok, false);
  const p = parseSamsungCardSms(cases.p.body.card_sms, now), q = parseSamsungCardSms(cases.q.body.card_sms, now);
  assert.equal(p.ok, true, JSON.stringify(p)); assert.equal(q.ok, true, JSON.stringify(q));
  assert.equal(cardSmsFingerprint(cases.p.body.card_sms), cardSmsFingerprint(cases.q.body.card_sms));
  assert.equal(p.sms.fingerprint, q.sms.fingerprint);
  assert.deepEqual([p.sms.merchant, p.sms.amount], ['합성가맹점A', 4500]);
  for (const id of ['n', 'o', 'p', 'q']) assert.equal(isCardSmsBody(cases[id].body), true, id);
  for (const id of ['r', 's']) assert.equal(isCardSmsBody(cases[id].body), false, id);
});

test('cardSmsText: 고정 시계에서 승인 시각은 서울 어제 12:00(미래 아님, 연초는 전년도 12-31)', () => {
  const clocks = [
    ['2026-12-31T15:30:00Z', '2026-12-31'], // 서울 2027-01-01 00:30
    ['2027-01-01T09:00:00+09:00', '2026-12-31'],
    ['2026-06-17T13:00:00+09:00', '2026-06-16'], // 평일 한낮
    ['2027-03-01T10:00:00+09:00', '2027-02-28'], // 윤년 아님
  ];
  for (const [iso, yesterday] of clocks) {
    const now = new Date(iso);
    const r = parseSamsungCardSms(cardSmsText(now), now);
    assert.equal(r.ok, true, `${iso} ${JSON.stringify(r)}`);
    assert.equal(r.sms.date, yesterday, iso);
    assert.equal(r.sms.approvedAt, `${yesterday}T12:00:00+09:00`, iso);
    assert.ok(Date.parse(r.sms.approvedAt) < now.valueOf(), iso);
    // 그 시각에 만든 v2 본문은 수신 규칙을 통과(RUN_TIME_ORDER 없음)
    const v = parseIngestV2(cardSmsIngestBody(r.sms, now), now.valueOf());
    assert.equal(v.ok, true, JSON.stringify(v.violations));
  }
});

// 카드 문자 실행: 가짜 commit 이 기억하고 user_id·dataset·source_system·run_id 로 조회
const CARD_RUN = '00000000-0000-4000-8000-0000000000e1';
const cardRun = {run_id: CARD_RUN, dataset: 'transactions', source_system: 'samsungcard_sms', status: 'success', error_code: null, item_count: 1,
  payload_digest: 'a'.repeat(64), source_as_of: '2026-01-01T12:00:00+09:00', collected_at: '2026-01-02T00:00:00+09:00'};
const cardCommit = (o = {}) => ({p_user: FAKE_USER_ID, p_rows: [{kind: 'transaction', external_id: 'sms-synthetic-1', title: '합성가맹점A'}],
  p_expected: [], p_source_ids: [], p_known: [], p_run: {...cardRun, ...o}});
const cardQuery = (o = {}) => runQuery({run_id: CARD_RUN, dataset: 'transactions', source_system: 'samsungcard_sms', ...o});

test('카드 문자 실행: startFakeSupabase 최초 [] → commit 뒤 기록 1건, 필터 불일치·누락 [], 다른 source_system 은 기록 안 함', async () => {
  const fake = await startFakeSupabase();
  const post = async args => {
    const r = await fetch(`${fake.url}/rest/v1/rpc/dashboard_ingest_commit`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(args)});
    await r.arrayBuffer();
    return r.status;
  };
  const get = async (q, accept = 'application/json') => {
    const r = await fetch(`${fake.url}/rest/v1/dashboard_sync_runs?${q}`, {headers: {accept}});
    return {status: r.status, body: await r.json()};
  };
  try {
    assert.deepEqual(await get(cardQuery()), {status: 200, body: []}, '최초');
    assert.equal(await post(cardCommit()), 200);
    assert.equal(fake.runs.size, 1);
    const r = await get(cardQuery());
    assert.equal(r.status, 200); assert.equal(r.body.length, 1);
    assert.deepEqual(r.body[0], {
      user_id: FAKE_USER_ID, run_id: CARD_RUN, dataset: 'transactions', source_system: 'samsungcard_sms', status: 'success', error_code: null,
      expected_count: 1, payload_digest: cardRun.payload_digest, commit_source: 'ingest_v2', accepted_count: 1,
      source_as_of: cardRun.source_as_of, collected_at: cardRun.collected_at,
    });
    assert.equal((await get(cardQuery(), 'application/vnd.pgrst.object+json')).body.run_id, CARD_RUN);
    const misses = [{user_id: OTHER_USER}, {dataset: 'other-dataset'}, {source_system: 'samsungcard'},
      {user_id: undefined}, {dataset: undefined}, {source_system: undefined}, {run_id: undefined}, {run_id: INGEST_RUN_OK}];
    for (const o of misses) assert.deepEqual(await get(cardQuery(o)), {status: 200, body: []}, JSON.stringify(o));
    // 이미 있으면 덮어쓰지 않음
    assert.equal(await post(cardCommit({payload_digest: 'b'.repeat(64)})), 200);
    assert.equal((await get(cardQuery())).body[0].payload_digest, cardRun.payload_digest);
    // 다른 사용자·다른 dataset·다른 source_system(samsungcard) commit 은 기록하지 않음
    const other = '00000000-0000-4000-8000-0000000000e2';
    assert.equal(await post({...cardCommit({run_id: other}), p_user: OTHER_USER}), 200);
    assert.equal(await post(cardCommit({run_id: other, dataset: 'other-dataset'})), 200);
    assert.equal(await post(cardCommit({run_id: other, source_system: 'samsungcard'})), 200);
    assert.equal(fake.runs.size, 1);
    assert.deepEqual(await get(cardQuery({run_id: other})), {status: 200, body: []});
    // 기존 f6 동작 그대로: f6 commit 은 rememberReplayRun 으로만 기록되고 네 필터 조회로 나온다
    assert.equal(await post(replayCommit()), 200);
    assert.equal(fake.runs.size, 2);
    assert.equal((await get(runQuery())).body[0].source_system, 'fake-source');
    assert.equal(fake.runs.get(INGEST_RUN_REPLAY).commit_source, 'ingest_v2');
  } finally { await fake.close(); }
});

test('카드 문자·f6 실행 조회: 네 키(user_id·dataset·source_system·run_id)는 eq. 만 받는다(neq.·in.(…)·중복 키는 [])', () => {
  const runs = new Map();
  commitRun(cardCommit(), {runs});
  commitRun(replayCommit(), {runs});
  assert.equal(getRun(cardQuery(), {runs}).body.length, 1, '정상 eq. 조회');
  assert.equal(getRun(runQuery(), {runs}).body.length, 1, 'f6 정상 eq. 조회');
  const swap = (q, k, v) => q.replace(new RegExp(`(^|&)${k}=[^&]*`), `$1${k}=${v}`);
  const loose = [
    ['user_id', `neq.${OTHER_USER}`], ['user_id', `in.(${FAKE_USER_ID},${OTHER_USER})`],
    ['dataset', 'neq.other-dataset'], ['dataset', 'in.(transactions,other-dataset)'],
    ['source_system', 'neq.samsungcard'], ['source_system', 'in.(samsungcard_sms,samsungcard)'],
  ];
  for (const [k, v] of loose) {
    assert.deepEqual(getRun(swap(cardQuery(), k, v), {runs}), {status: 200, body: []}, `카드 ${k}=${v}`);
    assert.deepEqual(getRun(swap(runQuery(), k, v.replace('samsungcard_sms', 'fake-source')), {runs}), {status: 200, body: []}, `f6 ${k}=${v}`);
  }
  // 같은 키를 eq. 하나 + neq. 하나로 보내도 []
  assert.deepEqual(getRun(`${cardQuery()}&user_id=neq.${OTHER_USER}`, {runs}), {status: 200, body: []}, '중복 키');
  // run_id 가 빠지면 [](라우팅은 source_system 으로 카드 분기에 와도)
  assert.deepEqual(getRun(cardQuery({run_id: undefined}), {runs}), {status: 200, body: []}, 'run_id 없음');
});

test('카드 문자 실행: ctx.runs 없으면 조회는 [](순수 함수)', () => {
  assert.equal(commitRun(cardCommit()).status, 200);
  assert.deepEqual(getRun(cardQuery()), {status: 200, body: []});
  const runs = new Map();
  commitRun(cardCommit(), {runs});
  assert.equal(getRun(cardQuery(), {runs}).body.length, 1);
  assert.deepEqual(getRun(cardQuery({user_id: OTHER_USER}), {runs}), {status: 200, body: []});
});

test('저장 규칙: 수신 경로는 DB 함수로만 쓰고, 중복 판정 키는 user_id·kind·external_id', () => {
  const ingest = readFileSync(new URL('../app/api/ingest/route.ts', import.meta.url), 'utf8');
  assert.match(ingest, /rpc\('dashboard_ingest_commit'/);
  const commit = readFileSync(new URL('../supabase/migrations/20261124000100_ingest_support.sql', import.meta.url), 'utf8');
  assert.match(commit, /on conflict \(user_id, kind, external_id\) do update/);
});

test('api-ingest.mjs 는 lib 를 import 하지 않는다', () => {
  const src = readFileSync(new URL('../scripts/screens/api-ingest.mjs', import.meta.url), 'utf8');
  for (const bad of ["'../../lib", '"../../lib', "'../lib", '"../lib']) assert.ok(!src.includes(bad), bad);
  assert.ok(!/(from|import\s*\()\s*['"][^'"]*\/lib\//.test(src));
});
