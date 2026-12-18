// /api/dashboard 의 DB 조회 판정. route.ts 는 인증과 DB 어댑터(deps)만 맡는다.
// 이 파일은 next/* 와 @/ 경로를 import 하지 않는다(tests 가 직접 import).
// '모름'(data 없음·배열 아님·행 모양 이상·501행 이상·id 순서 역행·커서 반복·요청 조건(제외 상태·혜택 분류)과 다른 행·예외)은 모두 실패다.
// 실패는 예외로 던지지 않고 값으로 돌려준다. 빈 배열 [] 은 정상이다.

export type Row=Record<string,any>;
export type DbRows={data:unknown;error:unknown};
export type GroupCategory='points'|'ai_subscription'|'applications';
export type DashboardReadDeps={
 readGroup(kind:string,category?:GroupCategory):Promise<DbRows>;
 readTransactionPage(after:string|null):Promise<DbRows>;
};
export type DashboardStage='transaction'|'settlement'|'news'|'task'|'event'|'journal'|'subscriptions'|'points'|'applications';
export type DashboardRows={transactions:Row[];settlements:Row[];news:Row[];task:Row[];event:Row[];journal:Row[];subscriptions:Row[];points:Row[];applications:Row[]};
export type DashboardReadResult=({ok:true}&DashboardRows)|{ok:false;stage:DashboardStage;error:unknown};

export const DASHBOARD_PAGE_SIZE=500;
export const DASHBOARD_MAX_TRANSACTION_PAGES=200;

const isObject=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const nonEmptyString=(v:unknown)=>typeof v==='string'&&v!=='';
const optional=(v:unknown,check:(x:unknown)=>boolean)=>v===null||v===undefined||check(v);
const validTime=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v));

// 행 모양 규칙은 여기 하나만 둔다(dashboard_items 열: supabase/migrations/20261112000000_baseline.sql).
// 응답 조립(lib/dashboard-response.ts)이 event_date 를 문자열로, updated_at 을 compareTimeDesc 로 비교하고 화면의 isDashboardSnapshot 이 metadata·시각을 검사하므로
// 이 규칙을 어긴 행이 200 으로 나가면 안 된다.
export function isDashboardRow(r:unknown):boolean{
 if(!isObject(r))return false;
 return nonEmptyString(r.id)&&nonEmptyString(r.kind)&&typeof r.external_id==='string'&&typeof r.title==='string'
  &&typeof r.status==='string'&&validTime(r.updated_at)&&isObject(r.metadata)
  &&optional(r.event_date,v=>typeof v==='string')
  &&optional(r.amount,v=>typeof v==='number'&&Number.isFinite(v))
  &&optional(r.category,v=>typeof v==='string');
}

const failure=(message:string,cause?:unknown)=>Object.assign(new Error(message),cause===undefined?{}:{cause});

// 한 번의 조회 응답 검사. 통과하면 행 배열, 아니면 Error 와 원래 error 값.
// 요청 조건(DB 필터와 같은 규칙, 문자열 완전 일치): kind 같음, status 가 archived·deleted 아님,
// category 인자가 있으면 분류 일치. isDashboardRow 는 items 쓰기 검증과 공유하므로 여기서만 검사한다.
function inRequest(r:Row,kind:string,category?:GroupCategory):boolean{
 if(r.kind!==kind||r.status==='archived'||r.status==='deleted')return false;
 if(category===undefined)return true;
 if(!('category' in r))return false; // optional 은 키 누락·undefined 도 통과시키므로 키 존재를 따로 본다
 const c=r.category;
 if(category==='applications')return c===null||(typeof c==='string'&&c!=='points'&&c!=='ai_subscription');
 return c===category;
}

function checkRows(result:unknown,kind:string,category?:GroupCategory):{rows:Row[]}|{error:unknown}{
 if(!isObject(result))return {error:failure('invalid response')};
 if(result.error)return {error:result.error};
 const data=result.data;
 if(!Array.isArray(data))return {error:failure('rows missing')};
 if(data.length>DASHBOARD_PAGE_SIZE)return {error:failure('too many rows')};
 if(!data.every(r=>isDashboardRow(r)))return {error:failure('invalid row')};
 if(!data.every(r=>inRequest(r as Row,kind,category)))return {error:failure('row outside request')};
 return {rows:data as Row[]};
}

// updated_at 을 시각 그대로(마이크로초까지) 비교한다.
// - Date.parse 만 쓰면 밀리초 미만(timestamptz 마이크로초)이 사라져 동점이 된다.
// - 문자열 비교(localeCompare 등)는 PostgreSQL 이 소수 0 을 생략한 값('…:00+00:00')과 '…:00.000001+00:00' 의 순서를 뒤집는다.
// 그래서 소수 부분을 떼어 초 단위까지는 Date.parse(오프셋 반영), 소수 부분은 9자리 정수로 비교한다.
// 거래 정렬(readAllTransactions)과 응답 조립(lib/dashboard-response.ts 의 items 정렬·updates)이 같이 쓴다.
const FRACTION=/([T ]\d{2}:\d{2}:\d{2})\.(\d+)/;
function instantKey(v:string):[number,number]{
 const m=FRACTION.exec(v);
 const seconds=m?Date.parse(v.replace(FRACTION,'$1')):NaN;
 if(!m||!Number.isFinite(seconds))return [Date.parse(v),0]; // isDashboardRow 가 Date.parse(v) 유한을 보장
 return [seconds,Number((m[2]+'000000000').slice(0,9))];
}
export const compareTimeDesc=(a:string,b:string)=>{const [as,af]=instantKey(a);const [bs,bf]=instantKey(b);return (bs-as)||(bf-af);};
// 같은 시각이면 id 오름차순(문자열 '<' 코드포인트 비교, 응답 조립의 items 정렬과 같은 규칙).
const byUpdatedDescThenId=(a:Row,b:Row)=>compareTimeDesc(a.updated_at,b.updated_at)||(a.id<b.id?-1:a.id>b.id?1:0);

// 거래 전체를 id 오름차순 키셋 페이지로 읽는다(DB: order id asc, gt('id',after), limit 500).
// 모든 행의 id 는 직전 id(페이지 사이에서는 after 커서)보다 문자열 '<' 로 엄격히 커야 한다.
export async function readAllTransactions(readPage:(after:string|null)=>Promise<DbRows>):Promise<{data:Row[];error:null}|{data:null;error:Error}>{
 const data:Row[]=[];const used=new Set<string>();let after:string|null=null;
 for(let page=1;;page++){
  let result:unknown;
  try{result=await readPage(after);}catch(err){return {data:null,error:err instanceof Error?err:failure('transaction page threw',err)};}
  const checked=checkRows(result,'transaction');
  if('error' in checked)return {data:null,error:checked.error instanceof Error?checked.error:failure('transaction read failed',checked.error)};
  let previous=after;
  for(const r of checked.rows){
   if(previous!==null&&!(previous<r.id))return {data:null,error:failure('transaction id order')};
   previous=r.id;
  }
  data.push(...checked.rows);
  if(checked.rows.length<DASHBOARD_PAGE_SIZE)break;
  const next=checked.rows[checked.rows.length-1].id as string;
  if(next===after||used.has(next))return {data:null,error:failure('repeated page cursor')};
  if(page>=DASHBOARD_MAX_TRANSACTION_PAGES)return {data:null,error:failure('too many transaction pages')};
  used.add(next);after=next;
 }
 data.sort(byUpdatedDescThenId);
 return {data,error:null};
}

type StageResult={ok:true;rows:Row[]}|{ok:false;stage:DashboardStage;error:unknown};
async function readGroupSafely(deps:DashboardReadDeps,stage:DashboardStage,kind:string,category?:GroupCategory):Promise<StageResult>{
 try{
  const checked=checkRows(category===undefined?await deps.readGroup(kind):await deps.readGroup(kind,category),kind,category);
  return 'error' in checked?{ok:false,stage,error:checked.error}:{ok:true,rows:checked.rows};
 }catch(error){return {ok:false,stage,error};}
}
async function readTransactionsSafely(deps:DashboardReadDeps):Promise<StageResult>{
 try{
  const result=await readAllTransactions(after=>deps.readTransactionPage(after));
  return result.error?{ok:false,stage:'transaction',error:result.error}:{ok:true,rows:result.data!};
 }catch(error){return {ok:false,stage:'transaction',error};}
}

// route 38~41행과 같은 9개 묶음을 병렬로 읽는다. 하나라도 실패면 ok:false(앞 결과는 버린다).
export async function readDashboardRows(deps:DashboardReadDeps):Promise<DashboardReadResult>{
 const results=await Promise.all([
  readTransactionsSafely(deps),
  readGroupSafely(deps,'settlement','settlement'),readGroupSafely(deps,'news','news'),readGroupSafely(deps,'task','task'),
  readGroupSafely(deps,'event','event'),readGroupSafely(deps,'journal','journal'),
  readGroupSafely(deps,'subscriptions','benefit','ai_subscription'),readGroupSafely(deps,'points','benefit','points'),
  readGroupSafely(deps,'applications','benefit','applications')
 ]);
 for(const r of results)if(!r.ok)return {ok:false,stage:r.stage,error:r.error};
 const [transactions,settlements,news,task,event,journal,subscriptions,points,applications]=results.map(r=>(r as {rows:Row[]}).rows);
 return {ok:true,transactions,settlements,news,task,event,journal,subscriptions,points,applications};
}
