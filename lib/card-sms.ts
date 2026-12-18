// 삼성카드 승인·취소 문자(SMS) → 수신 규격 v2 본문(docs/INGEST_V2.md ⑫).
// 폰 단축어가 문자 원문을 POST /api/ingest 에 {"card_sms":"..."} 로 보내면 route 가 이 파일로 v2 본문을 만들어
// 피클AI 와 같은 handleIngest 로 저장한다(쓰기는 DB 함수 하나, 재전송은 같은 run_id·digest 로 200 idempotent).
// 이 파일은 next/* 를 import 하지 않는다(tests 가 직접 import).
// 원문 전체·카드번호 끝자리·이름·누적 금액은 저장하지 않는다. 원문은 중복 판정용 해시로만 쓴다.
import {createHash} from 'node:crypto';

export const CARD_SMS_SOURCE='samsungcard_sms';
export const CARD_SMS_VERIFICATION='card_sms';
export const MAX_CARD_SMS_LENGTH=2000;

export type CardSmsFailure='EMPTY'|'TOO_LONG'|'NOT_SAMSUNG_CARD'|'NOT_APPROVAL'|'FOREIGN_CURRENCY'|'NO_AMOUNT'|'NO_DATETIME'|'NO_MERCHANT';
export type CardSms={
 type:'approval'|'cancel';
 amount:number;          // 문자에 적힌 금액(양수, 원)
 merchant:string;
 date:string;            // YYYY-MM-DD (서울)
 time:string;            // HH:MM (서울)
 approvedAt:string;      // YYYY-MM-DDTHH:MM:00+09:00
 paymentType:string|null; // '일시불' | '할부 N개월' | null
 installmentMonths:number|null;
 fingerprint:string;     // 공백을 뺀 원문의 sha256 hex
};

const DAY_MS=86_400_000;
const seoulToday=(now:Date)=>new Date(now.valueOf()+9*3600_000).toISOString().slice(0,10);
const pad=(n:number)=>String(n).padStart(2,'0');

/** 중복 판정용 정규화: [Web발신] 표시와 모든 공백을 뺀다(줄바꿈 차이로 다른 건이 되지 않게). */
export const cardSmsFingerprint=(text:string)=>createHash('sha256').update(text.replace(/\[\s*web\s*발신\s*\]/gi,'').replace(/\s+/g,''),'utf8').digest('hex');

/** 문자에는 연도가 없다. 서울 오늘 기준 올해로 보고, 내일보다 뒤면 작년 문자로 본다(1월에 받은 12월 문자). */
export function cardSmsDate(month:number,day:number,now:Date):string|null{
 if(!(month>=1&&month<=12&&day>=1&&day<=31))return null;
 const today=seoulToday(now);
 const tomorrow=new Date(Date.parse(today)+DAY_MS).toISOString().slice(0,10);
 let year=Number(today.slice(0,4));
 const make=(y:number)=>{const d=new Date(Date.UTC(y,month-1,day));return d.getUTCMonth()===month-1?d.toISOString().slice(0,10):null;};
 let date=make(year);
 if(date&&date>tomorrow)date=make(--year);
 return date;
}

export function parseSamsungCardSms(input:string,now:Date):{ok:true;sms:CardSms}|{ok:false;code:CardSmsFailure}{
 if(typeof input!=='string'||!input.trim())return {ok:false,code:'EMPTY'};
 if(input.length>MAX_CARD_SMS_LENGTH)return {ok:false,code:'TOO_LONG'};
 const text=input.replace(/\r\n?/g,'\n').replace(/\[\s*web\s*발신\s*\]/gi,'').trim();
 if(!/삼성/.test(text))return {ok:false,code:'NOT_SAMSUNG_CARD'};
 // 승인거절·승인실패는 결제가 아니다.
 if(!/승인|취소/.test(text)||/거절|실패|불가|오류/.test(text))return {ok:false,code:'NOT_APPROVAL'};
 const type:CardSms['type']=/취소/.test(text)?'cancel':'approval';

 // 금액: '누적' 뒤의 금액은 건너뛰고 처음 나오는 'N원'.
 const amountHit=[...text.matchAll(/(누적\s*:?\s*)?([0-9][0-9,]*)\s*원/g)].find(m=>!m[1]);
 if(!amountHit){
  return {ok:false,code:/(USD|EUR|JPY|CNY|GBP|달러|엔|유로|위안|\$)/i.test(text)?'FOREIGN_CURRENCY':'NO_AMOUNT'};
 }
 const amount=Number(amountHit[2].replace(/,/g,''));
 if(!Number.isSafeInteger(amount)||amount<=0)return {ok:false,code:'NO_AMOUNT'};

 // 승인 일시 'MM/DD HH:MM' 과 그 뒤(같은 줄)의 가맹점.
 const when=/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(text);
 if(!when)return {ok:false,code:'NO_DATETIME'};
 const hour=Number(when[3]),minute=Number(when[4]);
 const date=cardSmsDate(Number(when[1]),Number(when[2]),now);
 if(!date||hour>23||minute>59)return {ok:false,code:'NO_DATETIME'};
 const time=pad(hour)+':'+pad(minute);

 const after=text.slice(when.index+when[0].length).split('\n')[0].split(/누적/)[0].replace(/\s+/g,' ').trim();
 const merchant=after.slice(0,100);
 if(!merchant)return {ok:false,code:'NO_MERCHANT'};

 const months=/(\d{1,2})\s*개월/.exec(text);
 const installmentMonths=months&&Number(months[1])>1?Number(months[1]):null;
 const paymentType=installmentMonths?`할부 ${installmentMonths}개월`:/일시불/.test(text)?'일시불':null;

 return {ok:true,sms:{type,amount,merchant,date,time,approvedAt:`${date}T${time}:00+09:00`,paymentType,installmentMonths,fingerprint:cardSmsFingerprint(input)}};
}

/** 해시에서 만든 고정 UUID(v4 모양). 같은 문자는 늘 같은 run_id 라서 재전송이 200 idempotent 가 된다. */
export function fingerprintUuid(fingerprint:string):string{
 const h=createHash('sha256').update('card-sms-run:'+fingerprint,'utf8').digest('hex');
 const variant=((parseInt(h[16],16)&0x3)|0x8).toString(16);
 return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-${variant}${h.slice(17,20)}-${h.slice(20,32)}`;
}

/**
 * 문자 하나 → v2 본문(transactions 실행 1건, 항목 1개). 항목 값은 원문에서만 만들어 같은 문자면 digest 도 같다.
 * 취소 문자는 음수 금액 항목으로 저장한다(원 승인 건과 합치면 0).
 */
export function cardSmsIngestBody(sms:CardSms,now:Date){
 const id='sms-'+sms.fingerprint.slice(0,32);
 const runId=fingerprintUuid(sms.fingerprint);
 const amount=sms.type==='cancel'?-sms.amount:sms.amount;
 // collected_at 은 digest 에 들어가지 않는다. 승인 시각보다 앞서면 안 된다(RUN_TIME_ORDER).
 const collectedAt=new Date(Math.max(now.valueOf(),Date.parse(sms.approvedAt))).toISOString();
 const metadata:Record<string,unknown>={
  environment:'production',
  is_synthetic:false,
  source_system:CARD_SMS_SOURCE,
  verification_source:CARD_SMS_VERIFICATION,
  source_record_id:id,
  as_of:sms.approvedAt,
  verified_at:sms.approvedAt,
  run_id:runId,
  approved_at:sms.approvedAt,
  sms_type:sms.type
 };
 if(sms.paymentType)metadata.payment_type=sms.paymentType;
 if(sms.installmentMonths)metadata.installment_months=sms.installmentMonths;
 return {
  version:2 as const,
  run:{run_id:runId,dataset:'transactions' as const,source_system:CARD_SMS_SOURCE,source_as_of:sms.approvedAt,collected_at:collectedAt,status:'success' as const,error_code:null},
  items:[{kind:'transaction' as const,external_id:id,title:sms.merchant,amount,currency:'KRW',event_date:sms.date,metadata}],
  manifest:{item_count:1,amount_total:amount}
 };
}

/** 본문이 카드 문자 수신인지: 최상위 객체의 키가 문자열 card_sms 하나뿐이다(v2 본문과 섞이지 않음). */
export const isCardSmsBody=(body:unknown):body is {card_sms:string}=>
 typeof body==='object'&&body!==null&&!Array.isArray(body)&&Object.keys(body).length===1&&typeof (body as {card_sms?:unknown}).card_sms==='string';
