// /api/items 쓰기 응답 검증. DB 가 error 없이 돌려준 값이라도 요청한 행·상태·소유자와 맞지 않으면('모름') 성공이 아니다.
// 이 파일은 next/* 와 @/ 경로를 import 하지 않는다(tests 와 화면 훅이 함께 import).
// 행 모양 규칙은 dashboard-read.ts 의 isDashboardRow 하나만 쓴다.
import {isDashboardRow} from './dashboard-read.ts';

export const WRITE_UNVERIFIED={error:'Write unverified'};

/** 일반 객체(배열·null 아님)만 Record 로 좁힌다. 타입 단언은 이 검사 뒤 이 한 곳에서만 한다. */
export const asRecord=(v:unknown):Record<string,unknown>|null=>typeof v==='object'&&v!==null&&!Array.isArray(v)?(v as Record<string,unknown>):null;

const row=(data:unknown):Record<string,unknown>|null=>isDashboardRow(data)?asRecord(data):null;
const ownedBy=(data:unknown,userId:unknown):boolean=>typeof userId==='string'&&userId!==''&&asRecord(data)?.user_id===userId;

const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 같은 UUID 인지(대소문자 표기 차이만 허용). 둘 다 UUID 모양 문자열이 아니면 값이 같아도 false. */
export function sameUuid(got:unknown,sent:unknown):boolean{
 return typeof got==='string'&&typeof sent==='string'&&UUID_RE.test(got)&&UUID_RE.test(sent)&&got.toLowerCase()===sent.toLowerCase();
}

/** 상태 수정 응답: 같은 id·같은 status 의 정산·할 일 행 */
export function statusRowMatches(data:unknown,id:unknown,status:unknown):boolean{
 const rec=row(data);
 return rec!==null&&sameUuid(rec.id,id)&&rec.status===status&&(rec.kind==='settlement'||rec.kind==='task');
}

/** 메모 수정 응답: 같은 id 의 거래 행이고 metadata.memo 가 저장한(trim 된) 값 */
export function memoRowMatches(data:unknown,id:unknown,memo:unknown):boolean{
 const rec=row(data);
 return rec!==null&&sameUuid(rec.id,id)&&rec.kind==='transaction'&&asRecord(rec.metadata)?.memo===memo;
}

/** 완료 체크 응답: 같은 id 의 거래 행이고 metadata.memo_done 이 저장한 값 */
export function memoDoneRowMatches(data:unknown,id:unknown,done:boolean):boolean{
 const rec=row(data);
 return rec!==null&&sameUuid(rec.id,id)&&rec.kind==='transaction'&&asRecord(rec.metadata)?.memo_done===done;
}

/** 할 일 추가 응답: 같은 제목의 pending 할 일 행 */
export function createdTaskRowMatches(data:unknown,title:unknown):boolean{
 const rec=row(data);
 return rec!==null&&rec.kind==='task'&&rec.status==='pending'&&rec.title===title;
}

// 서버용: 행의 user_id 가 로그인 사용자와 같아야 한다(adminDb 는 RLS 를 우회하므로 POST 에 특히 필요).
export function isStatusWriteResult(data:unknown,id:unknown,status:unknown,userId:unknown):boolean{
 return statusRowMatches(data,id,status)&&ownedBy(data,userId);
}
export function isMemoWriteResult(data:unknown,id:unknown,memo:unknown,userId:unknown):boolean{
 return memoRowMatches(data,id,memo)&&ownedBy(data,userId);
}
type DbRow={data:unknown;error:unknown};
/** read: 본인 거래의 metadata·updated_at(없으면 data null). update: updated_at 이 그대로일 때만 쓰고 바뀐 행을 돌려준다(그사이 바뀌었으면 data null). */
export type MemoDoneDeps={read():Promise<DbRow>;update(metadata:Record<string,unknown>,updatedAt:string):Promise<DbRow>};
const MEMO_DONE_TRIES=5;
/** 완료 체크 저장: 읽은 metadata 에 memo_done 만 바꿔 쓴다. 그사이 다른 쓰기가 있었으면 다시 읽는다(메모·다른 칸을 덮어쓰지 않음). */
export async function writeMemoDone(deps:MemoDoneDeps,id:string,done:boolean,userId:string):Promise<{ok:true;item:unknown}|{ok:false;status:number}>{
 for(let i=0;i<MEMO_DONE_TRIES;i++){
  const found=await deps.read();
  if(found.error)return {ok:false,status:400};
  if(found.data==null)return {ok:false,status:404};
  const current=asRecord(found.data),metadata=asRecord(current?.metadata);
  if(metadata===null||typeof current?.updated_at!=='string')return {ok:false,status:500};
  const saved=await deps.update({...metadata,memo_done:done},current.updated_at);
  if(saved.error)return {ok:false,status:400};
  if(saved.data==null)continue;
  return memoDoneRowMatches(saved.data,id,done)&&ownedBy(saved.data,userId)?{ok:true,item:saved.data}:{ok:false,status:500};
 }
 return {ok:false,status:409};
}
/** 생성 응답: 서버가 만든 external_id 와 엄격히 같아야 한다(빈 값·비문자열은 거부). */
export function isCreatedTaskResult(data:unknown,title:unknown,externalId:unknown,userId:unknown):boolean{
 return createdTaskRowMatches(data,title)&&typeof externalId==='string'&&externalId!==''&&asRecord(data)?.external_id===externalId&&ownedBy(data,userId);
}

/** 삭제(보관) 응답: select('id') 라 id 만 온다. 소유자는 쿼리의 eq('user_id') 로 이미 제한된다. */
export function isArchivedTaskResult(data:unknown,id:unknown):boolean{
 const rec=asRecord(data);
 return rec!==null&&sameUuid(rec.id,id);
}
