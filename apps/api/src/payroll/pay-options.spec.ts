/**
 * Payroll options any org can choose (payDaysBasis, esiBase, esiRounding,
 * roundToRupee), checked end to end: attendance days → payableDays → computePayslip.
 *
 * The fixture is a typical spreadsheet payroll: Basic 50% of gross, HRA 45% of Basic,
 * Medical ₹1,000, CA ₹1,600, OA = balance; per day = gross ÷ working days;
 * earned = ROUND(present × per day); ESI = ROUND(earned × 0.75%) for enrolled staff,
 * not on OT/incentive; OT = hours × per day ÷ 8 at 1×; net = earned + OT − ESI − advance.
 */
import { addDays, Ymd } from '../common/time';
import { Component, computePayslip, DayInput, DEFAULT_PAYROLL, payableDays, payPeriod, PayrollSettings, SalaryInput, structureAmounts } from './engine';

const STRUCTURE: Component[] = [
  { code: 'BASIC', name: 'Basic', kind: 'EARNING', calc: 'PCT_GROSS', value: 50, prorate: true },
  { code: 'HRA', name: 'HRA', kind: 'EARNING', calc: 'PCT_BASIC', value: 45, prorate: true },
  { code: 'MEDICAL', name: 'Medical', kind: 'EARNING', calc: 'FIXED', value: 1000, prorate: true },
  { code: 'CA', name: 'Conveyance', kind: 'EARNING', calc: 'FIXED', value: 1600, prorate: true },
  { code: 'OA', name: 'Other allowance', kind: 'EARNING', calc: 'BALANCE', value: 0, prorate: true },
];
const settings: PayrollSettings = {
  ...DEFAULT_PAYROLL,
  cycleStartDay: 26,
  otMultiplier: 1,
  otBase: 'GROSS',
  standardHoursPerDay: 8,
  payDaysBasis: 'WORKING',
  esiBase: 'STRUCTURE',
  esiRounding: 'ROUND',
  roundToRupee: true,
};
const POLICY = { absenceDeduction: 1, lateDeduction: 'HALF_DAY', lateDeductionEvery: 3 };
const period = payPeriod('2026-10', 26); // 2026-09-26 … 2026-10-25, 30 days
const dates = (p = period) => { const out: Ymd[] = []; for (let d = p.start; d <= p.end; d = addDays(d, 1)) out.push(d); return out; };
const sunday = (d: Ymd) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0;

/** Attendance for a month: `lop` as whole absences plus a half day, `cl` paid casual leave, OT on the first working day. */
function attendance(working: Set<Ymd>, lop: number, cl: number, otMinutes: number, p = period): DayInput[] {
  let absent = Math.floor(lop);
  let half = lop % 1 ? 1 : 0;
  let leave = cl;
  let ot = otMinutes;
  return dates(p).map((workDate) => {
    const base = { workDate, leavePortion: 0, leaveTypeId: null, isLate: false, isEarlyExit: false, overtimeMinutes: 0, finalized: true, policy: POLICY };
    if (!working.has(workDate)) return { ...base, status: 'WEEKLY_OFF' };
    const d: DayInput = { ...base, status: 'PRESENT', overtimeMinutes: ot };
    ot = 0;
    if (absent) { absent--; return { ...d, status: 'ABSENT' }; }
    if (half) { half--; return { ...d, status: 'HALF_DAY' }; }
    if (leave) { leave--; return { ...d, status: 'ON_LEAVE', leavePortion: 1, leaveTypeId: 'CL' }; }
    return d;
  });
}
const salary = (gross: number, esi: boolean): SalaryInput => ({ monthlyGross: gross * 100, components: STRUCTURE, overrides: {}, pf: false, esi, pt: false, ptState: null });
const R = (rupees: number) => rupees * 100;
const line = (r: ReturnType<typeof computePayslip>, code: string) => r.lines.filter((l) => l.code === code).reduce((s, l) => s + l.amount, 0);

// case, gross, LOP, CL, OT minutes, advance, ESI enrolled | expected: HRA, OA, earned gross, ESI, OT as hand-typed, net
const ROWS: Array<[string, number, number, number, number, number, boolean, number, number, number, number, number, number]> = [
  ['full month + CL + OT', 36800, 0, 1, 15 * 60 + 34, 0, false, 8280, 7520, 36800, 0, 2862, 39662],
  ['half-day LOP + CL + OT', 28000, 0.5, 1, 18 * 60 + 54, 0, false, 6300, 5100, 27440, 0, 2644, 30084],
  ['3.5 LOP + OT', 22000, 3.5, 0, 23 * 60 + 30, 0, false, 4950, 3450, 18920, 0, 2584, 21504],
  ['ESI + advance + OT', 15000, 2, 0, 6 * 60 + 3, 1000, true, 3375, 1525, 13800, 104, 454, 13150],
  ['ESI not on OT', 20000, 6.5, 0, 13 * 60 + 20, 0, true, 4500, 2900, 14800, 111, 1332, 16021],
  ['ESI full month + CL', 18000, 0, 1, 0, 0, true, 4050, 2350, 18000, 135, 0, 17865],
  ['ESI full month', 18000, 0, 0, 0, 0, true, 4050, 2350, 18000, 135, 0, 17865],
  ['4 LOP + OT', 23000, 4, 0, 5 * 60 + 17, 0, false, 5175, 3725, 19320, 0, 607, 19927],
  ['3 LOP + OT', 23000, 3, 0, 2 * 60 + 19, 0, false, 5175, 3725, 20240, 0, 266, 20506],
  ['ESI rounding up (117.6 → 118)', 16000, 0.5, 1, 0, 0, true, 3600, 1800, 15680, 118, 0, 15562],
  ['8 LOP + advance', 22000, 8, 0, 0, 2500, false, 4950, 3450, 14960, 0, 0, 12460],
  ['HRA on a .5 rupee (4162.5 → 4163)', 18500, 1, 0, 0, 0, false, 4163, 2487, 17760, 0, 0, 17760],
  ['under ESI limit, not enrolled', 12000, 1.5, 0, 0, 0, false, 2700, 700, 11280, 0, 0, 11280],
];

describe('working-day basis, whole rupees, ESI on earned salary (26 Sep – 25 Oct 2026, Sundays off = 25 working days)', () => {
  const working = new Set(dates().filter((d) => !sunday(d)));

  it('the period has 25 working days', () => {
    expect(working.size).toBe(25);
  });

  let total = 0;
  it.each(ROWS)('%s', (_name, gross, lop, cl, otMin, advance, esi, hra, oa, earned, esiAmt, sheetOt, net) => {
    const s = salary(gross, esi);
    const full = structureAmounts(s, true).amounts;
    expect(full.get('BASIC')).toBe(R(Math.round(gross * 0.5)));
    expect(full.get('HRA')).toBe(R(hra));
    expect(full.get('OA')).toBe(R(oa));

    const days = payableDays(attendance(working, lop, cl, otMin), period, '2020-01-01', null, new Set(['LOP']), working);
    expect(days).toMatchObject({ basis: 'WORKING', basisDays: 25, lopDays: lop, paidDays: 25 - lop });

    const r = computePayslip({
      month: '2026-10',
      days,
      salary: s,
      settings,
      adjustments: advance ? [{ id: 'adv', kind: 'DEDUCTION', code: 'ADVANCE', amount: R(advance) }] : [],
      loans: [],
      reimbursements: [],
    });
    const structure = STRUCTURE.reduce((t, c) => t + line(r, c.code), 0);
    expect(structure).toBe(R(earned)); // EARNED GROSS
    expect(line(r, 'ESI')).toBe(R(esiAmt)); // on earned gross only, nearest rupee
    expect(line(r, 'ADVANCE')).toBe(R(advance));

    // OT = exact minutes × (gross ÷ 25 ÷ 8) × 1. The sheet's OT was typed by hand and is ₹0–2 under.
    const ot = line(r, 'OT');
    expect(ot).toBe(R(Math.round((otMin / 60) * (gross / 25 / 8))));
    expect(Math.abs(ot - R(sheetOt))).toBeLessThanOrEqual(R(2));

    expect(r.net).toBe(R(net) - R(sheetOt) + ot); // NET SALARY, with the computed OT in place of the typed one
    expect(r.lines.every((l) => l.amount % 100 === 0)).toBe(true); // whole rupees
    total += r.net;
  });

  it('total net 2,53,646 as hand-computed, + ₹7 from exact OT', () => {
    expect(total).toBe(R(253646 + 7));
  });
});

describe('working-day basis: the divisor comes from each employee\'s calendar and shift', () => {
  it('a 27-working-day month (Sundays off, 1–31 Oct 2026) divides by 27', () => {
    const oct = payPeriod('2026-10', 1);
    const working = new Set(dates(oct).filter((d) => !sunday(d)));
    expect(working.size).toBe(27); // Oct 2026 has 4 Sundays
    const days = payableDays(attendance(working, 2, 0, 0, oct), oct, '2020-01-01', null, new Set(), working);
    expect(days).toMatchObject({ basisDays: 27, paidDays: 25 });
    const r = computePayslip({ month: '2026-10', days, salary: salary(36800, false), settings, adjustments: [], loans: [], reimbursements: [] });
    expect(r.gross).toBe(R(Math.round((36800 * 25) / 27))); // 34,074.07 → 34,074
  });

  it('employees on different shifts in the same period get different divisors', () => {
    const sixDay = new Set(dates().filter((d) => !sunday(d)));
    const fiveDay = new Set(dates().filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())));
    const a = payableDays(attendance(sixDay, 1, 0, 0), period, '2020-01-01', null, new Set(), sixDay);
    const b = payableDays(attendance(fiveDay, 1, 0, 0), period, '2020-01-01', null, new Set(), fiveDay);
    expect(a.basisDays).toBe(25);
    expect(b.basisDays).toBe(fiveDay.size);
    expect(b.basisDays).not.toBe(a.basisDays);
  });

  it('a holiday on the calendar is not a working day', () => {
    const working = new Set(dates().filter((d) => !sunday(d) && d !== '2026-10-02'));
    const days = payableDays(attendance(working, 0, 0, 0), period, '2020-01-01', null, new Set(), working);
    expect(days).toMatchObject({ basisDays: 24, paidDays: 24 });
    const r = computePayslip({ month: '2026-10', days, salary: salary(24000, false), settings, adjustments: [], loans: [], reimbursements: [] });
    expect(r.gross).toBe(R(24000)); // full month present = full gross
  });

  it('work on a weekly off is overtime only: no extra paid day', () => {
    const working = new Set(dates().filter((d) => !sunday(d)));
    const list = attendance(working, 0, 0, 0);
    const sun = list.findIndex((d) => sunday(d.workDate));
    list[sun] = { ...list[sun], overtimeMinutes: 8 * 60 }; // status stays WEEKLY_OFF, all worked time is OT (compute-day)
    const days = payableDays(list, period, '2020-01-01', null, new Set(), working);
    expect(days).toMatchObject({ paidDays: 25, overtimeHours: 8 });
    const r = computePayslip({ month: '2026-10', days, salary: salary(20000, false), settings, adjustments: [], loans: [], reimbursements: [] });
    expect(line(r, 'OT')).toBe(R(800)); // 8 h × 20,000/25/8 × 1
    expect(r.gross).toBe(R(20800));
    // A client paying double for off-day work sets the OT multiplier to 2.
    const dbl = computePayslip({ month: '2026-10', days, salary: salary(20000, false), settings: { ...settings, otMultiplier: 2 }, adjustments: [], loans: [], reimbursements: [] });
    expect(line(dbl, 'OT')).toBe(R(1600));
  });

  it('a mid-period joiner is paid their working days out of the whole period\'s', () => {
    const working = new Set(dates().filter((d) => !sunday(d)));
    const joined = '2026-10-12';
    const list = attendance(working, 0, 0, 0).filter((d) => d.workDate >= joined);
    const days = payableDays(list, period, joined, null, new Set(), working);
    const employedWorking = [...working].filter((d) => d >= joined).length;
    expect(days).toMatchObject({ basisDays: 25, paidDays: employedWorking });
    const r = computePayslip({ month: '2026-10', days, salary: salary(25000, false), settings, adjustments: [], loans: [], reimbursements: [] });
    expect(r.gross).toBe(R(1000 * employedWorking));
  });

  it('LOP never exceeds the working days employed', () => {
    const working = new Set(dates().filter((d) => !sunday(d)));
    const days = payableDays(attendance(working, 25, 0, 0), period, '2020-01-01', null, new Set(), working);
    expect(days).toMatchObject({ lopDays: 25, paidDays: 0 });
  });

  it('no schedule (empty working set) falls back to calendar days', () => {
    const days = payableDays(attendance(new Set(), 0, 0, 0), period, '2020-01-01', null, new Set(), new Set());
    expect(days).toMatchObject({ basis: 'CALENDAR', basisDays: 30 });
  });
});

describe('ESI options', () => {
  const days = { periodDays: 30, employedDays: 30, paidDays: 30, lopDays: 0, overtimeHours: 10, overtimeMinutes: 600 } as any;
  const run = (s: Partial<PayrollSettings>, incentive = 0) =>
    computePayslip({
      month: '2026-10', days, salary: salary(15000, true), settings: { ...settings, payDaysBasis: 'CALENDAR', ...s },
      adjustments: incentive ? [{ id: 'i', kind: 'EARNING', code: 'INCENTIVE', amount: R(incentive) }] : [], loans: [], reimbursements: [],
    });

  it('earned salary only leaves OT and incentive out of the ESI wage', () => {
    expect(line(run({ esiBase: 'STRUCTURE' }, 1000), 'ESI')).toBe(R(Math.round(15000 * 0.0075))); // 112.5 → 113
    expect(line(run({ esiBase: 'ALL_EARNINGS' }, 1000), 'ESI')).toBe(R(Math.round((15000 + 625 + 1000) * 0.0075))); // OT 10 h × 62.5
  });

  it('ceil vs nearest rupee', () => {
    expect(line(run({ esiBase: 'STRUCTURE', esiRounding: 'CEIL' }), 'ESI')).toBe(R(113));
    expect(line(run({ esiBase: 'STRUCTURE', esiRounding: 'ROUND', roundToRupee: false }, 0), 'EMPLOYER_ESI')).toBe(R(Math.round(15000 * 0.0325))); // 487.5 → 488
  });
});

describe('whole-rupee rounding', () => {
  it('earned salary is one rounded figure; the residue lands on the balancing allowance', () => {
    const days = { periodDays: 30, basisDays: 26, employedDays: 30, paidDays: 25.5, lopDays: 0.5, overtimeHours: 0 } as any;
    const r = computePayslip({ month: '2026-10', days, salary: salary(36800, false), settings, adjustments: [], loans: [], reimbursements: [] });
    expect(r.gross).toBe(R(Math.round((36800 * 25.5) / 26))); // 36,092.31 → 36,092
    expect(r.lines.every((l) => l.amount % 100 === 0)).toBe(true);
  });

  it('off by default: paise as before', () => {
    const days = { periodDays: 31, employedDays: 31, paidDays: 30, lopDays: 1, overtimeHours: 0 } as any;
    const r = computePayslip({ month: '2026-10', days, salary: salary(36800, false), settings: DEFAULT_PAYROLL, adjustments: [], loans: [], reimbursements: [] });
    expect(r.gross % 100).not.toBe(0);
  });
});
