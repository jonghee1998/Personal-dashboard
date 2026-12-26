import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {handleIngest,buildRowsV2,readAllPages,normalizeSourceId,INGEST_PAGE_SIZE} from '../lib/ingest-service.ts';
import {parseIngestV2} from '../lib/ingest-v2.ts';
import {strongTransactionKey} from '../lib/transaction-reconciliation.ts';

const doc=readFileSync(new URL('../docs/INGEST_V2.md',import.meta.url),'utf8');
const example=name=>JSON.parse(new RegExp('<!-- example:'+name+' -->\\s*```json\\n([\\s\\S]*?)\\n```').exec(doc)[1]);

const USER='00000000-0000-4000-8000-0000000000aa';
const RUN='00000000-0000-4000-8000-000000000001';
const NOW=Date.parse('2026-01-02T00:00:00+09:00');
const clone=v=>structuredClone(v);

const baseMeta={environment:'production',is_synthetic:false,as_of:'2026-01-01T09:00:00+09:00',verified_at:'2026-01-01T09:05:00+09:00',run_id:RUN};
const txMeta=(id)=>({...baseMeta,source_system:'samsungcard',verification_source:'card_approval_ledger',source_record_id:id});
const strongMeta=(id)=>({...txMeta(id),account_key:'합성계좌A',billing_month:'2026-01',amount_basis:'purchase_approval',source_record_id_type:'provider'});
const tx=(n,extra={})=>({kind:'transaction',external_id:'txn-00000'+n,title:'합성가맹점'+'AB'[n-1],amount:1000*n,event_date:'2026-01-01',metadata:txMeta('apv-00000'+n),...extra});
const userMeta={...baseMeta,source_system:'user_confirmed',verification_source:'user_confirmed'};
const settlement=(extra={})=>({kind:'settlement',external_id:'settle-1',title:'친구A 정산',amount:5000,metadata:userMeta,...extra});
const task=(extra={})=>({kind:'task',external_id:'task-1',title:'합성할일A',metadata:{...baseMeta,source_system:'pickle_assistant_schedule',verification_source:'user_calendar'},...extra});

// 메모리 가짜 DB. commit 은 DB 함수 계약대로 expected·known 을 비교하고 행 JSON 에 있는 키만 갱신한다.
function fakeDb(initial=[]){
 let seq=0,clock=0;
 const stamp=()=>new Date(Date.UTC(2026,0,1,0,0,++clock)).toISOString();
 const rows=new Map();
 const put=r=>{const row={id:r.id??`00000000-0000-4000-8000-${String(++seq).padStart(12,'0')}`,user_id:USER,description:null,amount:null,currency:'KRW',status:'active',category:null,source:null,event_date:null,due_date:null,url:null,metadata:{},created_at:stamp(),...r,updated_at:r.updated_at??stamp()};rows.set(row.kind+':'+row.external_id,row);return row;};
 initial.forEach(put);
 const calls={readExisting:[],readCandidates:[],readRun:[],commit:[]};
 // 실행 기록(dashboard_sync_runs). 키: run_id|dataset|source_system
 const runs=new Map();
 const runKey=k=>k.run_id+'|'+k.dataset+'|'+k.source_system;
 const sameRun=(r,p)=>r.commit_source==='ingest_v2'&&r.status===p.status&&(r.error_code??null)===(p.error_code??null)&&r.expected_count===p.item_count&&r.payload_digest===p.payload_digest;
 const runSummary=r=>({run_id:r.run_id,dataset:r.dataset,source_system:r.source_system,status:r.status,accepted_count:r.accepted_count});
 const candidates=ids=>{const set=new Set(ids.map(normalizeSourceId));return [...rows.values()].filter(r=>r.kind==='transaction'&&r.status!=='archived'&&typeof r.metadata?.source_record_id==='string'&&set.has(normalizeSourceId(r.metadata.source_record_id)));};
 const deps={
  async readExisting(userId,ids){calls.readExisting.push({userId,ids});return {data:clone([...rows.values()].filter(r=>ids.includes(r.external_id))),error:null};},
  async readCandidates(userId,ids){calls.readCandidates.push({userId,ids});return {data:clone(candidates(ids)),error:null};},
  async readRun(userId,key){calls.readRun.push({userId,key});return {data:clone(runs.get(runKey(key))??null),error:null};},
  async commit(args){
   calls.commit.push(clone(args));
   // DB 함수 (c): 재전송 판정이 항목 상태 확인보다 먼저
   if(args.p_run){const r=runs.get(runKey(args.p_run));if(r)return {data:sameRun(r,args.p_run)?{ok:true,idempotent:true,items:[],upserted:0,run:runSummary(r)}:{ok:false,code:'RUN_ID_CONFLICT'},error:null};}
   for(const e of args.p_expected){const d=rows.get(e.kind+':'+e.external_id);if((d?.updated_at??null)!==e.updated_at)return {data:{ok:false,code:'CONCURRENT_CHANGE'},error:null};}
   if(args.p_source_ids.length){
    const now=candidates(args.p_source_ids).map(r=>r.id+'|'+r.updated_at).sort();
    const seen=args.p_known.map(k=>k.id+'|'+k.updated_at).sort();
    if(JSON.stringify(now)!==JSON.stringify(seen))return {data:{ok:false,code:'CONCURRENT_CHANGE'},error:null};
   }
   const items=args.p_rows.map(r=>{
    const prior=rows.get(r.kind+':'+r.external_id);
    const {id:_i,created_at:_c,updated_at:_u,user_id:_x,...fields}=r;
    const row=prior?put({...prior,...fields,updated_at:stamp()}):put(fields);
    return {id:row.id,kind:row.kind,external_id:row.external_id};
   });
   let run=null;
   if(args.p_run){const p=args.p_run;const r={user_id:USER,run_id:p.run_id,dataset:p.dataset,source_system:p.source_system,status:p.status,error_code:p.error_code,expected_count:p.item_count,payload_digest:p.payload_digest,commit_source:'ingest_v2',accepted_count:items.length};runs.set(runKey(p),r);run=runSummary(r);}
   return {data:{ok:true,idempotent:false,items,upserted:items.length,run},error:null};
  },
 };
 return {rows,calls,deps,put,stamp,runs,runKey};
}
const run=(body,db)=>handleIngest(body,USER,NOW,db.deps);
const commits=db=>db.calls.commit.length;

const V1_REMOVED={error:'v1 ingest removed',hint:'send version 2'};
// deps 의 모든 함수 호출을 세는 가짜(어떤 함수든 불리면 개수가 늘어난다).
function countingDeps(){
 const calls=[];
 const fn=name=>async(...args)=>{calls.push(name);return {data:null,error:null};};
 return {calls,deps:{readExisting:fn('readExisting'),readCandidates:fn('readCandidates'),readRun:fn('readRun'),commit:fn('commit')}};
}

test('version 없음(옛 v1 본문) → 410 v1 ingest removed, deps 호출 0회',async()=>{
 const {calls,deps}=countingDeps();
 const out=await handleIngest({items:[tx(1)]},USER,NOW,deps);
 assert.deepEqual(out,{kind:'response',status:410,body:V1_REMOVED,version:2});
 const withValidateOnly=await handleIngest({items:[tx(1)],validate_only:true},USER,NOW,deps);
 assert.equal(withValidateOnly.status,410);
 assert.deepEqual(calls,[]);
});

test('문자열 "2" → 410 v1 ingest removed, deps 호출 0회',async()=>{
 const {calls,deps}=countingDeps();
 const body=example('success');body.version='2';
 const out=await handleIngest(body,USER,NOW,deps);
 assert.deepEqual(out,{kind:'response',status:410,body:V1_REMOVED,version:2});
 assert.deepEqual(calls,[]);
});

test('숫자 2 가 아닌 version·배열·null·문자열 본문 → 410, deps 호출 0회',async()=>{
 const {calls,deps}=countingDeps();
 for(const body of [{version:1,items:[tx(1)]},{version:3},{version:null},[example('success')],null,'x',{}]){
  const out=await handleIngest(body,USER,NOW,deps);
  assert.equal(out.status,410,JSON.stringify(body));assert.deepEqual(out.body,V1_REMOVED);assert.equal(out.version,2);
 }
 assert.deepEqual(calls,[]);
});

// 정렬된 가짜 id 행: prefix + 4자리 번호(문자열 '<' 순서 = 번호 순서). SQL 계약대로 커서는 페이지 마지막 행 id.
const idPage=(prefix,n,from=0)=>Array.from({length:n},(_,i)=>({id:prefix+String(from+i).padStart(4,'0')}));
const lastId=rows=>rows[rows.length-1].id;

test('readAllPages: next_after 로 500·500·200 을 이어 읽음',async()=>{
 const p1=idPage('p1-',500),p2=idPage('p2-',500),p3=idPage('p3-',200);
 const pages={null:{rows:p1,next:lastId(p1)},[lastId(p1)]:{rows:p2,next:lastId(p2)},[lastId(p2)]:{rows:p3,next:null}};const afters=[];
 const r=await readAllPages(async after=>{afters.push(after);const p=pages[String(after)];return {data:{rows:p.rows,next_after:p.next},error:null};});
 assert.equal(r.error,null);assert.equal(r.data.length,1200);assert.deepEqual(afters,[null,'p1-0499','p2-0499']);
});

test('readAllPages: 한 페이지 200개여도 next_after 가 있으면 계속',async()=>{
 let calls=0;
 const p1=idPage('p1-',200),p2=idPage('p2-',200);
 const r=await readAllPages(async after=>{calls++;return {data:after===null?{rows:p1,next_after:lastId(p1)}:{rows:p2,next_after:null},error:null};});
 assert.equal(calls,2);assert.equal(r.error,null);assert.equal(r.data.length,400);
});

test('readAllPages [잘림]: 짧은 페이지(200행)·커서=마지막 id 면 행 개수로 끝내지 않고 다음 페이지까지 읽음',async()=>{
 const p1=idPage('a-',200),p2=idPage('b-',INGEST_PAGE_SIZE),p3=idPage('c-',1);const afters=[];
 const pages={null:{rows:p1,next:lastId(p1)},[lastId(p1)]:{rows:p2,next:lastId(p2)},[lastId(p2)]:{rows:p3,next:null}};
 const r=await readAllPages(async after=>{afters.push(after);const p=pages[String(after)];return {data:{rows:p.rows,next_after:p.next},error:null};});
 assert.equal(r.error,null);assert.deepEqual(afters,[null,'a-0199','b-0499']);
 assert.deepEqual(r.data,[...p1,...p2,...p3]);
});

test('readAllPages [잘림]: 500·500·200 이어읽기는 1200행을 페이지 순서대로 모으고 after 는 앞 페이지 마지막 id',async()=>{
 const p1=idPage('k-',INGEST_PAGE_SIZE,0),p2=idPage('k-',INGEST_PAGE_SIZE,500),p3=idPage('k-',200,1000);const afters=[];
 const pages={null:{rows:p1,next:lastId(p1)},[lastId(p1)]:{rows:p2,next:lastId(p2)},[lastId(p2)]:{rows:p3,next:null}};
 const r=await readAllPages(async after=>{afters.push(after);const p=pages[String(after)];return {data:{rows:p.rows,next_after:p.next},error:null};});
 assert.equal(r.error,null);assert.deepEqual(afters,[null,'k-0499','k-0999']);
 assert.equal(r.data.length,1200);assert.deepEqual(r.data.map(x=>x.id),idPage('k-',1200).map(x=>x.id));
});

test('readAllPages: 같은 next_after 반복 → repeated page cursor, 중간 페이지 오류 → error',async()=>{
 let calls=0;
 // 모든 페이지가 rows [{id:'same'}]·next_after 'same': 둘째 페이지에서 반복 커서(id 순서 검사보다 먼저)
 const loop=await readAllPages(async()=>{calls++;return {data:{rows:[{id:'same'}],next_after:'same'},error:null};});
 assert.equal(loop.data,null);assert.ok(loop.error instanceof Error);assert.equal(loop.error.message,'repeated page cursor');assert.equal(calls,2);
 const err={code:'PGRST301'};
 const mid=await readAllPages(async after=>after===null?{data:{rows:[{id:'x'}],next_after:'x'},error:null}:{data:null,error:err});
 assert.deepEqual(mid,{data:null,error:err});
});

test('normalizeSourceId: 결정 C 집합의 각 문자에서 trim() 과 같음',()=>{
 const set=[0x20,0x09,0x0a,0x0b,0x0c,0x0d,0xa0,0x1680,...Array.from({length:11},(_,i)=>0x2000+i),0x2028,0x2029,0x202f,0x205f,0x3000,0xfeff].map(c=>String.fromCharCode(c));
 assert.equal(set.length,25);
 for(const ch of set){
  const s=ch+ch+'apv'+ch+'9'+ch;
  assert.equal(normalizeSourceId(s),s.trim(),ch.charCodeAt(0).toString(16));
  assert.equal(normalizeSourceId(s),'apv'+ch+'9');
 }
 // U+200B(폭 없는 공백)은 집합 밖: trim() 처럼 지우지 않는다.
 const zw=String.fromCharCode(0x200b)+'apv'+String.fromCharCode(0x200b);
 assert.equal(normalizeSourceId(zw),zw);
 assert.equal(normalizeSourceId(zw),zw.trim());
});

// ---------------- v2 인수 테스트(docs/INGEST_V2.md ⑧) ----------------
const RUN2='00000000-0000-4000-8000-000000000003';
// items 로 v2 본문을 만든다. 항목 metadata.run_id 는 run.run_id 로 맞추고 manifest 는 다시 계산한다.
const v2=(items,over={})=>{
 const run={...example('success').run,...over};
 const its=items.map(x=>({...x,metadata:{...x.metadata,run_id:run.run_id}}));
 return {version:2,run,items:its,manifest:{item_count:its.length,amount_total:its.reduce((s,x)=>typeof x.amount==='number'?s+x.amount:s,0)}};
};
const later={...baseMeta,as_of:'2026-01-01T10:00:00+09:00',verified_at:'2026-01-01T10:05:00+09:00'};
const laterRun={run_id:RUN2,source_as_of:'2026-01-01T10:00:00+09:00',collected_at:'2026-01-01T10:10:00+09:00'};

test('v2 (가) docs success 예시 → 200, commit p_run·digest 가 parse 결과와 같음',async()=>{
 const db=fakeDb();const body=example('success');
 const parsed=parseIngestV2(clone(body),NOW);
 const out=await run(body,db);
 assert.equal(out.kind,'response');assert.equal(out.status,200);assert.equal(out.version,2);
 assert.deepEqual(Object.keys(out.body).sort(),['idempotent','items','run','upserted','version']);
 assert.equal(out.body.version,2);assert.equal(out.body.upserted,2);assert.equal(out.body.idempotent,false);assert.equal(out.body.items.length,2);
 assert.deepEqual(out.body.run,{run_id:body.run.run_id,dataset:'transactions',source_system:'samsungcard',status:'success',accepted_count:2});
 assert.equal(commits(db),1);
 const c=db.calls.commit[0];
 const r=parsed.run;
 assert.deepEqual(c.p_run,{run_id:r.run_id,dataset:r.dataset,source_system:r.source_system,status:r.status,error_code:r.error_code,item_count:parsed.manifest.item_count,payload_digest:parsed.payloadDigest,source_as_of:r.source_as_of,collected_at:r.collected_at});
 assert.match(c.p_run.payload_digest,/^[0-9a-f]{64}$/);
 assert.equal(c.p_user,USER);assert.equal(c.p_rows.length,2);
 assert.deepEqual(c.p_expected.map(e=>e.updated_at),[null,null]);
 // 기본값으로 채운 키(currency·status)는 행 JSON 에 넣지 않는다
 for(const row of c.p_rows){assert.ok(!('currency' in row));assert.ok(!('status' in row));assert.equal(row.user_id,USER);}
 assert.deepEqual(db.calls.readRun.map(x=>x.key),[{run_id:r.run_id,dataset:'transactions',source_system:'samsungcard'}]);
});

test('v2 failed 예시 → 200, commit p_rows [] (항목 검사 없음)',async()=>{
 const db=fakeDb();const body=example('failed');
 const out=await run(body,db);
 assert.equal(out.status,200);assert.equal(out.body.version,2);assert.equal(out.body.upserted,0);assert.deepEqual(out.body.items,[]);
 assert.equal(out.body.run.status,'failed');
 assert.equal(commits(db),1);
 const c=db.calls.commit[0];
 assert.deepEqual(c.p_rows,[]);assert.deepEqual(c.p_expected,[]);assert.deepEqual(c.p_source_ids,[]);
 assert.equal(c.p_run.status,'failed');assert.equal(c.p_run.error_code,'SOURCE_TIMEOUT');assert.equal(c.p_run.item_count,0);
 assert.equal(db.calls.readExisting.length+db.calls.readCandidates.length,0);
});

test('v2 규칙 위반 422(형식·항목), DB 호출 0회',async()=>{
 const db=fakeDb();
 const bad=example('success');bad.extra=1;
 const a=await run(bad,db);
 assert.equal(a.status,422);assert.equal(a.version,2);assert.equal(a.body.error,'Ingest v2 validation failed');
 assert.ok(a.body.violations.every(v=>v.code==='INVALID_FORMAT'));
 const item=example('success');item.items[0].metadata.environment='demo';
 const b=await run(item,db);
 assert.equal(b.status,422);assert.equal(b.body.error,'Ingest v2 validation failed');
 assert.ok(b.body.violations.some(v=>v.code==='ENVIRONMENT_REQUIRED'&&v.index===0));
 assert.equal(db.calls.readRun.length+db.calls.readExisting.length+commits(db),0);
});

test('v2 (마) 성공 → 뒤 실행이 같은 항목 변경 → 원본 재요청 → 200·items []·upserted 0·idempotent, commit 0회',async()=>{
 const db=fakeDb();const original=example('success');
 assert.equal((await run(clone(original),db)).status,200);
 const next=v2([tx(1,{title:'합성가맹점C',metadata:{...txMeta('apv-000001'),...later}})],laterRun);
 const second=await run(next,db);
 assert.equal(second.status,200,JSON.stringify(second.body));
 const row=db.rows.get('transaction:txn-000001');
 assert.equal(row.title,'합성가맹점C');assert.equal(row.metadata.as_of,later.as_of);
 const before=commits(db);
 const again=await run(clone(original),db);
 assert.equal(again.status,200);
 assert.deepEqual(again.body,{version:2,upserted:0,items:[],run:{run_id:original.run.run_id,dataset:'transactions',source_system:'samsungcard',status:'success',accepted_count:2},idempotent:true});
 assert.equal(commits(db),before);
 assert.equal(db.rows.get('transaction:txn-000001').title,'합성가맹점C');
});

test('v2 재전송: 다른 digest → 409 RUN_ID_CONFLICT, commit 0회',async()=>{
 const db=fakeDb();
 assert.equal((await run(example('success'),db)).status,200);
 const changed=example('success');changed.items[0].title='합성가맹점Z';
 const out=await run(changed,db);
 assert.deepEqual(out,{kind:'response',status:409,body:{error:'Run id conflict',code:'RUN_ID_CONFLICT'},version:2});
 assert.equal(commits(db),1);
});

test("v2 commit_source 'report' 기록과 키 겹침 → 409 RUN_ID_CONFLICT",async()=>{
 const db=fakeDb();const body=example('success');const parsed=parseIngestV2(clone(body),NOW);
 db.runs.set(db.runKey(body.run),{run_id:body.run.run_id,dataset:'transactions',source_system:'samsungcard',status:'success',error_code:null,expected_count:2,payload_digest:parsed.payloadDigest,commit_source:'report',accepted_count:2});
 const out=await run(body,db);
 assert.equal(out.status,409);assert.equal(out.body.code,'RUN_ID_CONFLICT');
 assert.equal(commits(db)+db.calls.readExisting.length,0);
});

test('v2 (사) 첫 readRun 없음 → STALE_REPLAY → 두 번째 readRun 에 같은 실행 기록 → 200 idempotent',async()=>{
 const body=example('success');const parsed=parseIngestV2(clone(body),NOW);
 const db=fakeDb([{...tx(1),metadata:{...txMeta('apv-000001'),...later}}]);
 const record={run_id:body.run.run_id,dataset:'transactions',source_system:'samsungcard',status:'success',error_code:null,expected_count:2,payload_digest:parsed.payloadDigest,commit_source:'ingest_v2',accepted_count:2};
 let n=0;db.deps.readRun=async()=>(++n===1?{data:null,error:null}:{data:record,error:null});
 const out=await run(body,db);
 assert.equal(n,2);
 assert.equal(out.status,200);assert.equal(out.body.idempotent,true);assert.deepEqual(out.body.items,[]);assert.equal(out.body.upserted,0);
 assert.equal(commits(db),0);
 // 두 번째 조회에도 기록이 없으면 항목 충돌 409 그대로
 const db2=fakeDb([{...tx(1),metadata:{...txMeta('apv-000001'),...later}}]);
 const out2=await run(example('success'),db2);
 assert.equal(out2.status,409);assert.equal(out2.version,2);
 assert.deepEqual(out2.body.violations,[{index:0,code:'STALE_REPLAY',field:'metadata.as_of'}]);
 assert.equal(db2.calls.readRun.length,2);assert.equal(commits(db2),0);
});

test('v2 (바) 기존 거래 메모 보존, status 생략 시 행 JSON 에 status 없음·기존 상태 유지',async()=>{
 const db=fakeDb([{...tx(1),status:'pending',metadata:{...txMeta('apv-000001'),memo:'기존 메모'}}]);
 const body=example('success');body.items[0].metadata.memo='다른 메모';
 const out=await run(body,db);
 assert.equal(out.status,200);
 const [row]=db.calls.commit[0].p_rows;
 assert.ok(!('status' in row));assert.equal(row.metadata.memo,'기존 메모');
 const stored=db.rows.get('transaction:txn-000001');
 assert.equal(stored.status,'pending');assert.equal(stored.metadata.memo,'기존 메모');
});

test('v2 (바) 완료 체크한 거래가 다시 들어와도 체크(켬·끔)가 남고, 체크한 적 없으면 칸이 없다',async()=>{
 for(const [label,own] of [['켬',{memo_done:true}],['끔',{memo_done:false}],['없음',{}]])for(const status of [{},{status:'active'}]){
  const db=fakeDb([{...tx(1),metadata:{...txMeta('apv-000001'),memo:'친구A 정산',...own}}]);
  const out=await run(v2([tx(1,status)]),db);
  assert.equal(out.status,200,JSON.stringify(out.body));
  const {metadata}=db.rows.get('transaction:txn-000001');
  assert.equal(metadata.memo,'친구A 정산',label);assert.equal(metadata.memo_done,own.memo_done,label);
 }
});

test('v2 (바) deleted 요청 → archived + 업무 필드 유지 + dashboard_deleted true, 요청에 없던 metadata 키·memo 유지',async()=>{
 const db=fakeDb([{...tx(1),description:'기존 설명',metadata:{...strongMeta('apv-000001'),memo:'기존 메모',dashboard_deleted:false}}]);
 const item={kind:'transaction',external_id:'txn-000001',title:'합성가맹점Z',amount:1,event_date:'2026-01-01',status:'deleted',metadata:{...txMeta('apv-000001'),deletion_reason:'사용자 확인'}};
 const out=await run(v2([item]),db);
 assert.equal(out.status,200,JSON.stringify(out.body));
 const [row]=db.calls.commit[0].p_rows;
 assert.equal(row.status,'archived');assert.equal(row.title,'합성가맹점A');assert.equal(row.amount,1000);assert.equal(row.description,'기존 설명');
 assert.ok(!('id' in row)&&!('created_at' in row)&&!('updated_at' in row));
 const stored=db.rows.get('transaction:txn-000001');
 assert.equal(stored.status,'archived');assert.equal(stored.title,'합성가맹점A');
 assert.equal(stored.metadata.account_key,'합성계좌A');assert.equal(stored.metadata.dashboard_deleted,true);
 assert.equal(stored.metadata.memo,'기존 메모');assert.equal(stored.metadata.deletion_reason,'사용자 확인');
});

test('v2 보관: 보관된 행에 status 생략·title 변경 → 행 JSON 에 status 없음, title 새 값, dashboard_deleted true 유지',async()=>{
 const db=fakeDb([{...tx(1),status:'archived',metadata:{...txMeta('apv-000001'),dashboard_deleted:true,deletion_reason:'사용자 확인'}}]);
 const out=await run(v2([tx(1,{title:'합성가맹점D'})]),db);
 assert.equal(out.status,200,JSON.stringify(out.body));
 const [row]=db.calls.commit[0].p_rows;
 assert.ok(!('status' in row));assert.equal(row.title,'합성가맹점D');assert.equal(row.metadata.dashboard_deleted,true);
 const stored=db.rows.get('transaction:txn-000001');
 assert.equal(stored.status,'archived');assert.equal(stored.title,'합성가맹점D');assert.equal(stored.metadata.dashboard_deleted,true);
});

test('v2 (바) 구독 중단(paused) → active + subscription_status, status 생략 갱신은 중단 표시 유지',async()=>{
 const subMeta={...baseMeta,source_system:'samsungcard',verification_source:'card_approval_ledger',source_record_id:'sub-apv-1'};
 const sub=(extra={})=>({kind:'benefit',category:'ai_subscription',external_id:'sub-1',title:'합성구독A',amount:100,event_date:'2026-01-01',metadata:subMeta,...extra});
 const db=fakeDb();
 const out=await run(v2([sub({status:'paused'})],{dataset:'subscriptions'}),db);
 assert.equal(out.status,200,JSON.stringify(out.body));
 const [row]=db.calls.commit[0].p_rows;
 assert.equal(row.status,'active');assert.equal(row.metadata.subscription_status,'paused');assert.equal(row.metadata.dashboard_deleted,false);
 const next=await run(v2([sub({title:'합성구독A 갱신',metadata:{...subMeta,...later}})],{...laterRun,dataset:'subscriptions'}),db);
 assert.equal(next.status,200,JSON.stringify(next.body));
 const [row2]=db.calls.commit[1].p_rows;
 assert.ok(!('status' in row2));assert.equal(row2.metadata.subscription_status,'paused');
 assert.equal(db.rows.get('benefit:sub-1').metadata.subscription_status,'paused');
});

test('v2 (아) 기존 USD 행에 currency 생략 → 유효 통화 USD 로 중복 판정, 행 JSON 에 currency 없음',async()=>{
 // 기존: txn-000001 KRW apv-9, txn-000002 USD apv-8. txn-000002 를 currency 없이 apv-9 로 갱신 → 유효 USD 키는 KRW 행과 다름 → 200
 const db=fakeDb([{...tx(1),metadata:strongMeta('apv-9')},{...tx(2),currency:'USD',metadata:strongMeta('apv-8')}]);
 const item=tx(2,{metadata:strongMeta('apv-9')});
 const out=await run(v2([item]),db);
 assert.equal(out.status,200,JSON.stringify(out.body));
 const [row]=db.calls.commit[0].p_rows;
 assert.ok(!('currency' in row));
 assert.equal(db.rows.get('transaction:txn-000002').currency,'USD');
 assert.equal(JSON.parse(strongTransactionKey({...item,currency:'USD'}))[4],'USD');
 // 기존: txn-000001 USD apv-9. txn-000002(USD) 를 currency 없이 apv-9 로 → 유효 USD 키가 겹침 → 409
 const db2=fakeDb([{...tx(1),currency:'USD',metadata:strongMeta('apv-9')},{...tx(2),currency:'USD',metadata:strongMeta('apv-8')}]);
 const dup=await run(v2([item]),db2);
 assert.equal(dup.status,409);assert.equal(dup.body.violations[0].code,'DUPLICATE_SOURCE_TRANSACTION');
 assert.equal(commits(db2),0);
});

test("v2 원천 중복 공백: 기존 'apv-9' 와 새 항목 ' apv-9 ' → DUPLICATE_SOURCE_TRANSACTION, p_source_ids 에 'apv-9'",async()=>{
 const db=fakeDb([{...tx(1),metadata:strongMeta('apv-9')}]);
 const out=await run(v2([tx(2,{metadata:strongMeta(' apv-9 ')})]),db);
 assert.equal(out.status,409);
 assert.deepEqual(out.body,{error:'Duplicate source transaction',violations:[{index:0,code:'DUPLICATE_SOURCE_TRANSACTION',field:'metadata.source_record_id'}]});
 assert.deepEqual(db.calls.readCandidates[0].ids,['apv-9']);assert.equal(commits(db),0);
 // 같은 행 갱신이면 충돌 없음: commit 의 p_source_ids 도 정규화 값
 const same=await run(v2([tx(1,{metadata:strongMeta(' apv-9 ')})]),db);
 assert.equal(same.status,200,JSON.stringify(same.body));
 assert.deepEqual(db.calls.commit[0].p_source_ids,['apv-9']);
});

test('v2 DB 실패 → v2failure(run_lookup 첫·재조회, status_lookup, duplicate_lookup, write), deps 예외 → unexpected',async()=>{
 const err={code:'PGRST301'};
 let db=fakeDb();db.deps.readRun=async()=>({data:null,error:err});
 assert.deepEqual(await run(example('success'),db),{kind:'v2failure',stage:'run_lookup',err});
 db=fakeDb([{...tx(1),metadata:{...txMeta('apv-000001'),...later}}]);
 let n=0;db.deps.readRun=async()=>(++n===1?{data:null,error:null}:{data:null,error:err});
 assert.deepEqual(await run(example('success'),db),{kind:'v2failure',stage:'run_lookup',err});
 assert.equal(n,2);
 db=fakeDb();db.deps.readExisting=async()=>({data:null,error:err});
 assert.deepEqual(await run(example('success'),db),{kind:'v2failure',stage:'status_lookup',err});
 db=fakeDb();db.deps.readCandidates=async()=>({data:null,error:err});
 assert.deepEqual(await run(v2([tx(1,{metadata:strongMeta('apv-1')})]),db),{kind:'v2failure',stage:'duplicate_lookup',err});
 db=fakeDb();db.deps.commit=async()=>({data:null,error:err});
 assert.deepEqual(await run(example('success'),db),{kind:'v2failure',stage:'write',err});
 // adminDb 생성 실패 흉내: deps 첫 호출이 예외 → handleIngest 가 잡아 unexpected
 const boom=new Error('Missing server database secret');
 const thrower=async()=>{throw boom;};
 const out=await handleIngest(example('success'),USER,NOW,{readExisting:thrower,readCandidates:thrower,readRun:thrower,commit:thrower});
 assert.deepEqual(out,{kind:'v2failure',stage:'unexpected',err:boom});
 // 형식 오류는 DB 설정과 상관없이 422 가 먼저
 const bad=example('success');bad.extra=1;
 assert.equal((await handleIngest(bad,USER,NOW,{readExisting:thrower,readCandidates:thrower,readRun:thrower,commit:thrower})).status,422);
});

test('v2 commit CONCURRENT_CHANGE → 409, 끼어든 쓰기도 409',async()=>{
 let db=fakeDb();db.deps.commit=async()=>({data:{ok:false,code:'CONCURRENT_CHANGE'},error:null});
 assert.deepEqual(await run(example('success'),db),{kind:'response',status:409,body:{error:'Concurrent change; retry',code:'CONCURRENT_CHANGE'},version:2});
 db=fakeDb([{...tx(1),metadata:{...txMeta('apv-000001'),memo:'기존 메모'}}]);
 const read=db.deps.readExisting;
 db.deps.readExisting=async(...a)=>{const r=await read(...a);const cur=db.rows.get('transaction:txn-000001');db.put({...cur,metadata:{...cur.metadata,memo:'사용자 새 메모'},updated_at:db.stamp()});return r;};
 const out=await run(example('success'),db);
 assert.equal(out.status,409);assert.equal(out.body.code,'CONCURRENT_CHANGE');
 assert.equal(db.rows.get('transaction:txn-000001').metadata.memo,'사용자 새 메모');assert.equal(db.runs.size,0);
});

test('buildRowsV2: rawItems 에 없는 키는 행 JSON 에 없음, 명시적 null 은 null',()=>{
 const raw=[{kind:'task',external_id:'task-1',title:'합성할일A',description:null,metadata:{a:1}}];
 const items=[{...raw[0],currency:'KRW',status:'active'}];
 const [row]=buildRowsV2(raw,items,new Map(),USER);
 assert.deepEqual(Object.keys(row).sort(),['description','external_id','kind','metadata','title','user_id']);
 assert.equal(row.description,null);assert.deepEqual(row.metadata,{a:1});
 // 할 일 완료 상태 유지(status 키가 있을 때 v1 규칙)
 const [done]=buildRowsV2([{...raw[0],status:'pending'}],[{...items[0],status:'pending'}],new Map([['task:task-1',{status:'done',metadata:{}}]]),USER);
 assert.equal(done.status,'done');
});

test('v2 category 생략 갱신은 기존 category 기준으로 규칙 검사(effectiveRecord, points 를 신청 메타로 덮어쓰기 차단)',async()=>{
 const pointsMeta={...baseMeta,source_system:'samsungcard',verification_source:'card_approval_ledger',source_record_id:'pt-000001',provider:'삼성카드'};
 const appMeta={...baseMeta,source_system:'application_receipt',verification_source:'official_receipt',receipt_id:'rcpt-000001',applied_at:'2026-01-01'};
 const appRun={dataset:'applications',source_system:'application_receipt'};
 const db=fakeDb([{kind:'benefit',external_id:'benefit-pt-1',title:'합성포인트A',category:'points',amount:100,event_date:'2026-01-01',metadata:pointsMeta}]);
 const before=clone(db.rows.get('benefit:benefit-pt-1'));
 const out=await run(v2([{kind:'benefit',external_id:'benefit-pt-1',title:'합성포인트A',metadata:appMeta}],appRun),db);
 assert.equal(out.status,422);assert.equal(out.version,2);assert.equal(out.body.error,'Ingest v2 validation failed');
 const codes=out.body.violations.map(v=>v.code);
 assert.ok(codes.includes('SOURCE_NOT_ALLOWED'));assert.ok(codes.includes('SOURCE_RECORD_ID_REQUIRED'));assert.ok(codes.includes('POINT_PROVIDER_NOT_ALLOWED'));
 assert.ok(out.body.violations.every(v=>v.index===0));
 assert.equal(commits(db),0);assert.deepEqual(db.rows.get('benefit:benefit-pt-1'),before);
 // 같은 본문이라도 새 행이면 신청 규칙으로 통과
 const fresh=fakeDb();
 const ok=await run(v2([{kind:'benefit',external_id:'benefit-app-1',title:'합성신청A',metadata:appMeta}],appRun),fresh);
 assert.equal(ok.status,200,JSON.stringify(ok.body));
 // 기존 신청 행에 category 를 생략한 갱신은 통과하고 category 는 유지
 const app=fakeDb([{kind:'benefit',external_id:'benefit-app-2',title:'합성신청B',category:'youth',metadata:appMeta}]);
 const upd=await run(v2([{kind:'benefit',external_id:'benefit-app-2',title:'합성신청B 갱신',metadata:appMeta}],appRun),app);
 assert.equal(upd.status,200,JSON.stringify(upd.body));assert.equal(app.rows.get('benefit:benefit-app-2').category,'youth');
});

// ---------------- 불완전한 DB 조회 응답 → v2failure(503 Ingest unavailable) ----------------
// 매번 같은 페이지를 돌려준다. 커서 오류면 한 번만 읽고 'invalid page cursor' 로 끝나야 한다(반복 커서 오류로 끝나면 안 됨).
const onePage=async page=>{let n=0;const r=await readAllPages(async()=>{n++;return {data:page,error:null};});r.fetches=n;return r;};
const isFail=(r,label)=>{assert.equal(r.data,null,label);assert.ok(r.error instanceof Error,label);};
const isCursorFail=(r,label)=>{isFail(r,label);assert.equal(r.error.message,'invalid page cursor',label);assert.equal(r.fetches,1,label);};

test('readAllPages: next_after 키 누락·undefined·빈 문자열·숫자·둘째 페이지 누락 → data null·error',async()=>{
 let calls=0;
 // 행은 id 를 가진 정상 행(id 없는 행은 커서 검사보다 먼저 invalid page 가 된다).
 const a=await readAllPages(async()=>{calls++;return {data:{rows:[{id:'r1'}]},error:null};});
 isFail(a,'키 없음');assert.equal(calls,1);assert.equal(a.error.message,'invalid page cursor');
 isCursorFail(await onePage({rows:[{id:'r1'}]}),'키 없음');
 isCursorFail(await onePage({rows:[{id:'r1'}],next_after:undefined}),'undefined');
 isCursorFail(await onePage({rows:[{id:'r1'}],next_after:''}),'빈 문자열');
 isCursorFail(await onePage({rows:[{id:'r1'}],next_after:123}),'숫자');
 for(const v of [{},['x'],true,false])isCursorFail(await onePage({rows:[{id:'r1'}],next_after:v}),JSON.stringify(v));
 const afters=[];
 const e=await readAllPages(async after=>{afters.push(after);return after===null?{data:{rows:[{id:'p1-0'}],next_after:'p1-0'},error:null}:{data:{rows:[{id:'p2-0'}]},error:null};});
 isFail(e,'둘째 페이지 키 없음');assert.equal(e.error.message,'invalid page cursor');assert.deepEqual(afters,[null,'p1-0']);
});

test('readAllPages: rows 원소가 null·배열·문자열·숫자면 invalid page, 명시적 next_after null 은 정상 종료',async()=>{
 for(const bad of [null,[],'x',5]){
  const r=await onePage({rows:[{id:'r1'},bad],next_after:null});
  isFail(r,JSON.stringify(bad));assert.equal(r.error.message,'invalid page');
 }
 isFail(await onePage(null),'data null');
 isFail(await onePage({rows:'x',next_after:null}),'rows 문자열');
 const ok=await onePage({rows:[{id:'r1'},{id:'r2'}],next_after:null});
 assert.equal(ok.error,null);assert.equal(ok.data.length,2);
 // 예전에는 id 없는 행({})도 정상으로 받았다. SQL 계약상 행은 항상 id(uuid) 를 가지므로 id 없는 행은 '모름'이라 invalid page 로 바꿨다(Step 3 (a)).
 const noId=await onePage({rows:[{id:'r1'},{id:'r2'},{}],next_after:null});
 isFail(noId,'id 없는 행');assert.equal(noId.error.message,'invalid page');
});

// ---------------- 키셋 페이지 커서·id 대조(SQL 계약: id 오름차순·페이지당 최대 500행·next_after = 마지막 행 id) ----------------
// 페이지 목록을 차례로 돌려준다. 목록보다 더 읽으면 예외로 테스트를 깨뜨린다(판정 뒤 더 읽지 않음을 확인).
const pagesOf=async list=>{const afters=[];const r=await readAllPages(async after=>{afters.push(after);const p=list[afters.length-1];if(p===undefined)throw new Error('읽지 말아야 할 페이지');return {data:p,error:null};});r.afters=afters;return r;};
const failWith=(r,msg,label)=>{assert.equal(r.data,null,label);assert.ok(r.error instanceof Error,label);assert.equal(r.error.message,msg,label);};
const ids=(...xs)=>xs.map(id=>({id}));

test('readAllPages: next_after 가 마지막 행 id 와 다름·역행·행 0개인데 커서 → page cursor mismatch',async()=>{
 // 마지막 id 'a' 인데 커서 'z': 뒤에 빈 종료 페이지가 있어도 실패하고 그 페이지는 읽지 않는다.
 let r=await pagesOf([{rows:ids('a'),next_after:'z'},{rows:[],next_after:null}]);
 failWith(r,'page cursor mismatch','커서≠마지막 id');assert.deepEqual(r.afters,[null]);
 // 커서가 이전 페이지 id 로 역행(반복 커서는 아님)
 r=await pagesOf([{rows:ids('a','b'),next_after:'b'},{rows:ids('c','d'),next_after:'a'},{rows:[],next_after:null}]);
 failWith(r,'page cursor mismatch','커서 역행');assert.deepEqual(r.afters,[null,'b']);
 // 행 0개 + 커서 문자열(첫 페이지·둘째 페이지)
 failWith(await pagesOf([{rows:[],next_after:'a'},{rows:[],next_after:null}]),'page cursor mismatch','첫 페이지 빈 rows + 커서');
 failWith(await pagesOf([{rows:ids('a'),next_after:'a'},{rows:[],next_after:'b'},{rows:[],next_after:null}]),'page cursor mismatch','둘째 페이지 빈 rows + 커서');
 // 커서가 마지막 id 가 아닌 중간 id
 failWith(await pagesOf([{rows:ids('a','b','c'),next_after:'b'},{rows:[],next_after:null}]),'page cursor mismatch','커서가 중간 id');
});

test('readAllPages: 페이지 안 id 역순·중복, 둘째 페이지 첫 id 가 after 이하 → page id order',async()=>{
 failWith(await pagesOf([{rows:ids('b','a'),next_after:null}]),'page id order','역순 + null 종료 페이지');
 failWith(await pagesOf([{rows:ids('a','a'),next_after:null}]),'page id order','중복 + null 종료 페이지');
 failWith(await pagesOf([{rows:ids('b','a'),next_after:'a'}]),'page id order','역순 + 마지막 id 커서');
 failWith(await pagesOf([{rows:ids('a','c','b','d'),next_after:'d'}]),'page id order','중간 역순');
 // 둘째 페이지 첫 id 가 after('b') 와 같음·작음
 let r=await pagesOf([{rows:ids('a','b'),next_after:'b'},{rows:ids('b','c'),next_after:'c'},{rows:[],next_after:null}]);
 failWith(r,'page id order','첫 id = after');assert.deepEqual(r.afters,[null,'b']);
 failWith(await pagesOf([{rows:ids('a','b'),next_after:'b'},{rows:ids('a'),next_after:null}]),'page id order','첫 id < after + null 종료');
});

test('readAllPages: 행 id 누락·빈 문자열·숫자 → invalid page',async()=>{
 for(const [label,row] of [['id 없음',{}],['id 빈 문자열',{id:''}],['id 숫자',{id:5}],['id null',{id:null}]]){
  failWith(await pagesOf([{rows:[{id:'a'},row],next_after:null}]),'invalid page',label+' + null');
  failWith(await pagesOf([{rows:[row],next_after:'a'},{rows:[],next_after:null}]),'invalid page',label+' + 커서');
  // 둘째 페이지에서 나와도 같다(앞 페이지 rows 는 버림)
  failWith(await pagesOf([{rows:ids('a'),next_after:'a'},{rows:[{id:'b'},row],next_after:null}]),'invalid page',label+' 둘째 페이지');
 }
});

test('readAllPages: 501행 페이지는 next_after 가 null 이어도·커서여도 invalid page',async()=>{
 assert.equal(INGEST_PAGE_SIZE,500);
 const big=idPage('r',INGEST_PAGE_SIZE+1);
 failWith(await pagesOf([{rows:big,next_after:null}]),'invalid page','501행 + null');
 failWith(await pagesOf([{rows:big,next_after:lastId(big)},{rows:[],next_after:null}]),'invalid page','501행 + 커서');
 // 둘째 페이지가 501행이어도 같다
 failWith(await pagesOf([{rows:ids('a'),next_after:'a'},{rows:idPage('b',501),next_after:null}]),'invalid page','둘째 페이지 501행');
});

test('readAllPages: 정상 대조군 — 행 0개 null 종료, 짧은 페이지 + 정상 커서는 계속, 500행 + null 통과',async()=>{
 let r=await pagesOf([{rows:[],next_after:null}]);
 assert.equal(r.error,null);assert.deepEqual(r.data,[]);assert.deepEqual(r.afters,[null]);
 r=await pagesOf([{rows:ids('a','b','c'),next_after:'c'},{rows:ids('d'),next_after:'d'},{rows:[],next_after:null}]);
 assert.equal(r.error,null);assert.deepEqual(r.data.map(x=>x.id),['a','b','c','d']);assert.deepEqual(r.afters,[null,'c','d']);
 const full=idPage('r',500);
 r=await pagesOf([{rows:full,next_after:null}]);
 assert.equal(r.error,null);assert.equal(r.data.length,500);
 r=await pagesOf([{rows:full,next_after:lastId(full)},{rows:idPage('s',500),next_after:null}]);
 assert.equal(r.error,null);assert.equal(r.data.length,1000);
});

test('readAllPages: 검사 우선순위 — 반복 커서 > id 순서 > 커서 불일치, id 누락 > 커서 불일치, 커서 키 없음 > id 역순',async()=>{
 // ⑤ > ⑥·⑦: 둘째 페이지가 같은 커서 'b' + 첫 id 'a' ≤ after + 커서≠마지막 id
 failWith(await pagesOf([{rows:ids('a','b'),next_after:'b'},{rows:ids('a'),next_after:'b'}]),'repeated page cursor','반복+순서+불일치');
 // ⑥ > ⑦: 반복 아닌 커서 'z' + 첫 id 'a' ≤ after + 커서≠마지막 id
 failWith(await pagesOf([{rows:ids('a','b'),next_after:'b'},{rows:ids('a'),next_after:'z'}]),'page id order','순서+불일치');
 // ③ > ⑦: id 누락 + 커서 불일치
 failWith(await pagesOf([{rows:[{id:'a'},{}],next_after:'z'}]),'invalid page','id 누락+불일치');
 // ③ > ④: 501행 + 커서 키 없음
 failWith(await pagesOf([{rows:idPage('r',501)}]),'invalid page','501행+커서 키 없음');
 // ④ > ⑥: 커서 키 없음 + id 역순
 failWith(await pagesOf([{rows:ids('b','a')}]),'invalid page cursor','커서 키 없음+역순');
 // ① > 나머지: error 가 있으면 data 모양과 상관없이 그 error 그대로
 const err={code:'PGRST301'};
 const r=await readAllPages(async()=>({data:{rows:ids('b','a'),next_after:'z'},error:err}));
 assert.deepEqual(r,{data:null,error:err});
});

test('readAllPages: fetchPage 예외(첫·둘째 페이지·AbortError)는 원래 예외로 거절, 부분 결과 없음',async()=>{
 const boom=new Error('합성 조회 예외');
 await assert.rejects(readAllPages(async()=>{throw boom;}),e=>e===boom);
 let calls=0;
 const second=readAllPages(async after=>{calls++;if(after===null)return {data:{rows:ids('a'),next_after:'a'},error:null};throw boom;});
 await assert.rejects(second,e=>e===boom);assert.equal(calls,2);
 const abort=new Error('합성 시간 초과');abort.name='AbortError';
 calls=0;
 await assert.rejects(readAllPages(async after=>{calls++;if(after===null)return {data:{rows:ids('a'),next_after:'a'},error:null};throw abort;}),e=>e===abort);
 assert.equal(calls,2);
 await assert.rejects(readAllPages(async()=>{throw abort;}),e=>e===abort);
});

// readExisting·readCandidates·readRun 결과를 테스트 안에서만 바꾼다.
const mapExisting=(db,fn)=>{const read=db.deps.readExisting;db.deps.readExisting=async(...a)=>{const r=await read(...a);r.data.forEach(fn);return r;};};
const mapCandidates=(db,fn)=>{const read=db.deps.readCandidates;db.deps.readCandidates=async(...a)=>{const r=await read(...a);r.data.forEach(fn);return r;};};
const expectStage=async(body,db,stage,label)=>{
 const out=await run(body,db);
 assert.equal(out.kind,'v2failure',label+' '+JSON.stringify(out.body??''));assert.equal(out.stage,stage,label);
 assert.ok(out.err instanceof Error,label);assert.equal(commits(db),0,label);
 return out;
};

test('readExisting 행 필수 필드(kind·external_id·updated_at·status·currency·metadata) 누락 → status_lookup, commit 0회',async()=>{
 const cases=[['kind 없음',r=>{delete r.kind;}],['external_id 없음',r=>{delete r.external_id;}],['updated_at 없음',r=>{delete r.updated_at;}],
  ['status 없음',r=>{delete r.status;}],['currency 없음',r=>{delete r.currency;}],['id 없음',r=>{delete r.id;}],['metadata 없음',r=>{delete r.metadata;}],
  ['metadata null',r=>{r.metadata=null;}],['metadata 배열',r=>{r.metadata=[];}],['status 숫자',r=>{r.status=1;}]];
 for(const [label,fn] of cases){
  const db=fakeDb([tx(1)]);mapExisting(db,fn);
  const out=await expectStage(example('success'),db,'status_lookup',label);
  assert.equal(out.err.message,'invalid existing row',label);
 }
 // 행 전체를 가진 기존 행은 기존대로 200
 const ok=fakeDb([tx(1)]);
 assert.equal((await run(example('success'),ok)).status,200);assert.equal(commits(ok),1);
});

test('readExisting 행 선택 열(description·amount·category·source·event_date·due_date·url) 키 누락·undefined·타입 불일치 → status_lookup, 모두 명시적 null 은 정상',async()=>{
 const appMeta={...baseMeta,source_system:'application_receipt',verification_source:'official_receipt',receipt_id:'rcpt-000002',applied_at:'2026-01-01'};
 const appRun={dataset:'applications',source_system:'application_receipt'};
 // 요청 항목은 7개 선택 필드를 모두 생략한다.
 const body=()=>v2([{kind:'benefit',external_id:'benefit-app-3',title:'합성신청C',metadata:appMeta}],appRun);
 const initial=()=>fakeDb([{kind:'benefit',external_id:'benefit-app-3',title:'합성신청C',metadata:appMeta}]);
 const fields=['description','amount','category','source','event_date','due_date','url'];
 for(const f of fields){
  let db=initial();mapExisting(db,r=>{delete r[f];});
  await expectStage(body(),db,'status_lookup',f+' 키 없음');
  db=initial();mapExisting(db,r=>{r[f]=undefined;});
  await expectStage(body(),db,'status_lookup',f+' undefined');
 }
 for(const [label,fn] of [['amount 문자열',r=>{r.amount='5';}],['amount NaN',r=>{r.amount=NaN;}],['category 숫자',r=>{r.category=5;}],['url true',r=>{r.url=true;}],['event_date 객체',r=>{r.event_date={};}]]){
  const db=initial();mapExisting(db,fn);
  await expectStage(body(),db,'status_lookup',label);
 }
 // 7개 모두 명시적 null → 정상(commit 1회)
 const ok=initial();let seen=null;mapExisting(ok,r=>{for(const f of fields)r[f]=null;seen=r;});
 const out=await run(body(),ok);
 assert.equal(out.status,200,JSON.stringify(out.body));assert.equal(commits(ok),1);
 for(const f of fields)assert.equal(seen[f],null);
 // 키가 있는 기존 행의 category 'points' 는 생략한 요청에서도 effectiveRecord 규칙 검사로 422(기존 동작 유지)
 const pointsMeta={...baseMeta,source_system:'samsungcard',verification_source:'card_approval_ledger',source_record_id:'pt-000002',provider:'삼성카드'};
 const pts=fakeDb([{kind:'benefit',external_id:'benefit-app-3',title:'합성포인트B',category:'points',amount:100,event_date:'2026-01-01',metadata:pointsMeta}]);
 const viol=await run(body(),pts);
 assert.equal(viol.status,422);assert.ok(viol.body.violations.some(v=>v.code==='SOURCE_NOT_ALLOWED'));assert.equal(commits(pts),0);
});

test('readCandidates 행 필수 필드 누락·SQL 계약(kind transaction·status archived 아님) 위반 → duplicate_lookup, commit 0회',async()=>{
 const strongBody=()=>v2([tx(1,{metadata:strongMeta('apv-1')})]);
 // 같은 행 갱신: 정상 후보면 200
 const sameRow=()=>fakeDb([{...tx(1),metadata:strongMeta('apv-1')}]);
 const ok=sameRow();
 const out=await run(strongBody(),ok);
 assert.equal(out.status,200,JSON.stringify(out.body));assert.equal(commits(ok),1);assert.equal(ok.calls.readCandidates.length,1);
 for(const f of ['id','updated_at','kind','external_id','status','currency','metadata']){
  const db=sameRow();mapCandidates(db,r=>{delete r[f];});
  const bad=await expectStage(strongBody(),db,'duplicate_lookup',f+' 없음');
  assert.equal(bad.err.message,'invalid candidate row',f);
 }
 for(const [label,fn] of [['metadata null',r=>{r.metadata=null;}],['metadata 배열',r=>{r.metadata=[];}],['id 숫자',r=>{r.id=1;}]]){
  const db=sameRow();mapCandidates(db,fn);
  await expectStage(strongBody(),db,'duplicate_lookup',label);
 }
 // 다른 행이 같은 원천 번호: 정상 후보(kind transaction·status active)는 409 DUPLICATE
 const otherRow=()=>fakeDb([{...tx(2),status:'active',metadata:strongMeta('apv-1')}]);
 const dupDb=otherRow();
 const dup=await run(strongBody(),dupDb);
 assert.equal(dup.status,409);assert.equal(dup.body.violations[0].code,'DUPLICATE_SOURCE_TRANSACTION');assert.equal(commits(dupDb),0);
 // 값 하나만 SQL 계약과 다르면 중복 판정에서 조용히 빠지지 않고 duplicate_lookup
 for(const [label,fn] of [['kind task',r=>{r.kind='task';}],['status archived',r=>{r.status='archived';}]]){
  const db=otherRow();mapCandidates(db,fn);
  await expectStage(strongBody(),db,'duplicate_lookup',label);
  assert.equal(db.rows.get('transaction:txn-000001'),undefined,label);
 }
});

const fullRecord=(body,over={})=>{const parsed=parseIngestV2(clone(body),NOW);return {run_id:body.run.run_id,dataset:body.run.dataset,source_system:body.run.source_system,status:'success',error_code:null,expected_count:parsed.manifest.item_count,payload_digest:parsed.payloadDigest,commit_source:'ingest_v2',accepted_count:parsed.manifest.item_count,...over};};
const without=(o,k)=>{const c={...o};delete c[k];return c;};
const staleDb=()=>fakeDb([{...tx(1),metadata:{...txMeta('apv-000001'),...later}}]);
// 첫 readRun 은 first, 두 번째(conflictOr)는 second 를 돌려준다.
const runSeq=(db,first,second)=>{let n=0;db.deps.readRun=async()=>{n++;return {data:n===1?first:second,error:null};};return ()=>n;};
const expectRunLookup=async(body,db,label)=>{
 const out=await run(body,db);
 assert.equal(out.kind,'v2failure',label+' '+JSON.stringify(out.body??''));assert.equal(out.stage,'run_lookup',label);
 assert.notEqual(out.status,200,label);assert.notEqual(out.status,409,label);
 assert.equal(out.err.message,'invalid run record',label);assert.equal(commits(db),0,label);
};

test('readRun 최초 조회: 배열·문자열·true·{}·undefined·필수 필드 누락·다른 UUID 기록 → run_lookup, commit 0회',async()=>{
 const body=example('success');const full=fullRecord(body);
 // 정상 기록은 멱등 200
 const okDb=fakeDb();runSeq(okDb,full,null);
 const ok=await run(clone(body),okDb);assert.equal(ok.status,200);assert.equal(ok.body.idempotent,true);assert.equal(commits(okDb),0);
 const cases=[['[]',[]],["'x'",'x'],['true',true],['{}',{}],['undefined',undefined],['숫자',5],
  ...['run_id','dataset','source_system','accepted_count','status','commit_source','expected_count','payload_digest'].map(k=>[k+' 없음',without(full,k)]),
  ['다른 UUID',{...full,run_id:'00000000-0000-4000-8000-000000000009'}],['다른 dataset',{...full,dataset:'tasks'}],['다른 source_system',{...full,source_system:'samsungcard_sms'}],
  ['accepted_count 음수',{...full,accepted_count:-1}],['accepted_count 소수',{...full,accepted_count:1.5}],['expected_count 문자열',{...full,expected_count:'2'}],
  ['payload_digest 숫자',{...full,payload_digest:1}],['commit_source 숫자',{...full,commit_source:1}],['status null',{...full,status:null}]];
 for(const [label,record] of cases){
  const db=fakeDb();runSeq(db,record,null);
  await expectRunLookup(clone(body),db,label);
  assert.equal(db.calls.readExisting.length,0,label);
 }
});

test('readRun conflictOr 재조회: x·{}·run_id 또는 accepted_count 누락 기록 → run_lookup(멱등 200 으로 새지 않음)',async()=>{
 const body=example('success');const full=fullRecord(body);
 const partial={commit_source:'ingest_v2',status:'success',error_code:null,expected_count:2,payload_digest:full.payload_digest,dataset:'transactions',source_system:'samsungcard'};
 for(const [label,record] of [["'x'",'x'],['{}',{}],['run_id·accepted_count 없음',partial],['run_id 없음',without(full,'run_id')],['accepted_count 없음',without(full,'accepted_count')],['다른 UUID',{...full,run_id:'00000000-0000-4000-8000-000000000009'}]]){
  const db=staleDb();const count=runSeq(db,null,record);
  await expectRunLookup(clone(body),db,label);assert.equal(count(),2,label);
 }
 // 재조회 정상 기록은 기존처럼 멱등 200
 const db=staleDb();runSeq(db,null,full);
 const ok=await run(clone(body),db);assert.equal(ok.status,200);assert.equal(ok.body.idempotent,true);assert.equal(commits(db),0);
});

test('readRun error_code 키 누락·undefined 기록 → 최초·재조회 모두 run_lookup, 명시적 null 은 멱등 200',async()=>{
 const body=example('success');const full=fullRecord(body);
 assert.equal(parseIngestV2(clone(body),NOW).run.error_code,null);
 for(const [label,record] of [['error_code 없음',without(full,'error_code')],['error_code undefined',{...full,error_code:undefined}],['error_code 숫자',{...full,error_code:1}]]){
  let db=fakeDb();runSeq(db,record,null);
  await expectRunLookup(clone(body),db,'최초 '+label);
  db=staleDb();runSeq(db,null,record);
  await expectRunLookup(clone(body),db,'재조회 '+label);
 }
 for(const first of [true,false]){
  const db=first?fakeDb():staleDb();runSeq(db,first?full:null,full);
  const out=await run(clone(body),db);
  assert.equal(out.status,200,String(first));assert.equal(out.body.idempotent,true);assert.equal(commits(db),0);
 }
});

test('readRun run_id 는 UUID 대소문자 무시: 대문자 요청 + 소문자 기록 → 멱등 200, 한 글자 다른 UUID → run_lookup',async()=>{
 const lower='abcdef00-0000-4000-8000-0000000000ab';const upper=lower.toUpperCase();
 const body=v2(example('success').items,{run_id:upper});
 assert.equal(parseIngestV2(clone(body),NOW).ok,true);
 const record={...fullRecord(body),run_id:lower};
 let db=fakeDb();runSeq(db,record,null);
 let out=await run(clone(body),db);
 assert.equal(out.status,200,JSON.stringify(out));assert.equal(out.body.idempotent,true);assert.equal(out.body.run.run_id,lower);assert.equal(commits(db),0);
 db=staleDb();const count=runSeq(db,null,record);
 out=await run(clone(body),db);
 assert.equal(out.status,200,JSON.stringify(out));assert.equal(out.body.idempotent,true);assert.equal(count(),2);assert.equal(commits(db),0);
 const other={...record,run_id:'abcdef00-0000-4000-8000-0000000000ac'};
 db=fakeDb();runSeq(db,other,null);await expectRunLookup(clone(body),db,'최초 다른 UUID');
 db=staleDb();runSeq(db,null,other);await expectRunLookup(clone(body),db,'재조회 다른 UUID');
});

test('deps 가 AbortError 를 던지면(readRun·readExisting·readCandidates) unexpected',async()=>{
 const abort=()=>{const e=new Error('합성 시간 초과');e.name='AbortError';return e;};
 for(const name of ['readRun','readExisting','readCandidates']){
  const db=fakeDb();const err=abort();db.deps[name]=async()=>{throw err;};
  const out=await run(v2([tx(1,{metadata:strongMeta('apv-1')})]),db);
  assert.deepEqual(out,{kind:'v2failure',stage:'unexpected',err},name);assert.equal(commits(db),0,name);
 }
});

// fakeDb 조회 결과를 shape(rows) 가 만든 페이지 목록으로 나눠 route 처럼 readAllPages 로 읽는다.
// 페이지 목록 원소가 함수면 그 페이지에서 그 함수를 부른다(예외 던지기).
const pagedRead=(db,name,shape)=>{const read=db.deps[name];db.deps[name]=async(...a)=>{const r=await read(...a);const list=shape(r.data);let i=0;return readAllPages(async()=>{const p=list[i++];return typeof p==='function'?p():{data:p,error:null};});};};
const okPages=rows=>[{rows,next_after:lastId(rows)},{rows:[],next_after:null}];
const mismatchPages=rows=>[{rows,next_after:'zzzz'},{rows:[],next_after:null}];
const bigPages=rows=>[{rows:Array.from({length:501},(_,i)=>({...rows[0],id:'r'+String(i).padStart(4,'0')})),next_after:null}];
const strongBody=()=>v2([tx(1,{metadata:strongMeta('apv-1')})]);
const strongDb=()=>fakeDb([{...tx(1),metadata:strongMeta('apv-1')}]);

test('handleIngest: readExisting 페이지 커서 불일치·501행 → status_lookup, readCandidates 는 duplicate_lookup, commit 0회',async()=>{
 // 대조군: 정상 페이지(커서 = 마지막 행 id)로 나눠 읽으면 두 경로 모두 200·commit 1회
 for(const name of ['readExisting','readCandidates']){
  const db=strongDb();pagedRead(db,name,okPages);
  const out=await run(strongBody(),db);
  assert.equal(out.status,200,name+' '+JSON.stringify(out));assert.equal(commits(db),1,name);
 }
 for(const [name,stage] of [['readExisting','status_lookup'],['readCandidates','duplicate_lookup']]){
  for(const [label,shape,msg] of [['커서 불일치',mismatchPages,'page cursor mismatch'],['501행',bigPages,'invalid page']]){
   const db=strongDb();pagedRead(db,name,shape);
   const out=await expectStage(strongBody(),db,stage,name+' '+label);
   assert.equal(out.err.message,msg,name+' '+label);
  }
 }
});

test('handleIngest: readExisting·readCandidates 페이지 예외(첫·중간) → unexpected, err 원래 예외, commit 0회',async()=>{
 for(const name of ['readExisting','readCandidates']){
  for(const where of ['첫','중간']){
   const err=new Error('합성 페이지 예외');if(where==='중간')err.name='AbortError';
   const thrower=()=>{throw err;};
   const db=strongDb();pagedRead(db,name,rows=>where==='첫'?[thrower]:[{rows,next_after:lastId(rows)},thrower]);
   const out=await run(strongBody(),db);
   assert.deepEqual(out,{kind:'v2failure',stage:'unexpected',err},name+' '+where);
   assert.equal(out.err,err,name+' '+where);assert.equal(commits(db),0,name+' '+where);
  }
 }
});

// ---------------- 불완전·모순된 commit 결과 → v2failure('write')(503 Ingest unavailable) ----------------
// fakeDb 의 commit 을 그대로 부른 뒤(호출 기록 유지) 돌려준 data 를 fn 으로 바꾼다. fn(data,args) 가 값을 돌려주면 그 값으로 대체.
const mapCommit=(db,fn)=>{const commit=db.deps.commit;db.deps.commit=async args=>{const r=await commit(args);const d=clone(r.data);const next=fn(d,args);return {data:next===undefined?d:next,error:r.error};};};
// 멱등 응답(DB 함수 (c)/(e) 모양): run 은 보낸 p_run 에서 만들고 accepted_count 는 처음 실행 건수.
const idemFrom=(args,accepted,runId=args.p_run.run_id)=>({ok:true,idempotent:true,items:[],upserted:0,run:{run_id:runId,dataset:args.p_run.dataset,source_system:args.p_run.source_system,status:args.p_run.status,accepted_count:accepted}});
const expectWrite=async(body,db,label)=>{
 const out=await run(body,db);
 assert.equal(out.kind,'v2failure',label+' '+JSON.stringify(out.body??''));assert.equal(out.stage,'write',label);
 assert.ok(out.err instanceof Error,label);assert.equal(commits(db),1,label);
 return out;
};
const commitCases=[
 ['(a) upserted 키 없음',d=>{delete d.upserted;}],
 ["(b) upserted '1' 문자열",d=>{d.upserted='1';}],
 ["(b) upserted '2' 문자열(개수는 같음)",d=>{d.upserted='2';}],
 ['(c) upserted 가 items.length 와 다름',d=>{d.upserted=3;}],
 ['(d) run 키 없음',d=>{delete d.run;}],
 ['(e) run null',d=>{d.run=null;}],
 ['(f) idempotent 키 없음',d=>{delete d.idempotent;}],
 ["(g) idempotent 'false'",d=>{d.idempotent='false';}],
 ['(h) items 원소에 id 없음',d=>{delete d.items[0].id;}],
 ['(h) items 원소 id 숫자',d=>{d.items[0].id=1;}],
 ['(h) items 원소 null',d=>{d.items[1]=null;}],
 ['(i) idempotent true 인데 items 비어 있지 않음',d=>{d.idempotent=true;}],
 ['(j) ok:true 에 items 없음',d=>{delete d.items;}],
 ["(k) ok:false·code 'UNKNOWN'",()=>({ok:false,code:'UNKNOWN'})],
 ['(l) data null',()=>null],
 ['(m) ok 키 없음',d=>{delete d.ok;}],
 ["(n) ok 'true' 문자열",d=>{d.ok='true';}],
 ['(n) ok 1 숫자',d=>{d.ok=1;}],
 ['(o) data 배열 []',()=>[]],
 ['(o) data 문자열',()=>'ok'],
 ...['dataset','source_system','status','accepted_count','run_id'].map(k=>['(p) run.'+k+' 없음',d=>{delete d.run[k];}]),
 ['(p) run 배열',d=>{d.run=[d.run];}],
 ['(q) run.run_id 가 한 글자 다른 UUID',d=>{d.run.run_id=d.run.run_id.slice(0,-1)+(d.run.run_id.endsWith('2')?'3':'2');}],
 ['(q) run.dataset 다름',d=>{d.run.dataset='tasks';}],
 ['(q) run.status 다름',d=>{d.run.status='failed';}],
 ['(r) 비멱등인데 items []·upserted 0 으로 잘림',d=>{d.items=[];d.upserted=0;d.run.accepted_count=0;}],
 ['(s) items 1개로 잘림(upserted 1)',d=>{d.items=d.items.slice(0,1);d.upserted=1;d.run.accepted_count=1;}],
 ['(t) items external_id 가 보낸 행과 다름',d=>{d.items[0].external_id='txn-999999';}],
 ['(t) items kind 가 보낸 행과 다름',d=>{d.items[0].kind='task';}],
 ['(t) items 순서 뒤바뀜',d=>{d.items.reverse();}],
 ['(u) 비멱등인데 run.accepted_count 가 items.length 와 다름',d=>{d.run.accepted_count=3;}],
 ['(u) run.accepted_count 소수',d=>{d.run.accepted_count=1.5;}],
 ['(v) 멱등인데 run.accepted_count 음수',(d,a)=>idemFrom(a,-1)],
 ["(v) 멱등인데 run.accepted_count 문자열",(d,a)=>idemFrom(a,'2')],
 ['(v) 멱등인데 upserted 1',(d,a)=>({...idemFrom(a,2),upserted:1})],
];

test('commit 결과 (a)~(v) 누락·모순 → v2failure write, commit 1회',async()=>{
 for(const [label,fn] of commitCases){
  const db=fakeDb();mapCommit(db,fn);
  const out=await expectWrite(example('success'),db,label);
  assert.equal(db.calls.commit[0].p_rows.length,2,label);
  // ok===true 로 왔는데 계약을 어긴 경우는 incomplete commit result
  if(label.startsWith('(a)')||label.startsWith('(r)'))assert.equal(out.err.message,'incomplete commit result',label);
 }
 // (l) data null·error null 을 직접 돌려주는 commit 도 write
 let n=0;const db=fakeDb();db.deps.commit=async()=>{n++;return {data:null,error:null};};
 const out=await run(example('success'),db);
 assert.equal(out.kind,'v2failure');assert.equal(out.stage,'write');assert.equal(n,1);
});

test('commit 결과 정상 대조군: (w) 기본 성공 200, (x) 최초 readRun null 에서 멱등 응답 200, (y) failed 실행 200',async()=>{
 // (w)
 const w=fakeDb();const body=example('success');
 const ok=await run(clone(body),w);
 assert.equal(ok.status,200,JSON.stringify(ok));assert.equal(ok.body.upserted,2);assert.equal(ok.body.idempotent,false);assert.equal(commits(w),1);
 assert.deepEqual(ok.body.items.map(x=>x.external_id),['txn-000001','txn-000002']);
 // (x) 최초 readRun 은 null(조기 반환 없음) → commit 이 멱등 응답. accepted_count 는 보낸 항목 수와 달라도 됨.
 for(const accepted of [2,5,0]){
  const x=fakeDb();let reads=0;x.deps.readRun=async()=>{reads++;return {data:null,error:null};};
  mapCommit(x,(d,a)=>idemFrom(a,accepted));
  const out=await run(clone(body),x);
  assert.equal(out.status,200,JSON.stringify(out));assert.equal(commits(x),1);assert.equal(reads,1);
  assert.equal(out.body.idempotent,true);assert.equal(out.body.upserted,0);assert.deepEqual(out.body.items,[]);
  assert.deepEqual(out.body.run,{run_id:body.run.run_id,dataset:'transactions',source_system:'samsungcard',status:'success',accepted_count:accepted});
  assert.deepEqual(Object.keys(out.body).sort(),['idempotent','items','run','upserted','version']);
 }
 // (y) failed 실행(p_rows 0개): items []·upserted 0·accepted_count 0 은 정상
 const y=fakeDb();
 const failed=await run(example('failed'),y);
 assert.equal(failed.status,200,JSON.stringify(failed));assert.equal(commits(y),1);assert.deepEqual(y.calls.commit[0].p_rows,[]);
 assert.equal(failed.body.idempotent,false);assert.equal(failed.body.upserted,0);assert.deepEqual(failed.body.items,[]);
 assert.equal(failed.body.run.accepted_count,0);assert.equal(failed.body.run.status,'failed');
});

test('commit 결과 run_id 는 UUID 대소문자 무시: 대문자 요청 + 소문자 응답(최초·멱등) 200, 한 글자 다른 UUID 는 write',async()=>{
 const lower='abcdef00-0000-4000-8000-0000000000cd';const upper=lower.toUpperCase();
 const body=v2(example('success').items,{run_id:upper});
 assert.equal(parseIngestV2(clone(body),NOW).ok,true);
 // 최초(비멱등) 커밋: DB 가 uuid 로 바꿔 소문자로 돌려줌 → 200, 본문 run_id 는 DB 값 그대로
 let db=fakeDb();mapCommit(db,d=>{d.run.run_id=lower;});
 let out=await run(clone(body),db);
 assert.equal(out.status,200,JSON.stringify(out));assert.equal(commits(db),1);assert.equal(db.calls.commit[0].p_run.run_id,upper);
 assert.equal(out.body.idempotent,false);assert.equal(out.body.upserted,2);assert.equal(out.body.run.run_id,lower);
 // 멱등 응답(최초 readRun null)
 db=fakeDb();mapCommit(db,(d,a)=>idemFrom(a,2,lower));
 out=await run(clone(body),db);
 assert.equal(out.status,200,JSON.stringify(out));assert.equal(commits(db),1);assert.equal(out.body.idempotent,true);assert.equal(out.body.run.run_id,lower);
 // 한 글자 다른 UUID(다른 실행 결과)는 비멱등·멱등 모두 write
 const other='abcdef00-0000-4000-8000-0000000000ce';
 db=fakeDb();mapCommit(db,d=>{d.run.run_id=other;});
 await expectWrite(clone(body),db,'비멱등 다른 UUID');
 db=fakeDb();mapCommit(db,(d,a)=>idemFrom(a,2,other));
 await expectWrite(clone(body),db,'멱등 다른 UUID');
});

test('commit 이 AbortError 를 던지면 unexpected',async()=>{
 const err=new Error('합성 시간 초과');err.name='AbortError';
 const db=fakeDb();let n=0;db.deps.commit=async()=>{n++;throw err;};
 const out=await run(example('success'),db);
 assert.deepEqual(out,{kind:'v2failure',stage:'unexpected',err});assert.equal(n,1);
});
