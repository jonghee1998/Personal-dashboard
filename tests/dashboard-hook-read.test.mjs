// components/dashboard/use-dashboard-data.ts 의 실제 read()·writeHooks·manualRefresh 소스를 잘라내
// 가짜 fetch·상태 setter 로 실행한다(React 없이). 값은 모두 합성(합성할일A·합성할일B·fixture 가짜 id).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {createReadGuard, appendUnique} from '../lib/dashboard-read-guard.ts';
import {isDashboardSnapshot} from '../lib/dashboard-freshness.ts';
import {runAddTask, runChangeStatus, runRemoveTask} from '../lib/items-actions.ts';
import {dashboardSnapshot, taskBItem} from '../scripts/screens/dashboard-fixture.mjs';

const src = readFileSync(new URL('../components/dashboard/use-dashboard-data.ts', import.meta.url), 'utf8');
const cut = (startMark, endMark, keepEnd = true) => {
  const s = src.indexOf(startMark);
  assert.ok(s >= 0, `${startMark} 없음`);
  const e = src.indexOf(endMark, s);
  assert.ok(e > s, `${endMark} 없음`);
  return src.slice(s, keepEnd ? e + endMark.length : e);
};
const readText = cut('async(keepError:boolean)=>', '\n }');
const hooksText = cut('{onWriteStart:', '};\n', false) + '}';
const manualText = cut('async()=>{\n   if(refreshing)', '\n }');
const js = stripTypeScriptTypes(`read=${readText};\nconst writeHooks=${hooksText};\nconst refresh=()=>read(false);\nconst manualRefresh=${manualText};\n`) + 'return {read,writeHooks,refresh,manualRefresh};';

const tick = () => new Promise(r => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };
const MSG = '상태 저장에 실패했습니다';
const snap = (extra = []) => (s => ({...s, items: [...s.items, ...extra]}))(dashboardSnapshot());
const taskA = () => dashboardSnapshot().items.find(x => x.kind === 'task');
const okRes = body => ({ok: true, status: 200, json: async () => body});

/** 실제 훅 소스를 가짜 환경에서 실행. GET 은 test 가 resolveGet(i, body) 로 하나씩 돌려준다. */
function hook() {
  const st = {items: [], error: '', notice: '', applied: 0, gets: [], timers: [], mounted: {current: true}};
  const env = {
    readInFlight: {current: false}, guard: {current: createReadGuard()}, mounted: st.mounted,
    fetch: () => new Promise(resolve => st.gets.push(resolve)),
    window: {location: {href: ''}}, isDashboardSnapshot,
    setItems: v => { st.items = typeof v === 'function' ? v(st.items) : (st.applied++, v); },
    setUpdates() {}, setSourceUpdates() {}, setSyncHealth() {}, setHasSnapshot() {}, setLoading() {},
    setError: v => { st.error = v; },
    refreshing: false, setRefreshing() {}, setRefreshNotice: v => { st.notice = v; },
    setTimeout: (f, ms) => { st.timers.push(f); return setTimeout(f, ms); },
  };
  const api = new Function(...Object.keys(env), 'let read;' + js)(...Object.values(env));
  const resolveGet = async (i, body) => { st.gets[i](okRes(body)); await settle(); };
  return {st, api, resolveGet};
}
const fetchOnce = res => async () => res;

test('훅 read: 조회 중 할 일 삭제가 시작·끝나면 늦은 응답을 버리고 재조회 1회로 반영', async () => {
  const {st, api, resolveGet} = hook();
  const B = taskBItem();
  void api.read(false); await settle();
  await resolveGet(0, snap([B]));
  assert.equal(st.items.filter(x => x.id === B.id && x.status === 'pending').length, 1);
  const manual = api.manualRefresh(); await settle(); // GET2 진행 중
  await runRemoveTask({...api.writeHooks, fetchFn: fetchOnce(okRes({deleted: true})), inFlight: {current: false}, setRemoving() {}, archive: id => { st.items = st.items.map(y => y.id === id ? {...y, status: 'archived'} : y); }, setError: v => { st.error = v; }}, B);
  await resolveGet(1, snap([B])); // 이전 스냅샷(pending) — 버려야 함
  await manual;
  assert.equal(st.items.find(x => x.id === B.id).status, 'archived', '이전 응답이 삭제를 되살림');
  assert.equal(st.notice, '', '버린 응답인데 DB 조회 완료 알림');
  assert.equal(st.gets.length, 3, '재조회 정확히 1회');
  await resolveGet(2, snap([{...B, status: 'archived'}]));
  assert.equal(st.items.find(x => x.id === B.id).status, 'archived');
  assert.equal(st.applied, 2);
  await settle();
  assert.equal(st.gets.length, 3);
});

test('훅 read: 쓰기 실패 뒤 늦은 응답은 버리고 자동 재조회 성공이 저장 실패 안내를 지우지 않음', async () => {
  const {st, api, resolveGet} = hook();
  const A = taskA();
  void api.read(false); await settle();
  await resolveGet(0, snap());
  void api.manualRefresh(); await settle();
  await runChangeStatus({...api.writeHooks, fetchFn: fetchOnce({ok: false, status: 500, json: async () => ({})}), inFlight: new Set(), setBusy() {}, setItems: f => { st.items = f(st.items); }, setError: v => { st.error = v; }}, A, 'done');
  assert.equal(st.error, MSG);
  assert.equal(st.items.find(x => x.id === A.id).status, A.status);
  await resolveGet(1, snap());
  assert.equal(st.gets.length, 3, '버린 뒤 재조회 1회');
  await resolveGet(2, snap());
  assert.equal(st.applied, 2, '재조회 응답은 반영');
  assert.equal(st.error, MSG, '자동 재조회(read(true))가 저장 실패 안내를 지움');
  assert.equal(st.items.find(x => x.id === A.id).status, A.status);
  assert.equal(st.notice, '');
});

test('훅 read: 버린 응답이면 수동 새로고침 알림 없음, 다음 사용자 새로고침 성공은 알림·오류 지움', async () => {
  const {st, api, resolveGet} = hook();
  void api.read(false); await settle();
  await resolveGet(0, snap());
  const m1 = api.manualRefresh(); await settle();
  const w = api.writeHooks; w.onWriteStart(); w.onWriteEnd();
  await resolveGet(1, snap());
  assert.equal(await m1, undefined);
  assert.equal(st.notice, '', '버린 응답에 알림');
  await resolveGet(2, snap()); // 자동 재조회 — 알림 없음
  assert.equal(st.notice, '');
  st.error = '이전 오류';
  const m2 = api.manualRefresh(); await settle();
  await resolveGet(3, snap());
  await m2;
  assert.match(st.notice, /^DB 조회 완료/);
  assert.equal(st.error, '', '사용자 새로고침(read(false)) 성공은 오류를 지운다');
});

test('훅 read: 쓰기 진행 중 도착한 응답은 재조회 0회, 쓰기 끝난 뒤 정확히 1회', async () => {
  const {st, api, resolveGet} = hook();
  const B = taskBItem();
  void api.read(false); await settle();
  await resolveGet(0, snap());
  let finishPost;
  const post = runAddTask({...api.writeHooks, fetchFn: () => new Promise(r => { finishPost = r; }), inFlight: {current: false}, setBusy() {}, append: row => { st.items = appendUnique(st.items, row); }, setError: v => { st.error = v; }}, B.title);
  await settle();
  void api.manualRefresh(); await settle();
  await resolveGet(1, snap());
  await settle();
  assert.equal(st.gets.length, 2, '쓰기 완료 전 재조회 0회');
  assert.equal(st.applied, 1);
  finishPost(okRes({item: B}));
  assert.equal(await post, true);
  await settle();
  assert.equal(st.gets.length, 3, '쓰기 완료 뒤 재조회 1회');
  await resolveGet(2, snap([B]));
  await settle();
  assert.equal(st.gets.length, 3, '재조회는 정확히 1회');
  assert.equal(st.items.filter(x => x.id === B.id).length, 1);
});

test('훅 read: 언마운트 뒤에는 예약된 재조회를 부르지 않음', async () => {
  const {st, api, resolveGet} = hook();
  void api.read(false); await settle();
  api.writeHooks.onWriteStart(); api.writeHooks.onWriteEnd();
  st.mounted.current = false;
  await resolveGet(0, snap());
  assert.equal(st.applied, 0);
  assert.equal(st.gets.length, 1, '언마운트 뒤 재조회');
});

test('훅 read: 예약된 재조회가 실행되기 전에 언마운트되면 조회 0회', async () => {
  // 마지막 쓰기 종료 → 이전 GET 도착(markStale 로 setTimeout 예약) → 예약 실행 전 언마운트
  for (const unmountBeforeTimer of [true, false]) {
    const {st, api, resolveGet} = hook();
    void api.read(false); await settle();
    await resolveGet(0, snap());
    const m = api.manualRefresh(); await settle();
    api.writeHooks.onWriteStart(); api.writeHooks.onWriteEnd();
    st.gets[1](okRes(snap())); // 이전 GET 도착(아직 타이머는 안 돎)
    await m; // read 끝 → finally 에서 재조회 예약
    assert.equal(st.timers.length, 1, '재조회 예약 1건');
    assert.equal(st.gets.length, 2, '예약만 됐고 아직 조회 전');
    if (unmountBeforeTimer) st.mounted.current = false;
    await settle();
    assert.equal(st.gets.length, unmountBeforeTimer ? 2 : 3, unmountBeforeTimer ? '실행 전 언마운트인데 재조회함' : '마운트 중이면 재조회 1회');
    assert.equal(st.notice, '');
  }
});

test('훅 read: 쓰기 진행 중 응답 보류 뒤 언마운트되면 쓰기가 끝나도 재조회 0회(1·2·4건)', async () => {
  // endBeforeUnmount: 언마운트 전에 먼저 끝나는 쓰기 수(나머지는 언마운트 뒤에 끝남)
  for (const [writes, endBeforeUnmount] of [[1, 0], [2, 0], [2, 1], [4, 0], [4, 3]]) {
    const label = `쓰기 ${writes}건, 언마운트 전 완료 ${endBeforeUnmount}건`;
    const {st, api, resolveGet} = hook();
    const w = api.writeHooks;
    void api.read(false); await settle();
    await resolveGet(0, snap());
    for (let i = 0; i < writes; i++) w.onWriteStart();
    void api.manualRefresh(); await settle();
    await resolveGet(1, snap()); // 쓰기 진행 중 도착 → 버리고 재조회 보류(markStale)
    assert.equal(st.applied, 1, label);
    assert.equal(st.gets.length, 2, `${label}: 쓰기 진행 중 재조회`);
    for (let i = 0; i < endBeforeUnmount; i++) w.onWriteEnd();
    await settle();
    assert.equal(st.gets.length, 2, `${label}: 마지막 쓰기 전 재조회`);
    st.mounted.current = false;
    for (let i = endBeforeUnmount; i < writes; i++) w.onWriteEnd();
    await settle();
    assert.equal(st.gets.length, 2, `${label}: 언마운트 뒤 쓰기 완료가 재조회를 부름`);
    assert.equal(st.notice, '', label);
  }
  // 대조군: 마운트된 채로 마지막 쓰기가 끝나면 재조회 정확히 1회
  const {st, api, resolveGet} = hook();
  void api.read(false); await settle();
  await resolveGet(0, snap());
  api.writeHooks.onWriteStart(); api.writeHooks.onWriteStart();
  void api.manualRefresh(); await settle();
  await resolveGet(1, snap());
  api.writeHooks.onWriteEnd(); await settle();
  assert.equal(st.gets.length, 2);
  api.writeHooks.onWriteEnd(); await settle();
  assert.equal(st.gets.length, 3, '마운트 상태 마지막 쓰기 뒤 재조회 1회');
});

test('훅 read: 언마운트 뒤 도착한 응답·쓰기 완료·직접 호출 모두 조회하지 않음', async () => {
  const {st, api, resolveGet} = hook();
  const A = taskA();
  void api.read(false); await settle();
  await resolveGet(0, snap());
  let finishPatch;
  const patch = runChangeStatus({...api.writeHooks, fetchFn: () => new Promise(r => { finishPatch = r; }), inFlight: new Set(), setBusy() {}, setItems: f => { st.items = f(st.items); }, setError: v => { st.error = v; }}, A, 'done');
  await settle();
  void api.manualRefresh(); await settle();
  st.mounted.current = false; // 쓰기·조회 진행 중 언마운트
  await resolveGet(1, snap()); // 언마운트 뒤 도착 → 반영 안 함
  assert.equal(st.applied, 1);
  finishPatch({ok: false, status: 500, json: async () => ({})}); // 쓰기는 실패로 끝남
  await patch; await settle();
  assert.equal(st.gets.length, 2, '언마운트 뒤 실패한 쓰기 완료가 재조회를 부름');
  void api.read(true); void api.read(false); void api.refresh(); await settle();
  assert.equal(st.gets.length, 2, '언마운트 뒤 직접 호출이 조회함');
});
