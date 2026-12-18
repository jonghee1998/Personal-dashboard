import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readDashboardRows,readAllTransactions,isDashboardRow,DASHBOARD_PAGE_SIZE,DASHBOARD_MAX_TRANSACTION_PAGES} from '../lib/dashboard-read.ts';

// 가짜 값만 쓴다(실데이터 금지). id 는 고정 폭 소문자 hex(uuid 모양)라 문자열 '<' 순서가 숫자 순서와 같다.
const uid=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
const row=(kind,n,extra={})=>({id:uid(n),kind,external_id:'synthetic-'+kind+'-'+n,title:'합성가맹점A',status:'active',updated_at:'2026-01-01T00:00:00.000Z',metadata:{source_system:'synthetic'},event_date:null,amount:null,category:null,...extra});
const without=(obj,key)=>{const copy={...obj};delete copy[key];return copy;};
const ok=data=>({data,error:null});
const range=(from,count)=>Array.from({length:count},(_,i)=>from+i);
const txRows=(from,count,extra={})=>range(from,count).map(n=>row('transaction',n,extra));

const STAGES=['transaction','settlement','news','task','event','journal','subscriptions','points','applications'];
const GROUP_ARGS={settlement:['settlement'],news:['news'],task:['task'],event:['event'],journal:['journal'],subscriptions:['benefit','ai_subscription'],points:['benefit','points'],applications:['benefit','applications']};
const stageOf=(kind,category)=>kind==='benefit'?(category==='ai_subscription'?'subscriptions':category):kind;

// stage 별 응답을 바꿀 수 있는 가짜 deps. 지정하지 않은 묶음은 [] 를 돌려준다.
function makeDeps({groups={},page}={}){
  const groupCalls=[];const pageCalls=[];
  return {groupCalls,pageCalls,deps:{
    async readGroup(...args){groupCalls.push(args);const stage=stageOf(...args);const r=groups[stage];return typeof r==='function'?r():r??ok([]);},
    async readTransactionPage(after){pageCalls.push(after);return page?page(after,pageCalls.length):ok([]);}
  }};
}
// 정상 거래 원본: after 보다 큰 id 를 500개씩 돌려준다.
function pager(total){
  const all=txRows(1,total);
  return after=>ok(all.filter(r=>after===null||r.id>after).slice(0,DASHBOARD_PAGE_SIZE));
}
// 첫 페이지는 정상 500행, 두 번째 페이지는 bad.
const secondPage=bad=>(after,call)=>call===1?ok(txRows(1,500)):bad(after);

// 행 모양 이상(이 행들은 isDashboardRow 도 false 여야 한다).
const badRows=kind=>[
  ['행 null',null],['행 배열',[row(kind,1)]],['행 문자열','synthetic-row'],
  ['id 없음',without(row(kind,1),'id')],['id 빈 문자열',row(kind,1,{id:''})],['id 숫자',row(kind,1,{id:1})],
  ['kind 없음',without(row(kind,1),'kind')],
  ['external_id 숫자',row(kind,1,{external_id:7})],['external_id 없음',without(row(kind,1),'external_id')],
  ['title 숫자',row(kind,1,{title:7})],['title 없음',without(row(kind,1),'title')],
  ['status 없음',without(row(kind,1),'status')],
  ['updated_at null',row(kind,1,{updated_at:null})],['updated_at undefined',row(kind,1,{updated_at:undefined})],
  ['updated_at 숫자',row(kind,1,{updated_at:1767225600000})],['updated_at 객체',row(kind,1,{updated_at:{}})],
  ['updated_at 빈 문자열',row(kind,1,{updated_at:''})],['updated_at invalid',row(kind,1,{updated_at:'invalid'})],
  ['event_date 숫자',row(kind,1,{event_date:20260101})],['event_date 객체',row(kind,1,{event_date:{}})],
  ['amount 문자열',row(kind,1,{amount:'1000'})],['amount NaN',row(kind,1,{amount:NaN})],['amount Infinity',row(kind,1,{amount:Infinity})],['amount 객체',row(kind,1,{amount:{}})],
  ['category 숫자',row(kind,1,{category:3})],
  ['metadata null',row(kind,1,{metadata:null})],['metadata undefined',row(kind,1,{metadata:undefined})],['metadata 없음',without(row(kind,1),'metadata')],
  ['metadata 배열',row(kind,1,{metadata:[]})],['metadata 문자열',row(kind,1,{metadata:'synthetic'})],['metadata 숫자',row(kind,1,{metadata:1})]
];

test('1) 9개 묶음이 모두 [] 면 ok:true 이고 readGroup 인자가 route 와 같다',async()=>{
  const {deps,groupCalls,pageCalls}=makeDeps();
  const result=await readDashboardRows(deps);
  assert.equal(result.ok,true);
  const keys=['transactions','settlements','news','task','event','journal','subscriptions','points','applications'];
  for(const key of keys)assert.deepEqual(result[key],[],key);
  assert.deepEqual(Object.keys(result).sort(),['ok',...keys].sort());
  assert.deepEqual(groupCalls,[['settlement'],['news'],['task'],['event'],['journal'],['benefit','ai_subscription'],['benefit','points'],['benefit','applications']]);
  assert.deepEqual(pageCalls,[null]);
});

test('2) 묶음 data 가 null·undefined·객체·문자열이면 그 묶음 stage 로 ok:false',async()=>{
  for(const stage of STAGES)for(const data of [null,undefined,{},'x']){
    const response={data,error:null};
    const {deps}=makeDeps(stage==='transaction'?{page:()=>response}:{groups:{[stage]:response}});
    const result=await readDashboardRows(deps);
    assert.equal(result.ok,false,stage+' '+String(data));
    assert.equal(result.stage,stage);
  }
});

test('3) 묶음 error 가 있으면 ok:false 이고 stage 가 그 묶음',async()=>{
  for(const stage of STAGES){
    const response={data:[],error:{message:'synthetic-db-error'}};
    const {deps}=makeDeps(stage==='transaction'?{page:()=>response}:{groups:{[stage]:response}});
    const result=await readDashboardRows(deps);
    assert.equal(result.ok,false);assert.equal(result.stage,stage);
    // 거래 경로는 readAllTransactions 가 Error 로 감싸고 원래 error 를 cause 에 둔다.
    assert.deepEqual(stage==='transaction'?result.error.cause:result.error,{message:'synthetic-db-error'});
  }
});

test('4) 묶음 행 모양 이상은 필드별로 ok:false, isDashboardRow 도 false',async()=>{
  for(const [label,bad] of badRows('news')){
    assert.equal(isDashboardRow(bad),false,label);
    const {deps}=makeDeps({groups:{news:ok([bad])}});
    const result=await readDashboardRows(deps);
    assert.equal(result.ok,false,label);assert.equal(result.stage,'news',label);
  }
  // 다른 kind: 모양은 맞지만 요청한 kind 와 다르다.
  assert.equal(isDashboardRow(row('event',1)),true);
  for(const stage of ['news','subscriptions']){
    const {deps}=makeDeps({groups:{[stage]:ok([row('event',1)])}});
    const result=await readDashboardRows(deps);
    assert.equal(result.ok,false);assert.equal(result.stage,stage);
  }
  // 정상 2행 + 이상 1행이 섞여도 정상 행만 골라 쓰지 않는다.
  const mixed=makeDeps({groups:{task:ok([row('task',1),row('task',2),row('task',3,{metadata:null})])}});
  const mixedResult=await readDashboardRows(mixed.deps);
  assert.equal(mixedResult.ok,false);assert.equal(mixedResult.stage,'task');
  assert.equal('task' in mixedResult,false);
  // event_date·amount·category null, metadata {} 인 정상 행.
  const good=row('news',1,{event_date:null,amount:null,category:null,metadata:{}});
  assert.equal(isDashboardRow(good),true);
  assert.equal(isDashboardRow(row('news',2,{event_date:'2026-01-01',amount:1000.5,category:'synthetic',description:null})),true);
  const goodResult=await readDashboardRows(makeDeps({groups:{news:ok([good])}}).deps);
  assert.equal(goodResult.ok,true);assert.deepEqual(goodResult.news,[good]);
  // 직접 단언(완료 기준).
  assert.equal(isDashboardRow(row('news',1,{metadata:null})),false);
  assert.equal(isDashboardRow(row('news',1,{updated_at:'invalid'})),false);
  assert.equal(isDashboardRow(row('news',1,{metadata:{},updated_at:'2026-01-01T09:00:00+09:00'})),true);
});

test('5) 묶음 501행은 ok:false, 500행은 ok:true',async()=>{
  const rows=n=>range(1,n).map(i=>row('benefit',i,{category:'points'}));
  const over=await readDashboardRows(makeDeps({groups:{points:ok(rows(501))}}).deps);
  assert.equal(over.ok,false);assert.equal(over.stage,'points');
  const full=await readDashboardRows(makeDeps({groups:{points:ok(rows(500))}}).deps);
  assert.equal(full.ok,true);assert.equal(full.points.length,500);
});

test('6) readGroup·readTransactionPage 가 throw/reject 해도 예외 없이 ok:false',async()=>{
  const boom=new Error('synthetic-throw');
  for(const stage of Object.keys(GROUP_ARGS)){
    const thrower={...makeDeps().deps,readGroup(...args){if(stageOf(...args)===stage)throw boom;return Promise.resolve(ok([]));}};
    const r1=await readDashboardRows(thrower);
    assert.equal(r1.ok,false);assert.equal(r1.stage,stage);assert.equal(r1.error,boom);
    const r2=await readDashboardRows(makeDeps({groups:{[stage]:()=>Promise.reject(boom)}}).deps);
    assert.equal(r2.ok,false);assert.equal(r2.stage,stage);
  }
  const syncThrow={...makeDeps().deps,readTransactionPage(){throw boom;}};
  const r3=await readDashboardRows(syncThrow);
  assert.equal(r3.ok,false);assert.equal(r3.stage,'transaction');
  const r4=await readDashboardRows(makeDeps({page:()=>Promise.reject(boom)}).deps);
  assert.equal(r4.ok,false);assert.equal(r4.stage,'transaction');
});

test('7) 거래 499·500·501·1000·1001건을 빠짐없이 읽고 호출 횟수가 1·2·2·3·3',async()=>{
  for(const [total,calls] of [[499,1],[500,2],[501,2],[1000,3],[1001,3]]){
    const afters=[];const source=pager(total);
    const result=await readAllTransactions(after=>{afters.push(after);return Promise.resolve(source(after));});
    assert.equal(result.error,null);
    assert.equal(result.data.length,total,String(total));
    const ids=result.data.map(r=>r.id);
    assert.equal(new Set(ids).size,total);
    assert.deepEqual([...ids].sort(),range(1,total).map(uid));
    assert.equal(afters.length,calls,String(total));
    assert.equal(afters[0],null);
    if(calls>1)assert.equal(afters[1],uid(500));
  }
});

test('8) 거래 페이지 실패는 첫 페이지·두 번째 페이지 모두 부분 결과 없이 실패',async()=>{
  const boom=new Error('synthetic-throw');
  const bads=[
    ['data null',()=>({data:null,error:null})],['data undefined',()=>({data:undefined,error:null})],
    ['data 객체',()=>({data:{},error:null})],['data 문자열',()=>({data:'x',error:null})],
    ['error',()=>({data:[],error:{message:'synthetic-db-error'}})],
    ['updated_at 숫자',after=>ok([row('transaction',after?501:1,{updated_at:1})])],
    ['updated_at invalid',after=>ok([row('transaction',after?501:1,{updated_at:'invalid'})])],
    ['metadata null',after=>ok([row('transaction',after?501:1,{metadata:null})])],
    ['kind 다른 행',after=>ok([row('news',after?501:1)])],
    ['501행',after=>ok(txRows(after?501:1,501))],
    ['throw',()=>{throw boom;}],
    ['reject',()=>Promise.reject(boom)]
  ];
  for(const [label,bad] of bads)for(const [where,page] of [['첫 페이지',bad],['두 번째 페이지',secondPage(bad)]]){
    let calls=0;
    const result=await readAllTransactions(after=>{calls++;return page(after,calls);});
    assert.equal(result.data,null,label+' '+where);
    assert.ok(result.error instanceof Error,label+' '+where);
    const rows=await readDashboardRows(makeDeps({page}).deps);
    assert.equal(rows.ok,false,label+' '+where);
    assert.equal(rows.stage,'transaction',label+' '+where);
    assert.equal('transactions' in rows,false);
  }
});

test('9) 같은 500행 페이지를 반복하면 실패하고 호출은 2번 이하',async()=>{
  let calls=0;const same=txRows(1,500);
  const result=await readAllTransactions(()=>{calls++;return Promise.resolve(ok(same));});
  assert.equal(result.data,null);assert.ok(result.error instanceof Error);
  assert.ok(calls<=2,'calls='+calls);
});

test('10) id 순서·중복 이상은 각각 실패, 올바른 마지막 짧은 페이지는 성공',async()=>{
  const run=pages=>{let i=0;return readAllTransactions(()=>Promise.resolve(ok(pages[i++]??[])));};
  const first=txRows(1,500);
  const swapped=[...first];[swapped[10],swapped[11]]=[swapped[11],swapped[10]];
  const cases=[
    ['페이지 안 중복',[[row('transaction',1),row('transaction',2),row('transaction',2)]]],
    ['페이지 안 중복(500행)',[[...txRows(1,499),row('transaction',499)]]],
    ['페이지 간 중복',[first,[row('transaction',500),...txRows(501,2)]]],
    ['페이지 안 역순',[swapped]],
    ['페이지 안 역순(짧은 페이지)',[[row('transaction',2),row('transaction',1)]]],
    ['페이지 간 역행',[first,txRows(400,3)]],
    ['두 번째 첫 id 가 after 와 같음',[first,[row('transaction',500)]]],
    ['마지막 짧은 페이지 역행',[first,txRows(501,500),[row('transaction',600),...txRows(1001,2)]]]
  ];
  for(const [label,pages] of cases){
    const result=await run(pages);
    assert.equal(result.data,null,label);assert.ok(result.error instanceof Error,label);
  }
  const good=await run([first,txRows(501,500),txRows(1001,3)]);
  assert.equal(good.error,null);assert.equal(good.data.length,1003);
});

test('11) 끝없이 새 500행을 주면 최대 페이지 수+1 번 이하로 호출하고 실패',async()=>{
  let calls=0;
  const result=await readAllTransactions(()=>{const from=calls*500+1;calls++;return Promise.resolve(ok(txRows(from,500)));});
  assert.equal(result.data,null);assert.ok(result.error instanceof Error);
  assert.ok(calls<=DASHBOARD_MAX_TRANSACTION_PAGES+1,'calls='+calls);
  assert.ok(calls>=DASHBOARD_MAX_TRANSACTION_PAGES,'calls='+calls);
  assert.equal(DASHBOARD_PAGE_SIZE,500);assert.equal(DASHBOARD_MAX_TRANSACTION_PAGES,200);
});

test('12) 거래는 updated_at desc, 같으면 id asc 로 정렬하고 updated_at null 은 모양 실패',async()=>{
  const rows=[
    row('transaction',1,{updated_at:'2026-01-01T00:00:00.000Z'}),
    row('transaction',2,{updated_at:'2026-01-03T00:00:00.000Z'}),
    row('transaction',3,{updated_at:'2026-01-02T00:00:00.000Z'}),
    row('transaction',4,{updated_at:'2026-01-03T00:00:00.000Z'}),
    row('transaction',5,{updated_at:'2026-01-04T00:00:00.000Z'})
  ];
  const result=await readAllTransactions(()=>Promise.resolve(ok(rows)));
  assert.deepEqual(result.data.map(r=>r.id),[uid(5),uid(2),uid(4),uid(3),uid(1)]);
  const viaRows=await readDashboardRows(makeDeps({page:()=>ok(rows)}).deps);
  assert.equal(viaRows.ok,true);
  assert.deepEqual(viaRows.transactions.map(r=>r.id),[uid(5),uid(2),uid(4),uid(3),uid(1)]);
  const withNull=await readDashboardRows(makeDeps({page:()=>ok([...rows,row('transaction',6,{updated_at:null})])}).deps);
  assert.equal(withNull.ok,false);assert.equal(withNull.stage,'transaction');
});

// 기준 정렬: 같은 모양(마이크로초 6자리·+00:00 고정) 문자열은 바이트 순서 = 시각 순서다.
const byteSort=rows=>[...rows].sort((a,b)=>(b.updated_at<a.updated_at?-1:b.updated_at>a.updated_at?1:0)||(a.id<b.id?-1:a.id>b.id?1:0));

test('12-1) 같은 밀리초 안의 마이크로초 차이도 updated_at desc 로 가르고, 입력 순서와 무관하다',async()=>{
  // PostgREST timestamptz 모양. Date.parse 로는 각 쌍이 동점이 된다.
  // PostgreSQL 은 소수 끝 0 을 생략하므로('…:00+00:00', '….5+00:00') 자릿수가 다른 쌍도 넣는다
  // (이 쌍들은 문자열 비교(localeCompare 등)로는 순서가 뒤집힌다. 응답 조립도 같은 compareTimeDesc 를 쓴다).
  const pairs=[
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
  for(const [older,newer] of pairs){
    assert.equal(Date.parse(older),Date.parse(newer),'Date.parse 로는 동점인 쌍이어야 회귀 테스트가 된다');
    // 더 오래된 행에 더 작은 id 를 줘서, 동점 처리(id asc)라면 오래된 행이 먼저 나오게 만든다.
    const oldRow=row('transaction',1,{updated_at:older});const newRow=row('transaction',2,{updated_at:newer});
    for(const input of [[oldRow,newRow],[newRow,oldRow]]){
      const sorted=input[0].id<input[1].id?input:[input[1],input[0]]; // 페이지는 id asc 로 온다
      const result=await readAllTransactions(()=>Promise.resolve(ok(sorted)));
      assert.deepEqual(result.data.map(r=>r.updated_at),[newer,older],`${older} < ${newer}`);
      const viaRows=await readDashboardRows(makeDeps({page:()=>ok(sorted)}).deps);
      assert.deepEqual(viaRows.transactions.map(r=>r.updated_at),[newer,older]);
    }
  }
  // 같은 시각(모양만 다름: 소수 0 생략·Z·다른 오프셋)이면 동점이라 id asc. A→B, B→A 입력 모두.
  const sameInstant=[
    ['2026-01-01T09:00:00.123456+00:00','2026-01-01T09:00:00.123456+00:00'],
    ['2026-01-01T09:00:00+00:00','2026-01-01T09:00:00.000000+00:00'],
    ['2026-01-01T09:00:00.5+00:00','2026-01-01T09:00:00.500000Z'],
    ['2026-01-01T18:00:00.000007+09:00','2026-01-01T09:00:00.000007+00:00']
  ];
  for(const [x,y] of sameInstant)for(const [first,second] of [[x,y],[y,x]]){
    const tie=await readAllTransactions(()=>Promise.resolve(ok([row('transaction',3,{updated_at:first}),row('transaction',4,{updated_at:second})])));
    assert.deepEqual(tie.data.map(r=>r.id),[uid(3),uid(4)],`${first} = ${second}`);
  }
});

test('12-2) 여러 페이지에 걸친 마이크로초 시각 거래가 시각 desc·id asc 로 정렬된다',async()=>{
  // 1001행(3페이지). 같은 초·같은 밀리초 안에서 마이크로초만 다른 값과 완전 동점을 섞는다.
  const micro=n=>String((n*7919)%1000).padStart(3,'0')+String((n*31)%1000).padStart(3,'0');
  const all=range(1,1001).map(n=>row('transaction',n,{updated_at:`2026-01-0${1+(n%3)}T09:00:0${n%2}.${n%5===0?'123456':micro(n)}+00:00`}));
  const result=await readAllTransactions(after=>Promise.resolve(ok(all.filter(r=>after===null||r.id>after).slice(0,DASHBOARD_PAGE_SIZE))));
  assert.equal(result.data.length,1001);
  assert.deepEqual(result.data.map(r=>r.id),byteSort(all).map(r=>r.id));
  // 같은 시각을 소수 0 생략 모양으로 바꿔도(PostgreSQL 출력) 순서는 같다.
  const trimmed=all.map(r=>({...r,updated_at:r.updated_at.replace(/\.?0+\+00:00$/,'+00:00')}));
  const trimmedResult=await readAllTransactions(after=>Promise.resolve(ok(trimmed.filter(r=>after===null||r.id>after).slice(0,DASHBOARD_PAGE_SIZE))));
  assert.deepEqual(trimmedResult.data.map(r=>r.id),byteSort(all).map(r=>r.id));
});

// 요청 조건 검사용: stage 별 kind·category 와 그 stage 를 읽게 하는 deps.
const STAGE_KIND={transaction:'transaction',settlement:'settlement',news:'news',task:'task',event:'event',journal:'journal',subscriptions:'benefit',points:'benefit',applications:'benefit'};
const STAGE_CATEGORY={subscriptions:'ai_subscription',points:'points',applications:null};
const goodRow=(stage,n)=>row(STAGE_KIND[stage],n,STAGE_CATEGORY[stage]===undefined?{}:{category:STAGE_CATEGORY[stage]});
const depsFor=(stage,data)=>stage==='transaction'?makeDeps({page:()=>ok(data)}):makeDeps({groups:{[stage]:ok(data)}});
const noCategory=r=>{const c={...r};delete c.category;return c;};

test('12-3) 9개 stage 모두 status archived·deleted 행이 섞이면 그 stage 실패',async()=>{
  for(const stage of STAGES)for(const status of ['archived','deleted']){
    const bad={...goodRow(stage,3),status};
    const data=[goodRow(stage,1),goodRow(stage,2),bad];
    const result=await readDashboardRows(depsFor(stage,data).deps);
    assert.equal(result.ok,false,stage+' '+status);assert.equal(result.stage,stage,stage+' '+status);
    assert.equal(result.error.message,'row outside request');
  }
  // 거래 두 번째 페이지, id 순서까지 어긋난 archived 행도 status 검사가 먼저라 같은 실패.
  for(const status of ['archived','deleted']){
    const result=await readDashboardRows(makeDeps({page:secondPage(()=>ok([row('transaction',501,{status}),...txRows(502,2)]))}).deps);
    assert.equal(result.ok,false);assert.equal(result.stage,'transaction');
    assert.equal(result.error.message,'row outside request');
    const out=await readDashboardRows(makeDeps({page:secondPage(()=>ok([row('transaction',3,{status})]))}).deps);
    assert.equal(out.ok,false);assert.equal(out.stage,'transaction');
    assert.equal(out.error.message,'row outside request');
  }
});

test('13) points·subscriptions·applications 묶음에 요청 분류와 다른 category 행이 섞이면 그 stage 실패',async()=>{
  const cases=[
    ['points',[['ai_subscription',{category:'ai_subscription'}],['null',{category:null}],['키 누락',null],['undefined',{category:undefined}]]],
    ['subscriptions',[['points',{category:'points'}],['null',{category:null}],['키 누락',null],['undefined',{category:undefined}]]],
    ['applications',[['points',{category:'points'}],['ai_subscription',{category:'ai_subscription'}],['키 누락',null],['undefined',{category:undefined}],['숫자 3',{category:3}]]]
  ];
  for(const [stage,bads] of cases)for(const [label,extra] of bads){
    const base=row('benefit',3);
    const bad=extra===null?noCategory(base):{...base,...extra};
    const result=await readDashboardRows(depsFor(stage,[goodRow(stage,1),goodRow(stage,2),bad]).deps);
    assert.equal(result.ok,false,stage+' '+label);assert.equal(result.stage,stage,stage+' '+label);
    // 숫자 category 는 모양 검사(isDashboardRow)에서 먼저 걸린다. 그 밖에는 요청 조건 위반.
    assert.equal(result.error.message,label==='숫자 3'?'invalid row':'row outside request');
    assert.equal('points' in result,false);
  }
});

test('15) 정상 행은 성공: 분류·상태 경계(완전 일치, 일반 묶음 category 미검사)',async()=>{
  const subs=await readDashboardRows(depsFor('subscriptions',[row('benefit',1,{category:'ai_subscription'}),row('benefit',2,{category:'ai_subscription'})]).deps);
  assert.equal(subs.ok,true);assert.equal(subs.subscriptions.length,2);
  for(const extra of [{category:null},{category:'합성분류A'},{category:''}]){
    const r=await readDashboardRows(depsFor('applications',[row('benefit',1,extra)]).deps);
    assert.equal(r.ok,true,JSON.stringify(extra));assert.equal(r.applications.length,1);
  }
  for(const status of ['Archived','Deleted','done','pending','active']){
    for(const stage of STAGES){
      const r=await readDashboardRows(depsFor(stage,[{...goodRow(stage,1),status}]).deps);
      assert.equal(r.ok,true,stage+' '+status);
    }
  }
  const newsOther=await readDashboardRows(depsFor('news',[row('news',1,{category:'합성분류A'})]).deps);
  assert.equal(newsOther.ok,true);
  const newsMissing=await readDashboardRows(depsFor('news',[noCategory(row('news',1))]).deps);
  assert.equal(newsMissing.ok,true);
  const txMissing=await readDashboardRows(depsFor('transaction',[noCategory(row('transaction',1))]).deps);
  assert.equal(txMissing.ok,true);
});

test('isDashboardRow 본문에는 status 규칙(archived)이 없다',()=>{
  const src=readFileSync(new URL('../lib/dashboard-read.ts',import.meta.url),'utf8');
  const start=src.indexOf('export function isDashboardRow');
  const end=src.indexOf('\n}\n',start);
  assert.ok(start>=0&&end>start);
  assert.equal(src.slice(start,end).includes('archived'),false);
  assert.equal(isDashboardRow(row('news',1,{status:'archived'})),true);
});

test('dashboard-read 는 next/·@/ 를 import 하지 않는다',()=>{
  const src=readFileSync(new URL('../lib/dashboard-read.ts',import.meta.url),'utf8');
  assert.doesNotMatch(src,/from '(next\/|@\/)/);
});
