'use client';
// 운영 대시보드 데이터 훅: /api/dashboard 읽기(60초 주기 + 수동 갱신)와 /api/items 쓰기(상태·할 일·메모), 로그아웃.
// 화면 상태(탭·폼·초안·펼침)는 셸이 갖고, 이 훅은 데이터 상태와 동작만 갖는다.
import {useCallback,useEffect,useRef,useState} from 'react';
import {browserDb} from '@/lib/supabase';
import {keepMemoDone,runAddTask,runChangeStatus,runCheckMemo,runRemoveTask,runSaveMemo} from '@/lib/items-actions';
import {isDashboardSnapshot} from '@/lib/dashboard-freshness';
import {appendUnique,createReadGuard} from '@/lib/dashboard-read-guard';
import type {SyncHealth} from '@/lib/dashboard-freshness';

export type Kind='transaction'|'settlement'|'news'|'benefit'|'task'|'event'|'journal';
export type Item={id:string;kind:Kind;title:string;description:string|null;amount:number|null;currency:string;status:string;category:string|null;source:string|null;due_date:string|null;event_date:string|null;url:string|null;metadata:Record<string,unknown>;updated_at?:string|null};

export function useDashboardData(){
 const [rawItems,setItems]=useState<Item[]>([]),[loading,setLoading]=useState(true),[refreshing,setRefreshing]=useState(false),[refreshNotice,setRefreshNotice]=useState(''),[error,setError]=useState(''),[userEmail,setUserEmail]=useState(''),[taskBusy,setTaskBusy]=useState(false),[taskRemoving,setTaskRemoving]=useState<string|null>(null),[updates,setUpdates]=useState<Record<string,string|null>>({}),[sourceUpdates,setSourceUpdates]=useState<Record<string,string|null>>({});
 const [hasSnapshot,setHasSnapshot]=useState(false),[syncHealth,setSyncHealth]=useState<Record<string,SyncHealth>>({});
 const readInFlight=useRef(false);
 const statusInFlight=useRef<Set<string>>(new Set()),[statusBusy,setStatusBusy]=useState<string[]>([]);
 // 상태(taskBusy·taskRemoving)가 다시 그려지기 전에 들어온 반복 제출도 막는다.
 const taskInFlight=useRef(false),removeInFlight=useRef(false);
 // 조회 중 쓰기가 시작·끝나면 그 응답은 버리고, 쓰기가 다 끝난 뒤 read(true) 로 다시 조회한다.
 const guard=useRef(createReadGuard()),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 /** keepError: 자동 재조회는 true 라 저장 실패 안내를 지우지 않는다. 사용자·주기 조회는 false. */
 const read:(keepError:boolean)=>Promise<boolean>=useCallback(async(keepError:boolean)=>{
   if(readInFlight.current||!mounted.current)return false;
   readInFlight.current=true;
   let again=false;
   try{
     const token=guard.current.startRead();
     const res=await fetch('/api/dashboard',{cache:'no-store'});
     if(res.status===401){window.location.href='/login';return false;}
     if(!res.ok)throw new Error('데이터 조회에 실패했습니다.');
     const json:unknown=await res.json();
     if(!isDashboardSnapshot(json))throw new Error('불완전한 조회 응답입니다.');
     if(!guard.current.canApply(token)){again=guard.current.markStale();return false;}
     setItems(json.items as Item[]);setUpdates(json.updates);setSourceUpdates(json.sourceUpdates);setSyncHealth(json.syncHealth);setHasSnapshot(true);if(!keepError)setError('');
     return true;
   }catch(e){setError(e instanceof Error?e.message:'연결 오류');return false;}
   finally{
     readInFlight.current=false;setLoading(false);
     if(again)setTimeout(()=>{if(mounted.current)void read(true)},0);
   }
 },[]);
 const refresh=useCallback(()=>read(false),[read]);
 const writeHooks={onWriteStart:()=>guard.current.beginWrite(),onWriteEnd:()=>{if(guard.current.endWrite()&&mounted.current)void read(true)}};
 useEffect(()=>{void refresh();const id=setInterval(()=>void refresh(),60000);return()=>clearInterval(id)},[refresh]);
 useEffect(()=>{try{void browserDb().auth.getUser().then(r=>setUserEmail(r.data.user?.email??''),()=>setUserEmail(''))}catch{setUserEmail('')}},[]);
 const manualRefresh=async()=>{
   if(refreshing)return;
   setRefreshing(true);setRefreshNotice('');
   try{if(await refresh())setRefreshNotice('DB 조회 완료 · 원본 확인 시각 참고');}
   finally{setRefreshing(false);}
 };
 // 저장은 됐는데 응답이 깨져 실패로 처리되면 상태 체크가 되돌아가 보일 수 있다. 60초 주기 refresh 가 바로잡으므로 그대로 둔다.
 const change=(x:Item,status:string)=>runChangeStatus({...writeHooks,fetchFn:fetch,inFlight:statusInFlight.current,setBusy:setStatusBusy,setItems,setError},x,status);
 /** 성공하면 true(호출자가 입력을 비운다), 실패·중복이면 false(입력 유지) */
 const addTask=async(draft:string)=>{
   if(taskBusy)return false;
   return runAddTask({...writeHooks,fetchFn:fetch,inFlight:taskInFlight,setBusy:setTaskBusy,append:row=>setItems(old=>appendUnique(old,row)),setError},draft);
 };
 const removeTask=async(x:Item)=>{
   if(taskRemoving)return;
   await runRemoveTask({...writeHooks,fetchFn:fetch,inFlight:removeInFlight,setRemoving:setTaskRemoving,archive:id=>setItems(old=>old.map(y=>y.id===id?{...y,status:'archived'}:y)),setError},x);
 };
 /** 실패하면 오류를 두고 throw 한다(호출자가 초안을 유지한다). */
 const saveMemoValue=(x:Item,value:string)=>runSaveMemo({...writeHooks,fetchFn:fetch,applyMetadata:(id,metadata)=>setItems(old=>old.map(y=>y.id===id?{...y,metadata:keepMemoDone(y.metadata,metadata)}:y)),setError},x,value);
 /** 메모 검색의 완료 체크. 거래 id 는 상태 체크(정산·할 일) id 와 겹치지 않아 진행 중 표시를 함께 쓴다. */
 const checkMemo=(x:Item,done:boolean)=>runCheckMemo({...writeHooks,fetchFn:fetch,inFlight:statusInFlight.current,setBusy:setStatusBusy,setItems,setError},x,done);
 const signOut=async()=>{await browserDb().auth.signOut();window.location.href='/login'};
 return {rawItems,updates,sourceUpdates,syncHealth,hasSnapshot,loading,error,statusBusy,userEmail,refreshing,refreshNotice,taskBusy,taskRemoving,refresh,manualRefresh,change,addTask,removeTask,saveMemoValue,checkMemo,signOut};
}
