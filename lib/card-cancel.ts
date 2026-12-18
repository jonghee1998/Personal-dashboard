// 카드 결제 취소(음수 거래)를 원래 승인 결제와 묶는다(docs/INGEST_V2.md ⑫).
// - 취소 = 카드 거래(삼성카드 문자 samsungcard_sms 또는 피클AI samsungcard) 중 금액이 음수인 승인 행(명세서 줄 제외).
// - 원래 결제 = 같은 가맹점(법인 표기·기호를 뺀 이름이 같거나 한쪽이 다른 쪽을 포함, 앞 글자만 같은 것은 다른 가맹점)·취소일 이전 180일 안·아직 취소되지 않은 금액이 취소 금액 이상인 양수 거래.
//   남은 금액이 취소 금액과 같은 것(전체 취소) → 가까운 날짜 순으로 고른다. 부분 취소는 여러 번 묶일 수 있다.
//   그래도 같으면 id 순(id 가 없으면 금액·제목·메모·카테고리 순), 취소도 시각이 같으면 id 순 — 입력 순서와 상관없음.
// - 묶은 결과는 metadata.cancel_link 로만 표시한다(DB 행은 바꾸지 않는다). 화면의 일별·카테고리 합계는 spendAmount 로
//   취소된 만큼 빼고, 묶인 취소 행은 0 으로 센다. 원래 결제를 못 찾은 취소는 음수 그대로 센다(합계가 맞게).
// - 월별 청구 예상(card-bill.ts)은 원래 금액을 그대로 더한다: 승인 +X 와 취소 −X 가 같은 결제월이면 0,
//   다른 결제월이면 카드사처럼 취소한 달 청구에서 빠진다.
// 이 파일은 next/* 를 import 하지 않는다(tests 가 직접 import).
import {isStatementLine} from './card-bill.ts';
import {paymentTime} from './transaction-time.ts';

type Tx={id?:string|number|null;kind?:string;title?:string|null;amount?:number|null;event_date?:string|null;category?:string|null;metadata?:Record<string,unknown>|null};
export type CancelLink=
 |{status:'full'|'partial';cancelled:number}
 |{status:'matched';original_date:string|null};

const CARD_SOURCES=new Set(['samsungcard','samsungcard_sms']);
const MATCH_DAYS=180;
const DAY_MS=86_400_000;

const meta=(x:Tx)=>x.metadata??{};
const day=(x:Tx)=>typeof x.event_date==='string'&&/^\d{4}-\d{2}-\d{2}/.test(x.event_date)?x.event_date.slice(0,10):null;
const isCardApproval=(x:Tx)=>(x.kind===undefined||x.kind==='transaction')&&CARD_SOURCES.has(String(meta(x).source_system??''))
 &&typeof x.amount==='number'&&Number.isFinite(x.amount)&&x.amount!==0
 &&!isStatementLine({title:x.title??'',amount:x.amount,event_date:x.event_date??null,metadata:meta(x),kind:x.kind});

/** 가맹점 이름 비교용: 법인 표기((주)·㈜·주식회사)·기호·공백을 빼고 소문자로. */
export const merchantKey=(name:unknown)=>typeof name==='string'
 ?name.replace(/\(\s*주\s*\)|㈜|주식회사|\(\s*유\s*\)|유한회사/g,'').replace(/[\s()*.\-_/,·]/g,'').toLowerCase():'';
export function sameMerchant(a:unknown,b:unknown){
 const x=merchantKey(a),y=merchantKey(b);
 if(!x||!y)return false;
 return x===y||(Math.min(x.length,y.length)>=2&&(x.includes(y)||y.includes(x)));
}

/** 행 전체 내용 키: 객체 키를 사전순으로 정렬해 재귀적으로 JSON 문자열로(undefined 는 생략). 동점을 끝까지 정할 때 쓴다. */
export function rowKey(x:unknown):string{
 const norm=(v:unknown):unknown=>{
  if(Array.isArray(v))return v.map(e=>e===undefined?null:norm(e));
  if(v&&typeof v==='object'){
   const out:Record<string,unknown>={};
   for(const k of Object.keys(v as Record<string,unknown>).sort()){
    const e=(v as Record<string,unknown>)[k];
    if(e!==undefined)out[k]=norm(e);
   }
   return out;
  }
  return v;
 };
 return JSON.stringify(norm(x))??'';
}

// 동점 키: 문자열 < > 비교(localeCompare 아님). id 가 없으면 ''.
const idKey=(x:Tx)=>x.id===undefined||x.id===null?'':String(x.id);
const memoKey=(x:Tx)=>{const m=meta(x).memo;return typeof m==='string'?m:'';};
const categoryKey=(x:Tx)=>typeof x.category==='string'?x.category:'';
const titleKey=(x:Tx)=>typeof x.title==='string'?x.title:'';
const cmpStr=(a:string,b:string)=>a<b?-1:a>b?1:0;
/** 시각 다음 동점: id → 금액 오름차순 → 제목 → 메모 → 카테고리 → 행 전체 내용. */
const tieBreak=(a:Tx,b:Tx)=>cmpStr(idKey(a),idKey(b))
 ||(a.amount as number)-(b.amount as number)
 ||cmpStr(titleKey(a),titleKey(b))
 ||cmpStr(memoKey(a),memoKey(b))
 ||cmpStr(categoryKey(a),categoryKey(b))
 ||cmpStr(rowKey(a),rowKey(b));

const stamp=(x:Tx)=>{
 const d=day(x);
 if(!d)return NaN;
 const t=paymentTime(x);
 return Date.parse(`${d}T${t??'00:00'}:00+09:00`);
};

/**
 * 취소 행 → 원래 결제 행. 같은 객체를 키로 쓴다. 오래된 취소부터 묶는다.
 * 원래 결제의 같은 날 같은 시각 이후 취소만 인정한다(시각을 모르면 날짜만 본다).
 */
export function pairCardCancellations<T extends Tx>(items:readonly T[]){
 const cards=items.filter(isCardApproval);
 const cancels=cards.filter(x=>(x.amount as number)<0&&day(x)!==null)
  .sort((a,b)=>stamp(a)-stamp(b)||cmpStr(String(day(a)),String(day(b)))||tieBreak(a,b));
 const originals=cards.filter(x=>(x.amount as number)>0&&day(x)!==null);
 const absorbed=new Map<T,number>();
 const pairs=new Map<T,T>();
 for(const c of cancels){
  const need=-(c.amount as number);
  const cDay=day(c) as string;
  const cAt=stamp(c);
  const candidates=originals.filter(o=>{
   const oDay=day(o) as string;
   if(oDay>cDay||Date.parse(cDay)-Date.parse(oDay)>MATCH_DAYS*DAY_MS)return false;
   if(oDay===cDay&&paymentTime(o)&&paymentTime(c)&&stamp(o)>cAt)return false;
   if(!sameMerchant(o.title,c.title))return false;
   return (o.amount as number)-(absorbed.get(o)??0)>=need;
  });
  const left=(o:T)=>(o.amount as number)-(absorbed.get(o)??0);
  const best=candidates.sort((a,b)=>
   Number(left(a)!==need)-Number(left(b)!==need) // 남은 금액이 딱 맞는 것(전체 취소) 먼저
   ||(Number.isFinite(cAt-stamp(a))?cAt-stamp(a):0)-(Number.isFinite(cAt-stamp(b))?cAt-stamp(b):0) // 가까운 결제 먼저
   ||tieBreak(a,b) // 그래도 같으면 id → 금액 → 제목 → 메모 → 카테고리 → 행 내용
  )[0];
  if(!best)continue;
  absorbed.set(best,(absorbed.get(best)??0)+need);
  pairs.set(c,best);
 }
 return {pairs,absorbed};
}

/** 화면용: 묶은 결과를 metadata.cancel_link 로 붙인 새 목록(입력 순서 유지, 묶인 것 없으면 같은 객체). */
export function annotateCardCancellations<T extends Tx>(items:readonly T[]):T[]{
 const {pairs,absorbed}=pairCardCancellations(items);
 const links=new Map<T,CancelLink>();
 for(const [c,o] of pairs)links.set(c,{status:'matched',original_date:day(o)});
 for(const [o,cancelled] of absorbed)links.set(o,{status:cancelled>=(o.amount as number)?'full':'partial',cancelled});
 return items.map(x=>{
  const link=links.get(x);
  if(link)return {...x,metadata:{...meta(x),cancel_link:link}};
  const m=x.metadata;
  if(m&&typeof m==='object'&&'cancel_link' in m){
   const {cancel_link:_drop,...rest}=m as Record<string,unknown>;
   return {...x,metadata:rest};
  }
  return x;
 });
}

export function cancelLink(x:Tx):CancelLink|null{
 const link=meta(x).cancel_link as Record<string,unknown>|null|undefined;
 if(!link||typeof link!=='object'||Array.isArray(link))return null;
 if(link.status==='full'||link.status==='partial'){
  const c=link.cancelled;
  return typeof c==='number'&&Number.isFinite(c)&&c>0?{status:link.status,cancelled:c}:null;
 }
 if(link.status==='matched'){
  const d=link.original_date;
  if(d===null)return {status:'matched',original_date:null};
  return typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)?{status:'matched',original_date:d}:null;
 }
 return null;
}

/** 일별·카테고리 합계에 넣을 금액: 원래 결제는 취소된 만큼 빼고, 원래 결제와 묶인 취소 행은 0. 금액 모르면 null. */
export function spendAmount(x:Tx):number|null{
 if(typeof x.amount!=='number')return null;
 const link=cancelLink(x);
 if(!link)return x.amount;
 if(link.status==='matched')return 0;
 return Math.max(0,x.amount-link.cancelled);
}

/** 금액 옆 설명. 취소와 상관없는 거래는 빈 문자열. */
export function cancelNote(x:Tx):string{
 const link=cancelLink(x);
 const won=(n:number)=>n.toLocaleString('ko-KR')+'원';
 if(link?.status==='full')return ' · 취소됨, 합계 제외';
 if(link?.status==='partial')return ` · ${won(link.cancelled)} 취소됨`;
 if(link?.status==='matched'){
  const d=link.original_date;
  return d?` · ${Number(d.slice(5,7))}.${Number(d.slice(8,10))} 결제 취소, 합계 제외`:' · 결제 취소, 합계 제외';
 }
 return typeof x.amount==='number'&&x.amount<0&&isCardApproval(x)?' · 취소':'';
}
