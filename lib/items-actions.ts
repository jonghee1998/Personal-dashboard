// 화면 훅의 상태 변경·추가·삭제·메모 처리 흐름(React 밖). next/*·react·@/ 를 import 하지 않는다.
import {archiveTask,createTask,saveMemo,saveStatus} from './items-client.ts';
import type {CreatedTaskRow} from './items-client.ts';
import {beginStatusChange,endStatusChange,revertStatus} from './items-state.ts';

export async function runChangeStatus<T extends {id:string;status:string}>(d:{fetchFn:typeof fetch;inFlight:Set<string>;setBusy:(ids:string[])=>void;setItems:(f:(old:T[])=>T[])=>void;setError:(s:string)=>void},x:T,status:string):Promise<void>{
 if(!beginStatusChange(d.inFlight,x.id))return;
 d.setBusy([...d.inFlight]);
 d.setItems(old=>old.map(y=>y.id===x.id?{...y,status}:y));
 try{await saveStatus(d.fetchFn,x.id,status)}
 catch{d.setItems(cur=>revertStatus(cur,x.id,status,x.status));d.setError('상태 저장에 실패했습니다')}
 finally{endStatusChange(d.inFlight,x.id);d.setBusy([...d.inFlight])}
}

export async function runAddTask(d:{fetchFn:typeof fetch;inFlight:{current:boolean};setBusy:(b:boolean)=>void;append:(row:CreatedTaskRow)=>void;setError:(s:string)=>void},draft:string):Promise<boolean>{
 const title=draft.trim();
 if(!title||d.inFlight.current)return false;
 d.inFlight.current=true;d.setBusy(true);d.setError('');
 try{const task=await createTask(d.fetchFn,title);d.append(task);return true}
 catch{d.setError('할 일을 추가하지 못했습니다. 다시 시도해 주세요.');return false}
 finally{d.inFlight.current=false;d.setBusy(false)}
}

export async function runRemoveTask(d:{fetchFn:typeof fetch;inFlight:{current:boolean};setRemoving:(id:string|null)=>void;archive:(id:string)=>void;setError:(s:string)=>void},x:{id:string}):Promise<void>{
 if(d.inFlight.current)return;
 d.inFlight.current=true;d.setRemoving(x.id);d.setError('');
 try{await archiveTask(d.fetchFn,x.id);d.archive(x.id)}
 catch{d.setError('할 일을 삭제하지 못했습니다. 다시 시도해 주세요.')}
 finally{d.inFlight.current=false;d.setRemoving(null)}
}

export async function runSaveMemo(d:{fetchFn:typeof fetch;applyMetadata:(id:string,metadata:Record<string,unknown>)=>void;setError:(s:string)=>void},x:{id:string},value:string):Promise<void>{
 const memo=value.trim();
 try{const metadata=await saveMemo(d.fetchFn,x.id,memo);d.applyMetadata(x.id,metadata);d.setError('')}
 catch{d.setError('거래 메모를 저장하지 못했습니다. 다시 시도해 주세요.');throw new Error('메모 저장 실패')}
}
