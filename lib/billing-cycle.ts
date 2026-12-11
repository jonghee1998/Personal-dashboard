// 결제 주기·할부 판정 기본 함수. finance-view(화면 집계)와 card-bill(청구 기준 계산)이 함께 쓴다.
// 이 파일은 next/* 를 import 하지 않는다(tests 가 직접 import).
import {seoulDay} from './dashboard-freshness.ts';

type InstallmentSource = {
  title: string;
  metadata: Record<string, unknown>;
  category?: string | null;
  description?: string | null;
};

export const DAY_MS = 86_400_000;
export const dateAt = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
export const dayNumber = (date: string) => Date.parse(date) / DAY_MS;
export const addDays = (date: string, days: number) =>
  new Date((dayNumber(date) + days) * DAY_MS).toISOString().slice(0, 10);
export const earlier = (a: string, b: string) => a < b ? a : b;

export function koreanDate(value: string | Date): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$)/.test(value)) {
    return value.slice(0, 10);
  }
  const day = seoulDay(value);
  if (!day) throw new RangeError('Invalid finance date');
  return day;
}

export function billingCycle(date: string | Date) {
  const [year, month, day] = koreanDate(date).split('-').map(Number);
  const paymentMonth = month + Number(day >= 9);
  const payDate = dateAt(year, paymentMonth, 21);
  return {
    payMonth: Number(payDate.slice(5, 7)),
    start: dateAt(year, paymentMonth - 1, 9),
    end: dateAt(year, paymentMonth, 8),
    payDate,
  };
}

export function installmentInfo(tx: InstallmentSource) {
  const m = tx.metadata ?? {};
  const flags = [m.is_installment, m.installment];
  const flagged = flags.some(v => v === true || v === 1 || typeof v === 'string' && /^(true|yes|y|1)$/i.test(v.trim()));
  const months = [m.installment_months, m.installment_total_months, m.installment_count, m.total_installments]
    .map(Number).find(v => Number.isFinite(v) && v > 1);
  const fields = [tx.category, tx.title, tx.description, m.payment_type, m.payment_method, m.payment_plan,
    m.installment_type, m.installment, m.installment_info];
  const installment = flagged || months !== undefined || fields.some(v => typeof v === 'string'
    && !/^(일시불|single|lump.sum|false|no|0)$/i.test(v.trim())
    && (/할부|installment/i.test(v) || /\b\d+\s*\/\s*\d+\s*회차\b/.test(v)));
  if (!installment) return {installment, months: null};

  const textMonths = fields.filter(v => typeof v === 'string')
    .map(v => Number(v.match(/(\d+)\s*개월|\d+\s*\/\s*(\d+)\s*회차/)?.slice(1).find(Boolean)))
    .find(v => Number.isFinite(v) && v > 1);
  return {installment, months: months ?? textMonths ?? null};
}

