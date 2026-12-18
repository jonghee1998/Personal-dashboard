// lib/dashboard-read-guard.ts: 조회 응답 반영 판정과 appendUnique. 값은 모두 가짜다.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadGuard, appendUnique} from '../lib/dashboard-read-guard.ts';

const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000b2';

test('(a) 쓰기 없음이면 canApply true', () => {
  const g = createReadGuard();
  const t = g.startRead();
  assert.equal(g.canApply(t), true);
});

test('(b) 조회→쓰기 시작→쓰기 끝→도착', () => {
  const g = createReadGuard();
  const t = g.startRead();
  g.beginWrite();
  assert.equal(g.endWrite(), false);
  assert.equal(g.canApply(t), false);
  assert.equal(g.markStale(), true);
  // 표시는 남지 않는다: 다음 쓰기 끝은 false
  g.beginWrite();
  assert.equal(g.endWrite(), false);
});

test('(c) 조회→쓰기 시작→도착→쓰기 끝', () => {
  const g = createReadGuard();
  const t = g.startRead();
  g.beginWrite();
  assert.equal(g.canApply(t), false);
  assert.equal(g.markStale(), false);
  const ends = [g.endWrite()];
  assert.deepEqual(ends, [true]);
  assert.equal(ends.filter(Boolean).length, 1);
  // 표시는 지워졌다
  g.beginWrite();
  assert.equal(g.endWrite(), false);
});

test('(d) 쓰기 시작→조회→도착→쓰기 끝', () => {
  const g = createReadGuard();
  g.beginWrite();
  const t = g.startRead();
  assert.equal(g.canApply(t), false);
  assert.equal(g.markStale(), false);
  const ends = [g.endWrite()];
  assert.deepEqual(ends, [true]);
  assert.equal(ends.filter(Boolean).length, 1);
});

test('(e) 쓰기 시작→조회→쓰기 끝→도착', () => {
  const g = createReadGuard();
  g.beginWrite();
  const t = g.startRead();
  assert.equal(g.endWrite(), false);
  assert.equal(g.canApply(t), false);
  assert.equal(g.markStale(), true);
});

function overlapped(order) {
  const g = createReadGuard();
  const t = g.startRead();
  g.beginWrite(); // A
  g.beginWrite(); // B
  assert.equal(g.canApply(t), false);
  assert.equal(g.markStale(), false);
  const ends = order.map(() => g.endWrite());
  assert.deepEqual(ends, [false, true]);
  assert.equal(ends.filter(Boolean).length, 1);
  assert.equal(g.canApply(g.startRead()), true);
}

test('(f) 쓰기 두 개 겹침 A→B', () => overlapped(['A', 'B']));
test('(f) 쓰기 두 개 겹침 B→A', () => overlapped(['B', 'A']));

test('(g) 버린 뒤 새 조회는 canApply true', () => {
  const g = createReadGuard();
  const t1 = g.startRead();
  g.beginWrite();
  g.endWrite();
  assert.equal(g.canApply(t1), false);
  assert.equal(g.markStale(), true);
  const t2 = g.startRead();
  assert.equal(g.canApply(t2), true);
  // 되풀이해도 계속 반영된다
  const t3 = g.startRead();
  assert.equal(g.canApply(t3), true);
});

test('(h) 표시가 없으면 endWrite false', () => {
  const g = createReadGuard();
  g.beginWrite();
  assert.equal(g.endWrite(), false);
  const t = g.startRead();
  g.beginWrite();
  assert.equal(g.endWrite(), false);
  assert.equal(g.canApply(t), false);
});

test('(i) endWrite 과다 호출에도 음수가 되지 않음', () => {
  const g = createReadGuard();
  assert.equal(g.endWrite(), false);
  assert.equal(g.endWrite(), false);
  // 음수였다면 beginWrite 한 번 뒤에도 진행 중 0 으로 보일 것이다
  g.beginWrite();
  const t = g.startRead();
  assert.equal(g.canApply(t), false);
  assert.equal(g.markStale(), false);
  assert.equal(g.endWrite(), true);
  const t2 = g.startRead();
  assert.equal(g.canApply(t2), true);
});

test('(j) 숫자가 아닌 토큰은 canApply false', () => {
  const g = createReadGuard();
  const t = g.startRead();
  assert.equal(typeof t, 'number');
  assert.equal(g.canApply(undefined), false);
  assert.equal(g.canApply(String(t)), false);
  assert.equal(g.canApply('1'), false);
  assert.equal(g.canApply(null), false);
  assert.equal(g.canApply(NaN), false);
  assert.equal(g.canApply(t), true);
});

test('(k) appendUnique 새 id 는 끝에, 같은 id 는 같은 배열', () => {
  const a = {id: A, title: '합성할일A'};
  const b = {id: B, title: '합성할일B'};
  const list = [a];
  const next = appendUnique(list, b);
  assert.notEqual(next, list);
  assert.deepEqual(next, [a, b]);
  assert.deepEqual(list, [a]);
  const same = appendUnique(next, {id: B, title: '합성할일B'});
  assert.equal(same, next);
  assert.equal(appendUnique([], a).length, 1);
});
