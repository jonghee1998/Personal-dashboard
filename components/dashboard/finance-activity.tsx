import {useState} from 'react';
import {Check,ChevronDown,Search} from 'lucide-react';
import {categoryGroups,cycleAmountLabel,cycleBasisNote,cycleGroups,detailRows,installmentLabel,isAggregateWithoutDetail,isMemoDone,koreanDate,memoSearch,memoSummary} from '@/lib/finance-view';
import {paymentTime} from '@/lib/transaction-time';
import {cancelNote} from '@/lib/card-cancel';
import type {MemoEditorProps,MemoPlace} from './finance-tab';
import type {Item} from './use-dashboard-data';
import type {PlannedLine} from '@/lib/card-bill';
import TransactionMemoEditor from './transaction-memo-editor';

export const won=(amount:number|null)=>amount===null?'미확인':amount.toLocaleString('ko-KR')+'원';
const PAGE_SIZE=8;
const memoText=(item:Item)=>typeof item.metadata.memo==='string'?item.metadata.memo:'';

function TransactionRow({item,place,editor,onSelect,onCheck,checkBusy}:{
 item:Item;
 place:Exclude<MemoPlace,'day'>;
 editor:MemoEditorProps;
 onSelect?:(date:string)=>void;
 /** 있으면(메모 검색) 완료 체크 칸을 보인다. */
 onCheck?:(item:Item,done:boolean)=>unknown;
 checkBusy?:boolean;
}){
 const memo=memoText(item);
 const editing=editor.editingMemo?.id===item.id&&editor.editingMemo.place===place;
 const date=item.event_date?koreanDate(item.event_date):null;
 const dateLabel=date?[date,paymentTime(item)].filter(Boolean).join(' · '):['날짜 없음',item.source].filter(Boolean).join(' · ');
 const identity=<><strong>{item.title}</strong><small>{dateLabel}</small>{memo&&<small className="financeSavedMemo">{memo}</small>}</>;
 const details=place==='category'?detailRows(item):[];
 const done=onCheck!==undefined&&isMemoDone(item);

 return <article className={'financeTransaction'+(done?' memoDone':'')}>
   <div className="financeTransactionRow">
     {onCheck&&<button type="button" role="checkbox" className={'check'+(done?' checked':'')} aria-checked={done}
       aria-busy={checkBusy||undefined} aria-label={item.title+' 완료 체크'} onClick={()=>void onCheck(item,!done)}>
       {done&&<Check size={14} aria-hidden="true"/>}
     </button>}
     {onSelect&&date
       ? <button type="button" className="financeSearchResult" onClick={()=>onSelect(date)}>{identity}</button>
       : <div className="financeTransactionIdentity">{identity}</div>}
     <div className="financeTransactionAmount">
       <strong>{item.amount===null?'금액 미등록':won(item.amount)}</strong>
       <small className="financeInstallment">{installmentLabel(item)}{cancelNote(item)}</small>
       <button type="button" className="financeAction" aria-label={item.title+' 메모 '+(memo?'수정':'추가')}
         onClick={()=>editing?editor.cancelMemo():editor.startMemo(item,place)}>{editing?'닫기':memo?'수정':'메모 추가'}</button>
     </div>
   </div>
   {editing&&<TransactionMemoEditor item={item} editor={editor} label={item.title+' 메모'}/>}
   {details.length>0&&<ul className="financeSubItems">
     {details.map((line,index)=><li key={index}>
       <div><span>{line.title}</span>
         {(line.date||line.time)&&<small>{[line.date?.slice(0,10),line.time].filter(Boolean).join(' · ')}</small>}
       </div>
       <strong>{line.amount===null?'금액 미등록':won(line.amount)}</strong>
     </li>)}
   </ul>}
   {place==='category'&&isAggregateWithoutDetail(item)&&<p className="financeAggregateNote">합산 거래 · 상세 내역 없음</p>}
 </article>;
}

function ExpenseGroup({title,subtitle,amount,amountNote,basisNote,emptyMessage,ratio,open,toggle,more,toggleMore,items,planned=[],place,editor}:{
 title:string;
 subtitle:string;
 amount:string;
 amountNote?:string;
 ratio:number;
 basisNote?:string;
 emptyMessage?:string;
 open:boolean;
 toggle:()=>void;
 more:boolean;
 toggleMore:()=>void;
 items:Item[];
 planned?:readonly PlannedLine[];
 place:'monthly'|'category';
 editor:MemoEditorProps;
}){
 return <div className="financeExpenseGroup">
   <button type="button" className="financeGroupToggle" aria-expanded={open} onClick={toggle}>
     <span className="financeGroupHeading">
       <span><b>{title}</b><small>{subtitle}</small></span>
       <span className="financeGroupAmount">
         <b>{amount}</b>
         {amountNote&&<small>{amountNote}</small>}
         {basisNote&&<small>{basisNote}</small>}
       </span>
       <ChevronDown size={16} aria-hidden="true"/>
     </span>
     <span className="financeGroupTrack" aria-hidden="true"><span style={{width:Math.min(100,Math.max(0,ratio*100))+'%'}}/></span>
   </button>
   {open&&planned.length>0&&<ul className="financePlannedLines" aria-label={title+' 정해진 돈'}>
     {planned.map((line,index)=><li key={index}>
       <div><span>{line.title}</span><small>{line.note}</small></div>
       <strong>{won(line.amount)}</strong>
     </li>)}
   </ul>}
   {open&&items.length>0&&<div className="financeGroupItems">
     {items.slice(0,more?items.length:PAGE_SIZE).map(item=><TransactionRow key={item.id} item={item} place={place} editor={editor}/>)}
     {items.length>PAGE_SIZE&&<button type="button" className="financeAction" onClick={toggleMore}>
       {more?'간단히 보기':`외 ${items.length-PAGE_SIZE}건 더 보기`}
     </button>}
   </div>}
   {open&&emptyMessage&&<p className="empty">{emptyMessage}</p>}
 </div>;
}

/** 월별 줄 금액 아래 기준 문구. 진행 중 주기에 정해진 돈이 없으면 따로 적지 않는다. */
function monthlyBasisNote(group:ReturnType<typeof cycleGroups<Item>>[number]){
 if(group.basis==='estimate'&&!group.plannedTotal) return group.live||group.total===null?undefined:'승인 내역 기준';
 return cycleBasisNote(group)??undefined;
}

const toggleKey=(keys:string[],key:string)=>keys.includes(key)?keys.filter(value=>value!==key):[...keys,key];

type Props={
 transactions:Item[];
 cycles:ReturnType<typeof cycleGroups<Item>>;
 editor:MemoEditorProps;
 checkMemo:(item:Item,done:boolean)=>unknown;
 checkBusy:readonly string[];
 query:string;
 setQuery:(query:string)=>void;
 onSelect:(date:string)=>void;
 openCategories:string[];
 toggleCategory:(category:string)=>void;
 moreCategories:string[];
 toggleMoreCategory:(category:string)=>void;
};

export default function FinanceActivity({transactions,cycles,editor,checkMemo,checkBusy,query,setQuery,onSelect,
 openCategories,toggleCategory,moreCategories,toggleMoreCategory}:Props){
 const [toggledCycles,setToggledCycles]=useState<string[]>([]);
 const [moreCycles,setMoreCycles]=useState<string[]>([]);
 const result=memoSearch(transactions,query);
 // 카테고리별 지출은 결제월 하나(기본: 이번 결제월) 범위만 — 월별 지출과 같은 결제월 묶음을 쓴다.
 const [categoryCycleKey,setCategoryCycleKey]=useState<string|null>(null);
 const categoryCycle=cycles.find(group=>group.label===categoryCycleKey)??cycles[0];
 // 날짜 없는 거래는 어느 결제월에도 속하지 않으므로 이번 결제월 보기에만 함께 보여 준다(숨기지 않음).
 const undated=categoryCycle?.live?transactions.filter(item=>!item.event_date):[];
 const categories=categoryGroups([...(categoryCycle?.items??[]),...undated]);
 const categoryTotal=categories.reduce((total,[,group])=>total+group.total,0);
 const maxCycle=Math.max(1,...cycles.map(group=>group.total??0));

 return <>
   <section className="panel financeMemoSearch">
     <h2>메모 검색</h2>
     <label className="financeSearchField">
       <Search size={16} aria-hidden="true"/>
       <input type="search" aria-label="메모 검색" placeholder="거래 메모 검색" value={query} onChange={event=>setQuery(event.target.value)}/>
     </label>
     <div className="financeSearchChips">
       {['정산','경비','선물'].map(chip=><button type="button" key={chip} className="financeAction"
         aria-pressed={query===chip} onClick={()=>setQuery(query===chip?'':chip)}>{chip}</button>)}
     </div>
     {query.trim()&&<>
       <p className="financeSearchSummary" role="status">{memoSummary(query,result.items)}</p>
       {result.items.map(item=><TransactionRow key={item.id} item={item} place="search" editor={editor} onSelect={onSelect}
         onCheck={checkMemo} checkBusy={checkBusy.includes(item.id)}/>)}
     </>}
   </section>

   <section className="panel financeMonthly">
     <h2>월별 지출</h2>
     {cycles.map(group=>{
       const key=group.label;
       const empty=group.total===0&&group.items.length===0;
       const amount=cycleAmountLabel(group);
       const open=group.live!==toggledCycles.includes(key);
       return <ExpenseGroup key={key} title={group.label} subtitle={group.range} amount={amount}
         amountNote={empty&&!group.live?'(등록 내역 0건)':group.installmentTotal===null?undefined:`(할부 ${won(group.installmentTotal)})`}
         ratio={(group.total??0)/maxCycle} open={open} toggle={()=>setToggledCycles(keys=>toggleKey(keys,key))}
         more={moreCycles.includes(key)} toggleMore={()=>setMoreCycles(keys=>toggleKey(keys,key))}
         items={group.basis==='confirmed'?group.statementLines:group.items} planned={group.planned} place="monthly" editor={editor}
         basisNote={monthlyBasisNote(group)} emptyMessage={empty&&group.live?'등록 내역 0건':undefined}/>;
     })}
   </section>

   <section className="panel financeCategories">
     <div className="sectionTitle categoryCycleTitle"><h2>카테고리별 지출</h2>
       {categoryCycle&&<select className="categoryCycleSelect" aria-label="카테고리별 지출 결제월" value={categoryCycle.label}
         onChange={event=>setCategoryCycleKey(event.target.value)}>
         {cycles.map(group=><option key={group.label} value={group.label}>{group.label} · {group.range}</option>)}
       </select>}
     </div>
     {categories.map(([category,group])=>{
       const ratio=categoryTotal?group.total/categoryTotal:0;
       group.items.sort((a,b)=>(b.amount??-Infinity)-(a.amount??-Infinity)||(b.event_date??'').localeCompare(a.event_date??''));
       return <ExpenseGroup key={category} title={category} subtitle={group.count+'건'}
         amount={won(group.total)} amountNote={new Intl.NumberFormat('ko-KR',{style:'percent',maximumFractionDigits:1}).format(ratio)}
         ratio={ratio} open={openCategories.includes(category)} toggle={()=>toggleCategory(category)}
         more={moreCategories.includes(category)} toggleMore={()=>toggleMoreCategory(category)}
         items={group.items} place="category" editor={editor}/>;
     })}
     {!categories.length&&<p className="empty">{categoryCycle?.label??'이 결제월'} 지출 내역 없음</p>}
   </section>
 </>;
}
