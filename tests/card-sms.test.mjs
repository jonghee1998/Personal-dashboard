import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseSamsungCardSms,cardSmsIngestBody,cardSmsDate,fingerprintUuid,isCardSmsBody,CARD_SMS_SOURCE} from '../lib/card-sms.ts';
import {parseIngestV2} from '../lib/ingest-v2.ts';
import {handleIngest} from '../lib/ingest-service.ts';
import {mergeCardSmsTransactions,ledgerCutoff} from '../lib/card-sms-merge.ts';

// 모든 값은 가짜다(카드 끝자리 0000, 이름 친*A, 합성가맹점, 1만원 미만 금액).
// 형식은 사용자가 받은 실제 삼성카드 승인 알림(카카오 알림톡, 2026-12-11 확인)과 같은 4줄이다:
//   삼성NNNN승인 이름 / N원 일시불 / MM/DD HH:MM 가맹점 / 누적N원
const KAKAO=['삼성0000승인 친*A','4,500원 일시불','12/08 19:51 합성가맹점A','누적9,800원'].join('\n');
const NOW=new Date('2026-12-11T16:20:00+09:00');
const parse=(text,now=NOW)=>parseSamsungCardSms(text,now);
const ok=(text,now=NOW)=>{const r=parse(text,now);assert.equal(r.ok,true,JSON.stringify(r));return r.sms;};

test('실제 알림톡 형식: 금액·가맹점·승인 시각·일시불, 누적 금액은 거래 금액이 아님',()=>{
 const s=ok(KAKAO);
 assert.deepEqual({type:s.type,amount:s.amount,merchant:s.merchant,date:s.date,time:s.time,approvedAt:s.approvedAt,paymentType:s.paymentType,installmentMonths:s.installmentMonths},
  {type:'approval',amount:4500,merchant:'합성가맹점A',date:'2026-12-08',time:'19:51',approvedAt:'2026-12-08T19:51:00+09:00',paymentType:'일시불',installmentMonths:null});
 assert.match(s.fingerprint,/^[0-9a-f]{64}$/);
});

test('SMS·알림톡 차이(한 줄로 붙음, [Web발신], CRLF, 여분 공백)는 같은 건으로 본다',()=>{
 const base=ok(KAKAO);
 const variants=[
  KAKAO.replace(/\n/g,' '),
  '[Web발신]\n'+KAKAO,
  KAKAO.replace(/\n/g,'\r\n'),
  '  '+KAKAO.replace(/ /g,'  ')+'\n\n',
  '[Web발신]\n'+KAKAO.replace('누적9,800원','누적 9,800원').replace(/\n/g,'\n ')
 ];
 for(const v of variants){
  const s=ok(v);
  assert.deepEqual([s.amount,s.merchant,s.approvedAt,s.paymentType],[base.amount,base.merchant,base.approvedAt,base.paymentType],v);
 }
 // 공백만 다르면 같은 지문 → 같은 run_id(재전송으로 처리)
 assert.equal(ok(KAKAO.replace(/\n/g,' ')).fingerprint,base.fingerprint);
 assert.equal(ok('[Web발신]\n'+KAKAO).fingerprint,base.fingerprint);
});

test('승인취소 문자는 cancel, 저장 금액은 음수',()=>{
 const s=ok(KAKAO.replace('승인','승인취소'));
 assert.equal(s.type,'cancel');
 const body=cardSmsIngestBody(s,NOW);
 assert.equal(body.items[0].amount,-4500);
 assert.equal(body.manifest.amount_total,-4500);
 assert.equal(body.items[0].metadata.sms_type,'cancel');
});

test('할부 개월 수',()=>{
 const s=ok('삼성0000승인 친*A\n9,000원 03개월\n12/10 09:05 합성가맹점B\n누적9,900원');
 assert.equal(s.paymentType,'할부 3개월');
 assert.equal(s.installmentMonths,3);
 assert.equal(s.amount,9000);
});

test('인식할 수 없는 문자는 코드와 함께 거부(저장 안 함)',()=>{
 const cases=[
  ['', 'EMPTY'],
  ['x'.repeat(2001), 'TOO_LONG'],
  [KAKAO.replace('삼성0000','국민0000'), 'NOT_SAMSUNG_CARD'],
  ['삼성카드 결제예정금액 안내 4,500원 12/21', 'NOT_APPROVAL'],
  [KAKAO.replace('승인','승인거절'), 'NOT_APPROVAL'],
  ['삼성0000승인 친*A\nUSD 3.50 일시불\n12/08 19:51 합성가맹점A', 'FOREIGN_CURRENCY'],
  ['삼성0000승인 친*A\n12/08 19:51 합성가맹점A\n누적9,800원', 'NO_AMOUNT'],
  ['삼성0000승인 친*A\n4,500원 일시불\n합성가맹점A\n누적9,800원', 'NO_DATETIME'],
  [KAKAO.replace('12/08','02/30'), 'NO_DATETIME'],
  [KAKAO.replace('19:51','25:10'), 'NO_DATETIME'],
  [KAKAO.replace(' 합성가맹점A',''), 'NO_MERCHANT'],
 ];
 for(const [text,code] of cases)assert.deepEqual(parse(text),{ok:false,code},code);
});

test('연도: 서울 오늘 기준, 내일보다 뒤 날짜는 작년',()=>{
 const jan=new Date('2027-01-02T08:00:00+09:00');
 assert.equal(cardSmsDate(12,31,jan),'2026-12-31');
 assert.equal(cardSmsDate(1,2,jan),'2027-01-02');
 assert.equal(cardSmsDate(1,3,jan),'2027-01-03'); // 내일까지는 올해(시계 차이)
 // 서울은 이미 1월 1일, UTC 는 아직 12월 31일
 assert.equal(cardSmsDate(1,1,new Date('2026-12-31T15:30:00Z')),'2027-01-01');
 assert.equal(cardSmsDate(2,29,new Date('2026-03-01T09:00:00+09:00')),null);
});

test('v2 본문: 형식·운영 무결성 검사를 통과하고 같은 문자면 run_id·digest 가 같다',()=>{
 const s=ok(KAKAO);
 const body=cardSmsIngestBody(s,NOW);
 const parsed=parseIngestV2(body,NOW.valueOf());
 assert.equal(parsed.ok,true,JSON.stringify(parsed));
 assert.deepEqual(parsed.itemViolations,[]);
 assert.equal(body.run.source_system,CARD_SMS_SOURCE);
 assert.equal(body.items[0].metadata.source_system,CARD_SMS_SOURCE);
 assert.equal(body.items[0].event_date,'2026-12-08');
 assert.equal(body.items[0].metadata.approved_at,'2026-12-08T19:51:00+09:00');
 // 원문·카드 끝자리·이름·누적 금액은 본문 어디에도 없다
 const json=JSON.stringify(body);
 for(const leak of ['0000승인','친*A','9,800','9800','누적'])assert.ok(!json.includes(leak),leak);
 // 나중에 다시 보내도(시각이 달라도) 항목·digest 가 같다
 const later=parseIngestV2(cardSmsIngestBody(ok(KAKAO,new Date('2026-12-12T09:00:00+09:00')),new Date('2026-12-12T09:00:00+09:00')),Date.parse('2026-12-12T09:00:00+09:00'));
 assert.equal(later.payloadDigest,parsed.payloadDigest);
 assert.equal(later.run.run_id,parsed.run.run_id);
 // 같은 가맹점·금액·분이라도 누적이 다르면 다른 결제
 const other=ok(KAKAO.replace('누적9,800원','누적9,950원'));
 assert.notEqual(cardSmsIngestBody(other,NOW).run.run_id,body.run.run_id);
 assert.notEqual(cardSmsIngestBody(other,NOW).items[0].external_id,body.items[0].external_id);
});

test('run_id 는 uuid 모양(v4, variant 8~b)',()=>{
 for(const fp of ['0'.repeat(64),'f'.repeat(64),ok(KAKAO).fingerprint])
  assert.match(fingerprintUuid(fp),/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('승인 시각이 서버 시각보다 조금 앞서도(시계 차이) collected_at 이 승인 시각보다 앞서지 않는다',()=>{
 const s=ok('삼성0000승인 친*A\n4,500원 일시불\n12/11 16:21 합성가맹점A\n누적9,800원');
 const body=cardSmsIngestBody(s,NOW); // NOW 16:20
 assert.ok(Date.parse(body.run.collected_at)>=Date.parse(body.run.source_as_of));
 assert.equal(parseIngestV2(body,NOW.valueOf()).ok,true);
});

test('card_sms 본문 판별: 키가 card_sms 하나일 때만',()=>{
 assert.equal(isCardSmsBody({card_sms:KAKAO}),true);
 assert.equal(isCardSmsBody({card_sms:KAKAO,version:2}),false);
 assert.equal(isCardSmsBody({card_sms:1}),false);
 assert.equal(isCardSmsBody([KAKAO]),false);
 assert.equal(isCardSmsBody(null),false);
 assert.equal(isCardSmsBody({text:KAKAO}),false);
});

test('route: card_sms 본문은 v2 로 바꿔 handleIngest 로만 저장하고, 인식 실패는 422',()=>{
 const src=readFileSync(new URL('../app/api/ingest/route.ts',import.meta.url),'utf8');
 const auth=src.indexOf('checkCollectorToken('),sms=src.indexOf('isCardSmsBody(json)'),ingest=src.indexOf('handleIngest(json');
 assert.ok(auth>0&&sms>auth&&ingest>sms,'토큰 검사 → 카드 문자 변환 → handleIngest 순서');
 assert.match(src,/Unrecognized card SMS/);
 assert.equal((src.match(/\.upsert\(/g)??[]).length,0);
});

// 같은 문자를 두 번 보내면(단축어 재실행) 두 번째는 저장하지 않고 200 idempotent.
function fakeDeps(){
 const runs=new Map(),rows=new Map();let commits=0;
 const k=x=>x.run_id+'|'+x.dataset+'|'+x.source_system;
 return {get commits(){return commits},rows,deps:{
  async readExisting(){return {data:[],error:null};},
  async readCandidates(){return {data:[],error:null};},
  async readRun(_u,key){return {data:runs.get(k(key))??null,error:null};},
  async commit(a){commits++;
   const r={run_id:a.p_run.run_id,dataset:a.p_run.dataset,source_system:a.p_run.source_system,status:a.p_run.status,error_code:a.p_run.error_code,expected_count:a.p_run.item_count,payload_digest:a.p_run.payload_digest,commit_source:'ingest_v2',accepted_count:a.p_rows.length};
   runs.set(k(a.p_run),r);a.p_rows.forEach(x=>rows.set(x.external_id,x));
   return {data:{ok:true,idempotent:false,items:a.p_rows.map((x,i)=>({id:String(i),kind:x.kind,external_id:x.external_id})),upserted:a.p_rows.length,run:{run_id:r.run_id}},error:null};
  }}};
}
test('같은 문자 두 번 → 첫 번째만 저장, 두 번째 200 idempotent',async()=>{
 const db=fakeDeps();const USER='00000000-0000-4000-8000-0000000000aa';
 const first=await handleIngest(cardSmsIngestBody(ok(KAKAO),NOW),USER,NOW.valueOf(),db.deps);
 assert.equal(first.status,200);assert.equal(first.body.upserted,1);assert.equal(first.body.idempotent,false);
 const again=await handleIngest(cardSmsIngestBody(ok('[Web발신]\n'+KAKAO.replace(/\n/g,' ')),NOW),USER,NOW.valueOf()+60000,db.deps);
 assert.equal(again.status,200);assert.equal(again.body.idempotent,true);assert.equal(again.body.upserted,0);
 assert.equal(db.commits,1);
 const row=[...db.rows.values()][0];
 assert.equal(row.title,'합성가맹점A');assert.equal(row.amount,4500);
});

// ---- 화면 합치기(피클AI 와 겹침 방지) ----
const ledger=(n,extra={})=>({id:'L'+n,kind:'transaction',title:'합성가맹점A',amount:4500,event_date:'2026-12-08',metadata:{source_system:'samsungcard',as_of:'2026-12-08T22:00:00+09:00',approved_at:'2026-12-08T19:51:00+09:00'},...extra});
const smsRow=(text,extra={})=>{const b=cardSmsIngestBody(ok(text),NOW).items[0];return {id:'S-'+b.external_id,...b,...extra};};

test('피클AI 가 같은 결제를 가져오면 문자 거래는 화면에서 빠진다(합계 한 번)',()=>{
 const out=mergeCardSmsTransactions([smsRow(KAKAO),ledger(1)]);
 assert.deepEqual(out.map(x=>x.id),['L1']);
});

test('피클AI 마지막 원본 시각 뒤의 문자 거래는 남고, 그 전의 짝 없는 문자 거래는 빠진다',()=>{
 const after=smsRow('삼성0000승인 친*A\n3,000원 일시불\n12/09 08:10 합성가맹점B\n누적9,900원');
 const before=smsRow('삼성0000승인 친*A\n2,000원 일시불\n12/08 12:00 합성가맹점C\n누적9,700원');
 const l=ledger(1,{amount:7000,title:'합성가맹점D'});
 assert.equal(ledgerCutoff([l]),Date.parse('2026-12-08T22:00:00+09:00'));
 const ids=mergeCardSmsTransactions([after,before,l]).map(x=>x.id);
 assert.ok(ids.includes(after.id));
 assert.ok(!ids.includes(before.id));
 // 피클AI 거래가 없으면 문자 거래는 모두 남는다
 assert.equal(mergeCardSmsTransactions([after,before]).length,2);
});

test('같은 날 같은 금액 두 건: 1:1 로만 짝지어 합계가 늘거나 줄지 않는다',()=>{
 const a=smsRow(KAKAO);
 const b=smsRow(KAKAO.replace('19:51 합성가맹점A','20:30 합성가맹점B').replace('누적9,800원','누적9,990원'));
 const l1=ledger(1,{metadata:{source_system:'samsungcard',as_of:'2026-12-08T21:00:00+09:00',approved_at:'2026-12-08T19:51:00+09:00'}});
 // 피클AI 에 한 건만 있으면 한 건만 숨고, 다른 문자 거래(20:30, 마지막 원본 21:00 이전)는 원본 시각 규칙으로 빠진다
 const out=mergeCardSmsTransactions([a,b,l1]);
 assert.deepEqual(out.map(x=>x.id),['L1']);
 // 마지막 원본 시각이 그 전이면(20:00) 짝 없는 20:30 문자 거래는 남는다 → 합계 = 4500 + 4500
 const early={...l1,metadata:{...l1.metadata,as_of:'2026-12-08T20:00:00+09:00'}};
 const kept=mergeCardSmsTransactions([a,b,early]);
 assert.deepEqual(kept.map(x=>x.id).sort(),[b.id,'L1'].sort());
});

test('승인 시각이 가까운 피클AI 거래와 먼저 짝짓는다',()=>{
 const s=smsRow(KAKAO);
 const far=ledger(1,{metadata:{source_system:'samsungcard',as_of:'2026-12-08T22:00:00+09:00',approved_at:'2026-12-08T08:00:00+09:00'}});
 const near=ledger(2,{metadata:{source_system:'samsungcard',as_of:'2026-12-08T22:00:00+09:00',approved_at:'2026-12-08T19:52:00+09:00'}});
 const sms2=smsRow(KAKAO.replace('19:51','08:00').replace('누적9,800원','누적9,100원'));
 const out=mergeCardSmsTransactions([s,sms2,far,near]);
 assert.deepEqual(out.map(x=>x.id).sort(),['L1','L2']);
});

test('취소 문자(음수)는 피클AI 의 같은 음수 거래와 짝지어지고, 승인 건과 섞이지 않는다',()=>{
 const cancel=smsRow(KAKAO.replace('승인','승인취소').replace('19:51','19:58'));
 const approval=ledger(1);
 const out=mergeCardSmsTransactions([cancel,approval,ledger(2,{amount:-4500,metadata:{source_system:'samsungcard',as_of:'2026-12-08T22:00:00+09:00'}})]);
 assert.deepEqual(out.map(x=>x.id).sort(),['L1','L2']);
});

test('문자 거래에 쓴 메모는 짝지은 피클AI 거래에 메모가 없을 때 화면에 이어진다',()=>{
 const s=smsRow(KAKAO);s.metadata={...s.metadata,memo:'정산예정'};
 const [l]=mergeCardSmsTransactions([s,ledger(1)]);
 assert.equal(l.id,'L1');assert.equal(l.metadata.memo,'정산예정');
 const [kept]=mergeCardSmsTransactions([s,ledger(1,{metadata:{source_system:'samsungcard',as_of:'2026-12-08T22:00:00+09:00',memo:'원래메모'}})]);
 assert.equal(kept.metadata.memo,'원래메모');
});

test('다른 종류 항목과 문자 거래가 없을 때는 그대로 둔다',()=>{
 const items=[ledger(1),{id:'N',kind:'news',title:'뉴스',metadata:{}}];
 assert.deepEqual(mergeCardSmsTransactions(items),items);
});

// ---- 짝짓기 후보·동점 규칙 ----
// 원장 as_of 를 문자 승인 시각(19:51)보다 이르게 둬서, 짝이 안 지어진 문자가 cutoff 로 숨겨지지 않게 한다.
const early=(n,extra={})=>ledger(n,{...extra,metadata:{source_system:'samsungcard',as_of:'2026-12-08T19:00:00+09:00',approved_at:'2026-12-08T19:51:00+09:00',...(extra.metadata??{})}});
const memoSms=()=>{const s=smsRow(KAKAO);s.metadata={...s.metadata,memo:'정산예정'};return s;};
const byId=(out,id)=>out.find(x=>x.id===id);

test('앞 세 글자만 같은 다른 가맹점에는 문자 메모를 옮기지 않는다(원장 순서와 무관)',()=>{
 for(const order of [[1,2],[2,1]]){
  const l={1:early(1,{title:'합성가맹점B'}),2:early(2)};
  const out=mergeCardSmsTransactions([memoSms(),...order.map(n=>l[n])]);
  assert.deepEqual(out.map(x=>x.id).sort(),['L1','L2']);
  assert.equal(byId(out,'L2').metadata.memo,'정산예정');
  assert.equal(byId(out,'L1').metadata.memo,undefined);
 }
});

test('같은 가맹점·같은 시각 원장 두 건이면 id 가 앞선 쪽과 짝짓는다(입력 순서 무관)',()=>{
 for(const order of [[2,1],[1,2]]){
  const l={1:early(1),2:early(2)};
  const out=mergeCardSmsTransactions([memoSms(),...order.map(n=>l[n])]);
  assert.deepEqual(out.map(x=>x.id).sort(),['L1','L2']);
  assert.equal(byId(out,'L1').metadata.memo,'정산예정');
  assert.equal(byId(out,'L2').metadata.memo,undefined);
 }
});

test('samsungcard 가 아닌 거래와는 짝짓지 않는다',()=>{
 const base={kind:'transaction',title:'합성가맹점A',amount:4500,event_date:'2026-12-08'};
 const X1={...base,id:'X1',metadata:{source_system:'synthetic_other',as_of:'2026-12-08T19:00:00+09:00',approved_at:'2026-12-08T19:51:00+09:00'}};
 const X2={...base,id:'X2',metadata:{approved_at:'2026-12-08T19:51:00+09:00'}};
 for(const x of [X1,X2]){
  const s=memoSms();
  const out=mergeCardSmsTransactions([s,x]);
  assert.deepEqual(out.map(o=>o.id).sort(),[s.id,x.id].sort());
  assert.equal(byId(out,x.id).metadata.memo,undefined);
 }
 assert.equal(ledgerCutoff([X1]),null);
});

test('이름이 달라도 날짜·금액이 같은 samsungcard 원장이 하나뿐이면 짝짓는다',()=>{
 const out=mergeCardSmsTransactions([memoSms(),early(1,{title:'합성가맹점B'})]);
 assert.deepEqual(out.map(x=>x.id),['L1']);
 assert.equal(out[0].metadata.memo,'정산예정');
});
