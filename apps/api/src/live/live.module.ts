import { Controller, Get, Global, Injectable, Module, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { IsArray, IsOptional, IsString } from 'class-validator';
import { IsYmd } from '../common/validators';
import { presentDay, presentPunch } from '../attendance/present';
import { AuthUser, CurrentUser, Roles } from '../auth/auth.types';
import { ScopeService } from '../auth/scope.service';
import { PrismaService } from '../common/prisma.service';
import { addDays, dbDate, diffDays, localYmd, ymdOf, zonedInstant } from '../common/time';
import { AppError } from '../common/errors';
import { tagsWhere, toTags } from '../employees/tags';
import { LiveGateway } from './live.gateway';

export class BoardQuery {
  @IsOptional() @IsString() siteId?: string;
  @IsOptional() @IsString() departmentId?: string;
  @IsOptional() @IsString() projectId?: string;
  @IsOptional() @toTags @IsArray() @IsString({ each: true }) tags?: string[];
}

/** Org setting `attendanceAlerts`: at `time` (site-local) list people who are not punched in. */
export interface AttendanceAlertRule {
  time: string;
  label: string;
  /** Minutes of grace after `time`, for people already present today only. */
  graceMinutes: number;
}

/** Not-in states an alert cares about; IN/REMOTE/leave/off days never alert. */
export class HistoryQuery extends BoardQuery {
  @IsOptional() @IsYmd() from?: string;
  @IsOptional() @IsYmd() to?: string;
}

const ALERTABLE = new Set(['NOT_YET_IN', 'LATE_NOT_IN', 'ABSENT', 'ON_BREAK', 'LEFT']);

const LIVE_STATES = ['OFF', 'ON_LEAVE', 'NOT_YET_IN', 'LATE_NOT_IN', 'IN', 'IN_LATE', 'REMOTE', 'ON_BREAK', 'LEFT', 'ABSENT'];

@Injectable()
export class LiveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ScopeService,
  ) {}

  /** Snapshot for /live (§10): counts per live state, one row per employee today, devices. */
  async board(user: AuthUser, q: BoardQuery) {
    const now = new Date();
    const where: Prisma.EmployeeWhereInput = {
      AND: [
        await this.scope.employeeWhere(user),
        { status: 'ACTIVE' },
        q.siteId ? { siteId: q.siteId } : {},
        q.departmentId ? { departmentId: q.departmentId } : {},
        tagsWhere(q.tags),
        q.projectId ? { projects: { some: { projectId: q.projectId, OR: [{ to: null }, { to: { gte: now } }] } } } : {},
      ],
    };
    // The board is polled: one transaction (one connection, one set_config) for all four reads.
    const [sites, days, devices, punches] = await this.prisma.$transaction(async (tx) => {
      const sites = await tx.site.findMany({ where: { tenantId: user.tenantId, ...(q.siteId ? { id: q.siteId } : {}) } });
      // "Today" is each employee's own site's today.
      const siteToday = sites.map((s) => ({ siteId: s.id, workDate: dbDate(localYmd(now, s.timezone)) }));
      const [days, devices, punches] = await Promise.all([
        tx.attendanceDay.findMany({
          where: { employee: where, OR: siteToday },
          include: { employee: true },
          orderBy: { employee: { fullName: 'asc' } },
        }),
        tx.device.findMany({
          where: { tenantId: user.tenantId, ...(q.siteId ? { siteId: q.siteId } : {}) },
          select: { id: true, name: true, serialNo: true, gateName: true, direction: true, siteId: true, status: true, lastSeenAt: true },
        }),
        tx.punch.findMany({
          where: { tenantId: user.tenantId, employee: where, punchedAt: { gte: new Date(now.getTime() - 12 * 3_600_000) } },
          include: { employee: true, device: true },
          orderBy: { punchedAt: 'desc' },
          take: 30,
        }),
      ]);
      return [sites, days, devices, punches] as const;
    });

    const counts = Object.fromEntries(LIVE_STATES.map((s) => [s, 0]));
    for (const d of days) counts[d.liveState] = (counts[d.liveState] ?? 0) + 1;
    const tzOf = new Map(sites.map((s) => [s.id, s.timezone]));

    return {
      generatedAt: now,
      counts,
      summary: {
        present: counts.IN + counts.IN_LATE + counts.ON_BREAK + counts.LEFT,
        late: days.filter((d) => d.isLate).length,
        absent: counts.ABSENT,
        notYetIn: counts.NOT_YET_IN + counts.LATE_NOT_IN,
        onLeave: counts.ON_LEAVE,
        remote: counts.REMOTE,
        off: counts.OFF,
        scheduled: days.filter((d) => d.dayType === 'WORKING').length,
      },
      rows: days.map(presentDay),
      devices: devices.map((d) => ({ ...d, online: d.status === 'online' })),
      recentPunches: punches.map((p) => presentPunch(p, tzOf.get(p.siteId) ?? 'UTC')),
    };
  }

  /**
   * Time-based alerts: for each configured rule that has passed (in each person's site time),
   * who is still not punched in. Someone already present today (punched earlier, e.g. out for
   * lunch) gets the rule's grace; someone who never punched in is listed from `time` itself.
   * ponytail: a half-day leave or a person mid-shift-swap is skipped, not judged.
   */
  async alerts(user: AuthUser, q: BoardQuery) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: user.tenantId }, select: { settings: true } });
    const rules = (((t.settings as any)?.attendanceAlerts ?? []) as AttendanceAlertRule[]);
    if (!rules.length) return [];
    const { rows } = await this.board(user, q);
    const now = Date.now();
    return rules.map((rule) => {
      const people = rows.flatMap((r) => {
        if (r.dayType !== 'WORKING' || r.leavePortion > 0 || !ALERTABLE.has(r.liveState)) return [];
        if (r.schedEnd && now >= r.schedEnd.getTime()) return []; // shift over: not an alert
        const present = r.punchCount > 0;
        const due = zonedInstant(r.workDate, rule.time, r.timezone).getTime() + (present ? rule.graceMinutes * 60_000 : 0);
        if (now < due) return [];
        return [{ workDate: r.workDate, employeeId: r.employeeId, fullName: r.employee?.fullName, employeeCode: r.employee?.employeeCode, departmentId: r.employee?.departmentId, siteId: r.siteId, present, lastOut: r.local.lastOut, liveState: r.liveState }];
      });
      return { ...rule, people };
    });
  }

  /** Cron: keep the day's list. First sighting wins, so a person is logged once per rule per day. */
  async recordAlerts() {
    const tenants = await this.prisma.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true, settings: true } });
    let logged = 0;
    for (const t of tenants) {
      if (!(t.settings as any)?.attendanceAlerts?.length) continue;
      // ponytail: system admin view of the whole tenant; one board query per tenant per minute.
      const admin = { sub: 'system', email: '', tenantId: t.id, role: 'ADMIN', employeeId: null, siteIds: [], isSuperAdmin: false, mustChangePassword: false } as AuthUser;
      const hits = (await this.alerts(admin, {})).flatMap((a) => a.people.map((p) => ({
        tenantId: t.id, workDate: dbDate(p.workDate), ruleTime: a.time, ruleLabel: a.label, employeeId: p.employeeId, siteId: p.siteId, present: p.present,
      })));
      if (hits.length) logged += (await this.prisma.alertHit.createMany({ data: hits, skipDuplicates: true })).count;
    }
    return logged;
  }

  /** Per day, newest first: who tripped each alert rule and who was late. Default last 7 days. */
  async history(user: AuthUser, q: HistoryQuery) {
    const to = q.to ?? localYmd(new Date(), 'UTC');
    const from = q.from ?? addDays(to, -6);
    if (diffDays(from, to) > 92) throw new AppError(400, 'RANGE_TOO_LARGE', 'At most 93 days per request');
    const employee: Prisma.EmployeeWhereInput = {
      AND: [
        await this.scope.employeeWhere(user),
        q.siteId ? { siteId: q.siteId } : {},
        q.departmentId ? { departmentId: q.departmentId } : {},
        tagsWhere(q.tags),
      ],
    };
    const workDate = { gte: dbDate(from), lte: dbDate(to) };
    const [hits, late] = await this.prisma.$transaction((tx) => Promise.all([
      tx.alertHit.findMany({ where: { tenantId: user.tenantId, workDate, employee }, include: { employee: { select: { fullName: true, employeeCode: true } } }, orderBy: [{ workDate: 'desc' }, { ruleTime: 'asc' }, { createdAt: 'asc' }] }),
      tx.attendanceDay.findMany({ where: { tenantId: user.tenantId, workDate, isLate: true, employee }, select: { workDate: true, lateMinutes: true, employeeId: true, employee: { select: { fullName: true, employeeCode: true } } }, orderBy: [{ workDate: 'desc' }, { lateMinutes: 'desc' }] }),
    ]));
    const days = new Map<string, { date: string; alerts: Map<string, { time: string; label: string; people: unknown[] }>; late: unknown[] }>();
    const day = (d: Date) => {
      const k = ymdOf(d);
      if (!days.has(k)) days.set(k, { date: k, alerts: new Map(), late: [] });
      return days.get(k)!;
    };
    for (const h of hits) {
      const d = day(h.workDate);
      const key = `${h.ruleTime}|${h.ruleLabel}`;
      if (!d.alerts.has(key)) d.alerts.set(key, { time: h.ruleTime, label: h.ruleLabel, people: [] });
      d.alerts.get(key)!.people.push({ employeeId: h.employeeId, fullName: h.employee.fullName, employeeCode: h.employee.employeeCode, present: h.present, loggedAt: h.createdAt });
    }
    for (const l of late) day(l.workDate).late.push({ employeeId: l.employeeId, fullName: l.employee.fullName, employeeCode: l.employee.employeeCode, lateMinutes: l.lateMinutes });
    return [...days.values()].sort((a, b) => b.date.localeCompare(a.date)).map((d) => ({ ...d, alerts: [...d.alerts.values()] }));
  }
}

@ApiTags('live')
@Controller('live')
export class LiveController {
  constructor(private readonly live: LiveService) {}

  @Get('alerts')
  @Roles('ADMIN', 'HR', 'MANAGER')
  alerts(@CurrentUser() user: AuthUser, @Query() q: BoardQuery) {
    return this.live.alerts(user, q);
  }

  @Get('alerts/history')
  @Roles('ADMIN', 'HR', 'MANAGER')
  history(@CurrentUser() user: AuthUser, @Query() q: HistoryQuery) {
    return this.live.history(user, q);
  }

  @Get('board')
  @Roles('ADMIN', 'HR', 'MANAGER')
  board(@CurrentUser() user: AuthUser, @Query() q: BoardQuery) {
    return this.live.board(user, q);
  }
}

@Global()
@Module({
  controllers: [LiveController],
  providers: [LiveGateway, LiveService],
  exports: [LiveGateway, LiveService],
})
export class LiveModule {}
