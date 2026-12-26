// 수신(/api/ingest) 처리 본체. route.ts 는 인증·설정·JSON 파싱과 DB 어댑터만 맡는다.
// 이 파일은 next/* 를 import 하지 않는다(tests 가 직접 import).
// 쓰기는 DB 함수 dashboard_ingest_commit 하나로만 한다(docs/INGEST_V2.md ⑦·⑧).
import {normalizeIncomingStatus} from './dashboard-visibility.ts';
import {validateProductionRecord,isStaleReplay} from './ingest-integrity.ts';
import {duplicateConflicts,strongTransactionKey,normalizeSourceId} from './transaction-reconciliation.ts';
import {parseIngestV2,type IngestV2Parsed,type IngestItem} from './ingest-v2.ts';

export {normalizeSourceId};

export type Row=Record<string,any>;
export type RunRow=Record<string,any>;
export type DbResult<T>={data:T;error:unknown};
export type CommitArgs={p_user:string;p_rows:Row[];p_expected:{kind:string;external_id:string;updated_at:string|null}[];p_source_ids:string[];p_known:{id:string;updated_at:string}[];p_run:Record<string,unknown>|null};
export type IngestDeps={
 readExisting(userId:string,externalIds:string[]):Promise<DbResult<Row[]|null>>;
 readCandidates(userId:string,sourceIds:string[]):Promise<DbResult<Row[]|null>>;
 readRun(userId:string,key:{run_id:string;dataset:string;source_system:string}):Promise<DbResult<RunRow|null>>;
 commit(args:CommitArgs):Promise<DbResult<unknown>>;
};
// v2 응답(version:2)은 route 가 상태와 상관없이 Cache-Control no-store 를 붙인다(결정 D).
// v2 의 DB 실패·deps 예외는 'v2failure' 로 돌려주고 route 가 503 {error:'Ingest unavailable'} 로 바꾼다.
export type IngestV2Stage='status_lookup'|'duplicate_lookup'|'run_lookup'|'write'|'unexpected';
// v1 수신은 12단계에서 제거했다. version 이 숫자 2 가 아닌 본문은 DB 를 부르지 않고 410 으로 거부한다(version:2 라 no-store).
export type IngestOutcome={kind:'response';status:number;body:object;version:2}|{kind:'v2failure';stage:IngestV2Stage;err:unknown};
export type {IngestItem};

// 키셋 페이지 조회를 끝까지 읽는다. 끝은 next_after 키가 있고 값이 null 인 것으로만 판단한다(행 개수로 판단하지 않음, 결정 E).
// '모름'은 실패: next_after 키 없음·undefined·빈 문자열·문자열 아닌 값은 invalid page cursor, rows 원소가 일반 객체가 아니면 invalid page.
// 검사 순서(한 페이지에 위반이 겹치면 앞의 것): ① error 전달 ② 페이지·rows 모양 ③ 행 id 누락·500행 초과(invalid page) ④ 커서 모양(invalid page cursor)
// ⑤ 이미 본 커서(repeated page cursor) ⑥ id 오름차순(page id order) ⑦ 커서≠마지막 행 id(page cursor mismatch) ⑧ null 이면 종료.
// fetchPage 예외는 잡지 않는다(원래 예외로 거절, 부분 결과 없음 → handleIngest 가 unexpected 로 바꿈).
type Page={data:{rows:Row[];next_after:string|null}|null;error:unknown};
// SQL 계약(supabase/migrations/20261124000100_ingest_support.sql): 한 페이지 최대 500행(n=least(greatest(p_limit,1),500)).
export const INGEST_PAGE_SIZE=500;
export async function readAllPages(fetchPage:(after:string|null)=>Promise<Page>):Promise<DbResult<Row[]|null>>{
 const rows:Row[]=[];const seen=new Set<string>();let after:string|null=null;
 while(true){
  const {data,error}=await fetchPage(after);
  if(error)return {data:null,error};
  if(!isObj(data)||!Array.isArray(data.rows)||!data.rows.every(isObj))return {data:null,error:new Error('invalid page')};
  const page:Row[]=data.rows;
  // SQL 계약: 행마다 id(비어있지 않은 문자열), 한 페이지 최대 500행. 어기면 정렬이 맞아도 invalid page.
  if(page.length>INGEST_PAGE_SIZE||!page.every(r=>typeof r.id==='string'&&r.id!==''))return {data:null,error:new Error('invalid page')};
  if(!has(data,'next_after'))return {data:null,error:new Error('invalid page cursor')};
  const next:unknown=data.next_after;
  if(next!==null&&(typeof next!=='string'||next===''))return {data:null,error:new Error('invalid page cursor')};
  if(next!==null&&seen.has(next))return {data:null,error:new Error('repeated page cursor')};
  // id 오름차순: 페이지 안은 엄격히 증가, 첫 행은 현재 after 보다 큼(종료 페이지 포함, lib/dashboard-read.ts readAllTransactions 와 같은 방식).
  for(let i=0;i<page.length;i++){const prev:string|null=i===0?after:page[i-1].id;if(prev!==null&&!(prev<page[i].id))return {data:null,error:new Error('page id order')};}
  if(next===null){rows.push(...page);return {data:rows,error:null};}
  // next_after 는 마지막 반환 행 id(행 0개인데 커서가 있으면 모순).
  if(page.length===0||next!==page[page.length-1].id)return {data:null,error:new Error('page cursor mismatch')};
  rows.push(...page);seen.add(next);after=next;
 }
}

const optionalFields=['description','amount','category','source','event_date','due_date','url'] as const;
const has=(o:object,k:string)=>Object.prototype.hasOwnProperty.call(o,k);
const key=(x:{kind:string;external_id:string})=>x.kind+':'+x.external_id;

// 저장 후 실제로 남을 값: 받은 항목에 없는 선택 필드는 기존 행 값을 쓴다.
export function effectiveRecord(x:IngestItem,prior:Row):IngestItem{
 const merged:Row={...x};
 for(const f of optionalFields)if(!has(x,f)||x[f]===undefined){if(prior[f]!==undefined)merged[f]=prior[f];}
 return merged as IngestItem;
}

// 본문 최상위가 객체이고 version 이 숫자 2 면 v2. 그 밖(version 없음, 문자열 "2", 배열 등)은 옛 v1 본문으로 보고 410 v1 ingest removed(DB 호출 없음).
export const isIngestV2Body=(body:unknown)=>typeof body==='object'&&body!==null&&!Array.isArray(body)&&(body as {version?:unknown}).version===2;
const v1Removed=():IngestOutcome=>({kind:'response',status:410,body:{error:'v1 ingest removed',hint:'send version 2'},version:2});
export async function handleIngest(body:unknown,userId:string,now:number,deps:IngestDeps):Promise<IngestOutcome>{
 if(!isIngestV2Body(body))return v1Removed();
 // 버전 판별 뒤 deps 호출에서 난 예외(adminDb 생성 실패 포함)는 여기서 잡아 v2failure 로 돌려준다.
 try{return await handleIngestV2(body,userId,now,deps);}
 catch(err){return {kind:'v2failure',stage:'unexpected',err};}
}

// ---------------- v2 (docs/INGEST_V2.md ⑤~⑧) ----------------

const isObj=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const keptMetaKeys=['dashboard_deleted','subscription_status'] as const;

// DB 조회 응답 모양 검사('모름'은 실패). SQL 은 to_jsonb(행 전체)·select('*') 로 돌려주므로 null 가능 열도 키는 있다.
const isStr=(v:unknown):v is string=>typeof v==='string';
const isCount=(v:unknown)=>typeof v==='number'&&Number.isInteger(v)&&v>=0;
const strFields=(r:Record<string,unknown>,ks:readonly string[])=>ks.every(k=>isStr(r[k]));
const rowCore=['id','kind','external_id','updated_at','status','currency'] as const;
// 기존 행(dashboard_ingest_existing): 필수 열 문자열·metadata 일반 객체, 선택 열은 키가 있고 null 또는 정해진 타입(amount 는 유한한 숫자).
export function isValidExistingRow(r:unknown):boolean{
 if(!isObj(r)||!strFields(r,rowCore)||!isObj(r.metadata))return false;
 return optionalFields.every(f=>has(r,f)&&(r[f]===null||(f==='amount'?typeof r[f]==='number'&&Number.isFinite(r[f]):isStr(r[f]))));
}
// 중복 후보 행(dashboard_ingest_candidates): 필수 열 + SQL 계약(kind transaction·status archived 아님).
export function isValidCandidateRow(r:unknown):boolean{
 return isObj(r)&&strFields(r,rowCore)&&isObj(r.metadata)&&r.kind==='transaction'&&r.status!=='archived';
}
// run_id 비교: DB 는 uuid 로 바꿔 소문자로 돌려주므로 UUID 대소문자만 무시한다(다른 UUID 는 다름).
const sameRunId=(got:unknown,sent:string)=>isStr(got)&&got.toLowerCase()===sent.toLowerCase();
// 실행 기록(dashboard_sync_runs select('*')): 요청 키와 같은 run 이고 판정·응답에 쓰는 열이 모두 정해진 타입. run_id 만 UUID 대소문자 무시.
export function isValidRunRecord(r:unknown,runKey:{run_id:string;dataset:string;source_system:string}):r is RunRow{
 if(!isObj(r))return false;
 const nullable=(k:string,ok:(v:unknown)=>boolean)=>has(r,k)&&(r[k]===null||ok(r[k]));
 return sameRunId(r.run_id,runKey.run_id)
  &&r.dataset===runKey.dataset&&r.source_system===runKey.source_system
  &&isStr(r.status)&&isCount(r.accepted_count)
  &&nullable('commit_source',isStr)&&nullable('expected_count',isCount)&&nullable('payload_digest',isStr)&&nullable('error_code',isStr);
}

// v2 행 만들기(⑧ (바)). 행 JSON 은 rawItems 에 있는 키에서 시작한다(없는 키는 넣지 않아 DB 가 기존 값을 유지).
// - status 키가 있으면 v1 과 같은 정규화·완료/보관 유지 규칙. 명시적 archived·deleted 이고 기존 행이 있으면 기존 업무 필드를 복사하고
//   metadata 는 기존 metadata → 정규화한 요청 metadata → 기존 거래 memo 순으로 합친다.
// - status 키가 없으면 status 를 넣지 않고, metadata 는 받은 metadata 에 기존 행의 dashboard_deleted·subscription_status 를 합친다.
// - 모든 경우 기존 거래 memo(문자열이면)와 완료 체크 memo_done(true·false 면)을 마지막에 합친다.
export function buildRowsV2(rawItems:Record<string,unknown>[],items:IngestItem[],current:Map<string,Row>,userId:string):Row[]{
 return items.map((x,i)=>{
  const raw=rawItems[i]??{};
  const prior=current.get(key(x));
  const prevMeta:Record<string,unknown>=isObj(prior?.metadata)?prior.metadata:{};
  const keepMemo=x.kind==='transaction'?{
   ...(typeof prevMeta.memo==='string'?{memo:prevMeta.memo}:{}),
   ...(typeof prevMeta.memo_done==='boolean'?{memo_done:prevMeta.memo_done}:{}),
  }:{};
  const row:Row={};
  for(const k of Object.keys(raw))if(k!=='status'&&k!=='metadata')row[k]=(x as Row)[k];
  if(has(raw,'status')){
   const isSubscription=x.kind==='benefit'&&x.category==='ai_subscription';
   const normalized=normalizeIncomingStatus(x.status,x.metadata,isSubscription);
   const deleting=normalized.status==='archived';
   if(deleting&&prior){
    // 보관할 때는 기존 업무 필드를 유지한다(v1 과 같음).
    const {id,created_at,updated_at,...original}=prior;
    return {...original,status:'archived',metadata:{...prevMeta,...normalized.metadata,...keepMemo},user_id:userId};
   }
   row.status=deleting?'archived':x.kind==='task'&&prior?.status==='archived'?'archived':(x.kind==='settlement'||x.kind==='task')&&prior?.status==='done'?'done':normalized.status;
   row.metadata={...normalized.metadata,...keepMemo};
  }else{
   const kept:Record<string,unknown>={};
   for(const k of keptMetaKeys)if(has(prevMeta,k))kept[k]=prevMeta[k];
   row.metadata={...x.metadata,...kept,...keepMemo};
  }
  row.user_id=userId;
  return row;
 });
}

// 저장 후 실제로 남을 currency·status(⑧ (아)): 받은 키가 있으면 그 값, 없으면 기존 행 값, 둘 다 없으면 KRW·active.
export function effectiveV2Item(x:IngestItem,raw:Record<string,unknown>,prior:Row|undefined):IngestItem{
 const currency=has(raw,'currency')?x.currency:typeof prior?.currency==='string'?prior.currency:'KRW';
 const status=has(raw,'status')?x.status:typeof prior?.status==='string'?prior.status:'active';
 return {...x,currency,status} as IngestItem;
}

const v2response=(status:number,body:object):IngestOutcome=>({kind:'response',status,body,version:2});
const v2failure=(stage:IngestV2Stage,err:unknown):IngestOutcome=>({kind:'v2failure',stage,err});
const runConflict=()=>v2response(409,{error:'Run id conflict',code:'RUN_ID_CONFLICT'});

// 실행 기록 판정(⑤): ingest_v2 기록이고 status·error_code·expected_count·payload_digest 가 모두 같으면 재전송(200 idempotent), 아니면 409.
export function judgeRunRecord(record:RunRow,parsed:Pick<IngestV2Parsed,'run'|'manifest'|'payloadDigest'>):IngestOutcome{
 const {run,manifest,payloadDigest}=parsed;
 const same=record.commit_source==='ingest_v2'&&record.status===run.status&&(record.error_code??null)===(run.error_code??null)
  &&record.expected_count!==null&&record.expected_count!==undefined&&Number(record.expected_count)===manifest.item_count
  &&record.payload_digest===payloadDigest;
 if(!same)return runConflict();
 return v2response(200,{version:2,upserted:0,items:[],run:{run_id:record.run_id,dataset:record.dataset,source_system:record.source_system,status:record.status,accepted_count:record.accepted_count},idempotent:true});
}

export async function handleIngestV2(body:unknown,userId:string,now:number,deps:IngestDeps):Promise<IngestOutcome>{
 const parsed=parseIngestV2(body,now);
 if(!parsed.ok)return v2response(422,{error:'Ingest v2 validation failed',violations:parsed.violations});
 if(parsed.itemViolations.length)return v2response(422,{error:'Ingest v2 validation failed',violations:parsed.itemViolations});
 const {run,items,rawItems,manifest,payloadDigest}=parsed;
 const runKey={run_id:run.run_id,dataset:run.dataset,source_system:run.source_system};

 // (라) 재전송·충돌 판정을 항목 상태 검사보다 먼저 한다. 기록이 없을 때만 항목 검사.
 // 실행 기록 조회 결과: null 이면 기록 없음(otherwise 를 돌려줌). 그 밖은 기록 검사를 통과해야 판정한다(undefined 는 null 과 다름).
 const judgeFound=(found:DbResult<RunRow|null>,otherwise:IngestOutcome|null):IngestOutcome|null=>{
  if(found.error)return v2failure('run_lookup',found.error);
  if(found.data===null)return otherwise;
  if(!isValidRunRecord(found.data,runKey))return v2failure('run_lookup',new Error('invalid run record'));
  return judgeRunRecord(found.data,parsed);
 };
 const first=judgeFound(await deps.readRun(userId,runKey),null);
 if(first)return first;
 // (사) 항목 충돌로 409 를 돌려주기 직전에 실행 기록을 다시 본다(그사이 같은 실행이 커밋됐으면 그 판정이 우선).
 const conflictOr=async(conflict:IngestOutcome):Promise<IngestOutcome>=>judgeFound(await deps.readRun(userId,runKey),conflict) as IngestOutcome;

 let rows:Row[]=[],expected:CommitArgs['p_expected']=[],sourceIds:string[]=[],known:{id:string;updated_at:string}[]=[];
 if(run.status==='success'){
  const existing=await deps.readExisting(userId,[...new Set(items.map(x=>x.external_id))]);
  if(existing.error||!existing.data)return v2failure('status_lookup',existing.error);
  // 키가 빠진 기존 행이면 메모·삭제 상태 유지, 오래된 재전송 판정, effectiveRecord 규칙 검사가 조용히 무력화되므로 실패로 둔다.
  if(!Array.isArray(existing.data)||!existing.data.every(isValidExistingRow))return v2failure('status_lookup',new Error('invalid existing row'));
  const current=new Map<string,Row>(existing.data.map(x=>[key(x as {kind:string;external_id:string}),x]));
  // 생략한 선택 필드는 기존 값이 남으므로 저장될 값으로 업무 규칙을 다시 검사한다(v1 과 같음).
  const effectiveViolations=items.flatMap((x,index)=>{
   const prior=current.get(key(x));
   if(!prior)return [];
   return validateProductionRecord(effectiveRecord(x,prior),now).map(error=>({index,...error}));
  });
  if(effectiveViolations.length)return v2response(422,{error:'Ingest v2 validation failed',violations:effectiveViolations});
  // (아) 충돌·중복 판정은 저장될 유효 currency·status 로 만든 항목으로 한다.
  const effective=items.map((x,i)=>effectiveV2Item(x,rawItems[i]??{},current.get(key(x))));
  const conflicts=effective.flatMap((x,index)=>{
   const prior=current.get(key(x));
   if(['archived','deleted'].includes(x.status)&&!prior)return [{index,code:'DELETE_TARGET_NOT_FOUND',field:'external_id'}];
   if(prior&&isStaleReplay(x.metadata,isObj(prior.metadata)?prior.metadata:{}))return [{index,code:'STALE_REPLAY',field:'metadata.as_of'}];
   return [];
  });
  if(conflicts.length)return conflictOr(v2response(409,{error:'Production integrity conflict',violations:conflicts}));

  const strong=effective.filter(x=>strongTransactionKey(x)!==null);
  sourceIds=[...new Set(strong.map(x=>normalizeSourceId(String(x.metadata.source_record_id))))];
  if(strong.length){
   const candidates=await deps.readCandidates(userId,sourceIds);
   if(candidates.error||!candidates.data)return v2failure('duplicate_lookup',candidates.error);
   // SQL 계약과 다른 후보는 중복 판정에서 조용히 빠져 중복 저장으로 이어질 수 있으므로 실패로 둔다.
   if(!Array.isArray(candidates.data)||!candidates.data.every(isValidCandidateRow))return v2failure('duplicate_lookup',new Error('invalid candidate row'));
   const duplicateIssues=duplicateConflicts(effective,candidates.data as any);
   if(duplicateIssues.length)return conflictOr(v2response(409,{error:'Duplicate source transaction',violations:duplicateIssues}));
   known=candidates.data.map(r=>({id:r.id,updated_at:r.updated_at}));
  }
  rows=buildRowsV2(rawItems,items,current,userId);
  expected=items.map(x=>({kind:x.kind,external_id:x.external_id,updated_at:(current.get(key(x))?.updated_at as string|undefined)??null}));
 }
 // failed(항목 0개)는 항목 검사 없이 바로 commit(실행 기록만).
 const p_run={run_id:run.run_id,dataset:run.dataset,source_system:run.source_system,status:run.status,error_code:run.error_code,item_count:manifest.item_count,payload_digest:payloadDigest,source_as_of:run.source_as_of,collected_at:run.collected_at};
 const {data,error}=await deps.commit({p_user:userId,p_rows:rows,p_expected:expected,p_source_ids:sourceIds,p_known:known,p_run});
 if(error)return v2failure('write',error);
 if(!isObj(data))return v2failure('write',new Error('unexpected commit result'));
 if(data.ok===false&&data.code==='RUN_ID_CONFLICT')return runConflict();
 if(data.ok===false&&data.code==='CONCURRENT_CHANGE')return v2response(409,{error:'Concurrent change; retry',code:'CONCURRENT_CHANGE'});
 if(data.ok!==true)return v2failure('write',new Error('unexpected commit result'));
 if(!isValidCommitResult(data,rows,p_run))return v2failure('write',new Error('incomplete commit result'));
 return v2response(200,{version:2,upserted:data.upserted,items:data.items,run:data.run,idempotent:data.idempotent});
}

// commit 성공 결과(ok:true) 검사('모름'은 실패). DB 함수 dashboard_ingest_commit 계약(ingest_support.sql (c)/(e)/(h)):
// 비멱등은 p_rows 순서대로 items·upserted=accepted_count=items 개수, 멱등은 items []·upserted 0(accepted_count 는 처음 실행 건수).
// run 은 방금 보낸 p_run 과 같은 실행이어야 한다(run_id 만 UUID 대소문자 무시: DB 가 uuid 로 바꿔 소문자로 돌려줌).
export function isValidCommitResult(r:Record<string,unknown>,sentRows:Row[],sentRun:{run_id:string;dataset:string;source_system:string;status:string}):boolean{
 const {idempotent,items,upserted,run}=r;
 if(typeof idempotent!=='boolean'||!Array.isArray(items)||!isCount(upserted)||upserted!==items.length)return false;
 if(!items.every(x=>isObj(x)&&strFields(x,['id','kind','external_id'])))return false;
 if(!isObj(run)||!sameRunId(run.run_id,sentRun.run_id)||run.dataset!==sentRun.dataset||run.source_system!==sentRun.source_system
  ||!isStr(run.status)||run.status!==sentRun.status||!isCount(run.accepted_count))return false;
 if(idempotent)return items.length===0;
 const got=items as {kind:string;external_id:string}[];
 return got.length===sentRows.length&&run.accepted_count===got.length
  &&got.every((x,i)=>x.kind===sentRows[i].kind&&x.external_id===sentRows[i].external_id);
}
