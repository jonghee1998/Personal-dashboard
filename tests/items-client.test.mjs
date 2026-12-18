// lib/items-client.ts: 모의 fetchFn 으로 네 함수를 실행한다. 값은 모두 가짜다.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {saveStatus, createTask, archiveTask, saveMemo} from '../lib/items-client.ts';

const ID = '00000000-0000-4000-8000-0000000000e1';
const OTHER = '00000000-0000-4000-8000-0000000000e2';
const base = {
  id: ID, user_id: '00000000-0000-4000-8000-00000000aaa1', external_id: 'manual-합성-e1', description: null, amount: null, currency: 'KRW',
  category: null, source: null, event_date: null, due_date: null, url: null,
  created_at: '2026-01-01T00:00:00+00:00', updated_at: '2026-01-01T00:00:00+00:00',
};
const taskRow = (o = {}) => ({...base, kind: 'task', title: '합성할일A', status: 'pending', metadata: {created_manually: true}, ...o});
const txRow = (o = {}) => ({...base, kind: 'transaction', title: '합성가맹점A', status: 'active', amount: 1000, metadata: {memo: '합성메모'}, ...o});
const without = (row, key) => { const r = {...row}; delete r[key]; return r; };

const okFetch = body => { const calls = []; const f = async (url, init) => { calls.push({url, init}); return {ok: true, status: 200, json: async () => body}; }; f.calls = calls; return f; };
const statusFetch = (status, body = {}) => { const calls = []; const f = async (url, init) => { calls.push({url, init}); return {ok: false, status, json: async () => body}; }; f.calls = calls; return f; };
const rejectFetch = err => async () => { throw err; };
const abortErr = () => Object.assign(new Error('The operation was aborted'), {name: 'AbortError'});
const badJsonFetch = async () => ({ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token'); }});

// 공통 실패 환경: 네트워크 거절·AbortError·400·404·500·JSON 예외
const FAIL_FETCHES = {
  '거절': rejectFetch(new Error('network')),
  AbortError: rejectFetch(abortErr()),
  400: statusFetch(400), 404: statusFetch(404), 500: statusFetch(500),
  'JSON 예외': badJsonFetch,
};
const BAD_BODIES = {'{}': {}, '{item:null}': {item: null}, '{item:{}}': {item: {}}, '배열': [], null: null};

async function expectThrow(fn) {
  let value = 'NOT_THROWN';
  await assert.rejects(async () => { value = await fn(); });
  assert.equal(value, 'NOT_THROWN'); // 부분 결과 없음
}

test('items-client.ts: next/·react·@/·any·as Item 없음', () => {
  for (const p of ['lib/items-client.ts', 'lib/items-actions.ts']) {
    const src = readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /from ['"](next\/|react|@\/)/, p);
    assert.doesNotMatch(src, /\bany\b/, p);
    assert.doesNotMatch(src, /as Item\b/, p);
  }
});

test('saveStatus: 정상 → 완료, 불일치·실패는 모두 throw', async () => {
  assert.equal(await saveStatus(okFetch({item: taskRow({status: 'done'})}), ID, 'done'), undefined);
  for (const [n, f] of Object.entries(FAIL_FETCHES)) await expectThrow(() => saveStatus(f, ID, 'done')).catch(e => { throw new Error(`${n}: ${e.message}`); });
  for (const [n, b] of Object.entries(BAD_BODIES)) await expectThrow(() => saveStatus(okFetch(b), ID, 'done')).catch(e => { throw new Error(`${n}: ${e.message}`); });
  await expectThrow(() => saveStatus(okFetch({item: taskRow({id: OTHER, status: 'done'})}), ID, 'done'));
  await expectThrow(() => saveStatus(okFetch({item: taskRow({status: 'pending'})}), ID, 'done'));
});

test('createTask: 정상 → CreatedTaskRow, user_id 없음, 불일치·실패는 throw', async () => {
  const row = await createTask(okFetch({item: taskRow()}), '합성할일A');
  assert.equal(row.id, ID); assert.equal(row.title, '합성할일A'); assert.equal(row.kind, 'task'); assert.equal(row.status, 'pending');
  assert.ok(!('user_id' in row));
  assert.deepEqual(Object.keys(row).sort(), ['amount', 'category', 'currency', 'description', 'due_date', 'event_date', 'id', 'kind', 'metadata', 'source', 'status', 'title', 'updated_at', 'url']);
  for (const [n, f] of Object.entries(FAIL_FETCHES)) await expectThrow(() => createTask(f, '합성할일A')).catch(e => { throw new Error(`${n}: ${e.message}`); });
  for (const [n, b] of Object.entries(BAD_BODIES)) await expectThrow(() => createTask(okFetch(b), '합성할일A')).catch(e => { throw new Error(`${n}: ${e.message}`); });
  await expectThrow(() => createTask(okFetch({item: taskRow({kind: 'settlement'})}), '합성할일A'));
  await expectThrow(() => createTask(okFetch({item: taskRow({title: '합성할일B'})}), '합성할일A'));
  await expectThrow(() => createTask(okFetch({item: taskRow({status: 'done'})}), '합성할일A'));
  await expectThrow(() => createTask(okFetch({item: without(taskRow(), 'currency')}), '합성할일A'));
  await expectThrow(() => createTask(okFetch({item: taskRow({currency: 1})}), '합성할일A'));
});

test('createTask: 선택 필드별 규칙', async () => {
  const run = item => createTask(okFetch({item}), '합성할일A');
  for (const key of ['description', 'due_date', 'event_date', 'url', 'source', 'category']) {
    await assert.rejects(() => run(without(taskRow(), key)), `${key} 키 누락`);
    await assert.rejects(() => run(taskRow({[key]: 5})), `${key} 숫자`);
    await assert.rejects(() => run(taskRow({[key]: {}})), `${key} 객체`);
    await assert.rejects(() => run(taskRow({[key]: true})), `${key} 불리언`);
    assert.equal((await run(taskRow({[key]: null})))[key], null, `${key} null`);
    assert.equal((await run(taskRow({[key]: '합성값'})))[key], '합성값', `${key} 문자열`);
  }
  await assert.rejects(() => run(without(taskRow(), 'amount')), 'amount 키 누락');
  await assert.rejects(() => run(taskRow({amount: '1000'})), "amount '1000'");
  await assert.rejects(() => run(taskRow({amount: NaN})), 'amount NaN');
  await assert.rejects(() => run(taskRow({amount: Infinity})), 'amount Infinity');
  await assert.rejects(() => run(taskRow({amount: {}})), 'amount 객체');
  assert.equal((await run(taskRow({amount: null}))).amount, null);
  assert.equal((await run(taskRow({amount: 0}))).amount, 0);
  assert.equal((await run(taskRow({amount: 1500.5}))).amount, 1500.5);
});

test('archiveTask: {deleted:true} → 완료, 그 외·실패는 throw', async () => {
  assert.equal(await archiveTask(okFetch({deleted: true}), ID), undefined);
  for (const [n, f] of Object.entries(FAIL_FETCHES)) await expectThrow(() => archiveTask(f, ID)).catch(e => { throw new Error(`${n}: ${e.message}`); });
  for (const b of [{}, {deleted: 'true'}, {deleted: false}, null, [], {item: null}]) await expectThrow(() => archiveTask(okFetch(b), ID));
});

test('saveMemo: 불일치 → throw, 정상 → metadata', async () => {
  const meta = await saveMemo(okFetch({item: txRow()}), ID, '합성메모');
  assert.deepEqual(meta, {memo: '합성메모'});
  for (const [n, f] of Object.entries(FAIL_FETCHES)) await expectThrow(() => saveMemo(f, ID, '합성메모')).catch(e => { throw new Error(`${n}: ${e.message}`); });
  for (const [n, b] of Object.entries(BAD_BODIES)) await expectThrow(() => saveMemo(okFetch(b), ID, '합성메모')).catch(e => { throw new Error(`${n}: ${e.message}`); });
  await expectThrow(() => saveMemo(okFetch({item: without(txRow(), 'metadata')}), ID, '합성메모'));
  await expectThrow(() => saveMemo(okFetch({item: txRow({metadata: {memo: '다른메모'}})}), ID, '합성메모'));
  await expectThrow(() => saveMemo(okFetch({item: taskRow({metadata: {memo: '합성메모'}})}), ID, '합성메모'));
  await expectThrow(() => saveMemo(okFetch({item: txRow({id: OTHER})}), ID, '합성메모'));
});

test('요청 모양: 메서드·URL·본문·fetch 1회', async () => {
  const check = (f, method, body) => {
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, '/api/items');
    assert.equal(f.calls[0].init.method, method);
    assert.equal(f.calls[0].init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(f.calls[0].init.body), body);
  };
  let f = okFetch({item: taskRow({status: 'done'})}); await saveStatus(f, ID, 'done'); check(f, 'PATCH', {action: 'status', id: ID, status: 'done'});
  f = okFetch({item: taskRow()}); await createTask(f, '합성할일A'); check(f, 'POST', {title: '합성할일A'});
  f = okFetch({deleted: true}); await archiveTask(f, ID); check(f, 'DELETE', {id: ID});
  f = okFetch({item: txRow()}); await saveMemo(f, ID, '합성메모'); check(f, 'PATCH', {action: 'memo', id: ID, memo: '합성메모'});
  // 실패해도 재시도하지 않는다
  f = statusFetch(500); await assert.rejects(() => saveStatus(f, ID, 'done')); assert.equal(f.calls.length, 1);
  f = statusFetch(500); await assert.rejects(() => createTask(f, '합성할일A')); assert.equal(f.calls.length, 1);
});
