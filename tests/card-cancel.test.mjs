import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseSamsungCardSms,cardSmsIngestBody} from '../lib/card-sms.ts';
import {parseIngestV2} from '../lib/ingest-v2.ts';
import {mergeCardSmsTransactions} from '../lib/card-sms-merge.ts';
import {annotateCardCancellations,cancelNote,merchantKey,sameMerchant,spendAmount} from '../lib/card-cancel.ts';
import {categoryGroups,cycleSummary,dayRows,dayTotals,installmentDayAmount,memoSearch} from '../lib/finance-view.ts';

// 모든 값은 가짜다(카드 끝자리 0000, 이름 친*A, 합성가맹점, 1만원 미만 금액).
// 취소 문자 형식은 사용자가 받은 실제 삼성카드 취소 문자(2026-12-18 확인)와 같다:
//   [Web발신] / 삼성NNNN취소 이름 / -N원 일시불 / MM/DD HH:MM 가맹점 / 누적N원
const NOW=new Date('2026-12-18T20:00:00+09:00');
const sms=(lines,now=NOW)=>{
 const r=parseSamsungCardSms(lines.join('\n'),now);
 assert.equal(r.ok,true,JSON.stringify(r));
 const b=cardSmsIngestBody(r.sms,now).items[0];
 return {id:'S-'+b.external_id,...b};
};
const approval=(amount,when,merchant='합성가맹점C',pay='일시불',acc='누적9,000원')=>sms(['[Web발신]','삼성0000승인 친*A',`${amount}원 ${pay}`,`${when} ${merchant}`,acc]);
const cancel=(amount,when,merchant='(주)합성가맹점C',pay='일시불',acc='누적8,000원')=>sms(['[Web발신]','삼성0000취소 친*A',`-${amount}원 ${pay}`,`${when} ${merchant}`,acc]);

test('실제 취소 문자 형식([Web발신]·"취소"·마이너스 금액): 취소로 읽고 음수로 저장, 수신 검사 통과',()=>{
 const c=cancel('9,000','12/18 19:13');
 assert.equal(c.amount,-9000);
 assert.equal(c.title,'(주)합성가맹점C');
 assert.equal(c.event_date,'2026-12-18');
 assert.equal(c.metadata.sms_type,'cancel');
 assert.equal(c.metadata.approved_at,'2026-12-18T19:13:00+09:00');
 const r=parseSamsungCardSms(['[Web발신]','삼성0000취소 친*A','-9,000원 일시불','12/18 19:13 (주)합성가맹점C','누적8,000원'].join('\n'),NOW);
 const parsed=parseIngestV2(cardSmsIngestBody(r.sms,NOW),NOW.valueOf());
 assert.equal(parsed.ok,true,JSON.stringify(parsed));
 assert.deepEqual(parsed.itemViolations,[]);
});

test('가맹점 이름: 법인 표기·기호가 달라도 같은 가맹점',()=>{
 assert.equal(merchantKey('(주)합성가맹점C'),'합성가맹점c');
 assert.ok(sameMerchant('(주)합성가맹점C','합성가맹점C'));
 assert.ok(sameMerchant('합성가맹점C(주)','㈜ 합성가맹점C'));
 assert.ok(sameMerchant('주식회사 합성가맹점C','합성가맹점C 강남점'));
 assert.ok(!sameMerchant('합성가맹점C','다른상점D'));
 assert.ok(!sameMerchant('',''));
});

test('승인 후 전체 취소: 둘이 묶이고 일별·카테고리 합계에서 빠지며 월 청구 예상도 0',()=>{
 const a=approval('9,000','12/15 12:00');
 const c=cancel('9,000','12/18 19:13');
 const out=annotateCardCancellations([c,a]);
 const [oc,oa]=out;
 assert.deepEqual(oa.metadata.cancel_link,{status:'full',cancelled:9000});
 assert.deepEqual(oc.metadata.cancel_link,{status:'matched',original_date:'2026-12-15'});
 assert.equal(spendAmount(oa),0);assert.equal(spendAmount(oc),0);
 // 원래 값은 그대로(DB·화면 금액 표시)
 assert.equal(oa.amount,9000);assert.equal(oc.amount,-9000);
 assert.equal(cancelNote(oa),' · 취소됨, 합계 제외');
 assert.equal(cancelNote(oc),' · 12.15 결제 취소, 합계 제외');
 const totals=dayTotals(out,2026,12,'2026-12-18');
 assert.equal(totals[15],0);assert.equal(totals[18],0);
 assert.equal(dayRows(out,'2026-12-18','2026-12-18').total,0);
 assert.equal(categoryGroups(out)[0][1].total,0);
 // 같은 결제 주기(12/9~1/8): 청구 예상 합계도 0
 assert.equal(cycleSummary(out,'2026-12-18','2026-12-18').total,0);
 // 입력이 바뀌지 않았다
 assert.equal(a.metadata.cancel_link,undefined);
});

test('원래 승인이 없는 취소(승인 문자 받기 전 결제): 음수 그대로 세서 합계가 줄어든다',()=>{
 const other=approval('5,000','12/16 09:00','다른상점D');
 const c=cancel('9,000','12/18 19:13');
 const out=annotateCardCancellations([other,c]);
 assert.equal(out[1].metadata.cancel_link,undefined);
 assert.equal(spendAmount(out[1]),-9000);
 assert.equal(cancelNote(out[1]),' · 취소');
 assert.equal(dayTotals(out,2026,12,'2026-12-18')[18],-9000);
 assert.equal(cycleSummary(out,'2026-12-18','2026-12-18').total,5000-9000);
 // 취소가 결제보다 앞서면 묶지 않는다
 const later=approval('9,000','12/19 08:00');
 assert.equal(annotateCardCancellations([c,later])[0].metadata.cancel_link,undefined);
 // 가맹점이 다르면 묶지 않는다
 assert.equal(annotateCardCancellations([c,approval('9,000','12/15 12:00','다른상점D')])[0].metadata.cancel_link,undefined);
});

test('부분 취소: 원래 결제는 취소된 만큼 빼서 세고, 두 번 부분 취소도 합쳐진다',()=>{
 const a=approval('9,000','12/15 12:00');
 const c1=cancel('3,000','12/16 10:00');
 const c2=cancel('2,000','12/17 10:00','합성가맹점C','일시불','누적7,000원');
 const out=annotateCardCancellations([a,c1,c2]);
 assert.deepEqual(out[0].metadata.cancel_link,{status:'partial',cancelled:5000});
 assert.equal(spendAmount(out[0]),4000);
 assert.equal(cancelNote(out[0]),' · 5,000원 취소됨');
 assert.equal(out[1].metadata.cancel_link.status,'matched');
 assert.equal(out[2].metadata.cancel_link.status,'matched');
 const totals=dayTotals(out,2026,12,'2026-12-18');
 assert.equal(totals[15],4000);assert.equal(totals[16],0);assert.equal(totals[17],0);
 assert.equal(cycleSummary(out,'2026-12-18','2026-12-18').total,4000);
 // 남은 금액보다 큰 취소는 그 결제에 묶지 않는다
 const big=cancel('5,000','12/18 10:00','합성가맹점C','일시불','누적2,000원');
 const out2=annotateCardCancellations([a,c1,c2,big]);
 assert.equal(out2[3].metadata.cancel_link,undefined);
});

test('같은 가맹점 결제가 여럿이면 금액이 딱 맞는 것, 그다음 가까운 결제와 묶는다',()=>{
 const old=approval('9,000','12/10 12:00','합성가맹점C','일시불','누적1,000원');
 const near=approval('9,000','12/15 12:00','합성가맹점C','일시불','누적2,000원');
 const bigger=approval('12,000','12/17 12:00','합성가맹점C','일시불','누적3,000원');
 const out=annotateCardCancellations([old,near,bigger,cancel('9,000','12/18 19:13')]);
 assert.equal(out[0].metadata.cancel_link,undefined);
 assert.equal(out[1].metadata.cancel_link.status,'full');
 assert.equal(out[2].metadata.cancel_link,undefined);
});

test('할부 결제 전체 취소: 일 합계에 들어가던 월 납부액도 0',()=>{
 const a=approval('9,000','12/15 12:00','합성가맹점C','03개월');
 const c=cancel('9,000','12/18 19:13','합성가맹점C','03개월');
 const out=annotateCardCancellations([a,c]);
 assert.equal(installmentDayAmount(a),3000);
 assert.equal(installmentDayAmount(out[0]),0);
 assert.equal(dayTotals(out,2026,12,'2026-12-18')[15],0);
});

test('문자 취소가 피클AI 취소와 겹치면 문자 쪽은 빠지고, 피클AI 취소가 피클AI 원래 결제와 묶인다',()=>{
 const meta={source_system:'samsungcard',as_of:'2026-12-18T22:00:00+09:00'};
 const ledgerApproval={id:'L1',kind:'transaction',title:'합성가맹점C',amount:9000,event_date:'2026-12-15',metadata:{...meta,approved_at:'2026-12-15T12:00:00+09:00'}};
 const ledgerCancel={id:'L2',kind:'transaction',title:'합성가맹점C',amount:-9000,event_date:'2026-12-18',metadata:{...meta,approved_at:'2026-12-18T19:13:00+09:00'}};
 const out=annotateCardCancellations(mergeCardSmsTransactions([cancel('9,000','12/18 19:13'),ledgerApproval,ledgerCancel]));
 assert.deepEqual(out.map(x=>x.id).sort(),['L1','L2']);
 assert.equal(out.find(x=>x.id==='L1').metadata.cancel_link.status,'full');
 assert.equal(out.find(x=>x.id==='L2').metadata.cancel_link.status,'matched');
});

test('명세서 줄·다른 출처 거래·뉴스는 묶지 않는다',()=>{
 const statement={id:'B1',kind:'transaction',title:'합성가맹점C',amount:-9000,event_date:'2026-12-18',
  metadata:{source_system:'samsungcard',amount_basis:'statement_billed',billing_month:'2027-01',statement_as_of:'2026-12-20T09:00:00+09:00',statement_total:10000}};
 const manual={id:'M1',kind:'transaction',title:'합성가맹점C',amount:-9000,event_date:'2026-12-18',metadata:{created_manually:true}};
 const news={id:'N1',kind:'news',title:'합성가맹점C',amount:null,event_date:'2026-12-18',metadata:{}};
 const a=approval('9,000','12/15 12:00');
 const items=[statement,manual,news,a];
 assert.deepEqual(annotateCardCancellations(items),items);
 assert.equal(cancelNote(manual),'');
});

test('화면 경로: /api/dashboard 가 문자 합치기 뒤에 취소 묶기를 하고, 일별·월별 목록이 취소 설명을 보인다',()=>{
 const route=readFileSync(new URL('../app/api/dashboard/route.ts',import.meta.url),'utf8');
 assert.match(route,/buildDashboardResponse\(/);
 const response=readFileSync(new URL('../lib/dashboard-response.ts',import.meta.url),'utf8');
 assert.match(response,/annotateCardCancellations\(mergeCardSmsTransactions\(/);
 for(const file of ['../components/dashboard/daily-spending.tsx','../components/dashboard/finance-activity.tsx']){
  const src=readFileSync(new URL(file,import.meta.url),'utf8');
  assert.match(src,/cancelNote\((x|item)\)/,file);
 }
});

test('가맹점 비교: 앞 세 글자만 같은 다른 가맹점은 묶지 않음, 포함·표기 차이는 유지',()=>{
 assert.ok(sameMerchant('(주)합성가맹점C','합성가맹점C'));
 assert.ok(sameMerchant('합성가맹점C(주)','㈜ 합성가맹점C'));
 assert.ok(sameMerchant('주식회사 합성가맹점C','합성가맹점C 강남점'));
 assert.ok(sameMerchant('합성가맹점C','합성가맹점'));
 assert.equal(sameMerchant('합성가맹점C','합성가맹점D'),false);
 assert.equal(sameMerchant('합성가게A','합성가게B'),false);
 assert.equal(sameMerchant('합성가맹점C','다른상점D'),false);
 assert.equal(sameMerchant('',''),false);
 assert.equal(sameMerchant(null,null),false);
 assert.equal(sameMerchant(123,123),false);
});

test('다른 가맹점의 승인·취소는 묶이지 않고 합계가 그대로',()=>{
 const out=annotateCardCancellations([approval('9,000','12/15 12:00','합성가맹점C'),cancel('9,000','12/18 19:13','합성가맹점D')]);
 assert.equal(out[0].metadata.cancel_link,undefined);
 assert.equal(out[1].metadata.cancel_link,undefined);
 assert.equal(spendAmount(out[0]),9000);
 assert.equal(spendAmount(out[1]),-9000);
});

test('받은 cancel_link 는 묶이지 않으면 지우고 입력은 바꾸지 않음',()=>{
 const a=approval('9,000','12/15 12:00');
 const bad={...a,metadata:{...a.metadata,cancel_link:{status:'matched',original_date:1}}};
 const out=annotateCardCancellations([bad]);
 assert.equal('cancel_link' in out[0].metadata,false);
 assert.equal(out[0].metadata.source_system,a.metadata.source_system);
 assert.equal(spendAmount(out[0]),9000);
 assert.equal(typeof cancelNote(bad),'string');
 assert.deepEqual(bad.metadata.cancel_link,{status:'matched',original_date:1});
 const fake={...a,metadata:{...a.metadata,cancel_link:{status:'full',cancelled:9000}}};
 const out2=annotateCardCancellations([fake]);
 assert.equal('cancel_link' in out2[0].metadata,false);
 assert.equal(spendAmount(out2[0]),9000);
 assert.deepEqual(fake.metadata.cancel_link,{status:'full',cancelled:9000});
});

test('받은 cancel_link 를 지워도 같은 목록의 진짜 쌍은 묶임',()=>{
 const a=approval('9,000','12/15 12:00');
 const s=approval('7,000','12/16 12:00','합성가게A');
 const stray={...s,metadata:{...s.metadata,cancel_link:{status:'full',cancelled:7000}}};
 const out=annotateCardCancellations([stray,a,cancel('9,000','12/18 19:13')]);
 assert.equal('cancel_link' in out[0].metadata,false);
 assert.deepEqual(out[1].metadata.cancel_link,{status:'full',cancelled:9000});
 assert.deepEqual(out[2].metadata.cancel_link,{status:'matched',original_date:'2026-12-15'});
});

test('잘못된 cancel_link 값은 무시: spendAmount 는 원래 금액, cancelNote 는 예외 없음',()=>{
 const a=approval('9,000','12/15 12:00');
 const bads=[{status:'matched',original_date:1},{status:'matched',original_date:'2026-12'},{status:'full',cancelled:'9000'},
  {status:'partial',cancelled:NaN},{status:'partial',cancelled:Infinity},{status:'partial',cancelled:-1},{status:'full',cancelled:0},{status:'x'},[],'x'];
 for(const link of bads){
  const x={...a,metadata:{...a.metadata,cancel_link:link}};
  assert.equal(spendAmount(x),9000,JSON.stringify(link));
  assert.equal(typeof cancelNote(x),'string');
 }
 const m={...a,amount:-9000,metadata:{...a.metadata,cancel_link:{status:'matched',original_date:null}}};
 assert.equal(spendAmount(m),0);
 assert.equal(cancelNote(m),' · 결제 취소, 합계 제외');
});

// ── 동점 규칙: 입력 순서(A→B, B→A)와 상관없이 같은 짝·합계 ──
const noId=x=>{const y={...x};delete y.id;return y;};
const withMemo=(x,memo)=>({...x,metadata:{...x.metadata,memo}});
const byId=(out,id)=>out.find(x=>x.id===id);

test('원결제 후보 동점: 시각이 같으면 id 순(금액보다 먼저) — 두 순서 모두 O1 에 부분 취소',()=>{
 const o1={...approval('12,000','12/15 12:00'),id:'O1'};
 const o2={...approval('9,000','12/15 12:00'),id:'O2'};
 const c={...cancel('3,000','12/16 10:00'),id:'X1'};
 for(const items of [[o1,o2,c],[o2,o1,c]]){
  const out=annotateCardCancellations(items);
  assert.deepEqual(byId(out,'O1').metadata.cancel_link,{status:'partial',cancelled:3000});
  assert.equal(byId(out,'O2').metadata.cancel_link,undefined);
  assert.equal(spendAmount(byId(out,'O1')),9000);
  assert.equal(spendAmount(byId(out,'O2')),9000);
  assert.deepEqual(byId(out,'X1').metadata.cancel_link,{status:'matched',original_date:'2026-12-15'});
 }
});

test('취소 동점: 시각이 같으면 id 순 — 두 순서 모두 C1(5,000) 이 묶이고 C2(6,000) 는 음수 그대로',()=>{
 const a={...approval('9,000','12/15 12:00'),id:'A1'};
 const c1={...cancel('5,000','12/18 19:13'),id:'C1'};
 const c2={...cancel('6,000','12/18 19:13'),id:'C2'};
 for(const items of [[a,c1,c2],[a,c2,c1]]){
  const out=annotateCardCancellations(items);
  assert.equal(byId(out,'C1').metadata.cancel_link.status,'matched');
  assert.equal(byId(out,'C2').metadata.cancel_link,undefined);
  assert.equal(spendAmount(byId(out,'C2')),-6000);
  assert.deepEqual(byId(out,'A1').metadata.cancel_link,{status:'partial',cancelled:5000});
 }
});

test('취소 동점(id 없음): 금액 오름차순으로 더 큰 취소(6,000) 먼저 — 두 순서 같음, 예외 없음',()=>{
 const a={...approval('9,000','12/15 12:00'),id:'A1'};
 const c5=noId(cancel('5,000','12/18 19:13'));
 const c6=noId(cancel('6,000','12/18 19:13'));
 assert.equal('id' in c5,false);assert.equal('id' in c6,false);
 for(const items of [[a,c5,c6],[a,c6,c5]]){
  const out=annotateCardCancellations(items);
  const o5=out.find(x=>x.amount===-5000),o6=out.find(x=>x.amount===-6000);
  assert.equal(o6.metadata.cancel_link.status,'matched');
  assert.equal(o5.metadata.cancel_link,undefined);
  assert.deepEqual(byId(out,'A1').metadata.cancel_link,{status:'partial',cancelled:6000});
 }
});

test('원결제 동점(id 없음): 금액 오름차순 — 두 순서 모두 9,000원 결제에 부분 취소',()=>{
 const big=noId(approval('12,000','12/15 12:00'));
 const small=noId(approval('9,000','12/15 12:00'));
 const c=noId(cancel('3,000','12/16 10:00'));
 for(const items of [[big,small,c],[small,big,c]]){
  const out=annotateCardCancellations(items);
  assert.deepEqual(out.find(x=>x.amount===9000).metadata.cancel_link,{status:'partial',cancelled:3000});
  assert.equal(out.find(x=>x.amount===12000).metadata.cancel_link,undefined);
 }
});

test('원결제 동점(메모만 다름): 메모 순 — 두 순서 모두 메모X 결제에 묶이고 메모 검색 합계도 같다',()=>{
 const x=withMemo(noId(approval('9,000','12/15 12:00')),'메모X');
 const y=withMemo(noId(approval('9,000','12/15 12:00')),'메모Y');
 const c=noId(cancel('3,000','12/16 10:00'));
 for(const items of [[x,y,c],[y,x,c]]){
  const out=annotateCardCancellations(items);
  const ox=out.find(r=>r.metadata.memo==='메모X'),oy=out.find(r=>r.metadata.memo==='메모Y');
  assert.deepEqual(ox.metadata.cancel_link,{status:'partial',cancelled:3000});
  assert.equal(oy.metadata.cancel_link,undefined);
  assert.equal(memoSearch(out,'메모X').total,6000);
  assert.equal(memoSearch(out,'메모Y').total,9000);
 }
});

test('원결제 동점(카테고리만 다름): 카테고리 순 — 두 순서 모두 쇼핑 결제에 묶이고 카테고리 합계도 같다',()=>{
 assert.equal('쇼핑'<'식비',true);
 const food={...noId(approval('9,000','12/15 12:00')),category:'식비'};
 const shop={...noId(approval('9,000','12/15 12:00')),category:'쇼핑'};
 const c={...noId(cancel('3,000','12/16 10:00')),category:'기타'};
 for(const items of [[food,shop,c],[shop,food,c]]){
  const out=annotateCardCancellations(items);
  assert.deepEqual(out.find(r=>r.category==='쇼핑').metadata.cancel_link,{status:'partial',cancelled:3000});
  assert.equal(out.find(r=>r.category==='식비').metadata.cancel_link,undefined);
  const groups=new Map(categoryGroups(out));
  assert.equal(groups.get('쇼핑').total,6000);
  assert.equal(groups.get('식비').total,9000);
  assert.equal(groups.get('기타').total,0);
 }
});

test('취소 동점(메모만 다름): 메모 순 — 두 순서 모두 취소X 가 묶이고 메모 검색 합계도 같다',()=>{
 const a=noId(approval('9,000','12/15 12:00'));
 const x=withMemo(noId(cancel('5,000','12/18 19:13')),'취소X');
 const y=withMemo(noId(cancel('5,000','12/18 19:13')),'취소Y');
 for(const items of [[a,x,y],[a,y,x]]){
  const out=annotateCardCancellations(items);
  const ox=out.find(r=>r.metadata.memo==='취소X'),oy=out.find(r=>r.metadata.memo==='취소Y');
  assert.equal(ox.metadata.cancel_link.status,'matched');
  assert.equal(oy.metadata.cancel_link,undefined);
  assert.deepEqual(out.find(r=>r.amount===9000).metadata.cancel_link,{status:'partial',cancelled:5000});
  assert.equal(memoSearch(out,'취소X').total,0);
  assert.equal(memoSearch(out,'취소Y').total,-5000);
 }
});

test('id 가 없는 결제·취소 한 쌍도 예외 없이 전체 취소로 묶인다',()=>{
 const a=noId(approval('9,000','12/15 12:00'));
 const c=noId(cancel('9,000','12/18 19:13'));
 for(const items of [[a,c],[c,a]]){
  const out=annotateCardCancellations(items);
  assert.deepEqual(out.find(r=>r.amount===9000).metadata.cancel_link,{status:'full',cancelled:9000});
  assert.deepEqual(out.find(r=>r.amount===-9000).metadata.cancel_link,{status:'matched',original_date:'2026-12-15'});
 }
});
