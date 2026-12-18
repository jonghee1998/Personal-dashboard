import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const route=readFileSync(new URL('../app/api/dashboard/route.ts',import.meta.url),'utf8');

test('route 는 buildDashboardResponse 어댑터이고 옛 조립 코드가 없다',()=>{
 assert.ok(route.includes('buildDashboardResponse('));
 for(const gone of ['allTransactions','result.data??[]','groups.some'])assert.ok(!route.includes(gone),gone);
});

test('route 에 조회 쿼리 조건이 그대로 남아 있다',()=>{
 for(const kept of ['.limit(500)',"gt('id'",'dashboard_sync_runs',"neq('status','archived')","neq('status','deleted')",".or('category.is.null,category.not.in.(points,ai_subscription)')"])assert.ok(route.includes(kept),kept);
});

test("응답 문구 'Read failed' 는 lib 한 곳에만 있다",()=>{
 assert.ok(!route.includes('Read failed'));
});

test("미인증도 buildDashboardResponse 로 넘기고 route 가 직접 401 을 만들지 않는다",()=>{
 assert.ok(route.includes("buildDashboardResponse(user??null,"));
 assert.ok(!route.includes("Unauthorized"));
 assert.ok(!route.includes("status:401"));
});
