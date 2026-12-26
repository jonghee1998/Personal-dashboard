// 카드 문자(samsungcard_sms) 거래와 피클AI 거래(samsungcard)가 같은 결제를 두 번 세지 않게 화면용 목록을 만든다.
// 문자 거래는 피클AI 가 아직 가져오지 않은 최근 결제를 채우는 임시 기록이다. DB 행은 바꾸지 않고 /api/dashboard 응답에서만 거른다.
// 규칙(docs/INGEST_V2.md ⑫):
//  1) 피클AI(samsungcard 승인 거래만) 거래와 날짜·금액이 같으면 1:1 로 짝지어 문자 거래를 숨긴다.
//     모든 후보 쌍을 점수(시각 차이, 같은 가맹점(card-cancel.ts sameMerchant)) 순으로 1:1 배정, 동점은 문자 승인 시각·문자 as_of·문자 id·원장 id·원장 시각·제목·메모·행 내용 순(입력 순서와 상관없음).
//  2) 짝이 없어도 승인 시각이 피클AI 거래의 마지막 원본 시각(as_of) 이전이면 숨긴다 — 그 시점까지는 피클AI 장부가 기준이다.
//  3) 숨긴 문자 거래에 메모가 있고 짝지은 피클AI 거래에 메모가 없으면 화면에서 그 메모를 보여 준다.
//     문자 거래의 완료 체크(memo_done)도 피클AI 거래에 따로 저장한 값(true·false)이 없으면 이어받는다.
//  4) 피클AI 명세서 줄(청구 기준, card-bill.ts)은 승인이 아니므로 짝짓기·as_of 기준에 쓰지 않는다.
// 이 파일은 next/* 를 import 하지 않는다(tests 가 직접 import).
import {CARD_SMS_SOURCE} from './card-sms.ts';
import {isStatementLine} from './card-bill.ts';
import {paymentTime} from './transaction-time.ts';
import {sameMerchant,rowKey} from './card-cancel.ts';

type Tx={id?:string|number|null;kind:string;title?:string|null;amount?:number|null;event_date?:string|null;metadata?:Record<string,unknown>|null};
const LEDGER_SOURCE='samsungcard';

const meta=(x:Tx)=>x.metadata??{};
export const isCardSmsTransaction=(x:Tx)=>x.kind==='transaction'&&meta(x).source_system===CARD_SMS_SOURCE;
const isLedgerStatementLine=(x:Tx)=>isStatementLine({title:x.title??'',amount:x.amount??null,event_date:x.event_date??null,metadata:meta(x),kind:x.kind});
const day=(x:Tx)=>typeof x.event_date==='string'?x.event_date.slice(0,10):null;
const minutes=(hhmm:string|null)=>hhmm?Number(hhmm.slice(0,2))*60+Number(hhmm.slice(3,5)):null;
const idKey=(x:Tx)=>x.id===undefined||x.id===null?'':String(x.id);
const text=(v:unknown)=>v===undefined||v===null?'':String(v);
const memoText=(x:Tx)=>typeof meta(x).memo==='string'?String(meta(x).memo):'';

/** 피클AI 카드 거래의 마지막 원본 시각(ms). 없으면 null. */
export function ledgerCutoff(items:readonly Tx[]):number|null{
 let best:number|null=null;
 for(const x of items){
  if(x.kind!=='transaction'||meta(x).source_system!==LEDGER_SOURCE||isLedgerStatementLine(x))continue;
  const t=Date.parse(String(meta(x).as_of??''));
  if(Number.isFinite(t)&&(best===null||t>best))best=t;
 }
 return best;
}

export function mergeCardSmsTransactions<T extends Tx>(items:readonly T[]):T[]{
 const sms=items.filter(isCardSmsTransaction);
 if(!sms.length)return [...items];
 const ledger=items.filter(x=>x.kind==='transaction'&&meta(x).source_system===LEDGER_SOURCE&&!isLedgerStatementLine(x));
 const cutoff=ledgerCutoff(items);
 const usedSms=new Set<T>();
 const usedLedger=new Set<T>();
 const hidden=new Set<T>();
 const memoFor=new Map<T,string>();
 const doneFor=new Map<T,boolean>();
 // 모든 후보 쌍(같은 날·같은 금액)을 만들고 점수·동점 키 순으로 정렬해 앞에서부터 1:1 로 확정한다(입력 순서와 상관없음).
 type Pair={s:T;l:T;score:number;keys:string[]};
 const pairs:Pair[]=[];
 for(const s of sms){
  const d=day(s);
  if(d===null)continue;
  const sTime=minutes(paymentTime(s));
  for(const l of ledger){
   if(day(l)!==d||typeof l.amount!=='number'||l.amount!==s.amount)continue;
   const lPay=paymentTime(l);
   const lTime=minutes(lPay);
   const gap=sTime!==null&&lTime!==null?Math.abs(sTime-lTime):720;
   pairs.push({s,l,score:gap*2+(sameMerchant(s.title,l.title)?0:1),keys:[
    text(meta(s).approved_at),text(meta(s).as_of),idKey(s),idKey(l),lPay??'',
    text(s.title),text(l.title),memoText(s),memoText(l),rowKey(s),rowKey(l)
   ]});
  }
 }
 pairs.sort((a,b)=>{
  if(a.score!==b.score)return a.score-b.score;
  for(let i=0;i<a.keys.length;i++){
   if(a.keys[i]<b.keys[i])return -1;
   if(a.keys[i]>b.keys[i])return 1;
  }
  return 0;
 });
 for(const {s,l} of pairs){
  if(usedSms.has(s)||usedLedger.has(l))continue;
  usedSms.add(s);usedLedger.add(l);hidden.add(s);
  const smsMemo=meta(s).memo;
  if(typeof smsMemo==='string'&&smsMemo.trim()&&!(typeof meta(l).memo==='string'&&String(meta(l).memo).trim()))memoFor.set(l,smsMemo);
  const smsDone=meta(s).memo_done;
  if(typeof smsDone==='boolean'&&typeof meta(l).memo_done!=='boolean')doneFor.set(l,smsDone);
 }
 for(const s of sms){
  if(usedSms.has(s))continue;
  const at=Date.parse(String(meta(s).approved_at??meta(s).as_of??''));
  if(cutoff!==null&&Number.isFinite(at)&&at<=cutoff)hidden.add(s);
 }
 return items.filter(x=>!hidden.has(x)).map(x=>{
  const memo=memoFor.get(x),done=doneFor.get(x);
  return memo===undefined&&done===undefined?x
   :{...x,metadata:{...meta(x),...(memo===undefined?{}:{memo}),...(done===undefined?{}:{memo_done:done})}};
 });
}
