// 화면용 /api/items 호출. 성공 응답 본문도 검증하고, 실패·'모름'은 전부 throw 한다(예외를 삼키지 않고 재시도도 없다).
// next/*·@/ 를 import 하지 않는다(tests 와 화면 훅이 함께 import).
import {asRecord,createdTaskRowMatches,memoDoneRowMatches,memoRowMatches,statusRowMatches} from './items-write.ts';

export type CreatedTaskRow={id:string;kind:'task';title:string;description:string|null;amount:number|null;currency:string;status:string;category:string|null;source:string|null;due_date:string|null;event_date:string|null;url:string|null;metadata:Record<string,unknown>;updated_at:string};

const JSON_HEADERS={'Content-Type':'application/json'};

async function call(fetchFn:typeof fetch,method:string,body:unknown):Promise<unknown>{
 const res=await fetchFn('/api/items',{method,headers:JSON_HEADERS,body:JSON.stringify(body)});
 if(!res.ok)throw new Error('요청 실패');
 return await res.json();
}

const itemOf=(data:unknown):unknown=>asRecord(data)?.item;
const strOrNull=(v:unknown):string|null|undefined=>v===null||typeof v==='string'?v:undefined;

export async function saveStatus(fetchFn:typeof fetch,id:string,status:string):Promise<void>{
 const data=await call(fetchFn,'PATCH',{action:'status',id,status});
 if(!statusRowMatches(itemOf(data),id,status))throw new Error('상태 저장 응답 불일치');
}

export async function createTask(fetchFn:typeof fetch,title:string):Promise<CreatedTaskRow>{
 const data=await call(fetchFn,'POST',{title});
 const item=itemOf(data);
 const rec=asRecord(item);
 if(rec===null||!createdTaskRowMatches(item,title))throw new Error('추가 응답 불일치');
 const description=strOrNull(rec.description),due_date=strOrNull(rec.due_date),event_date=strOrNull(rec.event_date),url=strOrNull(rec.url),source=strOrNull(rec.source),category=strOrNull(rec.category);
 const {amount,currency,metadata,id,status,title:rowTitle,updated_at}=rec;
 if(description===undefined||due_date===undefined||event_date===undefined||url===undefined||source===undefined||category===undefined)throw new Error('추가 응답 필드 이상');
 if(!(amount===null||(typeof amount==='number'&&Number.isFinite(amount))))throw new Error('추가 응답 금액 이상');
 const meta=asRecord(metadata);
 if(typeof currency!=='string'||typeof id!=='string'||typeof status!=='string'||typeof rowTitle!=='string'||typeof updated_at!=='string'||meta===null)throw new Error('추가 응답 필드 이상');
 return {id,kind:'task',title:rowTitle,description,amount,currency,status,category,source,due_date,event_date,url,metadata:meta,updated_at};
}

export async function archiveTask(fetchFn:typeof fetch,id:string):Promise<void>{
 const data=await call(fetchFn,'DELETE',{id});
 if(asRecord(data)?.deleted!==true)throw new Error('삭제 응답 불일치');
}

export async function saveMemo(fetchFn:typeof fetch,id:string,memo:string):Promise<Record<string,unknown>>{
 const data=await call(fetchFn,'PATCH',{action:'memo',id,memo});
 const item=itemOf(data);
 const meta=asRecord(asRecord(item)?.metadata);
 if(meta===null||!memoRowMatches(item,id,memo))throw new Error('메모 저장 응답 불일치');
 return meta;
}

export async function saveMemoDone(fetchFn:typeof fetch,id:string,done:boolean):Promise<void>{
 const data=await call(fetchFn,'PATCH',{action:'memo_done',id,done});
 if(!memoDoneRowMatches(itemOf(data),id,done))throw new Error('완료 체크 저장 응답 불일치');
}
