// PATCH /api/items 스키마: 옛 형식 없음, 상태는 pending·done 만. 그리고 route·화면 정적 검사.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {itemPatchSchema} from '../lib/items-schema.ts';

const ID = '00000000-0000-4000-8000-0000000000c1';
const ok = v => itemPatchSchema.safeParse(v).success;
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('status pending·done 통과', () => {
  assert.equal(ok({action: 'status', id: ID, status: 'done'}), true);
  assert.equal(ok({action: 'status', id: ID, status: 'pending'}), true);
});

test('옛 형식 {id,status}(action 없음) 거부', () => {
  assert.equal(ok({id: ID, status: 'done'}), false);
});

test('status archived·active 거부', () => {
  assert.equal(ok({action: 'status', id: ID, status: 'archived'}), false);
  assert.equal(ok({action: 'status', id: ID, status: 'active'}), false);
});

test('memo 400자 통과, 401자 거부', () => {
  assert.equal(ok({action: 'memo', id: ID, memo: '가'.repeat(400)}), true);
  assert.equal(ok({action: 'memo', id: ID, memo: '가'.repeat(401)}), false);
});

test('id 가 uuid 아니면 거부', () => {
  assert.equal(ok({action: 'status', id: 'not-a-uuid', status: 'done'}), false);
  assert.equal(ok({action: 'memo', id: '123', memo: '합성메모'}), false);
});

test('route: legacySchema 없음, status update 에 kind·archived 조건', () => {
  const src = read('app/api/items/route.ts');
  assert.ok(!src.includes('legacySchema'));
  assert.ok(src.includes('itemPatchSchema'));
  const line = src.split('\n').find(l => l.includes('.update({status:input.status})'));
  assert.ok(line, 'status update 줄 없음');
  assert.ok(line.includes(".in('kind',['settlement','task'])"));
  assert.ok(line.includes(".neq('status','archived')"));
  assert.ok(line.includes(".eq('id',input.id).eq('user_id',user.id)"));
});

test('화면: 옛 형식 본문 없음, runChangeStatus 사용, 도우미 사용', () => {
  for (const p of ['components/dashboard/use-dashboard-data.ts']) {
    assert.ok(existsSync(new URL(`../${p}`, import.meta.url)), `${p} 없음`);
    const src = read(p);
    assert.ok(!src.includes('JSON.stringify({id:x.id,status})'), p);
    assert.ok(src.includes('runChangeStatus'), p);
    assert.ok(!src.includes('setItems(prev)'), p);
  }
  const actions = read('lib/items-actions.ts');
  assert.ok(actions.includes('revertStatus(cur,x.id,status,x.status)'));
  assert.ok(actions.includes('beginStatusChange('));
  assert.ok(actions.includes('endStatusChange('));
});

test('훅이 처리 함수를 부르고 옛 대체 코드가 없다', () => {
  const src = read('components/dashboard/use-dashboard-data.ts');
  for (const n of ['runChangeStatus', 'runAddTask', 'runRemoveTask', 'runSaveMemo']) assert.ok(src.includes(`${n}(`), n);
  for (const s of ['data.item.metadata??', 'setItems(old=>[...old,data.item])', "fetch('/api/items'"]) assert.ok(!src.includes(s), s);
});

const HOOK = 'components/dashboard/use-dashboard-data.ts';
test('데이터 훅: 401 → /login, 스냅샷 검사, 60초 주기, 중복 읽기 방지', () => {
  assert.ok(existsSync(new URL(`../${HOOK}`, import.meta.url)), `${HOOK} 없음`);
  const src = read(HOOK);
  assert.ok(src.startsWith("'use client';"));
  assert.match(src, /if\(res\.status===401\)\{window\.location\.href='\/login'/);
  assert.ok(src.includes('isDashboardSnapshot(json)'));
  assert.match(src, /setInterval\([^;]*,60000\)/);
  assert.ok(src.includes('readInFlight'));
});

test('데이터 훅: 조회 판정·쓰기 알림·자동 재조회 연결', () => {
  const src = read(HOOK);
  for (const s of ['createReadGuard', 'canApply(', 'markStale(', 'beginWrite(', 'endWrite(', 'appendUnique(', 'keepError']) assert.ok(src.includes(s), s);
  // 정상 스냅샷도 canApply 검사를 통과해야 반영한다(같은 함수 안에서 canApply 가 먼저).
  const apply = src.indexOf('setItems(json.items');
  assert.ok(apply > 0, 'setItems(json.items 없음');
  assert.equal(src.indexOf('setItems(json.items', apply + 1), -1, 'setItems(json.items 는 한 곳만');
  const fnStart = src.lastIndexOf('startRead()', apply);
  const guardAt = src.indexOf('canApply(', fnStart);
  assert.ok(fnStart > 0 && guardAt > fnStart && guardAt < apply, 'canApply( 가 setItems(json.items 보다 앞서야 함');
  // 반영 줄 자체에서 setError('') 는 keepError 가 false 일 때만 부른다.
  const applyLine = src.slice(src.lastIndexOf('\n', apply), src.indexOf('\n', apply));
  assert.match(applyLine, /if\(!keepError\)setError\(''\)/);
  assert.ok(!/setHasSnapshot\(true\);setError\(''\)/.test(src), '반영 시 무조건 setError(\'\') 금지');
  // 자동 재조회는 read(true), 사용자·주기 조회는 read(false)
  assert.ok(src.includes('read(false)'));
  // endWrite() 는 언제나 실행하고, 재조회는 마운트 중일 때만(언마운트 뒤 GET 0회).
  assert.ok(src.includes('if(guard.current.endWrite()&&mounted.current)void read(true)'));
  assert.ok(src.includes('if(readInFlight.current||!mounted.current)return false;'), '언마운트 뒤 read 차단');
  assert.match(src, /markStale\(\)/);
  assert.ok(src.includes('mounted.current'));
  assert.ok(src.includes('setItems(old=>appendUnique(old,row))'));
  assert.ok(src.includes('onWriteStart:()=>guard.current.beginWrite()'));
  for (const n of ['runChangeStatus', 'runAddTask', 'runRemoveTask', 'runSaveMemo']) assert.ok(src.includes(`${n}({...writeHooks,`), `${n} 에 쓰기 알림 전달`);
});

test('화면 셸은 fetch 를 직접 부르지 않는다', () => {
  assert.ok(!read('components/dashboard/dashboard-shell.tsx').includes('fetch('));
});

test('components·app·lib 에 데모 분기 이름이 없다', () => {
  const root = new URL('../', import.meta.url);
  const files = ['components', 'app', 'lib'].flatMap(dir => readdirSync(new URL(dir, root), {recursive: true}).map(String).filter(f => /\.(tsx?|mjs|js)$/.test(f)).map(f => join(dir, f)));
  assert.ok(files.includes(join('components', 'dashboard', 'use-dashboard-data.ts')));
  for (const f of files) {
    const src = read(f);
    for (const name of ['isDemo', 'demoData', 'demo-data', 'SAMPLE_UPDATED_AT']) assert.ok(!src.includes(name), `${f}: ${name}`);
  }
});
