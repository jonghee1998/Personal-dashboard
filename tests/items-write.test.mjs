// /api/items 쓰기 결과 검증(lib/items-write.ts)과 route 연결. 값은 모두 가짜다.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  asRecord, statusRowMatches, memoRowMatches, createdTaskRowMatches,
  isStatusWriteResult, isMemoWriteResult, isCreatedTaskResult, isArchivedTaskResult, WRITE_UNVERIFIED, sameUuid, writeMemoDone,
} from '../lib/items-write.ts';

const USER_A = '00000000-0000-4000-8000-00000000aaa1'; // 친구A(가짜)
const USER_B = '00000000-0000-4000-8000-00000000bbb2'; // 친구B(가짜)
const ID = '00000000-0000-4000-8000-0000000000d1';
const OTHER_ID = '00000000-0000-4000-8000-0000000000d2';
const EXT = 'manual-합성-d1';
const base = {
  id: ID, user_id: USER_A, external_id: 'manual-합성-d1', description: null, amount: null, currency: 'KRW',
  category: null, source: null, event_date: null, due_date: null, url: null,
  created_at: '2026-01-01T00:00:00+00:00', updated_at: '2026-01-01T00:00:00+00:00',
};
const taskRow = (o = {}) => ({...base, kind: 'task', title: '합성할일A', status: 'pending', metadata: {created_manually: true}, ...o});
const settlementRow = (o = {}) => ({...base, kind: 'settlement', title: '친구A 정산', status: 'done', metadata: {}, ...o});
const txRow = (o = {}) => ({...base, kind: 'transaction', title: '합성가맹점A', status: 'active', amount: 1000, metadata: {memo: '합성메모'}, ...o});
const without = (row, key) => { const r = {...row}; delete r[key]; return r; };

const BAD = [null, undefined, {}, [], [taskRow()], '합성문자열'];

test('items-write.ts: export 목록, next/·@/·any 없음', () => {
  const src = readFileSync(new URL('../lib/items-write.ts', import.meta.url), 'utf8');
  for (const name of ['asRecord', 'statusRowMatches', 'memoRowMatches', 'createdTaskRowMatches', 'isStatusWriteResult', 'isMemoWriteResult', 'isCreatedTaskResult', 'isArchivedTaskResult', 'WRITE_UNVERIFIED', 'sameUuid'])
    assert.match(src, new RegExp(`export (const|function) ${name}\\b`), name);
  for (const fn of ['statusRowMatches', 'memoRowMatches', 'isArchivedTaskResult']) {
    const body = src.slice(src.indexOf(`export function ${fn}`)).split('\n}')[0];
    assert.doesNotMatch(body, /rec\.id===id/, fn);
    assert.match(body, /sameUuid\(rec\.id,id\)/, fn);
  }
  assert.doesNotMatch(src, /from ['"]next\//);
  assert.doesNotMatch(src, /from ['"]@\//);
  assert.doesNotMatch(src, /\bany\b/);
  assert.match(src, /import \{isDashboardRow\} from '\.\/dashboard-read\.ts'/);
  assert.deepEqual(WRITE_UNVERIFIED, {error: 'Write unverified'});
});

test('asRecord: 일반 객체만 돌려준다', () => {
  assert.deepEqual(asRecord({a: 1}), {a: 1});
  for (const v of [null, undefined, [], '문자열', 1]) assert.equal(asRecord(v), null);
});

test('정상 행은 true', () => {
  assert.equal(statusRowMatches(settlementRow(), ID, 'done'), true);
  assert.equal(statusRowMatches(taskRow({status: 'done'}), ID, 'done'), true);
  assert.equal(memoRowMatches(txRow(), ID, '합성메모'), true);
  assert.equal(memoRowMatches(txRow({metadata: {memo: ''}}), ID, ''), true);
  assert.equal(createdTaskRowMatches(taskRow(), '합성할일A'), true);
  assert.equal(isStatusWriteResult(settlementRow(), ID, 'done', USER_A), true);
  assert.equal(isMemoWriteResult(txRow(), ID, '합성메모', USER_A), true);
  assert.equal(isCreatedTaskResult(taskRow(), '합성할일A', EXT, USER_A), true);
  assert.equal(isCreatedTaskResult(taskRow({external_id: ''}), '합성할일A', '', USER_A), false); // 행·인자 모두 빈 문자열이어도 거부
  assert.equal(isArchivedTaskResult({id: ID}, ID), true);
});

test('sameUuid: 경우 표', () => {
  for (const [a, b] of [[ID, ID], [ID.toLowerCase(), ID.toUpperCase()], [ID.toUpperCase(), ID.toLowerCase()], ['00000000-0000-4000-8000-0000000000Ab', '00000000-0000-4000-8000-0000000000aB']])
    assert.equal(sameUuid(a, b), true, `${a} ${b}`);
  assert.equal(sameUuid(OTHER_ID, ID), false);
  assert.equal(sameUuid(OTHER_ID.toUpperCase(), ID), false);
  for (const v of [null, undefined, 1, {}, '']) { assert.equal(sameUuid(v, ID), false); assert.equal(sameUuid(ID, v), false); }
  assert.equal(sameUuid(null, null), false);
  assert.equal(sameUuid('', ''), false);
  assert.equal(sameUuid('not-a-uuid', 'not-a-uuid'), false);
  assert.equal(sameUuid(' ' + ID, ID), false);
  assert.equal(sameUuid(ID, ID + ' '), false);
  assert.equal(sameUuid(ID.replace(/-/g, ''), ID), false);
  assert.equal(sameUuid('{' + ID + '}', ID), false);
});

test('UUID 대소문자: 요청·행 어느 쪽이 대문자여도 true', () => {
  const UP = ID.toUpperCase();
  assert.equal(statusRowMatches(settlementRow(), UP, 'done'), true);
  assert.equal(memoRowMatches(txRow(), UP, '합성메모'), true);
  assert.equal(isArchivedTaskResult({id: ID}, UP), true);
  assert.equal(isStatusWriteResult(settlementRow(), UP, 'done', USER_A), true);
  assert.equal(isMemoWriteResult(txRow(), UP, '합성메모', USER_A), true);
  assert.equal(statusRowMatches(settlementRow({id: UP}), ID, 'done'), true);
  assert.equal(memoRowMatches(txRow({id: UP}), ID, '합성메모'), true);
  assert.equal(isArchivedTaskResult({id: UP}, ID), true);
  assert.equal(isStatusWriteResult(settlementRow({id: UP}), ID, 'done', USER_A), true);
  assert.equal(isMemoWriteResult(txRow({id: UP}), ID, '합성메모', USER_A), true);
});

test('대소문자 무시해도 다른 값·잘못된 상태·다른 소유자·news 는 false', () => {
  const UP = ID.toUpperCase();
  assert.equal(statusRowMatches(settlementRow({id: OTHER_ID.toUpperCase()}), ID, 'done'), false);
  assert.equal(memoRowMatches(txRow({id: OTHER_ID.toUpperCase()}), UP, '합성메모'), false);
  assert.equal(isArchivedTaskResult({id: OTHER_ID.toUpperCase()}, ID), false);
  assert.equal(statusRowMatches(settlementRow({status: 'pending'}), UP, 'done'), false);
  assert.equal(isStatusWriteResult(settlementRow({user_id: USER_B}), UP, 'done', USER_A), false);
  assert.equal(isMemoWriteResult(txRow({user_id: USER_B}), UP, '합성메모', USER_A), false);
  assert.equal(statusRowMatches(settlementRow({kind: 'news'}), UP, 'done'), false);
});

test('isCreatedTaskResult: external_id 대조', () => {
  assert.equal(isCreatedTaskResult(taskRow(), '합성할일A', EXT, USER_A), true);
  assert.equal(isCreatedTaskResult(taskRow({external_id: 'manual-합성-zz'}), '합성할일A', EXT, USER_A), false);
  assert.equal(isCreatedTaskResult(without(taskRow(), 'external_id'), '합성할일A', EXT, USER_A), false);
  assert.equal(isCreatedTaskResult(taskRow(), '합성할일A', '', USER_A), false);
  assert.equal(isCreatedTaskResult(taskRow(), '합성할일A', undefined, USER_A), false);
  assert.equal(isCreatedTaskResult(taskRow(), '합성할일A', 1, USER_A), false);
  assert.equal(isCreatedTaskResult(taskRow({external_id: EXT.toUpperCase()}), '합성할일A', EXT, USER_A), false); // external_id 는 엄격 일치
  assert.equal(isCreatedTaskResult(taskRow({user_id: USER_B}), '합성할일A', EXT, USER_A), false);
  assert.equal(isCreatedTaskResult(taskRow({status: 'done'}), '합성할일A', EXT, USER_A), false);
});

test('빈 값·모양 이상은 모두 false', () => {
  for (const v of BAD) {
    assert.equal(statusRowMatches(v, ID, 'done'), false, String(v));
    assert.equal(memoRowMatches(v, ID, '합성메모'), false, String(v));
    assert.equal(createdTaskRowMatches(v, '합성할일A'), false, String(v));
    assert.equal(isStatusWriteResult(v, ID, 'done', USER_A), false, String(v));
    assert.equal(isMemoWriteResult(v, ID, '합성메모', USER_A), false, String(v));
    assert.equal(isCreatedTaskResult(v, '합성할일A', EXT, USER_A), false, String(v));
    assert.equal(isArchivedTaskResult(v, ID), false, String(v));
  }
});

test('statusRowMatches: 다른 id·status·kind news 는 false', () => {
  assert.equal(statusRowMatches(settlementRow({id: OTHER_ID}), ID, 'done'), false);
  assert.equal(statusRowMatches(settlementRow({status: 'pending'}), ID, 'done'), false);
  assert.equal(statusRowMatches(settlementRow({kind: 'news'}), ID, 'done'), false);
  assert.equal(statusRowMatches(settlementRow({kind: 'transaction'}), ID, 'done'), false);
});

test('memoRowMatches: metadata 없음·memo 다름·kind task 는 false', () => {
  assert.equal(memoRowMatches(without(txRow(), 'metadata'), ID, '합성메모'), false);
  assert.equal(memoRowMatches(txRow({metadata: {}}), ID, '합성메모'), false);
  assert.equal(memoRowMatches(txRow({metadata: {memo: '다른합성메모'}}), ID, '합성메모'), false);
  assert.equal(memoRowMatches(txRow({metadata: {memo: ' 합성메모 '}}), ID, '합성메모'), false);
  assert.equal(memoRowMatches(txRow({kind: 'task'}), ID, '합성메모'), false);
  assert.equal(memoRowMatches(txRow({id: OTHER_ID}), ID, '합성메모'), false);
});

test('createdTaskRowMatches: status done·title 다름·kind settlement 는 false', () => {
  assert.equal(createdTaskRowMatches(taskRow({status: 'done'}), '합성할일A'), false);
  assert.equal(createdTaskRowMatches(taskRow({title: '합성할일B'}), '합성할일A'), false);
  assert.equal(createdTaskRowMatches(taskRow({kind: 'settlement'}), '합성할일A'), false);
});

test('updated_at 없음·잘못된 시각이면 false', () => {
  for (const bad of [without(settlementRow(), 'updated_at'), settlementRow({updated_at: 'not-a-time'})])
    assert.equal(statusRowMatches(bad, ID, 'done'), false);
  for (const bad of [without(txRow(), 'updated_at'), txRow({updated_at: 'not-a-time'})])
    assert.equal(memoRowMatches(bad, ID, '합성메모'), false);
  for (const bad of [without(taskRow(), 'updated_at'), taskRow({updated_at: 'not-a-time'})])
    assert.equal(createdTaskRowMatches(bad, '합성할일A'), false);
});

test('isArchivedTaskResult: 같은 id 만 true', () => {
  assert.equal(isArchivedTaskResult({id: OTHER_ID}, ID), false);
  assert.equal(isArchivedTaskResult({}, ID), false);
  assert.equal(isArchivedTaskResult([{id: ID}], ID), false);
  assert.equal(isArchivedTaskResult({id: ID}, ID), true);
});

test('소유자: user_id 다름·누락·빈 userId 는 false, 같으면 true', () => {
  const cases = [
    [r => isStatusWriteResult(r, ID, 'done', USER_A), settlementRow, (r, u) => isStatusWriteResult(r, ID, 'done', u)],
    [r => isMemoWriteResult(r, ID, '합성메모', USER_A), txRow, (r, u) => isMemoWriteResult(r, ID, '합성메모', u)],
    [r => isCreatedTaskResult(r, '합성할일A', EXT, USER_A), taskRow, (r, u) => isCreatedTaskResult(r, '합성할일A', EXT, u)],
  ];
  for (const [check, make, withUser] of cases) {
    assert.equal(check(make()), true);
    assert.equal(check(make({user_id: USER_B})), false); // 같은 id·같은 제목이라도 다른 사용자
    assert.equal(check(without(make(), 'user_id')), false);
    assert.equal(check(make({user_id: null})), false);
    assert.equal(withUser(make(), ''), false);
    assert.equal(withUser(make({user_id: ''}), ''), false);
    assert.equal(withUser(make(), undefined), false);
    assert.equal(withUser(make({user_id: USER_B}), USER_B), true);
  }
});

const route = readFileSync(new URL('../app/api/items/route.ts', import.meta.url), 'utf8');
const section = (from, to) => route.slice(route.indexOf(from), to ? route.indexOf(to) : undefined);
const UNVERIFIED = /return NextResponse\.json\(WRITE_UNVERIFIED,\{status:500,headers:\{'Cache-Control':'no-store'\}\}\)/;

test('route: 4분기 모두 검증 함수·user.id·Write unverified 500 no-store', () => {
  assert.match(route, /import \{[^}]*WRITE_UNVERIFIED[^}]*\} from '@\/lib\/items-write'/);
  const patch = section('export async function PATCH', 'export async function POST');
  const statusPart = patch.slice(patch.indexOf("if(input.action==='status')"), patch.indexOf('dashboard_item_set_memo'));
  const memoPart = patch.slice(patch.indexOf('dashboard_item_set_memo'));
  const post = section('export async function POST', 'export async function DELETE');
  const del = section('export async function DELETE');
  const after = (s, a, b) => s.indexOf(a) >= 0 && s.indexOf(b) > s.indexOf(a);
  assert.match(statusPart, /if\(!isStatusWriteResult\(data,input\.id,input\.status,user\.id\)\)/);
  assert.match(statusPart, UNVERIFIED);
  assert.ok(after(statusPart, "{error:'Update failed'}", 'isStatusWriteResult('));
  assert.match(memoPart, /if\(!isMemoWriteResult\(data,input\.id,input\.memo\.trim\(\),user\.id\)\)/);
  assert.match(memoPart, UNVERIFIED);
  assert.ok(after(memoPart, "{error:'Transaction not found'}", 'isMemoWriteResult('));
  const postTry = post.slice(post.indexOf('try{\n'), post.lastIndexOf('}catch{return'));
  assert.ok(postTry.includes('adminDb()'), 'POST try 블록을 못 찾음');
  assert.match(postTry, /const externalId='manual-'\+crypto\.randomUUID\(\)/);
  assert.match(postTry, /external_id:externalId/);
  assert.match(postTry, /if\(!isCreatedTaskResult\(data,parsed\.data\.title,externalId,user\.id\)\)/);
  assert.match(postTry, UNVERIFIED);
  assert.ok(after(postTry, "{error:'Create failed'},{status:400}", 'isCreatedTaskResult('));
  assert.match(del, /if\(!isArchivedTaskResult\(data,parsed\.data\.id\)\)/);
  assert.match(del, UNVERIFIED);
  assert.ok(after(del, "{error:'Delete failed'}", 'isArchivedTaskResult('));
  assert.equal((route.match(/WRITE_UNVERIFIED,\{status:500/g) || []).length, 4);
});

test('route: 기존 400·404 문구 유지', () => {
  assert.match(route, /if\(error\|\|!data\)return NextResponse\.json\(\{error:'Update failed'\},\{status:400\}\)/);
  assert.match(route, /if\(error\)return NextResponse\.json\(\{error:'Memo save failed'\},\{status:400\}\)/);
  assert.match(route, /if\(data==null\)return NextResponse\.json\(\{error:'Transaction not found'\},\{status:404\}\)/);
  assert.match(route, /if\(error\|\|!data\)return NextResponse\.json\(\{error:'Create failed'\},\{status:400\}\)/);
  assert.match(route, /\}catch\{return NextResponse\.json\(\{error:'Create failed'\},\{status:500\}\)\}/);
  assert.match(route, /if\(error\|\|!data\)return NextResponse\.json\(\{error:'Delete failed'\},\{status:404\}\)/);
});

test('writeMemoDone: 그사이 메모가 저장되면 다시 읽어 새 메모를 남기고, 계속 바뀌면 실패', async () => {
  const db = (row, changes) => ({
    row,
    read: async () => ({data: {metadata: db1.row.metadata, updated_at: db1.row.updated_at}, error: null}),
    update: async (metadata, updatedAt) => {
      if (changes-- > 0) db1.row = {...db1.row, metadata: {...db1.row.metadata, memo: '친구A 새 메모'}, updated_at: `${db1.row.updated_at}x`};
      if (db1.row.updated_at !== updatedAt) return {data: null, error: null};
      db1.row = {...db1.row, metadata};
      return {data: {...db1.row, updated_at: base.updated_at}, error: null};
    },
  });
  let db1 = db(txRow({metadata: {memo: '친구A 정산', source_system: 'samsungcard'}}), 1);
  assert.equal((await writeMemoDone(db1, ID, true, USER_A)).ok, true);
  assert.deepEqual(db1.row.metadata, {memo: '친구A 새 메모', source_system: 'samsungcard', memo_done: true});
  db1 = db(txRow(), Infinity);
  assert.deepEqual(await writeMemoDone(db1, ID, true, USER_A), {ok: false, status: 409});
  assert.ok(!('memo_done' in db1.row.metadata));
  assert.deepEqual(await writeMemoDone({read: async () => ({data: null, error: null})}, ID, true, USER_A), {ok: false, status: 404});
});
