// /api/dashboard 응답 조립(인증 결과·DB 어댑터는 주입받는다). route.ts 는 인증과 deps 만 맡는다.
// 이 파일은 next/* 와 @/ 경로를 import 하지 않는다(tests 가 직접 import).
// - 묶음 조회의 '모름'은 readDashboardRows(lib/dashboard-read.ts, 행 모양 규칙 isDashboardRow)가 실패로 판정 → 500 Read failed.
// - 실행 기록(dashboard_sync_runs) 읽기 실패·모양 이상은 화면 값을 지우지 않고 sourceHealth(lastSource,null,…) 로 대체한다.
import {readDashboardRows,compareTimeDesc,type DashboardReadDeps,type Row} from './dashboard-read.ts';
import {visibleDashboardItem} from './dashboard-visibility.ts';
import {isReportedSyntheticId} from './ingest-integrity.ts';
import {latestSourceTime,datasetFor} from './sync-audit.ts';
import {monitoredSources,sourceHealth} from './dashboard-freshness.ts';
import {mergeCardSmsTransactions} from './card-sms-merge.ts';
import {annotateCardCancellations} from './card-cancel.ts';

export type DashboardResponse={status:number;body:object;headers:Record<string,string>};
export type DashboardResponseDeps=DashboardReadDeps&{readSyncRun(dataset:string,source:string):Promise<{data:unknown;error:unknown}>};

const NO_STORE={'Cache-Control':'no-store, max-age=0'};
type CheckedRow=Row&{kind:string;external_id:string;updated_at:string;event_date?:string|null;metadata:Record<string,any>};
type Attempt={status:string;received_at:string;source_as_of?:string|null};
const isObject=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const codepoint=(a:string,b:string)=>a<b?-1:a>b?1:0;

// items 순서(입력 순서와 무관): event_date desc(문자열 코드포인트, 없음·null·'' 은 '' 로 맨 뒤)
// → updated_at desc(compareTimeDesc, 마이크로초·오프셋·소수 0 생략 반영) → id asc(코드포인트).
function byEventDateThenUpdatedThenId(a:CheckedRow,b:CheckedRow):number{
 return codepoint(b.event_date??'',a.event_date??'')||compareTimeDesc(a.updated_at,b.updated_at)||codepoint(a.id,b.id);
}
// 가장 늦은 시각. null 은 건너뛰고 전부 null 이면 null. 같은 시각(모양만 다름)이면 코드포인트가 큰 문자열.
function newest(...values:(string|null)[]):string|null{
 let best:string|null=null;
 for(const v of values){
  if(v===null)continue;
  if(best===null){best=v;continue;}
  const c=compareTimeDesc(best,v);
  if(c>0||(c===0&&v>best))best=v;
 }
 return best;
}

// 실행 기록 응답 판정(여기 하나만). 첫 행만 쓰고, 모르는 모양이면 null(기록 없음과 같게 대체 값).
function syncAttempt(result:unknown):Attempt|null{
 if(!isObject(result)||result.error)return null;
 const data=result.data;
 if(!Array.isArray(data)||data.length===0)return null;
 const first=data[0];
 if(!isObject(first))return null;
 const {status,received_at,source_as_of}=first;
 if(typeof status!=='string')return null;
 if(typeof received_at!=='string'||!Number.isFinite(Date.parse(received_at)))return null;
 if(source_as_of!==null&&source_as_of!==undefined&&typeof source_as_of!=='string')return null;
 return {status,received_at,source_as_of:source_as_of as string|null|undefined};
}

export async function buildDashboardResponse(user:{id:string}|null,deps:DashboardResponseDeps,now:Date=new Date()):Promise<DashboardResponse>{
 if(!user)return {status:401,body:{error:'Unauthorized'},headers:{}};
 const read=await readDashboardRows(deps);
 // 본문에 stage·DB 오류 내용을 넣지 않는다.
 if(!read.ok)return {status:500,body:{error:'Read failed'},headers:{...NO_STORE}};
 const {transactions,settlements,news,task,event,journal,subscriptions,points,applications}=read;
 // isDashboardRow 를 통과한 행이라 kind·external_id·updated_at 이 문자열이다.
 const groups=[transactions,settlements,news,task,event,journal,subscriptions,points,applications] as CheckedRow[][];
 const stamp=(rows:Row[]):string|null=>rows[0]?.updated_at??null;
 // Preserve event-date ordering in the UI after retrieving the latest saved records.
 // 카드 문자 거래는 피클AI 거래와 겹치면 화면에서 뺀다(lib/card-sms-merge.ts, DB 는 그대로).
 // 그다음 결제 취소(음수)를 원래 결제와 묶어 표시한다(lib/card-cancel.ts, DB 는 그대로).
 const items=annotateCardCancellations(mergeCardSmsTransactions(groups.flatMap(rows=>rows).filter(row=>visibleDashboardItem(row)&&!isReportedSyntheticId(row.external_id)))).sort(byEventDateThenUpdatedThenId);
 const source=(...datasets:string[])=>latestSourceTime(items.filter(row=>datasets.includes(datasetFor(row)??'')));
 const syncHealth=Object.fromEntries(await Promise.all(monitoredSources.map(async spec=>{
  const matching=items.filter(row=>datasetFor(row)===spec.dataset&&row.metadata?.source_system===spec.source);
  const lastSource=latestSourceTime(matching);
  // Audit read failure must not blank otherwise valid published dashboard values.
  let attempt:Attempt|null=null;
  try{attempt=syncAttempt(await deps.readSyncRun(spec.dataset,spec.source));}catch{attempt=null;}
  return [spec.key,sourceHealth(lastSource,attempt,now,spec.lagDays)];
 })));
 return {status:200,body:{items,syncHealth,sourceUpdates:{home:source('transactions','tasks','news'),finance:source('transactions','settlements','subscriptions'),news:source('news'),benefits:source('points','applications'),journal:source('events','tasks','news','points'),subscriptions:source('subscriptions'),points:source('points'),applications:source('applications')},updates:{
  home:newest(stamp(transactions),stamp(task),stamp(news)),
  finance:newest(stamp(transactions),stamp(settlements),stamp(subscriptions)),
  news:stamp(news),
  benefits:newest(stamp(points),stamp(applications)),
  journal:newest(stamp(event),stamp(task),stamp(news),stamp(points)),
  subscriptions:stamp(subscriptions),points:stamp(points),applications:stamp(applications)
 }},headers:{...NO_STORE}};
}
