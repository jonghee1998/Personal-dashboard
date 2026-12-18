// 삼성카드 청구 기준 결제월 금액(lib/card-bill.ts, docs/CARD_BILL.md) 회귀 테스트. 값은 모두 합성.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  approvalSchedule, estimateBill, isStatementLine, projectInstallment, splitBillLines, statementsByMonth,
} from '../lib/card-bill.ts';
import {categoryGroups, cycleBasisNote, cycleGroups, cycleHeading, cycleSummary, dayRows, dayTotals, memoSearch} from '../lib/finance-view.ts';
import {ledgerCutoff, mergeCardSmsTransactions} from '../lib/card-sms-merge.ts';

let seq = 0;
const approval = (event_date, amount, metadata = {}, title = '합성가맹점A') => ({
  id: 'a' + ++seq, kind: 'transaction', title, event_date, amount, metadata,
});
// 명세서 줄 하나. month: 결제월, total: 결제예정금액.
const line = (month, total, event_date, amount, extra = {}, title = '합성가맹점B', asOf = `${month}-09T09:00:00+09:00`) => ({
  id: 's' + ++seq, kind: 'transaction', title, event_date, amount,
  metadata: {
    source_system: 'samsungcard', verification_source: 'card_statement', amount_basis: 'statement_billed',
    billing_month: month, statement_as_of: asOf, statement_total: total, line_type: 'lump', ...extra,
  },
});
const installmentLine = (month, total, event_date, amount, no, of, principal, title = '합성할부가맹점A') =>
  line(month, total, event_date, amount, {line_type: 'installment', installment_no: no, installment_total: of, principal}, title);

/** 12월 결제 명세서(합계 63,000): 일시불 50,000 · 할부 2/3회차 10,000 · 교통 3,000 */
const decemberStatement = () => [
  line('2026-12', 63000, '2026-11-20', 50000), // pii-allow 합성 금액
  installmentLine('2026-12', 63000, '2026-10-15', 10000, 2, 3, 30000), // pii-allow 합성 금액
  line('2026-12', 63000, '2026-11-30', 3000, {line_type: 'transit'}, '합성교통A'), // pii-allow 합성 금액
];

test('명세서가 있는 결제월은 결제예정금액(statement_total)을 그대로 확정액으로 쓴다', () => {
  const rows = [...decemberStatement(), approval('2026-11-20', 50000)];
  const december = cycleGroups(rows, '2026-12-11', '2026-12-11').find(group => group.payMonth === '2026-12');
  assert.equal(december.basis, 'confirmed');
  assert.equal(december.total, 63000);
  assert.equal(december.installmentTotal, 10000);
  assert.equal(december.statementLines.length, 3);
  assert.deepEqual(december.items.map(item => item.amount), [50000]); // 카테고리용 승인 목록은 그대로
  assert.equal(cycleBasisNote(december), '확정 · 명세서');
  assert.equal(cycleHeading('confirmed'), '이번 결제 주기 확정액');
});

test('결제일 전에는 지난 주기 확정액을 카드에 함께 보이고, 결제일이 지나면 감춘다', () => {
  const rows = decemberStatement();
  assert.equal(cycleSummary(rows, '2026-12-11', '2026-12-11').upcomingConfirmed, 63000);
  assert.equal(cycleSummary(rows, '2026-12-21', '2026-12-21').upcomingConfirmed, 63000);
  assert.equal(cycleSummary(rows, '2026-12-22', '2026-12-22').upcomingConfirmed, null);
});

test('주기 첫날부터 정해진 돈(남은 할부·정기결제·교통비 평균)이 예상액에 들어간다', () => {
  // 12월 명세서 + 정기결제 20,000 (합계 83,000)
  const statement = [
    ...decemberStatement().map(row => ({...row, metadata: {...row.metadata, statement_total: 83000}})),
    line('2026-12', 83000, '2026-11-10', 20000, {recurring: true}, '합성통신A'), // pii-allow 합성 금액
  ];
  const firstDay = cycleSummary(statement, '2026-12-09', '2026-12-09');
  assert.equal(firstDay.basis, 'estimate');
  // 할부 3/3회차 10,000 + 정기결제 20,000 + 교통 평균 3,000
  assert.equal(firstDay.plannedTotal, 33000);
  assert.equal(firstDay.freshTotal, 0);
  assert.equal(firstDay.total, 33000);
  assert.equal(firstDay.lumpTotal + firstDay.installmentTotal, firstDay.total);
  assert.equal(firstDay.installmentTotal, 10000);

  const later = cycleSummary([...statement, approval('2026-12-10', 5000)], '2026-12-11', '2026-12-11');
  assert.equal(later.total, 38000);
  assert.equal(later.freshTotal, 5000);
  const live = cycleGroups([...statement, approval('2026-12-10', 5000)], '2026-12-11', '2026-12-11')[0];
  assert.deepEqual(live.planned.map(item => [item.kind, item.amount, item.note]),
    [['recurring', 20000, '정기결제'], ['installment', 10000, '할부 3/3회차'], ['variable', 3000, '최근 1개월 평균']]);
  assert.equal(cycleBasisNote(live), '예상 · 정해진 돈 33,000원 + 새 결제 5,000원'); // pii-allow 합성 금액
  assert.equal(cycleHeading('estimate'), '이번 결제 주기 예상액');
});

test('정기결제 예상은 비슷한 이름·금액의 새 결제가 들어오면 그 결제로 대신한다', () => {
  const statement = [
    line('2026-12', 20000, '2026-11-10', 20000, {recurring: true}, '합성통신A'), // pii-allow 합성 금액
  ];
  const before = estimateBill('2027-01', [], statementsByMonth(statement), '2027-01-08');
  assert.equal(before.total, 20000);
  const paid = estimateBill('2027-01', [approval('2026-12-10', 20500, {}, '합성통신A 요금')], statementsByMonth(statement), '2027-01-08');
  assert.equal(paid.plannedTotal, 0);
  assert.equal(paid.total, 20500);
  const other = estimateBill('2027-01', [approval('2026-12-10', 60000, {}, '합성통신A 단말')], statementsByMonth(statement), '2027-01-08');
  assert.equal(other.total, 80000); // 금액이 10% 넘게 다르면 다른 결제
});

// 정기결제 대신하기: 여러 줄·여러 새 결제가 겹치면 금액이 가장 가까운 것끼리 1:1, 입력 순서와 상관없음.
const recurringLine = (amount, title = '합성통신A') => line('2026-12', amount, '2026-11-10', amount, {recurring: true}, title);
const telecomPay = (amount, id) => {
  const tx = {...approval('2026-12-10', amount, {}, '합성통신A 요금'), id};
  if (id === undefined) delete tx.id;
  return tx;
};
const billFor = (lines, approvals) => estimateBill('2027-01', approvals, statementsByMonth(lines), '2027-01-08');
const bothOrders = (items) => [items, [...items].reverse()];

test('정기결제 대신하기: 명세서 줄 순서와 상관없이 금액이 가장 가까운 줄이 빠진다', () => {
  const a = recurringLine(20000, '합성통신A'); // pii-allow 합성 금액
  const b = recurringLine(22000, '합성통신B'); // pii-allow 합성 금액
  const pay = telecomPay(21500, 'T1'); // pii-allow 합성 금액
  for (const lines of bothOrders([a, b])) {
    const bill = billFor(lines, [pay]);
    assert.equal(bill.plannedTotal, 20000); // 22,000 줄(차이 500)이 빠짐
    assert.equal(bill.total, 41500);
    assert.deepEqual(bill.planned.map(item => item.title), ['합성통신A']);
  }
});

test('정기결제 대신하기: 새 결제 둘(id 순 = 금액 순)이면 줄·결제 순서 4가지 모두 두 줄이 빠진다', () => {
  const lines = [recurringLine(20000, '합성통신A'), recurringLine(22000, '합성통신B')]; // pii-allow 합성 금액
  const pays = [telecomPay(19000, 'T1'), telecomPay(21000, 'T2')]; // pii-allow 합성 금액
  for (const lineOrder of bothOrders(lines)) for (const payOrder of bothOrders(pays)) {
    const bill = billFor(lineOrder, payOrder);
    assert.equal(bill.plannedTotal, 0);
    assert.equal(bill.total, 40000);
  }
});

test('정기결제 대신하기: id 순과 금액 순이 반대면 id 가 앞선 결제를 먼저 쓰고 순서 4가지 결과가 같다', () => {
  const lines = [recurringLine(20000, '합성통신A'), recurringLine(22000, '합성통신B')]; // pii-allow 합성 금액
  const pays = [telecomPay(19000, 'T2'), telecomPay(21000, 'T1')]; // pii-allow 합성 금액
  for (const lineOrder of bothOrders(lines)) for (const payOrder of bothOrders(pays)) {
    const bill = billFor(lineOrder, payOrder);
    // A 줄이 T1(21,000)과 짝, B 줄은 남은 19,000 과 차이 3,000 > 2,200 이라 남는다.
    assert.equal(bill.plannedTotal, 22000);
    assert.equal(bill.total, 62000);
    assert.deepEqual(bill.planned.map(item => item.title), ['합성통신B']);
  }
});

test('정기결제 대신하기: 새 결제 id 가 없으면 금액 키로 정하고 순서 4가지 모두 같다', () => {
  const lines = [recurringLine(20000, '합성통신A'), recurringLine(22000, '합성통신B')]; // pii-allow 합성 금액
  const pays = [telecomPay(19000), telecomPay(21000)]; // pii-allow 합성 금액
  assert.ok(pays.every(tx => !('id' in tx)));
  for (const lineOrder of bothOrders(lines)) for (const payOrder of bothOrders(pays)) {
    const bill = billFor(lineOrder, payOrder);
    assert.equal(bill.plannedTotal, 0);
    assert.equal(bill.total, 40000);
  }
});

test('정기결제 대신하기: 차이가 같으면 줄 title → 줄 금액 순으로 빠질 줄을 정한다', () => {
  const pay = telecomPay(20000, 'T1'); // pii-allow 합성 금액
  for (const lines of bothOrders([recurringLine(20000, '합성통신A'), recurringLine(20000, '합성통신B')])) { // pii-allow 합성 금액
    const bill = billFor(lines, [pay]);
    assert.deepEqual(bill.planned.map(item => [item.title, item.amount]), [['합성통신B', 20000]]);
    assert.equal(bill.plannedTotal, 20000);
  }
  for (const lines of bothOrders([recurringLine(19000, '합성통신A'), recurringLine(21000, '합성통신A')])) { // pii-allow 합성 금액
    const bill = billFor(lines, [pay]);
    assert.deepEqual(bill.planned.map(item => [item.title, item.amount]), [['합성통신A', 21000]]);
    assert.equal(bill.plannedTotal, 21000);
  }
});

test('정기결제 대신하기: title·금액이 같은 줄 둘에 새 결제 하나면 정확히 한 줄만 빠진다', () => {
  const lines = [recurringLine(20000, '합성통신A'), recurringLine(20000, '합성통신A')]; // pii-allow 합성 금액
  for (const lineOrder of bothOrders(lines)) {
    const bill = billFor(lineOrder, [telecomPay(20000, 'T1')]); // pii-allow 합성 금액
    assert.equal(bill.plannedTotal, 20000);
    assert.equal(bill.planned.filter(item => item.title === '합성통신A').length, 1);
    assert.equal(bill.total, 40000);
  }
});

test('정기결제 대신하기: 줄 이름이 squash 뒤 2글자 미만이면 짝짓지 않는다', () => {
  for (const title of ['합', '합 ']) {
    const pay = {...approval('2026-12-10', 20000, {}, '합'), id: 'T1'}; // pii-allow 합성 금액
    const bill = billFor([recurringLine(20000, title)], [pay]); // pii-allow 합성 금액
    assert.equal(bill.plannedTotal, 20000);
    assert.equal(bill.total, 40000);
  }
});

test('정기결제 대신하기: 금액 차이 정확히 10% 는 짝, 넘으면 짝 아님, 금액 없는 새 결제는 후보가 아니다', () => {
  const lines = [recurringLine(20000)]; // pii-allow 합성 금액
  assert.equal(billFor(lines, [telecomPay(22000, 'T1')]).plannedTotal, 0); // pii-allow 합성 금액
  assert.equal(billFor(lines, [telecomPay(22001, 'T1')]).plannedTotal, 20000); // pii-allow 합성 금액
  const unknown = billFor(lines, [telecomPay(null, 'T1')]);
  assert.equal(unknown.plannedTotal, 20000);
  assert.equal(unknown.missingCount, 1);
  assert.equal(unknown.total, 20000);
  // 0원 줄이어도 금액 없는 새 결제(null 을 0 으로 보면 차이 0)와 짝짓지 않는다.
  const zero = billFor([recurringLine(0)], [telecomPay(null, 'T1')]);
  assert.deepEqual(zero.planned.map(item => [item.title, item.amount]), [['합성통신A', 0]]);
  assert.equal(zero.missingCount, 1);
});

test('명세서가 이미 청구한 승인은 다음 결제월 예상에서 다시 세지 않는다', () => {
  const rows = [...decemberStatement(), approval('2026-11-20', 50000), approval('2026-10-15', 30000, {installment_months: 3})];
  const january = cycleSummary(rows, '2026-12-11', '2026-12-11');
  // 할부 3/3회차(명세서에서 이어짐) 10,000 + 교통 평균 3,000. 승인 쪽 할부 3회차를 또 더하지 않는다.
  assert.equal(january.total, 13000);
});

test('주기 마감 무렵 승인이 그 달 명세서에 없으면 다음 결제월로 넘어간 것으로 센다', () => {
  const statement = [line('2026-12', 7000, '2026-12-07', 7000)];
  const rows = [...statement, approval('2026-12-07', 7000), approval('2026-12-08', 4000, {}, '합성통신B')];
  const january = cycleSummary(rows, '2026-12-11', '2026-12-11');
  assert.equal(january.freshTotal, 4000); // 12-08 승인만 넘어옴, 12-07 은 12월 명세서에 있음
  // 마감 7일 전보다 이른 승인은 넘기지 않는다(명세서 누락으로 보지 않음).
  const early = cycleSummary([...statement, approval('2026-11-25', 9000)], '2026-12-11', '2026-12-11');
  assert.equal(early.freshTotal, 0);
});

test('최근 3개 명세서의 교통비·수수료 평균을 깐다', () => {
  const statements = statementsByMonth([
    line('2026-09', 100000, '2026-08-20', 100000, {line_type: 'transit'}), // pii-allow 합성 금액
    line('2026-10', 3000, '2026-09-20', 3000, {line_type: 'transit'}), // pii-allow 합성 금액
    line('2026-11', 6000, '2026-10-20', 6000, {line_type: 'fee'}), // pii-allow 합성 금액
    line('2026-12', 9000, '2026-11-20', 9000, {line_type: 'adjustment'}), // pii-allow 합성 금액
  ]);
  const january = estimateBill('2027-01', [], statements, '2027-01-08');
  assert.deepEqual(january.planned, [{kind: 'variable', title: '교통비·수수료 등', amount: 6000, note: '최근 3개월 평균'}]);
});

test('같은 결제월 명세서를 다시 받으면 가장 늦은 statement_as_of 묶음만 쓴다', () => {
  const old = line('2026-12', 50000, '2026-11-20', 50000, {}, '합성가맹점B', '2026-12-09T09:00:00+09:00');
  const fresh = [
    line('2026-12', 52000, '2026-11-20', 50000, {}, '합성가맹점B', '2026-12-10T09:00:00+09:00'),
    line('2026-12', 52000, '2026-11-30', 2000, {line_type: 'fee'}, '합성수수료A', '2026-12-10T09:00:00+09:00'),
  ];
  const statement = statementsByMonth([old, ...fresh]).get('2026-12');
  assert.equal(statement.total, 52000);
  assert.equal(statement.lines.length, 2);
  assert.equal(statement.mismatch, false);
});

test('결제예정금액과 상세 줄 합계가 다르면 표시하고 금액은 결제예정금액을 쓴다', () => {
  const statement = statementsByMonth([line('2026-12', 60000, '2026-11-20', 50000)]).get('2026-12');
  assert.equal(statement.total, 60000);
  assert.equal(statement.mismatch, true);
  const group = cycleGroups([line('2026-12', 60000, '2026-11-20', 50000)], '2026-12-11', '2026-12-11')
    .find(item => item.payMonth === '2026-12');
  assert.equal(cycleBasisNote(group), '확정 · 명세서 (상세 합계 다름)');
});

test('명세서 표시가 덜 된 옛 청구 기준 행은 승인으로 남는다', () => {
  const legacy = approval('2026-11-20', 8000, {amount_basis: 'statement_billed', billing_month: '2026-12'});
  assert.equal(isStatementLine(legacy), false);
  const {approvals, billLines} = splitBillLines([legacy]);
  assert.equal(approvals.length, 1);
  assert.equal(billLines.length, 0);
});

test('보관·삭제된 명세서 줄은 계산에서 뺀다', () => {
  const archived = {...line('2026-12', 50000, '2026-11-20', 50000), status: 'archived'};
  assert.deepEqual(splitBillLines([archived]), {approvals: [], billLines: []});
});

test('명세서 줄은 일별 합계·달력·메모 검색·카테고리에 들어가지 않는다', () => {
  const memoLine = line('2026-12', 50000, '2026-11-20', 50000, {memo: '합성메모'});
  const rows = [memoLine, approval('2026-11-20', 4000, {memo: '합성메모'})];
  assert.equal(dayTotals(rows, 2026, 11, '2026-11-30')[20], 4000);
  assert.equal(dayRows(rows, '2026-11-20', '2026-11-30').lumpTotal, 4000);
  assert.equal(memoSearch(rows, '합성메모').items.length, 1);
  assert.equal(categoryGroups(rows).reduce((sum, [, group]) => sum + group.total, 0), 4000);
});

test('할부는 개월 수로 나누고 남는 원은 1회차에 붙인다', () => {
  assert.deepEqual(approvalSchedule(approval('2026-11-20', 10000, {installment_months: 3})).map(e => [e.month, e.amount, e.no]),
    [['2026-12', 3334, 1], ['2027-01', 3333, 2], ['2027-02', 3333, 3]]);
  assert.deepEqual(approvalSchedule(approval('2026-12-09', 5000)).map(e => e.month), ['2027-01']);
  assert.deepEqual(approvalSchedule(approval('2026-11-20', 5000, {billing_month: '2027-01'})).map(e => e.month), ['2027-01']);
});

test('명세서 할부 줄에서 남은 회차를 남은 원금으로 이어 계산한다', () => {
  const remaining = installmentLine('2026-12', 0, '2026-10-15', 3334, 1, 3, 10000);
  remaining.metadata.remaining_principal = 6666;
  assert.deepEqual(projectInstallment(remaining, 1), {kind: 'installment', title: '합성할부가맹점A', amount: 3333, note: '할부 2/3회차'});
  assert.deepEqual(projectInstallment(remaining, 2), {kind: 'installment', title: '합성할부가맹점A', amount: 3333, note: '할부 3/3회차'});
  assert.equal(projectInstallment(remaining, 3), null);
  assert.equal(projectInstallment(installmentLine('2026-12', 0, '2026-10-15', 3333, 3, 3, 10000), 1), null);
});

test('카드 문자 짝짓기와 장부 기준 시각에 명세서 줄을 쓰지 않는다', () => {
  const sms = {id: 'm1', kind: 'transaction', title: '합성가맹점B', event_date: '2026-11-20', amount: 50000,
    metadata: {source_system: 'samsungcard_sms', approved_at: '2026-11-20T12:00:00+09:00'}};
  const statement = line('2026-12', 50000, '2026-11-20', 50000);
  assert.equal(ledgerCutoff([statement]), null);
  assert.deepEqual(mergeCardSmsTransactions([statement, sms]).map(item => item.id), [statement.id, 'm1']);
});

test('docs/CARD_BILL.md 피클AI 명세서 예시가 수신 검사를 통과하고 확정액이 결제예정금액과 같다', async () => {
  const {readFileSync} = await import('node:fs');
  const {parseIngestV2} = await import('../lib/ingest-v2.ts');
  const doc = readFileSync(new URL('../docs/CARD_BILL.md', import.meta.url), 'utf8');
  const m = /<!-- example:card-statement -->\s*```json\n([\s\S]*?)\n```/.exec(doc);
  assert.ok(m, 'example:card-statement block missing');
  const body = JSON.parse(m[1]);
  const parsed = parseIngestV2(body, Date.parse(body.run.collected_at) + 60_000);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(parsed.itemViolations, []);
  assert.ok(body.items.every(isStatementLine));
  const group = cycleGroups(body.items, '2026-12-11', '2026-12-11').find(item => item.payMonth === '2026-12');
  assert.equal(group.basis, 'confirmed');
  assert.equal(group.total, body.manifest.amount_total);
  assert.equal(group.installmentTotal, 10000);
  assert.equal(group.mismatch, false);
});
