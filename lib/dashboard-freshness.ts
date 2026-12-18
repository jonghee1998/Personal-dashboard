// A failed read is not an empty successful snapshot. Never substitute synthetic zero values.
// collect = 피클AI 수집 시각(서울), lagDays = 그 수집이 대시보드 반영일보다 며칠 앞서는지(카드 거래는 전날 밤 수집 → 1).
export const monitoredSources=[
 {key:'transactions',dataset:'transactions',source:'samsungcard',label:'삼성카드 거래',collect:'22:00',lagDays:1},
 {key:'samsungPoints',dataset:'points',source:'samsungcard',label:'삼성카드 포인트',collect:'07:00',lagDays:0},
 {key:'naverPoints',dataset:'points',source:'naverpay',label:'네이버페이 포인트',collect:'07:00',lagDays:0},
 {key:'news',dataset:'news',source:'news_rss',label:'뉴스',collect:'07:00',lagDays:0}
] as const;
export type SyncHealth={state:'current'|'delayed'|'failed'|'unknown';last_source_at:string|null;last_attempt_at:string|null;last_status:string|null};
type Attempt={status:string;received_at:string;source_as_of?:string|null};
const validTime=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
export function seoulDay(value:string|Date):string|null{
 const date=new Date(value);if(!Number.isFinite(date.valueOf()))return null;
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
 const part=(type:string)=>parts.find(p=>p.type===type)?.value??'';
 return part('year')+'-'+part('month')+'-'+part('day');
}
// 피클AI 일정(docs/INGEST_V2.md ⑧): 데이터별 수집(monitoredSources.collect, 카드 거래는 전날 22:00) → 매일 07:20 일괄 반영.
// 08:00(여유 40분)이 지나야 그날 반영분을 기대한다 — 그 전에는 전날 반영분도 정상으로 본다.
export const SYNC_SCHEDULE={send:'07:20',deadline:'08:00'} as const;
function seoulMinutes(date:Date){
 const p=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);
 const n=(t:string)=>Number(p.find(x=>x.type===t)?.value??0);
 return n('hour')*60+n('minute');
}
/** 지금 화면에 있어야 할 원본의 서울 날짜: 08:00 전이면 어제 반영분, 이후면 오늘 반영분. lagDays 만큼 더 앞(전날 밤 수집 등). */
export function expectedSourceDay(now=new Date(),lagDays=0):string{
 const [h,m]=SYNC_SCHEDULE.deadline.split(':').map(Number);
 const back=(seoulMinutes(now)<h*60+m?1:0)+lagDays;
 return seoulDay(new Date(now.valueOf()-back*86400000))!;
}
export function sourceHealth(lastSource:unknown,attempt:Attempt|null,now=new Date(),lagDays=0):SyncHealth{
 const source=validTime(lastSource)&&Date.parse(lastSource)<=now.valueOf()+300000?lastSource:null;
 const lastAttempt=validTime(attempt?.received_at)?attempt.received_at:null;
 const status=attempt?.status??null;
 // A failed/partial attempt is not a publication. Preserve existing source timestamp.
 const failed=!!lastAttempt&&['failed','partial','quarantined'].includes(status??'');
 const state=failed?'failed':!source?'unknown':seoulDay(source)!>=expectedSourceDay(now,lagDays)?'current':'delayed';
 return {state,last_source_at:source,last_attempt_at:lastAttempt,last_status:status};
}
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export const DASHBOARD_TIME_KEYS=['home','finance','news','benefits','journal','subscriptions','points','applications'] as const;
const timestampMap=(v:unknown)=>object(v)&&DASHBOARD_TIME_KEYS.every(k=>Object.prototype.hasOwnProperty.call(v,k))&&Object.values(v).every(x=>x===null||validTime(x));
const optional=(x:unknown,ok:(y:unknown)=>boolean)=>x===undefined||x===null||ok(x);
const isStr=(y:unknown)=>typeof y==='string';
const itemFieldsOk=(x:Record<string,unknown>)=>optional(x.amount,y=>typeof y==='number'&&Number.isFinite(y))
 &&['description','category','source','event_date','due_date','url','currency'].every(k=>optional(x[k],isStr))
 &&optional(x.updated_at,validTime);
export function isDashboardSnapshot(v:unknown):v is {items:any[];updates:Record<string,string|null>;sourceUpdates:Record<string,string|null>;syncHealth:Record<string,SyncHealth>}{
 if(!object(v)||!Array.isArray(v.items)||!timestampMap(v.updates)||!timestampMap(v.sourceUpdates)||!object(v.syncHealth))return false;
 const kinds=['transaction','settlement','news','benefit','task','event','journal'];
 if(!v.items.every(x=>object(x)&&typeof x.id==='string'&&typeof x.title==='string'&&typeof x.kind==='string'&&kinds.includes(x.kind)&&typeof x.status==='string'&&object(x.metadata)&&itemFieldsOk(x)))return false;
 return monitoredSources.every(({key})=>{const h=(v.syncHealth as Record<string,unknown>)[key];return object(h)&&typeof h.state==='string'&&['current','delayed','failed','unknown'].includes(h.state)&&(h.last_source_at===null||validTime(h.last_source_at))&&(h.last_attempt_at===null||validTime(h.last_attempt_at))&&(h.last_status===null||typeof h.last_status==='string');});
}
export function registeredCoverageDay(sourceAt:string|null,dates:(string|null|undefined)[],now=new Date()){
 const today=seoulDay(now)!;
 const source=sourceAt?seoulDay(sourceAt):null;
 const registered=dates.filter((d):d is string=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&d<=today);
 // Do not conceal already registered transactions even if their source has no provenance.
 return [source&&source<=today?source:null,...registered].filter((d):d is string=>!!d).sort().at(-1)??null;
}
