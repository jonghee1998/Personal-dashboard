// 화면 훅의 상태 변경·추가·삭제·메모 처리 흐름(React 밖). next/*·react·@/ 를 import 하지 않는다.
import {archiveTask,createTask,saveMemo,saveMemoDone,saveStatus} from './items-client.ts';
import type {CreatedTaskRow} from './items-client.ts';
import {beginStatusChange,endStatusChange,revertStatus} from './items-state.ts';

// 쓰기 시작·끝 알림: 요청 직전에 onWriteStart 1번, 결과 반영·오류 기록이 끝난 뒤 onWriteEnd 1번.
type WriteHooks={onWriteStart?:()=>void;onWriteEnd?:()=>void};

export async function runChangeStatus<T extends {id:string;status:string}>(d:{fetchFn:typeof fetch;inFlight:Set<string>;setBusy:(ids:string[])=>void;setItems:(f:(old:T[])=>T[])=>void;setError:(s:string)=>void}&WriteHooks,x:T,status:string):Promise<void>{
 if(!beginStatusChange(d.inFlight,x.id))return;
 d.setBusy([...d.inFlight]);
 d.setItems(old=>old.map(y=>y.id===x.id?{...y,status}:y));
 d.onWriteStart?.();
 try{await saveStatus(d.fetchFn,x.id,status)}
 catch{d.setItems(cur=>revertStatus(cur,x.id,status,x.status));d.setError('상태 저장에 실패했습니다')}
 finally{endStatusChange(d.inFlight,x.id);d.setBusy([...d.inFlight]);d.onWriteEnd?.()}
}

export async function runAddTask(d:{fetchFn:typeof fetch;inFlight:{current:boolean};setBusy:(b:boolean)=>void;append:(row:CreatedTaskRow)=>void;setError:(s:string)=>void}&WriteHooks,draft:string):Promise<boolean>{
 const title=draft.trim();
 if(!title||d.inFlight.current)return false;
 d.inFlight.current=true;d.setBusy(true);d.setError('');
 d.onWriteStart?.();
 try{const task=await createTask(d.fetchFn,title);d.append(task);return true}
 catch{d.setError('할 일을 추가하지 못했습니다. 다시 시도해 주세요.');return false}
 finally{d.inFlight.current=false;d.setBusy(false);d.onWriteEnd?.()}
}

export async function runRemoveTask(d:{fetchFn:typeof fetch;inFlight:{current:boolean};setRemoving:(id:string|null)=>void;archive:(id:string)=>void;setError:(s:string)=>void}&WriteHooks,x:{id:string}):Promise<void>{
 if(d.inFlight.current)return;
 d.inFlight.current=true;d.setRemoving(x.id);d.setError('');
 d.onWriteStart?.();
 try{await archiveTask(d.fetchFn,x.id);d.archive(x.id)}
 catch{d.setError('할 일을 삭제하지 못했습니다. 다시 시도해 주세요.')}
 finally{d.inFlight.current=false;d.setRemoving(null);d.onWriteEnd?.()}
}

export async function runSaveMemo(d:{fetchFn:typeof fetch;applyMetadata:(id:string,metadata:Record<string,unknown>)=>void;setError:(s:string)=>void}&WriteHooks,x:{id:string},value:string):Promise<void>{
 const memo=value.trim();
 d.onWriteStart?.();
 try{const metadata=await saveMemo(d.fetchFn,x.id,memo);d.applyMetadata(x.id,metadata);d.setError('')}
 catch{d.setError('거래 메모를 저장하지 못했습니다. 다시 시도해 주세요.');throw new Error('메모 저장 실패')}
 finally{d.onWriteEnd?.()}
}

type Metadata=Record<string,unknown>;
/** metadata 의 완료 체크만 바꾼다. 켬·끔이 아니면(체크한 적 없음) 그 칸을 뺀다. */
const withMemoDone=(metadata:Metadata,done:unknown):Metadata=>{
 const {memo_done:_old,...rest}=metadata;
 return typeof done==='boolean'?{...rest,memo_done:done}:rest;
};
/** 메모 저장 응답을 화면 행에 넣을 때 화면의 완료 체크를 남긴다(카드 문자에서 이어받은 체크는 응답의 DB 행에 없다). */
export const keepMemoDone=(current:Metadata,saved:Metadata):Metadata=>typeof current.memo_done==='boolean'?withMemoDone(saved,current.memo_done):saved;

/** 완료 체크: 누르자마자 바꾸고, 저장하지 못하면 누르기 전 값으로 되돌린다. 화면 행에는 memo_done 만 반영해 문자에서 이어받은 메모를 지우지 않는다. */
export async function runCheckMemo<T extends {id:string;metadata:Metadata}>(d:{fetchFn:typeof fetch;inFlight:Set<string>;setBusy:(ids:string[])=>void;setItems:(f:(old:T[])=>T[])=>void;setError:(s:string)=>void}&WriteHooks,x:T,done:boolean):Promise<void>{
 if(!beginStatusChange(d.inFlight,x.id))return;
 const show=(value:unknown)=>d.setItems(old=>old.map(y=>y.id===x.id?{...y,metadata:withMemoDone(y.metadata,value)}:y));
 d.setBusy([...d.inFlight]);d.setError('');
 show(done);
 d.onWriteStart?.();
 try{await saveMemoDone(d.fetchFn,x.id,done)}
 catch{show(x.metadata.memo_done);d.setError('완료 체크를 저장하지 못했습니다. 다시 시도해 주세요.')}
 finally{endStatusChange(d.inFlight,x.id);d.setBusy([...d.inFlight]);d.onWriteEnd?.()}
}
