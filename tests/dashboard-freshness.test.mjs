import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DASHBOARD_TIME_KEYS,isDashboardSnapshot,monitoredSources,sourceHealth,registeredCoverageDay,expectedSourceDay,SYNC_SCHEDULE} from '../lib/dashboard-freshness.ts';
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
const nullMap=()=>Object.fromEntries(DASHBOARD_TIME_KEYS.map(k=>[k,null]));
const timeMap=()=>Object.fromEntries(DASHBOARD_TIME_KEYS.map(k=>[k,'2026-11-12T10:00:00+09:00']));
const health=Object.fromEntries(monitoredSources.map(x=>[x.key,sourceHealth(null,null,now)]));
const base=(over={})=>({items:[],updates:nullMap(),sourceUpdates:nullMap(),syncHealth:health,...over});
const withHealth=(patch)=>base({syncHealth:{...health,transactions:{...health.transactions,...patch}}});
const goodItem=()=>({id:'a',title:'합성할일A',kind:'task',status:'open',metadata:{}});
const withItem=(patch)=>base({items:[{...goodItem(),...patch}]});
const without=(o,k)=>{const c={...o};delete c[k];return c;};
test('invalid dashboard responses cannot overwrite prior snapshot with empty defaults',()=>{
 assert.equal(isDashboardSnapshot({}),false);
 assert.equal(isDashboardSnapshot({items:[],updates:{},sourceUpdates:{},syncHealth:{}}),false);
 assert.equal(isDashboardSnapshot({items:[],updates:{},sourceUpdates:{},syncHealth:health}),false);
 assert.equal(isDashboardSnapshot(base()),true);
});
test('isDashboardSnapshot syncHealth state 검사',()=>{
 assert.equal(isDashboardSnapshot(withHealth({state:['current']})),false);
 assert.equal(isDashboardSnapshot(withHealth({state:123})),false);
 assert.equal(isDashboardSnapshot(withHealth({state:null})),false);
 assert.equal(isDashboardSnapshot(base({syncHealth:{...health,transactions:without(health.transactions,'state')}})),false);
 assert.equal(isDashboardSnapshot(withHealth({state:'delayed'})),true);
});
test('isDashboardSnapshot 시각 맵: 필수 8개 키',()=>{
 assert.equal(isDashboardSnapshot(base({updates:{},sourceUpdates:{}})),false);
 assert.equal(isDashboardSnapshot(base({updates:timeMap(),sourceUpdates:timeMap()})),true);
 assert.equal(isDashboardSnapshot(base({updates:without(nullMap(),'home')})),false);
 assert.equal(isDashboardSnapshot(base({sourceUpdates:without(nullMap(),'applications')})),false);
 assert.equal(isDashboardSnapshot(base({updates:{...nullMap(),home:undefined}})),false);
 assert.equal(isDashboardSnapshot(base({updates:{...nullMap(),home:0}})),false);
 assert.equal(isDashboardSnapshot(base({updates:{...nullMap(),home:''}})),false);
 assert.equal(isDashboardSnapshot(base({updates:{...nullMap(),home:'합성시각오류A'}})),false);
 assert.equal(isDashboardSnapshot(base({sourceUpdates:{...nullMap(),news:'합성시각오류A'}})),false);
 assert.equal(isDashboardSnapshot(base({updates:{...nullMap(),extra:1}})),false);
 assert.equal(isDashboardSnapshot(base({updates:{...nullMap(),extra:null}})),true);
 assert.equal(isDashboardSnapshot(base({updates:{...nullMap(),extra:'2026-11-12T10:00:00+09:00'}})),true);
 assert.equal(isDashboardSnapshot(base({updates:{...nullMap(),home:'2026-11-12T01:00:00.123456+00:00'}})),true);
});
test('isDashboardSnapshot item 필드 타입',()=>{
 assert.equal(isDashboardSnapshot(withItem({amount:'12000'})),false);
 assert.equal(isDashboardSnapshot(withItem({amount:NaN})),false);
 assert.equal(isDashboardSnapshot(withItem({amount:Infinity})),false);
 assert.equal(isDashboardSnapshot(withItem({amount:-Infinity})),false);
 assert.equal(isDashboardSnapshot(withItem({amount:null})),true);
 assert.equal(isDashboardSnapshot(base({items:[goodItem()]})),true);
 assert.equal(isDashboardSnapshot(withItem({amount:-7000})),true);
 assert.equal(isDashboardSnapshot(withItem({description:1})),false);
 assert.equal(isDashboardSnapshot(withItem({category:1})),false);
 assert.equal(isDashboardSnapshot(withItem({source:1})),false);
 assert.equal(isDashboardSnapshot(withItem({due_date:1})),false);
 assert.equal(isDashboardSnapshot(withItem({currency:1})),false);
 assert.equal(isDashboardSnapshot(withItem({event_date:20261112})),false);
 assert.equal(isDashboardSnapshot(withItem({url:{}})),false);
 assert.equal(isDashboardSnapshot(withItem({updated_at:'합성시각오류A'})),false);
});
test('isDashboardSnapshot item 선택 필드: undefined·null 허용',()=>{
 for(const k of ['description','category','source','event_date','due_date','url','currency','amount','updated_at']){
  assert.equal(isDashboardSnapshot(withItem({[k]:undefined})),true,k+' undefined');
  assert.equal(isDashboardSnapshot(withItem({[k]:null})),true,k+' null');
 }
});
test('isDashboardSnapshot item 기존 조건 회귀',()=>{
 assert.equal(isDashboardSnapshot(base({items:[{id:'a'}]})),false);
 assert.equal(isDashboardSnapshot(withItem({})),true);
 assert.equal(isDashboardSnapshot(withItem({id:1})),false);
 assert.equal(isDashboardSnapshot(withItem({title:1})),false);
 assert.equal(isDashboardSnapshot(withItem({kind:'합성없는종류'})),false);
 assert.equal(isDashboardSnapshot(withItem({kind:1})),false);
 assert.equal(isDashboardSnapshot(withItem({status:1})),false);
 assert.equal(isDashboardSnapshot(withItem({metadata:null})),false);
 assert.equal(isDashboardSnapshot(withItem({metadata:[]})),false);
 assert.equal(isDashboardSnapshot(base({items:[without(goodItem(),'metadata')]})),false);
});
test('DASHBOARD_TIME_KEYS 는 서버 응답 8개 키',()=>{
 assert.deepEqual([...DASHBOARD_TIME_KEYS],['home','finance','news','benefits','journal','subscriptions','points','applications']);
});
test('isDashboardSnapshot 소스: String(h.state) 없음',()=>{
 const src=readFileSync(new URL('../lib/dashboard-freshness.ts',import.meta.url),'utf8');
 assert.equal(src.includes('String(h.state)'),false);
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
