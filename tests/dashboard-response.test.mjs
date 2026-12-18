import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildDashboardResponse} from '../lib/dashboard-response.ts';
import {isDashboardSnapshot,sourceHealth,monitoredSources} from '../lib/dashboard-freshness.ts';

// 가짜 값만 쓴다(실데이터 금지). id 는 uuid 모양 고정 폭 소문자 hex.
const NOW=new Date('2026-12-18T10:00:00+09:00');
const NO_STORE='no-store, max-age=0';
const uid=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
const row=(kind,n,extra={})=>({id:uid(n),kind,external_id:'synthetic-'+kind+'-'+n,title:'합성가맹점A',status:'active',updated_at:'2026-12-01T00:00:00.000Z',metadata:{source_system:'synthetic'},event_date:null,amount:null,category:null,...extra});
const without=(obj,key)=>{const copy={...obj};delete copy[key];return copy;};
const ok=data=>({data,error:null});
const range=(from,count)=>Array.from({length:count},(_,i)=>from+i);
const stageOf=(kind,category)=>kind==='benefit'?(category==='ai_subscription'?'subscriptions':category):kind;

// 정상 합성 데이터: 거래·뉴스·포인트(혜택) 한 건씩 + 화면에서 숨는 뉴스 한 건.
const TX=row('transaction',1,{event_date:'2026-12-10',amount:5000,updated_at:'2026-12-17T22:00:00.000Z',metadata:{source_system:'samsungcard',as_of:'2026-12-17T13:00:00.000Z'}});
const NEWS=row('news',2,{title:'합성뉴스A',event_date:'2026-12-17',updated_at:'2026-12-18T00:00:00.000Z',metadata:{source_system:'news_rss',as_of:'2026-12-17T22:00:00.000Z'}});
const HIDDEN_NEWS=row('news',4,{title:'합성뉴스B',event_date:'2026-12-16',updated_at:'2026-11-01T00:00:00.000Z',metadata:{source_system:'news_rss',dashboard_deleted:true}});
const POINTS=row('benefit',3,{title:'합성포인트A',category:'points',updated_at:'2026-12-18T00:30:00.000Z',metadata:{source_system:'naverpay',provider:'합성포인트A',as_of:'2026-12-17T22:10:00.000Z'}});
const NORMAL={transaction:[TX],news:[NEWS,HIDDEN_NEWS],points:[POINTS]};
// 정상 데이터에서 각 감시 원본의 lastSource(= 해당 원본 행의 metadata.as_of 최신값)
const LAST_SOURCE={transactions:TX.metadata.as_of,samsungPoints:null,naverPoints:POINTS.metadata.as_of,news:NEWS.metadata.as_of};
const GOOD_RUN={status:'success',received_at:'2026-12-17T22:05:00.000Z',source_as_of:null};

// 묶음별 응답을 바꿀 수 있는 가짜 deps. 지정하지 않은 묶음은 [] 를 돌려준다. 호출 횟수를 센다.
function makeDeps({rows={},groups={},page,sync}={}){
  const calls={group:0,page:0,sync:[]};
  return {calls,deps:{
    async readGroup(kind,category){
      calls.group++;const stage=stageOf(kind,category);const r=groups[stage];
      if(typeof r==='function')return r();
      return r??ok(rows[stage]??[]);
    },
    async readTransactionPage(after){
      calls.page++;
      if(page)return page(after,calls.page);
      return ok(after===null?(rows.transaction??[]):[]);
    },
    readSyncRun(dataset,source){
      calls.sync.push([dataset,source]);
      if(sync)return sync(dataset,source);
      return Promise.resolve(ok([]));
    }
  }};
}
const fallbackHealth=()=>Object.fromEntries(monitoredSources.map(s=>[s.key,sourceHealth(LAST_SOURCE[s.key],null,NOW,s.lagDays)]));

async function normalResponse(sync){
  const {deps}=makeDeps({rows:NORMAL,sync});
  return buildDashboardResponse({id:'synthetic-user'},deps,NOW);
}

test('a) 미인증이면 401 {error:Unauthorized} 이고 deps 를 하나도 부르지 않는다',async()=>{
  for(const user of [null,undefined]){
    const {deps,calls}=makeDeps({rows:NORMAL});
    const res=await buildDashboardResponse(user,deps,NOW);
    assert.equal(res.status,401);
    assert.deepEqual(res.body,{error:'Unauthorized'});
    assert.deepEqual(res.headers,{});
    assert.equal(calls.group,0);assert.equal(calls.page,0);assert.equal(calls.sync.length,0);
  }
});

test('b) 9개 묶음이 모두 빈 배열이면 200 · items [] · no-store · 화면 검사 통과',async()=>{
  const {deps,calls}=makeDeps();
  const res=await buildDashboardResponse({id:'synthetic-user'},deps,NOW);
  assert.equal(res.status,200);
  assert.deepEqual(res.body.items,[]);
  assert.equal(res.headers['Cache-Control'],NO_STORE);
  assert.deepEqual(Object.keys(res.body.syncHealth).sort(),monitoredSources.map(s=>s.key).sort());
  for(const s of monitoredSources)assert.deepEqual(res.body.syncHealth[s.key],sourceHealth(null,null,NOW,s.lagDays));
  assert.ok(Object.values(res.body.updates).every(v=>v===null));
  assert.ok(Object.values(res.body.sourceUpdates).every(v=>v===null));
  assert.equal(calls.group,8);assert.equal(calls.page,1);
  assert.equal(isDashboardSnapshot(res.body),true);
});

test('c) 정상 데이터: 숨김 행 제외 · event_date desc · updates/sourceUpdates · 실행 기록 정상 행 반영',async()=>{
  const {deps,calls}=makeDeps({rows:NORMAL,sync:(dataset,source)=>Promise.resolve(ok(dataset==='transactions'&&source==='samsungcard'?[GOOD_RUN]:[]))});
  const res=await buildDashboardResponse({id:'synthetic-user'},deps,NOW);
  assert.equal(res.status,200);
  assert.equal(res.headers['Cache-Control'],NO_STORE);
  assert.deepEqual(res.body.items.map(x=>x.id),[NEWS.id,TX.id,POINTS.id]);
  assert.deepEqual(res.body.items,[NEWS,TX,POINTS]);
  assert.deepEqual(res.body.updates,{
    home:NEWS.updated_at,finance:TX.updated_at,news:NEWS.updated_at,benefits:POINTS.updated_at,
    journal:POINTS.updated_at,subscriptions:null,points:POINTS.updated_at,applications:null
  });
  assert.deepEqual(res.body.sourceUpdates,{
    home:NEWS.metadata.as_of,finance:TX.metadata.as_of,news:NEWS.metadata.as_of,benefits:POINTS.metadata.as_of,
    journal:POINTS.metadata.as_of,subscriptions:null,points:POINTS.metadata.as_of,applications:null
  });
  assert.deepEqual(calls.sync.sort(),monitoredSources.map(s=>[s.dataset,s.source]).sort());
  const tx=res.body.syncHealth.transactions;
  assert.equal(tx.last_status,'success');
  assert.equal(tx.last_attempt_at,GOOD_RUN.received_at);
  assert.deepEqual(tx,sourceHealth(LAST_SOURCE.transactions,GOOD_RUN,NOW,1));
  for(const s of monitoredSources.filter(s=>s.key!=='transactions'))assert.deepEqual(res.body.syncHealth[s.key],sourceHealth(LAST_SOURCE[s.key],null,NOW,s.lagDays));
  assert.equal(isDashboardSnapshot(res.body),true);
});

// d) 조회 '모름' → 500 Read failed
const page500=range(1,500).map(n=>row('transaction',n));
const readFailures=[
  ['묶음 data null',{groups:{news:()=>({data:null,error:null})}}],
  ['묶음 data undefined',{groups:{news:()=>({error:null})}}],
  ['묶음 data 객체',{groups:{news:()=>({data:{},error:null})}}],
  ['묶음 data 문자열',{groups:{news:()=>({data:'synthetic',error:null})}}],
  ['묶음 error',{groups:{settlement:()=>({data:[],error:{message:'synthetic db error'}})}}],
  ['묶음 행 모양 이상(title 숫자)',{groups:{news:()=>ok([row('news',1,{title:7})])}}],
  ['묶음 행 metadata null',{groups:{task:()=>ok([row('task',1,{metadata:null})])}}],
  ['묶음 행 metadata undefined',{groups:{task:()=>ok([without(row('task',1),'metadata')])}}],
  ['묶음 행 updated_at invalid',{groups:{event:()=>ok([row('event',1,{updated_at:'invalid'})])}}],
  ['묶음 501행',{groups:{journal:()=>ok(range(1,501).map(n=>row('journal',n)))}}],
  ['readGroup throw',{groups:{points:()=>{throw new Error('synthetic throw');}}}],
  ['readGroup reject',{groups:{applications:()=>Promise.reject(new Error('synthetic reject'))}}],
  ['거래 첫 페이지 error',{page:()=>({data:null,error:{message:'synthetic db error'}})}],
  ['거래 첫 페이지 data 없음',{page:()=>({error:null})}],
  ['거래 두 번째 페이지 실패',{page:(after,call)=>call===1?ok(page500):{data:null,error:{message:'synthetic db error'}}}],
  ['거래 반복 커서(같은 페이지 반복)',{page:()=>ok(page500)}],
  ['거래 페이지 throw',{page:()=>{throw new Error('synthetic throw');}}],
  ['요청 조건 위반: points 묶음에 ai_subscription 행',{groups:{points:()=>ok([row('benefit',1,{category:'points'}),row('benefit',2,{category:'ai_subscription'})])}}],
  ['요청 조건 위반: transaction 에 status deleted 행',{page:()=>ok([row('transaction',1),row('transaction',2,{status:'deleted'})])}],
  ['요청 조건 위반: applications 묶음에 category 키 없는 행',{groups:{applications:()=>ok([row('benefit',1),without(row('benefit',2),'category')])}}],
  ['요청 조건 위반: subscriptions 묶음에 category null 행',{groups:{subscriptions:()=>ok([row('benefit',1,{category:'ai_subscription'}),row('benefit',2,{category:null})])}}]
];
for(const [name,spec] of readFailures){
  test('d) 조회 실패 → 500 Read failed · no-store · 실행 기록 안 읽음: '+name,async()=>{
    const {deps,calls}=makeDeps({rows:NORMAL,...spec,sync:()=>Promise.resolve(ok([GOOD_RUN]))});
    const res=await buildDashboardResponse({id:'synthetic-user'},deps,NOW);
    assert.equal(res.status,500);
    assert.deepEqual(res.body,{error:'Read failed'});
    assert.deepEqual(res.headers,{'Cache-Control':NO_STORE});
    assert.equal(calls.sync.length,0);
  });
}
test('d) 조회 실패 종류가 10종 이상이다',()=>assert.ok(readFailures.length>=10));

test('g) subscriptions 에 정상 ai_subscription 행이 있으면 200',async()=>{
  const sub=row('benefit',5,{title:'합성구독A',category:'ai_subscription',updated_at:'2026-12-18T00:40:00.000Z'});
  const {deps}=makeDeps({rows:{...NORMAL,subscriptions:[sub]}});
  const res=await buildDashboardResponse({id:'synthetic-user'},deps,NOW);
  assert.equal(res.status,200);
  assert.equal(res.headers['Cache-Control'],NO_STORE);
  assert.ok(res.body.items.some(x=>x.id===sub.id));
});

// e) 실행 기록 읽기 실패는 화면 값 유지
const syncFailures=[
  ['error 응답',()=>Promise.resolve({data:[GOOD_RUN],error:{message:'synthetic audit error'}})],
  ['throw',()=>{throw new Error('synthetic throw');}],
  ['reject',()=>Promise.reject(new Error('synthetic reject'))]
];
// e-1) 실행 기록 응답 모양 이상
const syncShapes=[
  ['data null',{data:null,error:null}],
  ['data undefined',{error:null}],
  ['data 객체',{data:{},error:null}],
  ['data 문자열',{data:'synthetic',error:null}],
  ['data 빈 배열',{data:[],error:null}],
  ['첫 행 null',{data:[null],error:null}],
  ['첫 행 배열',{data:[[]],error:null}],
  ['첫 행 문자열',{data:['x'],error:null}],
  ['status 키 누락(received_at 만)',{data:[{received_at:GOOD_RUN.received_at}],error:null}],
  ['received_at 키 누락(status 만)',{data:[{status:'success'}],error:null}],
  ['빈 객체',{data:[{}],error:null}],
  ['status 숫자',{data:[{...GOOD_RUN,status:123}],error:null}],
  ['status null',{data:[{...GOOD_RUN,status:null}],error:null}],
  ['status 객체',{data:[{...GOOD_RUN,status:{}}],error:null}],
  ['received_at invalid',{data:[{...GOOD_RUN,received_at:'invalid'}],error:null}],
  ['received_at 빈 문자열',{data:[{...GOOD_RUN,received_at:''}],error:null}],
  ['received_at 숫자',{data:[{...GOOD_RUN,received_at:1766000000000}],error:null}],
  ['received_at null',{data:[{...GOOD_RUN,received_at:null}],error:null}],
  ['source_as_of 숫자',{data:[{...GOOD_RUN,source_as_of:123}],error:null}],
  ['source_as_of 객체',{data:[{...GOOD_RUN,source_as_of:{}}],error:null}],
  ['대표 예 status 123 · received_at invalid',{data:[{status:123,received_at:'invalid'}],error:null}]
];
const cases=[...syncFailures.map(([n,f])=>['읽기 실패 '+n,f]),...syncShapes.map(([n,v])=>['모양 이상 '+n,()=>Promise.resolve(v)])];
for(const [name,sync] of cases){
  test('e) 실행 기록 '+name+' → 200 · items 유지 · 대체 값 · 화면 검사 통과',async()=>{
    const good=await normalResponse(()=>Promise.resolve(ok([GOOD_RUN])));
    const res=await normalResponse(sync);
    assert.equal(res.status,200);
    assert.equal(res.headers['Cache-Control'],NO_STORE);
    assert.equal(res.body.items.length,3);
    assert.deepEqual(res.body.items,good.body.items);
    assert.deepEqual(res.body.updates,good.body.updates);
    assert.deepEqual(res.body.sourceUpdates,good.body.sourceUpdates);
    assert.deepEqual(res.body.syncHealth,fallbackHealth());
    for(const s of monitoredSources)assert.equal(res.body.syncHealth[s.key].last_status,null);
    assert.equal(isDashboardSnapshot(res.body),true);
  });
}

test('e-1) 정상 첫 행 뒤의 이상한 둘째 행은 무시하고 첫 행 값을 쓴다',async()=>{
  const res=await normalResponse(()=>Promise.resolve(ok([GOOD_RUN,{status:123,received_at:'invalid'},null])));
  assert.equal(res.status,200);
  for(const s of monitoredSources){
    assert.equal(res.body.syncHealth[s.key].last_status,'success');
    assert.equal(res.body.syncHealth[s.key].last_attempt_at,GOOD_RUN.received_at);
    assert.deepEqual(res.body.syncHealth[s.key],sourceHealth(LAST_SOURCE[s.key],GOOD_RUN,NOW,s.lagDays));
  }
  assert.equal(isDashboardSnapshot(res.body),true);
});

test('e-1) source_as_of 가 없거나 시각 문자열이면 정상 행으로 쓴다',async()=>{
  for(const run of [{status:'failed',received_at:GOOD_RUN.received_at},{...GOOD_RUN,source_as_of:'2026-12-17T13:00:00.000Z'}]){
    const res=await normalResponse(()=>Promise.resolve(ok([run])));
    assert.equal(res.body.syncHealth.news.last_status,run.status);
    assert.equal(res.body.syncHealth.news.last_attempt_at,run.received_at);
    assert.equal(isDashboardSnapshot(res.body),true);
  }
});

test('f) 카드 문자 겹침 제거 다음에 결제 취소를 묶는다(순서 유지)',async()=>{
  // 문자 거래(id 가 가장 작음)는 원장 승인과 같은 날·같은 금액이라 먼저 숨겨져야 한다.
  // 순서가 뒤집히면 취소가 숨겨질 문자 거래와 묶여 원장 승인에 cancel_link 가 붙지 않는다.
  const sms=row('transaction',9,{event_date:'2026-12-15',amount:9000,metadata:{source_system:'samsungcard_sms'}});
  const approval=row('transaction',10,{event_date:'2026-12-15',amount:9000,metadata:{source_system:'samsungcard'}});
  const cancel=row('transaction',11,{event_date:'2026-12-16',amount:-9000,metadata:{source_system:'samsungcard'}});
  const {deps}=makeDeps({rows:{transaction:[sms,approval,cancel]}});
  const res=await buildDashboardResponse({id:'synthetic-user'},deps,NOW);
  assert.equal(res.status,200);
  assert.deepEqual(res.body.items.map(x=>x.id),[cancel.id,approval.id]);
  assert.deepEqual(res.body.items[0].metadata.cancel_link,{status:'matched',original_date:'2026-12-15'});
  assert.deepEqual(res.body.items[1].metadata.cancel_link,{status:'full',cancelled:9000});
  assert.equal(isDashboardSnapshot(res.body),true);
});

test('lib/dashboard-response.ts 는 next/* · @/ 를 import 하지 않고 기존 순서 식을 쓴다',()=>{
  const src=readFileSync(new URL('../lib/dashboard-response.ts',import.meta.url),'utf8');
  assert.doesNotMatch(src,/from '(next\/|@\/)/);
  assert.ok(src.includes('annotateCardCancellations(mergeCardSmsTransactions('));
  assert.doesNotMatch(src,/function isDashboardRow/);
});
