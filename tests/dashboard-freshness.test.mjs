import test from 'node:test';
import assert from 'node:assert/strict';
import {isDashboardSnapshot,monitoredSources,sourceHealth,registeredCoverageDay,expectedSourceDay,SYNC_SCHEDULE} from '../lib/dashboard-freshness.ts';
const now=new Date('2026-11-12T06:00:00Z');
test('failed or partial sync preserves previous source timestamp and does not invent a new one',()=>{
 const source='2026-11-11T04:00:00Z';
 for(const status of ['failed','partial','quarantined']){
  const h=sourceHealth(source,{status,received_at:'2026-11-12T03:00:00Z',source_as_of:'2026-11-12T03:00:00Z'},now);
  assert.equal(h.state,'failed');assert.equal(h.last_source_at,source);
 }
});
test('Seoul date freshness and unknown source are distinct',()=>{
 assert.equal(sourceHealth('2026-11-11T16:00:00Z',null,now).state,'current');
 assert.equal(sourceHealth('2026-11-11T14:59:00Z',null,now).state,'delayed');
 assert.equal(sourceHealth(null,null,now).state,'unknown');
});
test('invalid dashboard responses cannot overwrite prior snapshot with empty defaults',()=>{
 assert.equal(isDashboardSnapshot({}),false);
 assert.equal(isDashboardSnapshot({items:[],updates:{},sourceUpdates:{},syncHealth:{}}),false);
 const health=Object.fromEntries(monitoredSources.map(x=>[x.key,sourceHealth(null,null,now)]));
 assert.equal(isDashboardSnapshot({items:[],updates:{},sourceUpdates:{},syncHealth:health}),true);
 assert.equal(isDashboardSnapshot({items:[{id:'a'}],updates:{},sourceUpdates:{},syncHealth:health}),false);
});
test('chart stops at last source or registered date rather than inventing later zero days',()=>{
 assert.equal(registeredCoverageDay('2026-11-10T04:00:00Z',['2026-11-09'],now),'2026-11-10');
 assert.equal(registeredCoverageDay(null,['2026-11-09','2026-11-11'],now),'2026-11-11');
 assert.equal(registeredCoverageDay(null,[],now),null);
});
test('07:20 동기화 일정: 08:00(서울) 전에는 어제 원본도 정상, 이후에는 오늘 원본만 정상',()=>{
 assert.deepEqual(SYNC_SCHEDULE,{collect:'07:00',send:'07:20',deadline:'08:00'});
 const yesterday0700='2026-11-10T22:00:00Z'; // 11-11 07:00 KST
 const yesterday2200='2026-11-11T13:00:00Z'; // 11-11 22:00 KST
 const today0700='2026-11-11T22:00:00Z';     // 11-12 07:00 KST
 const at0730=new Date('2026-11-11T22:30:00Z'), at0759=new Date('2026-11-11T22:59:00Z'), at0800=new Date('2026-11-11T23:00:00Z');
 assert.equal(expectedSourceDay(at0730),'2026-11-11');
 assert.equal(expectedSourceDay(at0800),'2026-11-12');
 assert.equal(sourceHealth(yesterday0700,null,at0730).state,'current','동기화 전 아침: 어제 07:00 원본은 정상');
 assert.equal(sourceHealth(yesterday2200,null,at0759).state,'current');
 assert.equal(sourceHealth('2026-11-10T13:00:00Z',null,at0730).state,'delayed','그제 원본은 지연');
 assert.equal(sourceHealth(yesterday0700,null,at0800).state,'delayed','08:00 이후 오늘 원본이 없으면 지연');
 assert.equal(sourceHealth(today0700,null,at0800).state,'current');
});

