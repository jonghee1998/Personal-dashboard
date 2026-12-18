// lib/items-actions.ts: 모의 fetchFn·기록용 setter 로 네 처리 함수를 실행한다. 값은 모두 가짜다.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runChangeStatus, runAddTask, runRemoveTask, runSaveMemo} from '../lib/items-actions.ts';

const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000b2';
const base = {
  user_id: '00000000-0000-4000-8000-00000000aaa1', external_id: 'manual-합성', description: null, amount: null, currency: 'KRW',
  category: null, source: null, event_date: null, due_date: null, url: null,
  created_at: '2026-01-01T00:00:00+00:00', updated_at: '2026-01-01T00:00:00+00:00',
};
const taskRow = (o = {}) => ({...base, id: A, kind: 'task', title: '합성할일A', status: 'pending', metadata: {}, ...o});
const txRow = (o = {}) => ({...base, id: A, kind: 'transaction', title: '합성가맹점A', status: 'active', amount: 1000, metadata: {memo: '합성메모'}, ...o});
const okFetch = body => async () => ({ok: true, status: 200, json: async () => body});
const resFetch = (ok, status) => async () => ({ok, status, json: async () => ({})});
const rejectFetch = err => async () => { throw err; };
const abortErr = () => Object.assign(new Error('aborted'), {name: 'AbortError'});
const badJson = async () => ({ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); }});

// 정상 모양 본문을 담은 HTTP 오류 응답: res.ok 검사만으로 거절되어야 한다.
const errFetch = (status, body) => async () => ({ok: false, status, json: async () => body});
// 실패 경우: [이름, fetchFn]. 본문 불일치는 함수마다 따로 붙인다.
const commonFails = [
  ['fetch 거절', rejectFetch(new Error('network'))],
  ['AbortError', rejectFetch(abortErr())],
  ['res.ok false(500)', resFetch(false, 500)],
  ['JSON SyntaxError', badJson],
];
const httpFails = body => [400, 404, 500].map(s => [`HTTP ${s} + 정상 본문`, errFetch(s, body)]);

const store = initial => {
  let items = initial;
  return {get: () => items, set: f => { items = f(items); }};
};
const statusOf = (items, id) => items.find(y => y.id === id).status;
const MSG = '상태 저장에 실패했습니다';

// 제어 가능한 요청: 요청마다 보류했다가 테스트가 순서를 정해 완료한다.
function controlled() {
  const pending = [];
  const f = () => new Promise((resolve, reject) => { pending.push({resolve, reject}); });
  f.pending = pending;
  f.calls = () => pending.length;
  return f;
}
const okRes = body => ({ok: true, status: 200, json: async () => body});
const tick = () => new Promise(r => setImmediate(r));

function changeEnv(items, fetchFn) {
  const s = store(items), busy = [], errors = [], inFlight = new Set();
  const d = {fetchFn, inFlight, setBusy: ids => busy.push(ids), setItems: s.set, setError: e => errors.push(e)};
  return {s, busy, errors, inFlight, d};
}

test('runChangeStatus: 정상 → 새 status·오류 없음·잠금 해제', async () => {
  const e = changeEnv([taskRow()], okFetch({item: taskRow({status: 'done'})}));
  await runChangeStatus(e.d, e.s.get()[0], 'done');
  assert.equal(statusOf(e.s.get(), A), 'done');
  assert.deepEqual(e.errors, []);
  assert.equal(e.inFlight.size, 0);
  assert.deepEqual(e.busy.at(-1), []);
});

test('runChangeStatus: 실패 경우 복원·문구·잠금 해제', async () => {
  const fails = [...commonFails, ['본문 {}', okFetch({})], ['다른 id', okFetch({item: taskRow({id: B, status: 'done'})})], ['다른 status', okFetch({item: taskRow({status: 'pending'})})]];
  for (const [name, f] of fails) {
    const e = changeEnv([taskRow()], f);
    await runChangeStatus(e.d, e.s.get()[0], 'done');
    assert.equal(statusOf(e.s.get(), A), 'pending', name);
    assert.deepEqual(e.errors, [MSG], name);
    assert.equal(e.inFlight.size, 0, name);
    assert.deepEqual(e.busy.at(-1), [], name);
  }
});

test('runChangeStatus: 같은 id 진행 중이면 두 번째 호출은 무시', async () => {
  const f = controlled();
  const e = changeEnv([taskRow()], f);
  const x = e.s.get()[0];
  const p1 = runChangeStatus(e.d, x, 'done');
  let setItemsCalls = 0;
  const d2 = {...e.d, setItems: fn => { setItemsCalls++; e.s.set(fn); }};
  await runChangeStatus(d2, x, 'done');
  assert.equal(f.calls(), 1);
  assert.equal(setItemsCalls, 0);
  f.pending[0].resolve(okRes({item: taskRow({status: 'done'})}));
  await p1;
  assert.equal(e.inFlight.size, 0);
});

test('runAddTask: 정상 → true·append 1회·잠금 해제', async () => {
  const appended = [], busy = [], errors = [], inFlight = {current: false};
  const ok = await runAddTask({fetchFn: okFetch({item: taskRow()}), inFlight, setBusy: b => busy.push(b), append: r => appended.push(r), setError: e => errors.push(e)}, ' 합성할일A ');
  assert.equal(ok, true);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].title, '합성할일A'); assert.ok(!('user_id' in appended[0]));
  assert.equal(inFlight.current, false);
  assert.equal(busy.at(-1), false);
  assert.deepEqual(errors, ['']);
});

test('runAddTask: 실패 경우 false·append 0회', async () => {
  const fails = [...commonFails, ['본문 {}', okFetch({})], ['다른 title', okFetch({item: taskRow({title: '합성할일B'})})], ['item null', okFetch({item: null})]];
  for (const [name, f] of fails) {
    const appended = [], busy = [], errors = [], inFlight = {current: false};
    const ok = await runAddTask({fetchFn: f, inFlight, setBusy: b => busy.push(b), append: r => appended.push(r), setError: e => errors.push(e)}, '합성할일A');
    assert.equal(ok, false, name);
    assert.equal(appended.length, 0, name);
    assert.equal(errors.at(-1), '할 일을 추가하지 못했습니다. 다시 시도해 주세요.', name);
    assert.equal(inFlight.current, false, name);
    assert.equal(busy.at(-1), false, name);
  }
});

test('runAddTask: 빈 draft·진행 중이면 false·fetchFn 0회', async () => {
  let calls = 0;
  const f = async () => { calls++; return okRes({item: taskRow()}); };
  const mk = inFlight => ({fetchFn: f, inFlight, setBusy() {}, append() { calls += 100; }, setError() {}});
  assert.equal(await runAddTask(mk({current: false}), '   '), false);
  assert.equal(await runAddTask(mk({current: false}), ''), false);
  assert.equal(await runAddTask(mk({current: true}), '합성할일A'), false);
  assert.equal(calls, 0);
});

test('runRemoveTask: 정상 → archive(id) 1회·잠금 해제', async () => {
  const archived = [], removing = [], errors = [], inFlight = {current: false};
  await runRemoveTask({fetchFn: okFetch({deleted: true}), inFlight, setRemoving: v => removing.push(v), archive: id => archived.push(id), setError: e => errors.push(e)}, {id: A});
  assert.deepEqual(archived, [A]);
  assert.equal(inFlight.current, false);
  assert.equal(removing.at(-1), null);
});

test('runRemoveTask: 실패 경우 archive 0회', async () => {
  const fails = [...commonFails, ['본문 {}', okFetch({})], ['deleted 문자열', okFetch({deleted: 'true'})], ['deleted false', okFetch({deleted: false})]];
  for (const [name, f] of fails) {
    const archived = [], removing = [], errors = [], inFlight = {current: false};
    await runRemoveTask({fetchFn: f, inFlight, setRemoving: v => removing.push(v), archive: id => archived.push(id), setError: e => errors.push(e)}, {id: A});
    assert.equal(archived.length, 0, name);
    assert.equal(errors.at(-1), '할 일을 삭제하지 못했습니다. 다시 시도해 주세요.', name);
    assert.equal(inFlight.current, false, name);
    assert.equal(removing.at(-1), null, name);
  }
});

test('runRemoveTask: 진행 중이면 fetchFn 0회', async () => {
  let calls = 0;
  await runRemoveTask({fetchFn: async () => { calls++; return okRes({deleted: true}); }, inFlight: {current: true}, setRemoving() {}, archive() { calls += 100; }, setError() {}}, {id: A});
  assert.equal(calls, 0);
});

test('runSaveMemo: 정상 → applyMetadata(id, 서버 metadata)·setError("")', async () => {
  const applied = [], errors = [];
  await runSaveMemo({fetchFn: okFetch({item: txRow({metadata: {memo: '합성메모', extra: 1}})}), applyMetadata: (id, m) => applied.push([id, m]), setError: e => errors.push(e)}, {id: A}, ' 합성메모 ');
  assert.deepEqual(applied, [[A, {memo: '합성메모', extra: 1}]]);
  assert.deepEqual(errors, ['']);
});

test('runSaveMemo: 실패 경우 reject·applyMetadata 0회', async () => {
  const fails = [...commonFails, ['본문 {}', okFetch({})], ['다른 id', okFetch({item: txRow({id: B})})], ['다른 memo', okFetch({item: txRow({metadata: {memo: '다른메모'}})})], ['metadata 없음', okFetch({item: txRow({metadata: undefined})})]];
  for (const [name, f] of fails) {
    const applied = [], errors = [];
    await assert.rejects(() => runSaveMemo({fetchFn: f, applyMetadata: (id, m) => applied.push([id, m]), setError: e => errors.push(e)}, {id: A}, '합성메모'), {message: '메모 저장 실패'}, name);
    assert.equal(applied.length, 0, name);
    assert.deepEqual(errors, ['거래 메모를 저장하지 못했습니다. 다시 시도해 주세요.'], name);
  }
});

// ---- HTTP 오류 + 정상 본문 ----
test('runChangeStatus: HTTP 500 + 정상 본문도 실패 처리', async () => {
  for (const [name, f] of httpFails({item: taskRow({status: 'done'})})) {
    const e = changeEnv([taskRow()], f);
    await runChangeStatus(e.d, e.s.get()[0], 'done');
    assert.equal(statusOf(e.s.get(), A), 'pending', name);
    assert.deepEqual(e.errors, [MSG], name);
    assert.equal(e.inFlight.size, 0, name);
    assert.deepEqual(e.busy.at(-1), [], name);
  }
});

test('runAddTask/runRemoveTask/runSaveMemo: HTTP 500 + 정상 본문도 실패 처리', async () => {
  for (const [name, f] of httpFails({item: taskRow()})) {
    const appended = [], busy = [], errors = [], inFlight = {current: false};
    const ok = await runAddTask({fetchFn: f, inFlight, setBusy: b => busy.push(b), append: r => appended.push(r), setError: e => errors.push(e)}, '합성할일A');
    assert.equal(ok, false, name); assert.equal(appended.length, 0, name);
    assert.equal(inFlight.current, false, name); assert.equal(busy.at(-1), false, name);
  }
  for (const [name, f] of httpFails({deleted: true})) {
    const archived = [], removing = [], inFlight = {current: false};
    await runRemoveTask({fetchFn: f, inFlight, setRemoving: v => removing.push(v), archive: id => archived.push(id), setError() {}}, {id: A});
    assert.equal(archived.length, 0, name); assert.equal(inFlight.current, false, name); assert.equal(removing.at(-1), null, name);
  }
  for (const [name, f] of httpFails({item: txRow()})) {
    const applied = [];
    await assert.rejects(() => runSaveMemo({fetchFn: f, applyMetadata: (id, m) => applied.push([id, m]), setError() {}}, {id: A}, '합성메모'), {message: '메모 저장 실패'}, name);
    assert.equal(applied.length, 0, name);
  }
});

// ---- 완료 순서 ----
function raceEnv() {
  const f = controlled();
  const s = store([taskRow({id: A, title: '합성할일A'}), taskRow({id: B, title: '합성할일B'})]);
  const busy = [], errors = [], inFlight = new Set(), removeInFlight = {current: false}, removing = [];
  const change = (id, status) => runChangeStatus({fetchFn: f, inFlight, setBusy: ids => busy.push(ids), setItems: s.set, setError: e => errors.push(e)}, s.get().find(y => y.id === id), status);
  const remove = id => runRemoveTask({fetchFn: f, inFlight: removeInFlight, setRemoving: v => removing.push(v), archive: aid => s.set(old => old.map(y => y.id === aid ? {...y, status: 'archived'} : y)), setError: e => errors.push(e)}, {id});
  return {f, s, busy, errors, inFlight, removeInFlight, change, remove};
}
const okStatus = (id, status) => okRes({item: taskRow({id, status})});

test('순서: 변경 실패 후 삭제 성공(삭제가 먼저 끝남)', async () => {
  const e = raceEnv();
  const pc = e.change(A, 'done');
  const pr = e.remove(A);
  assert.equal(e.f.calls(), 2);
  e.f.pending[1].resolve(okRes({deleted: true})); await pr;
  assert.equal(statusOf(e.s.get(), A), 'archived');
  e.f.pending[0].reject(new Error('fail')); await pc;
  assert.equal(statusOf(e.s.get(), A), 'archived');
  assert.deepEqual(e.errors.filter(Boolean), [MSG]);
  assert.equal(e.inFlight.size, 0); assert.equal(e.removeInFlight.current, false);
});

test('순서: 변경 실패가 먼저 끝나고 삭제 성공', async () => {
  const e = raceEnv();
  const pc = e.change(A, 'done');
  const pr = e.remove(A);
  e.f.pending[0].reject(new Error('fail')); await pc;
  assert.equal(statusOf(e.s.get(), A), 'pending');
  e.f.pending[1].resolve(okRes({deleted: true})); await pr;
  assert.equal(statusOf(e.s.get(), A), 'archived');
  assert.equal(e.inFlight.size, 0); assert.equal(e.removeInFlight.current, false);
});

// 두 행 동시 변경. first/second: 먼저/나중에 끝나는 행, 각각 'ok'|'fail'
async function twoRows(first, second) {
  const e = raceEnv();
  const idx = {[A]: 0, [B]: 1};
  const pa = e.change(A, 'done'), pb = e.change(B, 'done');
  assert.equal(e.f.calls(), 2);
  assert.deepEqual([...e.inFlight].sort(), [A, B].sort());
  const finish = async (id, how) => {
    const p = e.f.pending[idx[id]];
    if (how === 'ok') p.resolve(okStatus(id, 'done')); else p.reject(new Error('fail'));
    await tick();
  };
  const [f1, f2] = first.id === A ? [A, B] : [B, A];
  await finish(f1, first.how);
  assert.deepEqual([...e.inFlight], [f2]);
  assert.deepEqual(e.busy.at(-1), [f2]);
  const calls = e.f.calls();
  await e.change(f2, 'done'); // 잠금 유지 → 중복 호출 무시
  assert.equal(e.f.calls(), calls);
  await finish(f2, second.how);
  await Promise.all([pa, pb]);
  assert.equal(e.inFlight.size, 0);
  assert.deepEqual(e.busy.at(-1), []);
  const st = id => statusOf(e.s.get(), id);
  const expect = (how) => how === 'ok' ? 'done' : 'pending';
  assert.equal(st(f1), expect(first.how));
  assert.equal(st(f2), expect(second.how));
  return {e, f1, f2};
}

test('순서: 두 행 A→B', async () => {
  const {e} = await twoRows({id: A, how: 'ok'}, {id: B, how: 'ok'});
  assert.deepEqual(e.errors, []);
});

test('순서: 두 행 B→A', async () => {
  const {e} = await twoRows({id: B, how: 'ok'}, {id: A, how: 'ok'});
  assert.deepEqual(e.errors, []);
});

test('순서: 한쪽 성공·한쪽 실패 조합', async () => {
  for (const [first, second] of [
    [{id: A, how: 'ok'}, {id: B, how: 'fail'}],
    [{id: A, how: 'fail'}, {id: B, how: 'ok'}],
    [{id: B, how: 'ok'}, {id: A, how: 'fail'}],
    [{id: B, how: 'fail'}, {id: A, how: 'ok'}],
  ]) {
    const {e} = await twoRows(first, second);
    assert.deepEqual(e.errors, [MSG]);
  }
});

test('순서: 중간에 busy 가 실패한 행만 되돌린다(낙관값 유지 확인)', async () => {
  const e = raceEnv();
  const pa = e.change(A, 'done'), pb = e.change(B, 'done');
  e.f.pending[0].resolve(okStatus(A, 'done')); await pa;
  assert.equal(statusOf(e.s.get(), A), 'done');
  assert.equal(statusOf(e.s.get(), B), 'done'); // 낙관값 유지
  e.f.pending[1].reject(new Error('fail')); await pb;
  assert.equal(statusOf(e.s.get(), B), 'pending');
  assert.equal(statusOf(e.s.get(), A), 'done');
});
