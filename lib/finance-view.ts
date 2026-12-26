import {paymentTime} from './transaction-time.ts';
import {addDays, billingCycle, dateAt, dayNumber, earlier, installmentInfo, koreanDate} from './billing-cycle.ts';
import {spendAmount} from './card-cancel.ts';
import {approvalSchedule, estimateBill, isStatementLine, splitBillLines, statementInstallmentTotal, statementLineType, statementsByMonth, type PlannedLine, type Statement, type StatementLineType} from './card-bill.ts';

export {billingCycle, installmentInfo, koreanDate};

type FinanceTransaction = {
  title: string;
  amount: number | null;
  event_date: string | null;
  metadata: Record<string, unknown>;
  category?: string | null;
  description?: string | null;
};
type CycleStatus = 'ok' | 'no_coverage' | 'amount_missing' | 'no_history';

export function installmentLabel(tx: FinanceTransaction) {
  if (isStatementLine(tx)) {
    const {installment_no: no, installment_total: of} = tx.metadata;
    if (statementLineType(tx) === 'installment') return Number(of) > 1 && Number(no) >= 1 ? `(할부 ${Number(no)}/${Number(of)}회차)` : '(할부)';
    return ({lump: '(일시불)', overseas: '(해외)', transit: '(교통)', fee: '(수수료)', adjustment: '(조정)'} as const)[statementLineType(tx) as Exclude<StatementLineType, 'installment'>];
  }
  const {installment, months} = installmentInfo(tx);
  if (!installment) return '(일시불)';
  return months === null ? '(할부)' : `(할부 ${months}개월)`;
}

export function detailRows(tx: FinanceTransaction) {
  const candidates = [tx.metadata.line_items, tx.metadata.transactions, tx.metadata.items, tx.metadata.details];
  const raw = candidates.find(Array.isArray);
  if (!raw) return [];
  return raw.filter((value): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)).map(value => {
    const date = typeof value.event_date === 'string' ? value.event_date : typeof value.date === 'string' ? value.date : null;
    return {
      title: String(value.title ?? value.merchant ?? value.name ?? value.description ?? '거래 항목'),
      amount: typeof value.amount === 'number' ? value.amount
        : typeof value.amount === 'string' && value.amount.trim() !== '' && Number.isFinite(Number(value.amount))
          ? Number(value.amount) : null,
      date,
      time: paymentTime({event_date: date, metadata: value}),
    };
  });
}

export function isAggregateWithoutDetail(tx: FinanceTransaction) {
  return detailRows(tx).length === 0 && (/합산|\d+\s*건/.test(tx.title) || Number(tx.metadata.transaction_count ?? 0) > 1);
}

function datedRows<T extends FinanceTransaction>(transactions: readonly T[]) {
  // 명세서 줄은 승인이 아니라 청구 기준 표현이라 일별·주기 승인 집계에 섞지 않는다(card-bill.ts).
  return transactions.flatMap(tx => tx.event_date && !isStatementLine(tx) ? [{tx, date: koreanDate(tx.event_date)}] : []);
}

function historyStart(rows: readonly {date: string}[]) {
  return rows.reduce<string | null>((start, {date}) => start === null ? date : earlier(start, date), null);
}

function rowsBetween<T>(rows: readonly {tx: T; date: string}[], start: string, end: string) {
  return rows.filter(({date}) => date >= start && date <= end).map(({tx}) => tx);
}

function countedEnd(cycle: ReturnType<typeof billingCycle>, today: string, coverageDay: string | null) {
  return coverageDay && coverageDay >= cycle.start ? earlier(earlier(today, coverageDay), cycle.end) : null;
}

export type BillBasis = 'confirmed' | 'estimate';

/**
 * 결제월 하나의 청구 금액. 명세서가 있으면 확정(결제예정금액), 없으면 예상(정해진 돈 + through 까지의 새 결제).
 * unavailable 은 예상에만 적용한다(명세서 확정액은 승인 수집 범위와 상관없다).
 */
function cycleBill<T extends FinanceTransaction>(
  cycle: ReturnType<typeof billingCycle>, approvals: readonly T[], statements: ReadonlyMap<string, Statement<T>>,
  through: string | null, unavailable?: 'no_history' | 'no_coverage',
) {
  const month = cycle.payDate.slice(0, 7);
  const statement = statements.get(month) ?? null;
  if (statement) {
    const installmentTotal = statementInstallmentTotal(statement);
    return {
      basis: 'confirmed' as BillBasis, status: 'ok' as CycleStatus, total: statement.total as number | null,
      lumpTotal: statement.total - installmentTotal as number | null, installmentTotal: installmentTotal as number | null,
      missingCount: 0, plannedTotal: null as number | null, freshTotal: null as number | null,
      planned: [] as PlannedLine[], statement: statement as Statement<T> | null,
    };
  }
  const empty = (status: CycleStatus, missingCount = 0) => ({
    basis: 'estimate' as BillBasis, status, total: null, lumpTotal: null, installmentTotal: null, missingCount,
    plannedTotal: null, freshTotal: null, planned: [] as PlannedLine[], statement: null,
  });
  if (unavailable || through === null) return empty(unavailable ?? 'no_coverage');
  const estimate = estimateBill(month, approvals, statements, through);
  if (estimate.missingCount) return empty('amount_missing', estimate.missingCount);
  return {
    basis: 'estimate' as BillBasis, status: 'ok' as CycleStatus, total: estimate.total as number | null,
    // 화면의 '(일시불 X · 할부 Y)' 가 합계와 맞도록 일시불 = 합계 - 할부(정기결제·교통비 평균 포함).
    lumpTotal: estimate.total - estimate.installmentTotal as number | null, installmentTotal: estimate.installmentTotal as number | null,
    missingCount: 0, plannedTotal: estimate.plannedTotal as number | null, freshTotal: estimate.freshTotal as number | null,
    planned: estimate.planned, statement: null as Statement<T> | null,
  };
}

function billInputs<T extends FinanceTransaction>(transactions: readonly T[], billLines: readonly T[]) {
  const split = splitBillLines(transactions);
  return {approvals: split.approvals, statements: statementsByMonth([...split.billLines, ...billLines])};
}

/**
 * 이번 결제월 청구 예상(또는 확정)과 지난 결제월 비교.
 * transactions 에 명세서 줄이 섞여 있어도 되고(알아서 나눈다), billLines 로 따로 넘겨도 된다.
 */
export function cycleSummary<T extends FinanceTransaction>(
  transactions: readonly T[], today: string | Date, coverageDay: string | null, billLines: readonly T[] = [],
) {
  const todayDate = koreanDate(today);
  const cycle = billingCycle(todayDate);
  const countedThrough = countedEnd(cycle, todayDate, coverageDay);
  const {approvals, statements} = billInputs(transactions, billLines);
  const rows = datedRows(approvals);
  const current = cycleBill(cycle, approvals, statements, countedThrough);

  const prev = billingCycle(addDays(cycle.start, -1));
  const first = historyStart(rows);
  const prevMonth = prev.payDate.slice(0, 7);
  const prevConfirmed = statements.has(prevMonth);
  const hasHistory = prevConfirmed || first !== null && prev.start >= first;
  const prevCovered = prevConfirmed || coverageDay !== null && coverageDay >= prev.end;
  const previous = cycleBill(prev, approvals, statements, prev.end,
    !hasHistory ? 'no_history' : !prevCovered ? 'no_coverage' : undefined);
  // 지난 결제월 같은 날: 그날 화면에 보였을 예상액(지난달 명세서가 오기 전 기준).
  let prevSameDayTotal: number | null = null;
  if (hasHistory && prevCovered && countedThrough && (first !== null && prev.start >= first)) {
    const elapsed = dayNumber(countedThrough) - dayNumber(cycle.start);
    const compareEnd = earlier(addDays(prev.start, elapsed), prev.end);
    const estimate = estimateBill(prevMonth, approvals, statements, compareEnd);
    prevSameDayTotal = estimate.missingCount ? null : estimate.total;
  }

  return {
    cycle,
    ...current,
    prevStatus: previous.status,
    prevBasis: previous.basis,
    prevPayDate: prev.payDate,
    // 지난 주기 명세서가 왔고 아직 결제일 전이면 카드에 '12월 21일 결제 확정 N원'을 함께 보인다.
    upcomingConfirmed: previous.basis === 'confirmed' && todayDate <= prev.payDate ? previous.total : null,
    countedThrough,
    daysLeft: dayNumber(cycle.end) - dayNumber(todayDate),
    prevSameDayTotal,
    prevTotal: previous.total,
    progress: current.total !== null && previous.total
      ? Math.min(1, Math.max(0, current.total / previous.total)) : null,
  };
}

function shortDate(date: string) {
  return `${Number(date.slice(5, 7))}.${Number(date.slice(8, 10))}`;
}

export function cycleGroups<T extends FinanceTransaction>(
  transactions: readonly T[], today: string | Date, coverageDay: string | null, n = 6, billLines: readonly T[] = [],
) {
  const todayDate = koreanDate(today);
  const {approvals, statements} = billInputs(transactions, billLines);
  const rows = datedRows(approvals);
  const first = historyStart(rows);
  let cycle = billingCycle(todayDate);
  return Array.from({length: n}, (_, index) => {
    const live = index === 0;
    const end = live ? countedEnd(cycle, todayDate, coverageDay) : cycle.end;
    const unavailable = !end ? 'no_coverage'
      : live ? undefined
        : first === null || cycle.start < first ? 'no_history'
          : coverageDay === null || coverageDay < cycle.end ? 'no_coverage' : undefined;
    const items = end && unavailable !== 'no_coverage' ? rowsBetween(rows, cycle.start, end) : [];
    items.sort((a, b) => (b.amount ?? -Infinity) - (a.amount ?? -Infinity));
    const bill = cycleBill(cycle, approvals, statements, end, unavailable);
    const statementLines = [...(bill.statement?.lines ?? [])]
      .sort((a, b) => (b.amount ?? -Infinity) - (a.amount ?? -Infinity));
    const group = {
      label: `${cycle.payMonth}월 결제`,
      range: `${shortDate(cycle.start)} – ${shortDate(cycle.end)}`,
      payMonth: cycle.payDate.slice(0, 7),
      status: bill.status, total: bill.total, installmentTotal: bill.installmentTotal, missingCount: bill.missingCount,
      basis: bill.basis, plannedTotal: bill.plannedTotal, freshTotal: bill.freshTotal, planned: bill.planned,
      statementLines, mismatch: bill.statement?.mismatch ?? false,
      live, items,
    };
    cycle = billingCycle(addDays(cycle.start, -1));
    return group;
  });
}

/** 월별 줄 금액 문구. 이력이 일부만 있는 주기(no_history 인데 등록 거래가 있음)는 '등록 내역 없음'과 구분한다. */
export function cycleAmountLabel(group: {status: CycleStatus; total: number | null; missingCount: number; items: readonly unknown[]}) {
  const won = (value: number) => value.toLocaleString('ko-KR') + '원';
  if (group.status === 'no_history') {
    return group.items.length ? `미확인 · 이력 일부 (등록 ${group.items.length}건)` : '등록 내역 없음';
  }
  if (group.status === 'amount_missing') return `미확인 · 금액 미등록 ${group.missingCount}건`;
  return group.total === null ? '미확인' : won(group.total);
}

/** 결제 주기 카드 제목: 명세서가 있으면 확정액, 없으면 예상액. */
export function cycleHeading(basis: BillBasis) {
  return basis === 'confirmed' ? '이번 결제 주기 확정액' : '이번 결제 주기 예상액';
}

/** 월별 줄 금액 아래 설명: 확정이면 명세서 기준, 예상이면 정해진 돈·새 결제 나눔. */
export function cycleBasisNote(group: {basis: BillBasis; status: CycleStatus; plannedTotal: number | null; freshTotal: number | null; mismatch: boolean}) {
  const won = (value: number) => value.toLocaleString('ko-KR') + '원';
  if (group.basis === 'confirmed') return group.mismatch ? '확정 · 명세서 (상세 합계 다름)' : '확정 · 명세서';
  if (group.status !== 'ok' || group.plannedTotal === null || group.freshTotal === null) return null;
  return group.plannedTotal ? `예상 · 정해진 돈 ${won(group.plannedTotal)} + 새 결제 ${won(group.freshTotal)}` : '예상 · 승인 내역 기준';
}

/**
 * 할부 승인을 결제한 날 일 합계에 넣을 금액: 원금이 아니라 월 납부액(월별 예상 approvalSchedule 1회차와 같은 계산).
 * 개월 수나 금액을 모르면 나눌 수 없어 null(일 합계에서 뺀다).
 */
export function installmentDayAmount(tx: FinanceTransaction): number | null {
  // 취소된 만큼 뺀 금액으로 나눈다(card-cancel.ts). 전체 취소면 0.
  const first = approvalSchedule({...tx, amount: spendAmount(tx)})[0];
  return first?.installment && first.of !== null && first.amount !== null ? first.amount : null;
}

/** 일별 거래 줄의 할부 표기 뒤에 붙는 말: 일 합계에 들어간 월 납부액, 모르면 '일 합계 제외'. */
export function installmentDayNote(tx: FinanceTransaction) {
  const amount = installmentDayAmount(tx);
  return amount === null ? ' · 일 합계 제외' : ` · 일 합계 ${amount.toLocaleString('ko-KR')}원`;
}

function summarizeDay<T extends FinanceTransaction>(items: readonly T[], covered: boolean) {
  const lumpRows: T[] = [];
  const installmentRows: T[] = [];
  if (!covered) return {status: 'no_coverage' as const, lumpRows, installmentRows, lumpTotal: null, total: null};
  let lumpTotal = 0;
  let installmentShare = 0;
  let missing = false;
  for (const item of items) {
    if (installmentInfo(item).installment) {
      installmentRows.push(item);
      installmentShare += installmentDayAmount(item) ?? 0;
    } else {
      lumpRows.push(item);
      const amount = spendAmount(item);
      if (amount === null) missing = true;
      else lumpTotal += amount;
    }
  }
  return missing
    ? {status: 'amount_missing' as const, lumpRows, installmentRows, lumpTotal: null, total: null}
    : {status: 'ok' as const, lumpRows, installmentRows, lumpTotal, total: lumpTotal + installmentShare};
}

export function dayRows<T extends FinanceTransaction>(
  transactions: readonly T[], date: string, coverageDay: string | null,
) {
  if (!coverageDay || date > coverageDay) return summarizeDay<T>([], false);
  return summarizeDay(rowsBetween(datedRows(transactions), date, date), true);
}

/** Month and result keys use calendar numbering (January and the first day are 1). */
export function dayTotals(transactions: readonly FinanceTransaction[], year: number, month: number, coverageDay: string | null) {
  const byDate = new Map<string, FinanceTransaction[]>();
  const totals: Record<number, number | null> = {};
  if (coverageDay) {
    for (const {tx, date} of datedRows(transactions)) {
      const rows = byDate.get(date);
      if (rows) rows.push(tx);
      else byDate.set(date, [tx]);
    }
  }
  const lastDay = Number(dateAt(year, month + 1, 0).slice(8, 10));
  for (let day = 1; day <= lastDay; day++) {
    const date = dateAt(year, month, day);
    totals[day] = summarizeDay(byDate.get(date) ?? [], coverageDay !== null && date <= coverageDay).total;
  }
  return totals;
}

export function amountTier(value: number) {
  if (value < 30_000) return 'low';
  return value < 70_000 ? 'mid' : 'high';
}

export const manwon = (value: number) => `${Number((value / 10_000).toFixed(1))}만`;

/** 메모 검색의 완료 체크. 체크한 적 없는 거래는 '남음'이다. */
export const isMemoDone = (tx: FinanceTransaction) => tx.metadata.memo_done === true;

const memoTotal = (items: readonly FinanceTransaction[]) => items.reduce((sum, item) => sum + (spendAmount(item) ?? 0), 0);

/** 메모에 검색어가 있는 거래. 완료한 거래는 아래로 보내고, 같은 무리 안 순서는 그대로 둔다. */
export function memoSearch<T extends FinanceTransaction>(transactions: readonly T[], query: string) {
  const normalize = (text: string) => text.replace(/\s+/g, '').toLowerCase();
  const needle = normalize(query);
  const found = needle ? transactions.filter(tx => !isStatementLine(tx)).filter(({metadata}) =>
    typeof metadata.memo === 'string' && normalize(metadata.memo).includes(needle)) : [];
  const items = [...found.filter(tx => !isMemoDone(tx)), ...found.filter(tx => isMemoDone(tx))];
  return {items, total: memoTotal(items)};
}

/** 메모 검색 목록 위 문구. 찾은 것이 없으면 합계 0원, 있으면 남은 건수와 남은 금액. */
export function memoSummary(query: string, items: readonly FinanceTransaction[]) {
  const head = `"${query.trim()}" 메모 ${items.length}건`;
  if (!items.length) return `${head} · 합계 0원`;
  const left = items.filter(tx => !isMemoDone(tx));
  return `${head} 중 ${left.length}건 남음 · 남은 금액 ${memoTotal(left).toLocaleString('ko-KR')}원`;
}

/** Pass one contiguous segment of plotted coordinates per call. */
export function chartPath(points: readonly {x: number; y: number}[], w: number, h: number) {
  const sorted = points.filter(({x, y}) => Number.isFinite(x) && Number.isFinite(y))
    .map(({x, y}) => ({x: Math.min(w, Math.max(0, x)), y: Math.min(h, Math.max(0, y))}))
    .sort((a, b) => a.x - b.x);
  const path: string[] = [];
  let previous: {x: number; y: number} | undefined;
  for (const point of sorted) {
    if (previous && point.x === previous.x) continue;
    if (!previous) path.push(`M ${point.x} ${point.y}`);
    else {
      const dx = (point.x - previous.x) / 3;
      path.push(`C ${previous.x + dx} ${previous.y} ${point.x - dx} ${point.y} ${point.x} ${point.y}`);
    }
    previous = point;
  }
  return path.join(' ');
}

/** 카테고리별 지출 묶음: 금액 큰 순, 같으면 이름순. 건수는 상세 행 수(없으면 1). 범위는 넘겨준 거래(보통 한 결제월)만. */
export function categoryGroups<T extends FinanceTransaction & {category?: string | null}>(items: readonly T[]) {
  const groups = new Map<string, {items: T[]; total: number; count: number}>();
  for (const item of items) {
    if (isStatementLine(item)) continue;
    const category = item.category?.trim() || '기타';
    const group = groups.get(category) ?? {items: [], total: 0, count: 0};
    group.items.push(item);
    group.total += spendAmount(item) ?? 0;
    group.count += detailRows(item).length || 1;
    groups.set(category, group);
  }
  return [...groups].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0], 'ko'));
}

