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

// h) items 정렬과 updates newest() 의 시각 비교. 거래 묶음은 readAllTransactions 가 id 순서를 검사·재정렬하므로
// 입력 순서 독립성은 뉴스 묶음(rows.news)으로 시험한다.
const news=(n,extra={})=>row('news',n,{title:'합성뉴스A',event_date:'2026-12-10',metadata:{source_system:'synthetic'},...extra});
async function itemsOf(newsRows){
  const {deps}=makeDeps({rows:{news:newsRows}});
  const res=await buildDashboardResponse({id:'synthetic-user'},deps,NOW);
  assert.equal(res.status,200);
  assert.equal(isDashboardSnapshot(res.body),true);
  return res.body.items;
}
// tests/dashboard-read.test.mjs 12-1 과 같은 9쌍 [older, newer]. Date.parse 로는 동점이다.
const MICRO_PAIRS=[
  ['2026-01-01T09:00:00.123001+00:00','2026-01-01T09:00:00.123999+00:00'],
  ['2026-01-01T09:00:00.000001+00:00','2026-01-01T09:00:00.000002+00:00'],
  ['2026-01-01T09:00:00.999998+00:00','2026-01-01T09:00:00.999999+00:00'],
  ['2026-01-01T09:00:00.5+00:00','2026-01-01T09:00:00.500001+00:00'],
  ['2026-01-01T09:00:00+00:00','2026-01-01T09:00:00.000001+00:00'],
  ['2026-01-01T09:00:00.12+00:00','2026-01-01T09:00:00.120001+00:00'],
  ['2026-01-01T09:00:00.000001Z','2026-01-01T09:00:00.000002+00:00'],
  ['2026-01-01T18:00:00.000001+09:00','2026-01-01T09:00:00.000002+00:00'],
  ['2026-01-01 09:00:00.000001+00','2026-01-01 09:00:00.000002+00']
];

test('h-i) 같은 event_date 뉴스 9개 마이크로초·모양 쌍은 rows.news 입력 순서와 무관하게 updated_at desc(오래된 쪽 id 가 더 작음)',async()=>{
  assert.equal(MICRO_PAIRS.length,9);
  for(const [older,newer] of MICRO_PAIRS){
    assert.equal(Date.parse(older),Date.parse(newer));
    const oldRow=news(1,{updated_at:older});const newRow=news(2,{updated_at:newer});
    for(const input of [[oldRow,newRow],[newRow,oldRow]]){
      const items=await itemsOf(input);
      assert.deepEqual(items.map(x=>x.updated_at),[newer,older],`${older} < ${newer} 입력 ${input.map(x=>x.id.slice(-1)).join('→')}`);
    }
  }
});

test('h-ii) 같은 event_date·같은 시각(모양만 다름)이면 id asc 이고 입력 순서 A→B·B→A 결과가 같다',async()=>{
  const sameInstant=[
    ['2026-01-01T09:00:00+00:00','2026-01-01T09:00:00.000000+00:00'],
    ['2026-01-01T18:00:00+09:00','2026-01-01T09:00:00+00:00'],
    ['2026-01-01T09:00:00.123456+00:00','2026-01-01T09:00:00.123456+00:00']
  ];
  for(const [x,y] of sameInstant)for(const [first,second] of [[x,y],[y,x]]){
    const a=news(5,{updated_at:first});const b=news(6,{updated_at:second});
    // [b,a] 는 작은 id 가 입력상 뒤인 방향이다.
    for(const input of [[a,b],[b,a]]){
      const items=await itemsOf(input);
      assert.deepEqual(items.map(r=>r.id),[uid(5),uid(6)],`${first} = ${second}`);
    }
  }
});

test('h-iii) event_date desc · 날짜 없는 행(키 누락·undefined·null·빈 문자열)은 맨 뒤 · 그 안에서 updated_at desc 다음 id asc · 입력 순서 무관',async()=>{
  // 날짜 있는 행: updated_at 이 오래된 행이 event_date 는 더 늦다.
  const late=news(20,{event_date:'2026-12-12',updated_at:'2026-01-01T09:00:00+00:00'});
  const early=news(21,{event_date:'2026-12-11',updated_at:'2026-12-01T09:00:00.000001+00:00'});
  // 날짜 없는 행 네 모양. id 는 시각 순서와 반대로 줘서 id 만 보면 틀리게 한다.
  const missing=without(news(13,{updated_at:'2026-12-17T00:00:00.000003+00:00'}),'event_date');
  const undef=news(12,{event_date:undefined,updated_at:'2026-12-17T00:00:00.000002+00:00'});
  const nul=news(11,{event_date:null,updated_at:'2026-12-17T00:00:00+00:00'});
  const empty=news(10,{event_date:'',updated_at:'2026-12-17T09:00:00+09:00'}); // nul 과 같은 시각 → id asc 로 empty(10) 먼저
  assert.equal('event_date' in missing,false);
  const expected=[late,early,missing,undef,empty,nul].map(r=>r.id);
  const input=[nul,empty,early,undef,late,missing];
  for(const order of [input,[...input].reverse()]){
    const items=await itemsOf(order);
    assert.deepEqual(items.map(r=>r.id),expected);
  }
});

test('h-iv) updates 는 마이크로초까지 늦은 묶음 값을 고르고 같은 시각 다른 모양이면 묶음 순서와 무관하게 코드포인트가 큰 값',async()=>{
  const updatesOf=async rows=>{
    const {deps}=makeDeps({rows});
    const res=await buildDashboardResponse({id:'synthetic-user'},deps,NOW);
    assert.equal(res.status,200);
    assert.equal(isDashboardSnapshot(res.body),true);
    return res.body.updates;
  };
  const tx=t=>row('transaction',30,{updated_at:t});
  const nw=t=>news(31,{updated_at:t});
  const pt=t=>row('benefit',32,{title:'합성포인트A',category:'points',updated_at:t});
  const T1='2026-12-18T00:00:00.000001+00:00',T2='2026-12-18T00:00:00.000002+00:00';
  // 거래가 1마이크로초 늦다.
  let u=await updatesOf({transaction:[tx(T2)],news:[nw(T1)]});
  assert.equal(u.home,T2);assert.equal(u.finance,T2);assert.equal(u.news,T1);
  // 뉴스가 1마이크로초 늦다(포인트는 뉴스보다 1마이크로초 이르다).
  u=await updatesOf({transaction:[tx(T1)],news:[nw(T2)],points:[pt(T1)]});
  assert.equal(u.home,T2);assert.equal(u.journal,T2);assert.equal(u.finance,T1);assert.equal(u.benefits,T1);
  // 소수 0 생략 모양: '…:00+00:00' 이 '….000001+00:00' 보다 이르다.
  u=await updatesOf({transaction:[tx('2026-12-18T00:00:00+00:00')],news:[nw('2026-12-18T00:00:00.000001+00:00')]});
  assert.equal(u.home,'2026-12-18T00:00:00.000001+00:00');
  // 같은 밀리초 안에서 늦은 쪽 문자열이 코드포인트로는 더 작은 경우(오프셋 다름): 시각으로 골라야 한다.
  const LATER='2026-12-18T00:00:00.000002+00:00',EARLIER_BIG='2026-12-18T09:00:00.000001+09:00';
  assert.ok(EARLIER_BIG>LATER);assert.equal(Date.parse(EARLIER_BIG),Date.parse(LATER));
  u=await updatesOf({transaction:[tx(LATER)],news:[nw(EARLIER_BIG)]});
  assert.equal(u.home,LATER);
  u=await updatesOf({transaction:[tx(EARLIER_BIG)],news:[nw(LATER)],points:[pt(EARLIER_BIG)]});
  assert.equal(u.home,LATER);assert.equal(u.journal,LATER);
  // 같은 시각 다른 모양: 묶음 값을 서로 바꿔도 같은 문자열.
  const A='2026-12-18T09:00:00+09:00',B='2026-12-18T00:00:00+00:00';
  for(const [txT,newsT] of [[A,B],[B,A]]){
    u=await updatesOf({transaction:[tx(txT)],news:[nw(newsT)]});
    assert.equal(u.home,A,`거래 ${txT} · 뉴스 ${newsT}`);
  }
  for(const [ptT,newsT] of [[A,B],[B,A]]){
    u=await updatesOf({news:[nw(newsT)],points:[pt(ptT)]});
    assert.equal(u.journal,A,`포인트 ${ptT} · 뉴스 ${newsT}`);
  }
  // 하나만 있고 나머지 묶음이 비면(null) 그 값.
  u=await updatesOf({news:[nw(T1)]});
  assert.equal(u.home,T1);assert.equal(u.journal,T1);assert.equal(u.finance,null);assert.equal(u.benefits,null);
});

test('h-v) lib/dashboard-response.ts 는 compareTimeDesc 를 import 해 쓰고 localeCompare·Date.parse(b)-Date.parse(a) 가 없다',()=>{
  const src=readFileSync(new URL('../lib/dashboard-response.ts',import.meta.url),'utf8');
  assert.match(src,/import \{[^}]*\bcompareTimeDesc\b[^}]*\} from '\.\/dashboard-read\.ts'/);
  assert.ok((src.match(/compareTimeDesc\(/g)??[]).length>=2,'items 정렬과 newest 둘 다 compareTimeDesc 를 부른다');
  assert.ok(!src.includes('localeCompare'));
  assert.ok(!src.includes('Date.parse(b)-Date.parse(a)'));
  const readSrc=readFileSync(new URL('../lib/dashboard-read.ts',import.meta.url),'utf8');
  assert.ok(readSrc.includes('export const compareTimeDesc'));
});

test('lib/dashboard-response.ts 는 next/* · @/ 를 import 하지 않고 기존 순서 식을 쓴다',()=>{
  const src=readFileSync(new URL('../lib/dashboard-response.ts',import.meta.url),'utf8');
  assert.doesNotMatch(src,/from '(next\/|@\/)/);
  assert.ok(src.includes('annotateCardCancellations(mergeCardSmsTransactions('));
  assert.doesNotMatch(src,/function isDashboardRow/);
});
