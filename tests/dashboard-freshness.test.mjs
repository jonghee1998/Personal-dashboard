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
test('07:20 반영 일정: 08:00(서울) 전에는 전날 반영분도 정상, 카드 거래는 전날 밤 수집분이 기준',()=>{
 assert.deepEqual(SYNC_SCHEDULE,{send:'07:20',deadline:'08:00'});
 const lag=Object.fromEntries(monitoredSources.map(s=>[s.key,s.lagDays]));
 assert.deepEqual(lag,{transactions:1,samsungPoints:0,naverPoints:0,news:0});
 const yesterday0700='2026-11-10T22:00:00Z'; // 11-11 07:00 KST
 const today0700='2026-11-11T22:00:00Z';     // 11-12 07:00 KST
 const yesterday2200='2026-11-11T13:00:00Z'; // 11-11 22:00 KST (카드 전날 밤 수집)
 const before2200='2026-11-10T13:00:00Z';    // 11-10 22:00 KST
 const at0730=new Date('2026-11-11T22:30:00Z'), at0800=new Date('2026-11-11T23:00:00Z');
 assert.equal(expectedSourceDay(at0730),'2026-11-11');
 assert.equal(expectedSourceDay(at0800),'2026-11-12');
 assert.equal(expectedSourceDay(at0800,1),'2026-11-11');
 // 포인트·뉴스(lag 0)
 assert.equal(sourceHealth(yesterday0700,null,at0730).state,'current','반영 전 아침: 어제 07:00 원본 정상');
 assert.equal(sourceHealth(yesterday0700,null,at0800).state,'delayed','08:00 이후 오늘 원본 없으면 지연');
 assert.equal(sourceHealth(today0700,null,at0800).state,'current');
 // 카드 거래(lag 1)
 assert.equal(sourceHealth(yesterday2200,null,at0800,1).state,'current','08:00 이후: 전날 22:00 원본이면 정상');
 assert.equal(sourceHealth(before2200,null,at0800,1).state,'delayed','그제 밤 원본뿐이면 지연');
 assert.equal(sourceHealth(before2200,null,at0730,1).state,'current','08:00 전: 그제 밤 원본(어제 반영분)까지 정상');
});
