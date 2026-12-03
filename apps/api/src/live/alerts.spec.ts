import { LiveService } from './live.module';

const row = (o: Record<string, unknown>) => ({
  dayType: 'WORKING', leavePortion: 0, workDate: '2026-12-03', timezone: 'UTC', schedEnd: new Date('2026-12-03T18:00:00Z'),
  punchCount: 0, liveState: 'NOT_YET_IN', siteId: 's', local: { lastOut: null }, ...o,
});

function svc(rows: any[]) {
  const s = new LiveService({ tenant: { findUniqueOrThrow: async () => ({ settings: { attendanceAlerts: [{ time: '12:40', label: 'Lunch ends', graceMinutes: 10 }] } }) } } as any, {} as any);
  (s as any).board = async () => ({ rows });
  return s;
}

describe('attendance alerts', () => {
  const rows = [
    row({ employeeId: 'back', liveState: 'IN', punchCount: 3 }),
    row({ employeeId: 'lunch', liveState: 'ON_BREAK', punchCount: 2 }),
    row({ employeeId: 'never', liveState: 'ABSENT', punchCount: 0 }),
    row({ employeeId: 'leave', liveState: 'ON_LEAVE' }),
    row({ employeeId: 'halfleave', liveState: 'LEFT', punchCount: 1, leavePortion: 0.5 }),
  ];
  const at = async (iso: string) => {
    jest.useFakeTimers().setSystemTime(new Date(iso));
    const [a] = await svc(rows).alerts({ tenantId: 't' } as any, {});
    return a.people.map((p) => p.employeeId);
  };
  afterEach(() => jest.useRealTimers());

  it('lists nobody before the time', async () => expect(await at('2026-12-03T12:39:00Z')).toEqual([]));
  it('lists people never in at the time, present people only after grace', async () => {
    expect(await at('2026-12-03T12:40:00Z')).toEqual(['never']);
    expect(await at('2026-12-03T12:50:00Z')).toEqual(['lunch', 'never']);
  });
  it('stops once the shift is over', async () => expect(await at('2026-12-03T18:01:00Z')).toEqual([]));
});
