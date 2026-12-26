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
   return {data:{ok:true,idempotent:false,items:a.p_rows.map((x,i)=>({id:String(i),kind:x.kind,external_id:x.external_id})),upserted:a.p_rows.length,run:{run_id:r.run_id,dataset:r.dataset,source_system:r.source_system,status:r.status,accepted_count:r.accepted_count}},error:null};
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

test('체크한 문자 거래가 피클AI 거래와 합쳐져도 체크가 남고, 피클AI 거래에 저장한 켬·끔이 먼저다',()=>{
 const s=smsRow(KAKAO);s.metadata={...s.metadata,memo:'친구A 정산',memo_done:true};
 const merged=own=>mergeCardSmsTransactions([s,ledger(1,{metadata:{source_system:'samsungcard',as_of:'2026-12-08T22:00:00+09:00',...own}})])[0].metadata;
 assert.equal(merged({}).memo,'친구A 정산');assert.equal(merged({}).memo_done,true);
 assert.equal(merged({memo:'친구B 정산'}).memo_done,true);
 assert.equal(merged({memo_done:false}).memo_done,false);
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

// ---- 전체 후보 쌍 점수 순 1:1 배정(입력 순서 A→B, B→A 와 상관없음) ----
const withMemo=(row,memo)=>({...row,metadata:{...row.metadata,memo}});
const noId=row=>{const {id,...rest}=row;return rest;};
const idSet=out=>out.map(x=>x.id).sort();
const B_TEXT=KAKAO.replace('합성가맹점A','합성가맹점B').replace('누적9,800원','누적9,990원');

test('같은 시각 경합: 같은 가맹점 문자가 원장을 가져가고, 입력 순서와 상관없다',()=>{
 const a=withMemo(smsRow(KAKAO),'정산예정A');
 const b=withMemo(smsRow(B_TEXT),'정산예정B');
 assert.notEqual(a.id,b.id);
 for(const order of [[a,b],[b,a]]){
  const out=mergeCardSmsTransactions([...order,early(1)]);
  assert.equal(byId(out,'L1').metadata.memo,'정산예정A');
  assert.deepEqual(idSet(out),[b.id,'L1'].sort()); // as_of 19:00 이 문자 시각보다 일러 B 는 남는다
  // 원장 as_of 가 22:00 이면 짝 없는 B 는 cutoff 로 숨는다
  const late=mergeCardSmsTransactions([...order,ledger(1)]);
  assert.deepEqual(late.map(x=>x.id),['L1']);
  assert.equal(late[0].metadata.memo,'정산예정A');
 }
});

test('승인 시각이 다른 경합: 원장 시각에 더 가까운 늦은 문자가 짝이 되고 이른 문자는 남는다',()=>{
 const earlySms=withMemo(smsRow(KAKAO.replace('19:51','19:40').replace('누적9,800원','누적9,700원')),'이른문자');
 const lateSms=withMemo(smsRow(KAKAO),'늦은문자');
 assert.notEqual(earlySms.id,lateSms.id);
 for(const order of [[earlySms,lateSms],[lateSms,earlySms]]){
  const out=mergeCardSmsTransactions([...order,early(1)]);
  assert.equal(byId(out,'L1').metadata.memo,'늦은문자');
  assert.deepEqual(idSet(out),[earlySms.id,'L1'].sort());
 }
});

test('같은 가맹점·시각·금액 문자 두 건이면 id 가 앞선 문자의 메모가 이어진다(메모 순서보다 id 가 먼저)',()=>{
 const x=smsRow(KAKAO),y=smsRow(KAKAO.replace('누적9,800원','누적9,990원'));
 assert.notEqual(x.id,y.id);
 const [lo,hi]=String(x.id)<String(y.id)?[x,y]:[y,x];
 // 메모 사전순은 id 사전순과 반대: id 가 앞선 lo 에 사전순으로 뒤인 메모
 const loM=withMemo(lo,'정산예정B'),hiM=withMemo(hi,'정산예정A');
 for(const order of [[loM,hiM],[hiM,loM]]){
  const out=mergeCardSmsTransactions([...order,early(1)]);
  assert.equal(byId(out,'L1').metadata.memo,'정산예정B');
  assert.deepEqual(idSet(out),[hi.id,'L1'].sort());
 }
});

test('문자 2건·원장 2건: 문자 순서 2 × 원장 순서 2 = 4가지 모두 같은 결과',()=>{
 const a=withMemo(smsRow(KAKAO),'메모A');
 const b=withMemo(smsRow(KAKAO.replace('19:51 합성가맹점A','20:30 합성가맹점B').replace('누적9,800원','누적9,990원')),'메모B');
 const l1=early(1);
 const l2=early(2,{title:'합성가맹점B',metadata:{approved_at:'2026-12-08T20:30:00+09:00'}});
 const results=[];
 for(const s of [[a,b],[b,a]])for(const l of [[l1,l2],[l2,l1]]){
  const out=mergeCardSmsTransactions([...s,...l]);
  results.push({ids:idSet(out),m1:byId(out,'L1').metadata.memo,m2:byId(out,'L2').metadata.memo});
 }
 assert.equal(results.length,4);
 for(const r of results)assert.deepEqual(r,{ids:['L1','L2'],m1:'메모A',m2:'메모B'});
});

test('문자 id 없음 경합: 예외 없이 메모 순으로 정하고 다른 문자는 남는다',()=>{
 const a=noId(withMemo(smsRow(KAKAO),'정산예정A'));
 const b=noId(withMemo(smsRow(KAKAO.replace('누적9,800원','누적9,990원')),'정산예정B'));
 assert.ok(!('id' in a)&&!('id' in b));
 for(const order of [[a,b],[b,a]]){
  const out=mergeCardSmsTransactions([...order,early(1)]);
  assert.equal(byId(out,'L1').metadata.memo,'정산예정A');
  const rest=out.filter(x=>x.id!=='L1');
  assert.equal(rest.length,1);
  assert.equal(rest[0].metadata.memo,'정산예정B');
 }
});

test('원장 id 없음 경합: 메모 없는 원장이 문자 메모를 승계하고 원래메모 원장은 그대로',()=>{
 const plain=noId(early(1)),memoL=noId(early(2,{metadata:{memo:'원래메모'}}));
 for(const order of [[plain,memoL],[memoL,plain]]){
  const out=mergeCardSmsTransactions([memoSms(),...order]);
  assert.equal(out.length,2);
  assert.deepEqual(out.map(x=>x.metadata.memo).sort(),['원래메모','정산예정'].sort());
  assert.ok(out.every(x=>x.metadata.source_system==='samsungcard'));
 }
});

test('원장 시각만 다른 동점(±1분): 승인 시각이 이른 원장이 메모를 승계',()=>{
 const l50=noId(early(1,{metadata:{approved_at:'2026-12-08T19:50:00+09:00'}}));
 const l52=noId(early(1,{metadata:{approved_at:'2026-12-08T19:52:00+09:00'}}));
 for(const order of [[l50,l52],[l52,l50]]){
  const out=mergeCardSmsTransactions([memoSms(),...order]);
  assert.equal(out.length,2);
  const at=t=>out.find(x=>x.metadata.approved_at===`2026-12-08T${t}:00+09:00`);
  assert.equal(at('19:50').metadata.memo,'정산예정');
  assert.equal(at('19:52').metadata.memo,undefined);
 }
});

test('문자 as_of 만 다른 동점: as_of 가 이른 문자가 짝이 되고 늦은 문자는 cutoff 뒤라 남는다',()=>{
 const mk=(asOf,memo)=>{const r=noId(withMemo(smsRow(KAKAO),memo));const {approved_at,...m}=r.metadata;return {...r,metadata:{...m,as_of:asOf}};};
 // 메모 사전순과 as_of 순서를 반대로 둬서 as_of 가 메모보다 먼저 쓰임을 보인다
 const before=mk('2026-12-08T19:30:00+09:00','정산예정B');
 const after=mk('2026-12-08T20:30:00+09:00','정산예정A');
 assert.ok(!('approved_at' in before.metadata));
 const l=early(1,{metadata:{as_of:'2026-12-08T20:00:00+09:00'}});
 for(const order of [[before,after],[after,before]]){
  const out=mergeCardSmsTransactions([...order,l]);
  assert.equal(byId(out,'L1').metadata.memo,'정산예정B');
  assert.equal(out.length,2);
  const rest=out.find(x=>x.id!=='L1');
  assert.equal(rest.metadata.as_of,'2026-12-08T20:30:00+09:00');
  assert.equal(rest.metadata.memo,'정산예정A');
 }
});

test('문자 as_of 만 다른 동점(메모 포함 나머지 내용이 모두 같음): 출력 id 집합·승계 메모·남은 문자 as_of 가 입력 순서와 상관없다',()=>{
 // 같은 문자 행에서 approved_at·id 를 지우고 as_of 만 바꾼다(as_of 가 undefined 면 키를 지운다).
 const base=noId(withMemo(smsRow(KAKAO),'정산예정'));
 const mk=asOf=>{const {approved_at,as_of,...m}=base.metadata;return {...base,metadata:asOf===undefined?m:{...m,as_of:asOf}};};
 const l=early(1,{metadata:{as_of:'2026-12-08T20:00:00+09:00'}}); // cutoff 20:00
 const T=hm=>`2026-12-08T${hm}:00+09:00`;
 // [문자 as_of 두 개, 기대 출력 id 집합, 남은 문자 as_of(없으면 null)]
 const cases=[
  [[T('19:30'),T('20:30')],['L1',undefined],T('20:30')], // 이른 쪽 짝, 늦은 쪽 cutoff 뒤라 남음
  [[T('20:30'),T('21:00')],['L1',undefined],T('21:00')], // 둘 다 cutoff 뒤: 이른 쪽 짝, 늦은 쪽 남음
  [[T('19:10'),T('19:30')],['L1'],null],                 // 둘 다 cutoff 전: 이른 쪽 짝, 늦은 쪽 cutoff 로 숨김
  [[undefined,T('20:30')],['L1',undefined],T('20:30')],  // as_of 없음('')이 먼저 짝, 20:30 은 남음
  [[undefined,T('19:30')],['L1'],null]                   // as_of 없음이 먼저 짝, 19:30 은 cutoff 로 숨김
 ];
 for(const [[x,y],ids,restAsOf] of cases){
  const a=mk(x),b=mk(y);
  assert.ok(!('id' in a)&&!('approved_at' in a.metadata)&&!('approved_at' in b.metadata));
  assert.notDeepEqual(a.metadata,b.metadata);
  const {as_of:_a,...ra}=a.metadata,{as_of:_b,...rb}=b.metadata;
  assert.deepEqual(ra,rb); // as_of 말고는 같다
  for(const order of [[a,b],[b,a]]){
   const out=mergeCardSmsTransactions([...order,l]);
   assert.deepEqual(idSet(out),ids,`${x}/${y}`);
   assert.equal(byId(out,'L1').metadata.memo,'정산예정');
   const rest=out.filter(o=>o.id!=='L1');
   if(restAsOf===null)assert.equal(rest.length,0);
   else{assert.equal(rest.length,1);assert.equal(rest[0].metadata.as_of,restAsOf);assert.equal(rest[0].metadata.memo,'정산예정');}
  }
 }
});

test('내용만 다른 동점: 메모만 다른 원장은 같은 출력, category 만 다른 원장은 rowKey 로 정한다',()=>{
 const m1=early(1,{metadata:{memo:'원래메모A'}}),m2=early(1,{metadata:{memo:'원래메모B'}});
 const outs=[[m1,m2],[m2,m1]].map(order=>mergeCardSmsTransactions([memoSms(),...order]));
 for(const out of outs){
  assert.deepEqual(out.map(x=>x.id),['L1','L1']); // 문자 숨김
  assert.deepEqual(out.map(x=>x.metadata.memo).sort(),['원래메모A','원래메모B']); // 승계 없음
 }
 const c1=noId(early(1,{category:'합성분류A'})),c2=noId(early(1,{category:'합성분류B'}));
 const cats=[[c1,c2],[c2,c1]].map(order=>{
  const out=mergeCardSmsTransactions([memoSms(),...order]);
  assert.equal(out.length,2);
  return out.find(x=>x.metadata.memo==='정산예정').category;
 });
 assert.deepEqual(cats,['합성분류A','합성분류A']);
});

test('id 가 모두 없는 문자·원장 1:1 도 예외 없이 짝지어 문자가 숨는다',()=>{
 const out=mergeCardSmsTransactions([noId(memoSms()),noId(early(1))]);
 assert.equal(out.length,1);
 assert.equal(out[0].metadata.source_system,'samsungcard');
 assert.equal(out[0].metadata.memo,'정산예정');
});
