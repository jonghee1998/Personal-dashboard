// 삼성카드 청구 기준 결제월 금액(docs/CARD_BILL.md).
// - 확정: 피클AI 가 보낸 명세서 줄(amount_basis 'statement_billed', billing_month)이 있는 결제월은 그 결제예정금액.
// - 예상: 명세서가 아직 없는 결제월은 '정해진 돈'(이전 명세서의 할부 남은 회차·정기결제·교통비 등 평균, 이전 승인의 할부 다음 회차)
//   + '새 결제'(이 결제월에 처음 청구되는 승인, 할부는 1회차만).
// 승인 행과 명세서 행은 같은 결제를 다르게 나타낸 것이라 한 결제월에서 섞어 더하지 않는다.
// 이 파일은 next/* 를 import 하지 않는다(tests 가 직접 import).
import {billingCycle, installmentInfo, koreanDate} from './billing-cycle.ts';

export type BillTx = {
  id?: string | number | null;
  title: string;
  amount: number | null;
  event_date: string | null;
  metadata: Record<string, unknown>;
  kind?: string;
  status?: string | null;
  category?: string | null;
  description?: string | null;
};

export const STATEMENT_BASIS = 'statement_billed';
export const STATEMENT_LINE_TYPES = ['lump', 'installment', 'overseas', 'transit', 'fee', 'adjustment'] as const;
export type StatementLineType = typeof STATEMENT_LINE_TYPES[number];
/** 승인 문자로 알 수 없고 매달 조금씩 생기는 줄: 최근 명세서 평균으로 미리 깐다. */
export const VARIABLE_LINE_TYPES: readonly StatementLineType[] = ['transit', 'fee', 'adjustment'];
export const VARIABLE_AVERAGE_MONTHS = 3;
const RECURRING_TOLERANCE = 0.1;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const meta = (tx: BillTx) => tx.metadata ?? {};
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const int = (value: unknown) => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) ? n : null;
};

export function addMonths(month: string, count: number) {
  const [year, m] = month.split('-').map(Number);
  const index = year * 12 + m - 1 + count;
  return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`;
}
export function monthsBetween(from: string, to: string) {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty * 12 + tm) - (fy * 12 + fm);
}
/** 승인일이 속한 결제 주기의 결제월(YYYY-MM). */
export const payMonthOf = (date: string | Date) => billingCycle(date).payDate.slice(0, 7);

/**
 * 피클AI 명세서 줄: 청구 기준 금액(amount_basis statement_billed)이고 결제월·명세서 시각·결제예정금액이 있는 거래 행.
 * 승인 목록(일별·카테고리·메모)에는 넣지 않는다. statement_as_of·statement_total 이 없는 옛 행은 승인으로 둔다
 * (이 규격 전에 들어온 행을 명세서로 오인해 목록에서 사라지게 하지 않기 위해).
 */
export function isStatementLine(tx: BillTx) {
  const m = meta(tx);
  return (tx.kind === undefined || tx.kind === 'transaction') && m.amount_basis === STATEMENT_BASIS
    && typeof m.billing_month === 'string' && MONTH.test(m.billing_month)
    && typeof m.statement_as_of === 'string' && Number.isFinite(Date.parse(m.statement_as_of))
    && finite(m.statement_total) !== null;
}

/** 거래 행을 승인(화면 목록·일별 집계용)과 명세서 줄(청구 기준 계산용)로 나눈다. */
export function splitBillLines<T extends BillTx>(transactions: readonly T[]) {
  const approvals: T[] = [];
  const billLines: T[] = [];
  for (const tx of transactions) {
    if (!isStatementLine(tx)) approvals.push(tx);
    else if (tx.status !== 'archived' && tx.status !== 'deleted') billLines.push(tx);
  }
  return {approvals, billLines};
}

export function statementLineType(tx: BillTx): StatementLineType {
  const value = meta(tx).line_type;
  if (typeof value === 'string' && (STATEMENT_LINE_TYPES as readonly string[]).includes(value)) return value as StatementLineType;
  return (int(meta(tx).installment_total) ?? 0) > 1 ? 'installment' : 'lump';
}

export type Statement<T extends BillTx = BillTx> = {
  month: string;
  asOf: string;
  lines: T[];
  total: number;
  lineSum: number;
  /** 결제예정금액과 상세 줄 합계가 다름(줄 누락 등). 금액은 결제예정금액을 쓴다. */
  mismatch: boolean;
};

/** 결제월별 명세서. 같은 결제월을 여러 번 받으면 statement_as_of 가 가장 늦은 묶음만 쓴다(옛 줄이 남아 두 번 세지 않게). */
export function statementsByMonth<T extends BillTx>(billLines: readonly T[]) {
  const byMonth = new Map<string, T[]>();
  for (const line of billLines) {
    if (!isStatementLine(line)) continue;
    const month = meta(line).billing_month as string;
    const rows = byMonth.get(month);
    if (rows) rows.push(line);
    else byMonth.set(month, [line]);
  }
  const statements = new Map<string, Statement<T>>();
  for (const [month, rows] of byMonth) {
    const asOfOf = (tx: T) => typeof meta(tx).statement_as_of === 'string' ? meta(tx).statement_as_of as string : '';
    const asOf = rows.map(asOfOf).sort().at(-1) ?? '';
    const lines = rows.filter(tx => asOfOf(tx) === asOf);
    const lineSum = lines.reduce((sum, tx) => sum + (tx.amount ?? 0), 0);
    const declared = lines.map(tx => finite(meta(tx).statement_total)).find(value => value !== null) ?? null;
    const total = declared ?? lineSum;
    statements.set(month, {month, asOf, lines, total, lineSum, mismatch: declared !== null && declared !== lineSum});
  }
  return statements;
}

export type ScheduleEntry = {month: string; amount: number | null; installment: boolean; no: number | null; of: number | null};

/** 승인 1건이 어느 결제월에 얼마씩 청구되는지. 할부는 개월 수로 나누고 남는 원은 1회차에 붙인다. */
export function approvalSchedule(tx: BillTx): ScheduleEntry[] {
  const declared = meta(tx).billing_month;
  const first = typeof declared === 'string' && MONTH.test(declared) ? declared
    : tx.event_date ? payMonthOf(koreanDate(tx.event_date)) : null;
  if (!first) return [];
  const {installment, months} = installmentInfo(tx);
  if (tx.amount === null || !installment || months === null) {
    return [{month: first, amount: tx.amount, installment, no: null, of: months}];
  }
  const per = Math.trunc(tx.amount / months);
  return Array.from({length: months}, (_, index) => ({
    month: addMonths(first, index),
    amount: index === 0 ? tx.amount! - per * (months - 1) : per,
    installment: true,
    no: index + 1,
    of: months,
  }));
}

export type PlannedLine = {
  kind: 'installment' | 'recurring' | 'variable';
  title: string;
  amount: number;
  note: string;
};

const squash = (value: unknown) => typeof value === 'string' ? value.replace(/[\s()㈜*.\-_/+]/g, '').toLowerCase() : '';

/** 명세서 할부 줄 → months 뒤 결제월에 청구될 회차 금액. 남은 회차가 없으면 null. */
export function projectInstallment(line: BillTx, months: number): PlannedLine | null {
  const m = meta(line);
  const total = int(m.installment_total);
  const no = int(m.installment_no);
  if (total === null || no === null || total < 2 || no < 1 || no >= total || months < 1) return null;
  const left = total - no;
  if (months > left) return null;
  const principal = finite(m.principal);
  const remaining = finite(m.remaining_principal)
    ?? (principal !== null ? principal - Math.trunc(principal / total) * no : (line.amount ?? 0) * left);
  const per = Math.trunc(remaining / left);
  const amount = months < left ? per : remaining - per * (left - 1);
  return {kind: 'installment', title: line.title, amount, note: `할부 ${no + months}/${total}회차`};
}

function variableAverage(statements: ReadonlyMap<string, Statement>, through: string) {
  const recent = [...statements.values()].filter(s => s.month <= through)
    .sort((a, b) => b.month.localeCompare(a.month)).slice(0, VARIABLE_AVERAGE_MONTHS);
  if (!recent.length) return null;
  const sum = recent.reduce((total, s) => total + s.lines
    .filter(line => meta(line).recurring !== true && VARIABLE_LINE_TYPES.includes(statementLineType(line)))
    .reduce((lineTotal, line) => lineTotal + (line.amount ?? 0), 0), 0);
  return {amount: Math.round(sum / recent.length), months: recent.length};
}

export type ApprovalShare<T> = {tx: T; amount: number | null; installment: boolean; no: number | null; of: number | null};

export type BillEstimate<T> = {
  basis: 'estimate';
  /** 이 결제월 계산에 쓴 가장 최근 명세서 결제월. */
  statementMonth: string | null;
  planned: PlannedLine[];
  plannedTotal: number;
  /** 이 결제월에 처음 청구되는 승인(할부는 1회차 금액). */
  fresh: ApprovalShare<T>[];
  freshTotal: number;
  lumpTotal: number;
  installmentTotal: number;
  missingCount: number;
  total: number;
};

export const CARRY_OVER_DAYS = 7;

/**
 * 주기 끝 무렵 승인인데 그 결제월 명세서에 같은 날·같은 금액 줄이 없으면 다음 결제월로 넘어간 것으로 본다
 * (예: 마감일 승인이 카드사 매입이 늦어 다음 달에 청구). 결제월을 직접 적어 보낸 승인은 그대로 둔다.
 */
function isCarriedOver(tx: BillTx, first: ScheduleEntry, statement: Statement) {
  if (typeof meta(tx).billing_month === 'string' || !tx.event_date || first.amount === null) return false;
  const date = koreanDate(tx.event_date);
  const cycleEnd = `${statement.month}-08`;
  const [y, m, d] = cycleEnd.split('-').map(Number);
  const windowStart = new Date(Date.UTC(y, m - 1, d - (CARRY_OVER_DAYS - 1))).toISOString().slice(0, 10);
  if (date < windowStart || date > cycleEnd) return false;
  return !statement.lines.some(line => line.event_date && koreanDate(line.event_date) === date
    && (line.amount === first.amount || finite(meta(line).principal) === tx.amount));
}

/**
 * 명세서가 없는 결제월의 예상 청구액.
 * through: 새 결제를 몇 일 승인분까지 셀지(수집 범위). 이전 결제월에서 이어지는 할부 회차는 늘 센다.
 * statement 가 있는 결제월 이하로 처음 청구된 승인은 그 명세서가 대신하므로 세지 않는다(두 번 세기 방지).
 */
export function estimateBill<T extends BillTx>(
  month: string, approvals: readonly T[], statements: ReadonlyMap<string, Statement>, through: string | null,
): BillEstimate<T> {
  const statementMonth = [...statements.keys()].filter(key => key < month).sort().at(-1) ?? null;
  const planned: PlannedLine[] = [];
  const fresh: ApprovalShare<T>[] = [];
  if (statementMonth) {
    const statement = statements.get(statementMonth)!;
    const gap = monthsBetween(statementMonth, month);
    for (const line of statement.lines) {
      if (statementLineType(line) === 'installment') {
        const next = projectInstallment(line, gap);
        if (next) planned.push(next);
      } else if (meta(line).recurring === true && line.amount !== null) {
        planned.push({kind: 'recurring', title: line.title, amount: line.amount, note: '정기결제'});
      }
    }
    const variable = variableAverage(statements, statementMonth);
    if (variable && variable.amount !== 0) {
      planned.push({kind: 'variable', title: '교통비·수수료 등', amount: variable.amount, note: `최근 ${variable.months}개월 평균`});
    }
  }
  const latest = statementMonth ? statements.get(statementMonth)! : null;
  for (const tx of approvals) {
    let schedule = approvalSchedule(tx);
    if (latest && schedule[0]?.month === latest.month && isCarriedOver(tx, schedule[0], latest)) {
      schedule = schedule.map(entry => ({...entry, month: addMonths(entry.month, 1)}));
    }
    if (!schedule.length || statementMonth && schedule[0].month <= statementMonth) continue;
    const entry = schedule.find(item => item.month === month);
    if (!entry) continue;
    if (entry === schedule[0]) {
      if (through !== null && tx.event_date && koreanDate(tx.event_date) > through) continue;
      fresh.push({tx, amount: entry.amount, installment: entry.installment, no: entry.no, of: entry.of});
    } else if (entry.amount !== null) {
      planned.push({kind: 'installment', title: tx.title, amount: entry.amount, note: `할부 ${entry.no}/${entry.of}회차`});
    }
  }
  // 정기결제 예상은 같은 결제월에 이름 앞 두 글자가 같고 금액이 10% 안인 새 결제가 들어오면 그 결제로 대신한다.
  // 여러 줄이 겹치면 금액이 가장 가까운 것끼리 1:1, 입력 순서와 상관없음
  // (차이 → 줄 title → 줄 금액 → 새 결제 id → 새 결제 금액 순. 어느 새 결제를 쓰는지는 합계에 영향이 없다).
  const pairs: {line: PlannedLine; index: number; diff: number; id: string; amount: number}[] = [];
  for (const line of planned) {
    if (line.kind !== 'recurring') continue;
    const name = squash(line.title).slice(0, 2);
    if (name.length !== 2) continue;
    fresh.forEach((share, index) => {
      if (share.amount === null || squash(share.tx.title).slice(0, 2) !== name) return;
      const diff = Math.abs(share.amount - line.amount);
      if (diff > Math.abs(line.amount) * RECURRING_TOLERANCE) return;
      pairs.push({line, index, diff, id: share.tx.id == null ? '' : String(share.tx.id), amount: share.amount});
    });
  }
  const cmp = (a: string | number, b: string | number) => a < b ? -1 : a > b ? 1 : 0;
  pairs.sort((a, b) => a.diff - b.diff || cmp(a.line.title, b.line.title) || a.line.amount - b.line.amount
    || cmp(a.id, b.id) || a.amount - b.amount);
  const replaced = new Set<PlannedLine>();
  const used = new Set<number>();
  for (const pair of pairs) {
    if (replaced.has(pair.line) || used.has(pair.index)) continue;
    replaced.add(pair.line);
    used.add(pair.index);
  }
  const kept = planned.filter(line => !replaced.has(line));
  let lumpTotal = 0;
  let freshInstallment = 0;
  let missingCount = 0;
  for (const share of fresh) {
    if (share.amount === null) missingCount++;
    else if (share.installment) freshInstallment += share.amount;
    else lumpTotal += share.amount;
  }
  const plannedTotal = kept.reduce((sum, line) => sum + line.amount, 0);
  const installmentTotal = freshInstallment + kept.filter(line => line.kind === 'installment').reduce((sum, line) => sum + line.amount, 0);
  const freshTotal = lumpTotal + freshInstallment;
  return {
    basis: 'estimate', statementMonth, planned: kept.sort((a, b) => b.amount - a.amount), plannedTotal,
    fresh, freshTotal, lumpTotal, installmentTotal, missingCount, total: plannedTotal + freshTotal,
  };
}

/** 확정 명세서의 할부 줄 합계(화면의 '할부 N원'). */
export function statementInstallmentTotal(statement: Statement) {
  return statement.lines.filter(line => statementLineType(line) === 'installment')
    .reduce((sum, line) => sum + (line.amount ?? 0), 0);
}
