import { startOfWeek } from '../calendar';
import { materialUnit } from '../calendarQuantity';
import {
  addDays,
  AppState,
  Capacity,
  Exam,
  Interval,
  materialPriority,
  Plan,
  remaining,
  Session,
} from '../model';
import { fixedIssueMessage, fixedOrderIssue, fixedTimeIssue } from '../planConstraints';
import { PLAN_CALCULATION_VERSION, sessionPolicy, sessionUnitCount } from '../sessionPolicy';
import { weeklyCapacities } from '../weeklyCapacity';
import { capacityForDate } from './capacity';
import { PlanningContext } from './context';
import { datesBetween, mergeIntervals, subtractIntervals } from './intervals';
import { validateSettings } from './validation';
import { createProgressBaseline } from '../progressReflection';
import { inTerms, parallelMaterialLimit, workPrecedence } from '../terms';
const EPS = 1e-7;
export interface RetainedAllocation {
  sessions: Session[];
  /** Remaining work after reserving unfinished work on the current day. */
  remaining: Record<string, number>;
  /** Existing shortfalls of unaffected tasks are not automatically refilled. */
  unplaced?: Record<string, number>;
  /** Explicit restart rebuilds review slots as well as unfinished study work. */
  rebuildReviews?: boolean;
  /** A restart from today keeps today's earlier slots and their unrecorded work on today. */
  keepTodayBeforeStart?: boolean;
  /** An explicit restart may use the remainder of a reported, but unfinished day. */
  allowReportedDay?: boolean;
}
export function generatePlan(
  state: AppState,
  from: string,
  preserve = true,
  notBefore = 0,
  allocation: 'balanced' | 'earliest',
  context: PlanningContext,
  retention?: RetainedAllocation,
): Plan {
  let sequence = 0;
  const existingIds = new Set(
    retention
      ? [
          ...retention.sessions.map((x) => x.id),
          ...(state.plan?.sessions.map((x) => x.id) ?? []),
          ...(state.plan?.adjustmentBasis?.sessions.map((x) => x.id) ?? []),
        ]
      : (state.plan?.comparisonSessionIds ?? []),
  );
  const nextId = () => {
    let id: string;
    do {
      id = `${context.idPrefix}-${sequence++}`;
    } while (existingIds.has(id));
    return id;
  };
  const { settings: s } = state;
  const policy = sessionPolicy(s);
  const errors = validateSettings(s);
  if (errors.length) throw new Error(errors.join('\n'));
  if (!s.exams.length || !s.materials.length) throw new Error('試験と教材を登録してください。');
  const to = s.exams.reduce((d, e) => (e.target > d ? e.target : d), from);
  const weekStarts = new Map<string, string>();
  const weekStart = (date: string) => {
    let week = weekStarts.get(date);
    if (week === undefined) weekStarts.set(date, (week = startOfWeek(date)));
    return week;
  };
  const weekDays = datesBetween(startOfWeek(from), addDays(startOfWeek(to), 6)).map((d) =>
    capacityForDate(s, d),
  );
  const capacities = weekDays.filter((c) => c.date >= from && c.date <= to);
  const capByDate = new Map(capacities.map((c) => [c.date, c]));
  const weekIndexByWeek = new Map<string, number>();
  for (const c of capacities) {
    const week = weekStart(c.date);
    if (!weekIndexByWeek.has(week)) weekIndexByWeek.set(week, weekIndexByWeek.size);
  }
  const reportedOnFrom = new Set<string>();
  for (const r of state.records)
    if (!r.cancelled && r.date === from) reportedOnFrom.add(`${r.materialId}\u0000${r.round}`);
  const rawRetained =
    retention?.sessions ??
    (preserve
      ? (state.plan?.sessions.filter(
          (x) =>
            (x.kind === 'review' || x.count > 0) &&
            (x.date < from || (x.date === from && x.start < notBefore) || x.fixed),
        ) ?? [])
      : []);
  const materialExam = new Map(s.materials.map((m) => [m.id, m.examId]));
  const retained = rawRetained.map((x) =>
    x.kind === 'study'
      ? { ...x, examId: materialExam.get(x.materialId) ?? x.examId }
      : x,
  );
  const comparisonIds = new Set(state.plan?.comparisonSessionIds ?? []);
  const comparisons = retained.filter((session) => comparisonIds.has(session.id));
  const kept = retained.filter((session) => !comparisonIds.has(session.id));
  const sessions: Session[] = kept.map((x) => ({ ...x }));
  // The latest-ending study session of each material round. Placement only appends
  // sessions; merging later changes them, after the last start check.
  const latestStudy = new Map<string, { date: string; end: number }>();
  const noteStudy = (x: Session) => {
    if (x.kind !== 'study') return;
    const key = `${x.materialId}\u0000${x.round}`;
    const latest = latestStudy.get(key);
    if (!latest || x.date > latest.date || (x.date === latest.date && x.end > latest.end))
      latestStudy.set(key, { date: x.date, end: x.end });
  };
  sessions.forEach(noteStudy);
  // Placement only appends through assign(); later merge passes do not read this index.
  const byDate = new Map<string, Session[]>();
  const indexSession = (x: Session) => {
    const list = byDate.get(x.date);
    if (list) list.push(x);
    else byDate.set(x.date, [x]);
  };
  sessions.forEach(indexSession);
  const sessionsOn = (date: string) => byDate.get(date) ?? [];
  const keptOn = new Map<string, Session[]>();
  for (const x of kept) keptOn.set(x.date, [...(keptOn.get(x.date) ?? []), x]);
  const weeks = new Map(weeklyCapacities(weekDays, s.buffer, kept).map((w) => [w.from, w]));
  const capWeeks = capacities.map((c) => weekStart(c.date));
  const capWeekObjs = capWeeks.map((w) => weeks.get(w)!);
  const weekFor = (date: string) => weeks.get(weekStart(date))!;
  const weeklyRoom = (date: string) => Math.max(0, weekFor(date).limit - weekFor(date).used);
  const assign = (session: Session) => {
    sessions.push(session);
    indexSession(session);
    noteStudy(session);
    weekFor(session.date).used += session.end - session.start;
  };
  const conflicts: string[] = [];
  const tasks = s.materials.flatMap((m) => {
    const exam = s.exams.find((e) => e.id === m.examId)!;
    const priority = materialPriority(m, exam);
    return m.rounds.map((r, round) => ({
      m,
      round,
      minutes: r.minutes,
      left: retention?.remaining[JSON.stringify([m.id, round])] ?? remaining(state, m.id, round),
      exam,
      priority,
    }));
  });
  const taskByKey = new Map(tasks.map((t) => [`${t.m.id}\u0000${t.round}`, t]));
  const examReviewPriority = (exam: Exam) => {
    const priorities = s.materials
      .filter((m) => m.examId === exam.id)
      .map((m) => materialPriority(m, exam));
    return priorities.length ? Math.max(...priorities) : (exam.priority ?? 2);
  };
  for (const x of kept.filter(
    (x) => x.date >= from && !(x.date === from && x.start < notBefore) && x.kind === 'study',
  )) {
    const t = taskByKey.get(`${x.materialId}\u0000${x.round}`);
    if (t) {
      t.left -= x.count;
      if (t.left < 0)
        conflicts.push(
          `${x.date} の固定予定が「${t.m.name}」の残数を超えています。固定を解除して再作成してください。`,
        );
    } else
      conflicts.push(
        `${x.date} の固定予定の教材・周回が変更されています。固定を解除して再作成してください。`,
      );
  }
  // Re-planning in the middle of today keeps today's unrecorded work on today, like an
  // ordinary day: slots before the start minute stay actionable until the day ends,
  // instead of moving to later days. Records already made today use them up first.
  const todayReserve = new Map<string, number>();
  if ((!retention || retention.keepTodayBeforeStart) && preserve && notBefore > 0 && from === context.date) {
    const recordedToday = new Map<string, number>();
    for (const r of state.records)
      if (!r.cancelled && r.date === from) {
        const key = JSON.stringify([r.materialId, r.round]);
        recordedToday.set(key, (recordedToday.get(key) ?? 0) + r.count);
      }
    for (const x of kept
      .filter((x) => x.kind === 'study' && x.date === from && x.start < notBefore && x.count > 0)
      .sort((a, b) => a.start - b.start)) {
      const t = taskByKey.get(`${x.materialId}\u0000${x.round}`);
      if (!t) continue;
      const key = JSON.stringify([x.materialId, x.round]);
      const recorded = recordedToday.get(key) ?? 0;
      const consumed = Math.min(recorded, x.count);
      recordedToday.set(key, recorded - consumed);
      const take = Math.min(x.count - consumed, Math.max(0, t.left));
      if (take <= 0) continue;
      t.left -= take;
      todayReserve.set(x.id, take);
    }
  }
  const deadlines = new Map(
    s.exams.map((exam) => [exam.id, addDays(exam.target, -exam.reviewDays - 1)]),
  );
  const deadline = (t: (typeof tasks)[number]) => deadlines.get(t.exam.id)!;
  const eligible = (t: (typeof tasks)[number], d: string) =>
    d >= t.exam.start &&
    d <= deadline(t) &&
    // A report, including an explicit zero, closes this material/round for the reported day.
    // Keep elapsed and fixed sessions above, but redistribute unperformed work from tomorrow.
    (retention?.allowReportedDay || !(d === from && reportedOnFrom.has(`${t.m.id}\u0000${t.round}`)));
  for (const x of kept.filter(
    (x) => (x.fixed || retention) && x.date >= from && !(x.date === from && x.start < notBefore),
  )) {
    const e = s.exams.find((e) => e.id === x.examId);
    const inPeriod =
      e &&
      (x.kind === 'study'
        ? x.date >= e.start && x.date < addDays(e.target, -e.reviewDays)
        : e.reviewDays > 0 && x.date >= addDays(e.target, -e.reviewDays) && x.date < e.target);
    if (!inPeriod) conflicts.push(`${x.date} の固定予定が変更後の試験・復習期間から外れています。`);
  }
  // Reserve a share for each exam in its review period before assigning normal work.
  for (const cap of capacities) {
    const exams = s.exams
      .filter(
        (e) =>
          (!retention || retention.rebuildReviews) &&
          e.reviewDays > 0 &&
          cap.date >= addDays(e.target, -e.reviewDays) &&
          cap.date < e.target,
      )
      .sort((a, b) => examReviewPriority(b) - examReviewPriority(a));
    if (!exams.length) continue;
    const busy: Interval[] = kept.filter((x) => x.date === cap.date).map((x) => [x.start, x.end]);
    if (cap.date === from && notBefore > 0) busy.push([0, notBefore]);
    let available = subtractIntervals(cap.slots, busy);
    const activeNormal = new Set(
      tasks.filter((t) => t.left > 0 && eligible(t, cap.date)).map((t) => t.exam.id),
    ).size;
    const share = available.reduce((n, [a, b]) => n + b - a, 0) / (exams.length + activeNormal);
    for (const exam of exams) {
      let left = share;
      for (const [start, end] of available) {
        if (left <= EPS) break;
        const length = Math.min(Math.max(policy.minimum, left), end - start, weeklyRoom(cap.date));
        if (length < policy.minimum) continue;
        assign({
          id: nextId(),
          date: cap.date,
          start,
          end: start + length,
          examId: exam.id,
          materialId: '',
          round: 0,
          count: 0,
          fixed: false,
          kind: 'review',
        });
        left -= length;
      }
      available = subtractIntervals(
        available,
        sessions
          .filter((x) => x.date === cap.date && x.examId === exam.id && x.kind === 'review')
          .map((x) => [x.start, x.end]),
      );
    }
  }
  const workPrecedes = workPrecedence(s);
  const precedence = new Map<(typeof tasks)[number], Map<(typeof tasks)[number], boolean>>();
  const precedes = (a: (typeof tasks)[number], b: (typeof tasks)[number]) => {
    let row = precedence.get(a);
    if (!row) precedence.set(a, (row = new Map()));
    let value = row.get(b);
    if (value === undefined)
      row.set(b, (value = workPrecedes({ materialId: a.m.id, round: a.round }, { materialId: b.m.id, round: b.round })));
    return value;
  };
  const predecessors = new Map(tasks.map((t) => [t, tasks.filter((p) => precedes(p, t))]));
  const successors = new Map(tasks.map((t) => [t, tasks.filter((other) => precedes(t, other))]));
  const singletonGroup = new Map(tasks.map((t) => [t, [t]]));
  const taskBounds = new Map(tasks.map((task) => {
    let first = { date: from, time: notBefore }, last = { date: deadline(task), time: 1440 };
    for (const other of tasks) {
      if (other.left > 0 && precedes(task, other) && deadline(other) < last.date) {
        last = { date: deadline(other), time: 1440 };
      }
    }
    if (retention) for (const session of kept) {
      if (session.kind !== 'study' || session.count <= 0 || session.date < from) continue;
      // A passed slot of today whose work is already recorded holds nothing to order, like a past slot.
      if (retention?.keepTodayBeforeStart && session.date === from && session.start < notBefore &&
        !todayReserve.has(session.id)) continue;
      const other = taskByKey.get(`${session.materialId}\u0000${session.round}`);
      if (!other) continue;
      if (precedes(other, task) && (session.date > first.date ||
        (session.date === first.date && session.end > first.time)))
        first = { date: session.date, time: session.end };
      if (precedes(task, other) && (session.date < last.date ||
        (session.date === last.date && session.start < last.time)))
        last = { date: session.date, time: session.start };
    }
    return [task, { first, last }];
  }));
  // Physical opportunity only: apply the weekly ceiling once after combining intervals.
  const taskInterval = (task: (typeof tasks)[number], date: string, a: number, b: number): Interval | null => {
    const { first, last } = taskBounds.get(task)!;
    if (!eligible(task, date) || date < first.date || date > last.date) return null;
    const start = date === first.date ? Math.max(a, first.time) : a;
    const end = date === last.date ? Math.min(b, last.time) : b;
    return end - start + EPS >= task.minutes ? [start, end] : null;
  };
  const retainedUnplaced = new Map(tasks.map((t) =>
    [t, (retention?.unplaced?.[JSON.stringify([t.m.id, t.round])] ?? 0) > 0]));
  const canStart = (t: (typeof tasks)[number], date: string, time: number) =>
    !predecessors.get(t)!.some(
      (p) =>
        p.left > 0 ||
        retainedUnplaced.get(p) ||
        ((latest) => !!latest && (latest.date > date || (latest.date === date && latest.end > time + EPS)))(
          latestStudy.get(`${p.m.id}\u0000${p.round}`),
        ),
    );
  // Kept successors are an upper bound for new predecessor work. Do not insert
  // an earlier round after an already reserved later round.
  const availableRoom = (t: (typeof tasks)[number], date: string, start: number, end: number) => {
    const interval = taskInterval(t, date, start, end);
    return !interval || interval[0] > start + EPS ? 0 : Math.max(0, Math.min(interval[1] - start, weeklyRoom(date)));
  };
  const normalCount = (
    t: (typeof tasks)[number],
    room: number,
    quota: number,
    cap: Capacity,
    start: number,
  ) => {
    const neighbour = retention
      ? sessionsOn(cap.date).find(
          (x) =>
            x.kind === 'study' &&
            !x.fixed &&
            x.materialId === t.m.id &&
            x.round === t.round &&
            Math.abs(x.end - start) < EPS &&
            cap.slots.some(([lo, hi]) => x.start >= lo - EPS && start < hi - EPS),
        )
      : undefined;
    const minimum = neighbour
      ? Math.max(0, policy.minimum - (neighbour.end - neighbour.start))
      : policy.minimum;
    const count = sessionUnitCount(
      t.left,
      t.minutes,
      allocation === 'balanced'
        ? Math.min(room, Math.floor((quota + t.minutes / 2 + EPS) / t.minutes) * t.minutes)
        : room,
      quota,
      { ...policy, minimum },
    );
    // Complete a small remainder together, but do not inflate every daily share
    // to the preferred session duration. The quota is a target, not a hard limit.
    if (
      quota > EPS &&
      t.left > 0 &&
      t.left * t.minutes < minimum - EPS &&
      t.left * t.minutes <= room + EPS &&
      successors.get(t)!.some((other) => other.left > 0)
    ) {
      return t.left;
    }
    return count > 0 &&
      (t.left - count) * t.minutes < minimum - EPS &&
      t.left * t.minutes <= room + EPS
      ? t.left
      : count;
  };
  const freeSlots = new Map(
    capacities.map((cap) => {
      const busy: Interval[] = [...kept, ...sessions.filter((x) => x.kind === 'review')]
        .filter((x) => x.date === cap.date)
        .map((x) => [x.start, x.end]);
      if (cap.date === from && notBefore > 0) busy.push([0, notBefore]);
      return [cap.date, subtractIntervals(cap.slots, busy)];
    }),
  );
  // Free slots, eligibility and task bounds are fixed during placement, so the usable
  // time of the same tasks on the same day is computed once.
  const taskIndex = new Map(tasks.map((task, index) => [task, index]));
  const groupKeys = new WeakMap<typeof tasks, string>();
  const usableCache = new Map<string, Map<string, number>>();
  const groupKey = (group: typeof tasks) => {
    let key = groupKeys.get(group);
    if (key === undefined) groupKeys.set(group, (key = group.map((task) => taskIndex.get(task)).join(',')));
    return key;
  };
  const usable = (group: typeof tasks, c: Capacity) => {
    const key = groupKey(group);
    let byDate = usableCache.get(key);
    if (!byDate) usableCache.set(key, (byDate = new Map()));
    let minutes = byDate.get(c.date);
    if (minutes === undefined) {
      let sum = 0;
      for (const [a, b] of freeSlots.get(c.date) ?? []) {
        let full = false;
        let partials: Interval[] | null = null;
        let single: Interval | null = null;
        for (const task of group) {
          const interval = taskInterval(task, c.date, a, b);
          if (!interval) continue;
          if (interval[0] <= a && interval[1] >= b) {
            sum += b - a;
            full = true;
            break;
          }
          if (!single) {
            single = interval;
          } else {
            if (!partials) partials = [single];
            partials.push(interval);
          }
        }
        if (!full) {
          if (partials) {
            for (const [ia, ib] of mergeIntervals(partials)) sum += ib - ia;
          } else if (single) {
            sum += single[1] - single[0];
          }
        }
      }
      minutes = sum;
      byDate.set(c.date, minutes);
    }
    return minutes;
  };
  const usableArrays = new Map<string, number[]>();
  const usableByIndex = (group: typeof tasks) => {
    const key = groupKey(group);
    let arr = usableArrays.get(key);
    if (!arr) {
      arr = capacities.map((c) => usable(group, c));
      usableArrays.set(key, arr);
    }
    return arr;
  };
  // Usable minutes of each placement week for a group, summed in date order like opportunity().
  const weekUsable = new Map<
    string,
    {
      week: string;
      weekObj: NonNullable<ReturnType<typeof weeks.get>>;
      dates: string[];
      minutes: number[];
      total: number;
    }[]
  >();
  const weeksOf = (group: typeof tasks) => {
    const key = groupKey(group);
    let entryWeeks = weekUsable.get(key);
    if (!entryWeeks) {
      entryWeeks = [];
      for (let i = 0; i < capacities.length; i++) {
        const c = capacities[i];
        const week = capWeeks[i];
        let last = entryWeeks.at(-1);
        if (last?.week !== week) {
          entryWeeks.push(
            (last = { week, weekObj: capWeekObjs[i], dates: [], minutes: [], total: 0 }),
          );
        }
        const minutes = usable(group, c);
        last.dates.push(c.date);
        last.minutes.push(minutes);
        last.total += minutes;
      }
      weekUsable.set(key, entryWeeks);
    }
    return entryWeeks;
  };
  /**
   * Physical opportunity from `date` (inclusive) to the last placement day, limited by each
   * week's remaining room. `strict` excludes `date` itself.
   */
  const opportunityFrom = (group: typeof tasks, date: string, strict = false) => {
    let n = 0;
    const allWeeks = weeksOf(group);
    const startIndex = weekIndexByWeek.get(weekStart(date)) ?? 0;
    for (let idx = startIndex; idx < allWeeks.length; idx++) {
      const w = allWeeks[idx];
      const last = w.dates[w.dates.length - 1];
      if (last < date || (strict && last === date)) continue;
      let minutes = w.total;
      if (w.dates[0] < date || (strict && w.dates[0] === date)) {
        minutes = 0;
        for (let i = 0; i < w.dates.length; i++)
          if (strict ? w.dates[i] > date : w.dates[i] >= date) minutes += w.minutes[i];
      }
      n += Math.min(minutes, Math.max(0, w.weekObj.limit - w.weekObj.used));
    }
    return n;
  };
  // A retained successor gives earlier work a different deadline of its own.
  // Combining it with later work would hide that bound in the quota denominator.
  // Different retained predecessors only delay the start of later work: they
  // must not give sequential work independent quotas extending to the same end.
  // taskInterval still applies each task's first boundary to physical capacity.
  const termEnabled = parallelMaterialLimit(s) !== undefined;
  const bucketKeys = new Map(
    tasks.map((t) => [
      t,
      JSON.stringify([
        termEnabled ? `term:${t.exam.target}` : `exam:${t.exam.id}`,
        taskBounds.get(t)!.last,
      ]),
    ]),
  );
  const bucketKey = (t: (typeof tasks)[number]) => bucketKeys.get(t)!;
  const bucketTasks = new Map<string, typeof tasks>();
  for (const task of tasks) {
    const key = bucketKey(task);
    bucketTasks.set(key, [...(bucketTasks.get(key) ?? []), task]);
  }
  // Within one exam, the next block goes first to the material with the least time today,
  // then to the material (all rounds) furthest behind in proportion to its own work. Parallel
  // materials move every day and across days, instead of the largest taking the whole share.
  const materialNeed = new Map<string, number>();
  for (const task of tasks) materialNeed.set(task.m.id, (materialNeed.get(task.m.id) ?? 0) + task.left * task.minutes);
  const materialPlaced = new Map<string, number>();
  const progress = (task: (typeof tasks)[number]) =>
    (materialPlaced.get(task.m.id) ?? 0) / Math.max(EPS, materialNeed.get(task.m.id) ?? 0);
  const quotaCarry = new Map<string, number>();
  for (const [capIndex, cap] of capacities.entries()) {
    const fixed = keptOn.get(cap.date) ?? [];
    for (const f of fixed) {
      // Elapsed sessions are historical; revised settings must not invalidate them.
      if (cap.date === from && f.start < notBefore) continue;
      const issue = fixedTimeIssue(s, f, cap);
      if (issue) conflicts.push(fixedIssueMessage(f, issue));
    }
    for (let i = 0; i < fixed.length; i++)
      for (let j = i + 1; j < fixed.length; j++)
        if (
          !(cap.date === from && fixed[i].start < notBefore && fixed[j].start < notBefore) &&
          fixed[i].start < fixed[j].end &&
          fixed[j].start < fixed[i].end
        )
          conflicts.push(`${cap.date} の固定予定が重複しています。`);
    const blocked: Interval[] = [
      ...fixed.map((x) => [x.start, x.end] as Interval),
      ...sessionsOn(cap.date)
        .filter((x) => x.kind === 'review')
        .map((x) => [x.start, x.end] as Interval),
      ...(cap.date === from && notBefore > 0 ? [[0, notBefore] as Interval] : []),
    ];
    const slots = subtractIntervals(cap.slots, blocked);
    // The weekly ceiling contributes to the daily target, without reserving or
    // removing any physical slots. Carry whole-unit/minimum-session rounding
    // forward instead of filling the start of the week with preferred blocks.
    const open = tasks.filter((t) => t.left > 0);
    const openUsable = usableByIndex(open);
    const weekFree = new Map<string, number>();
    for (let i = capIndex; i < capacities.length; i++) {
      const week = capWeeks[i];
      weekFree.set(week, (weekFree.get(week) ?? 0) + openUsable[i]);
    }
    // Weekly room does not change while today's shares are computed.
    const weights = new Array<number>(capacities.length - capIndex);
    for (let i = capIndex; i < capacities.length; i++) {
      const wObj = capWeekObjs[i];
      weights[i - capIndex] = Math.min(
        1,
        Math.max(0, wObj.limit - wObj.used) / Math.max(1, weekFree.get(capWeeks[i]) ?? 0),
      );
    }
    const todayWeight = weights[0] ?? Math.min(1, weeklyRoom(cap.date));
    const shares = [...bucketTasks].map(([id, all]) => {
      const group = all.filter((t) => t.left > 0);
      const need = group.reduce((n, t) => n + t.left * t.minutes, 0);
      const groupUsable = usableByIndex(group);
      const today = groupUsable[capIndex];
      let future = 0;
      for (let i = capIndex; i < capacities.length; i++) {
        future += groupUsable[i] * weights[i - capIndex];
      }
      const carry = Math.min(need, quotaCarry.get(id) ?? 0);
      const share =
        today > 0
          ? Math.max(0, carry + ((need - carry) * today * todayWeight) / Math.max(EPS, future))
          : 0;
      // Work whose deadline cannot be met using later slots may exceed its
      // fair share today. Overloaded tasks do not claim impossible demand.
      const urgent = Math.max(0, Math.min(need, opportunityFrom(group, cap.date)) -
        opportunityFrom(group, cap.date, true));
      return { id, need, share, urgent };
    });
    const target = openUsable[capIndex] * todayWeight;
    const urgentTotal = shares.reduce((n, x) => n + x.urgent, 0);
    // Deadline-critical work comes first. The rest of the day goes to groups by the active
    // material's priority: a higher-priority item takes its whole even share before a lower one gets the remainder.
    // Same-priority buckets share what is left in proportion, as before.
    const flexible = new Map<string, number>();
    let room = Math.max(0, target - urgentTotal);
    const rankOf = (id: string) => {
      const group = bucketTasks.get(id)!.filter((t) => t.left > 0 && eligible(t, cap.date));
      const ready = group.filter((t) => canStart(t, cap.date, slots[0]?.[0] ?? 0));
      const active = ready.length ? ready : group;
      const priority = active.reduce((max, t) => Math.max(max, t.priority), 0) || 2;
      const minOrder = active.length
        ? active.reduce((min, t) => Math.min(min, t.m.order), Number.MAX_SAFE_INTEGER)
        : Number.MAX_SAFE_INTEGER;
      return { priority, minOrder, key: `${priority}\u0000${minOrder}` };
    };
    const shareRanks = new Map(shares.map((x) => [x.id, rankOf(x.id)]));
    const levels = new Map<string, { priority: number; minOrder: number }>();
    for (const rank of shareRanks.values()) levels.set(rank.key, rank);
    const sortedLevels = [...levels.entries()].sort(
      ([, a], [, b]) => b.priority - a.priority || a.minOrder - b.minOrder,
    );
    for (const [levelKey] of sortedLevels) {
      const group = shares.filter((x) => shareRanks.get(x.id)!.key === levelKey);
      const wanted = group.reduce((n, x) => n + Math.max(0, x.share - x.urgent), 0);
      const scale = Math.min(1, room / Math.max(EPS, wanted));
      for (const x of group) flexible.set(x.id, Math.max(0, x.share - x.urgent) * scale);
      room = Math.max(0, room - wanted * scale);
    }
    const quota = new Map(
      shares.map((x) => [
        x.id,
        allocation === 'earliest' ? x.need : x.urgent + (flexible.get(x.id) ?? 0),
      ]),
    );
    const bucketUrgent = new Map(shares.map((x) => [x.id, x.urgent]));
    const used = new Map<string, number>();
    const todayMinutes = new Map<string, number>();
    for (const x of sessionsOn(cap.date))
      if (x.kind === 'study') todayMinutes.set(x.materialId, (todayMinutes.get(x.materialId) ?? 0) + x.end - x.start);
    type PeerContext =
      | { kind: 'bucket' }
      | { kind: 'defer' }
      | { kind: 'split'; idealByTask: Map<(typeof tasks)[number], number> };
    const taskQuotaFor = (
      t: (typeof tasks)[number],
      cursor: number,
      peerCache: Map<string, PeerContext>,
    ) => {
      const bKey = bucketKey(t);
      const bucketRem = Math.max(0, (quota.get(bKey) || 0) - (used.get(bKey) || 0));
      if (allocation !== 'balanced' || !termEnabled) return bucketRem;
      const cacheKey = `${bKey}\u0000${t.priority}`;
      let ctx = peerCache.get(cacheKey);
      if (!ctx) {
        const bucketAll = bucketTasks.get(bKey)!;
        const activePeers: typeof tasks = [];
        const inTermTasks: typeof tasks = [];
        const ownRemByMat = new Map<string, number>();
        for (const c of bucketAll) {
          if (c.left <= 0 || !eligible(c, cap.date) || c.priority !== t.priority) continue;
          const workMin = c.left * c.minutes;
          ownRemByMat.set(c.m.id, (ownRemByMat.get(c.m.id) ?? 0) + workMin);
          if (inTerms(c.m)) inTermTasks.push(c);
          if (canStart(c, cap.date, cursor)) activePeers.push(c);
        }
        if (activePeers.length < 2) {
          ctx = { kind: 'bucket' };
        } else {
          const totalBucketQuota = quota.get(bKey) || 0;
          const minFor = (c: (typeof tasks)[number]) =>
            Math.ceil((policy.minimum - EPS) / c.minutes) * c.minutes;
          let sumMin = 0;
          const inTermMatIds = new Set(inTermTasks.map((c) => c.m.id));
          let termChainNeed = inTermTasks.reduce((sum, c) => sum + c.left * c.minutes, 0);
          for (const id of inTermMatIds) termChainNeed += todayMinutes.get(id) ?? 0;
          const activeInTermOwnNeed = activePeers
            .filter((c) => inTerms(c.m))
            .reduce((sum, c) => sum + c.left * c.minutes + (todayMinutes.get(c.m.id) ?? 0), 0);
          const weights = new Map<(typeof tasks)[number], number>();
          let totalWeight = 0;
          for (const c of activePeers) {
            sumMin += minFor(c);
            const w =
              inTerms(c.m) && activeInTermOwnNeed > EPS
                ? (c.left * c.minutes + (todayMinutes.get(c.m.id) ?? 0)) *
                  (termChainNeed / activeInTermOwnNeed)
                : (ownRemByMat.get(c.m.id) ?? 0) + (todayMinutes.get(c.m.id) ?? 0);
            weights.set(c, w);
            totalWeight += w;
          }
          const idealByTask = new Map<(typeof tasks)[number], number>();
          const denom = Math.max(EPS, totalWeight);
          let allBelowMin = true;
          for (const c of activePeers) {
            const ideal = totalBucketQuota * ((weights.get(c) ?? 0) / denom);
            idealByTask.set(c, ideal);
            if (ideal + EPS >= minFor(c)) allBelowMin = false;
          }
          if (
            allBelowMin &&
            (bucketUrgent.get(bKey) ?? 0) <= EPS &&
            usable(activePeers, cap) + EPS >= sumMin &&
            opportunityFrom(activePeers, cap.date, true) > totalWeight
          ) {
            ctx = { kind: 'defer' };
          } else {
            ctx = { kind: 'split', idealByTask };
          }
        }
        peerCache.set(cacheKey, ctx);
      }
      if (ctx.kind === 'bucket') return bucketRem;
      if (ctx.kind === 'defer') return 0;
      const wanted = Math.min(
        bucketRem,
        Math.max(0, (ctx.idealByTask.get(t) ?? 0) - (todayMinutes.get(t.m.id) ?? 0)),
      );
      const minT = Math.ceil((policy.minimum - EPS) / t.minutes) * t.minutes;
      if (wanted + EPS >= minT) return wanted;
      return Math.min(bucketRem, Math.max(wanted, minT));
    };
    const behind = (a: (typeof tasks)[number], b: (typeof tasks)[number]) => {
      const today = (todayMinutes.get(a.m.id) ?? 0) - (todayMinutes.get(b.m.id) ?? 0);
      if (Math.abs(today) > EPS) return today < 0;
      const diff = progress(a) - progress(b);
      if (Math.abs(diff) > EPS) return diff < 0;
      return a.m.order < b.m.order;
    };
    for (const [start, end] of slots) {
      let cursor = start;
      while (cursor < end - EPS) {
        const peerCache = new Map<string, PeerContext>();
        const candidates = tasks.filter((t) => {
          if (
            t.left <= 0 ||
            (used.get(bucketKey(t)) || 0) >= (quota.get(bucketKey(t)) || 0) - EPS ||
            !eligible(t, cap.date)
          )
            return false;
          const room = availableRoom(t, cap.date, cursor, end);
          if (room + EPS < t.minutes || !canStart(t, cap.date, cursor)) return false;
          return normalCount(t, room, taskQuotaFor(t, cursor, peerCache), cap, cursor) > 0;
        });
        if (!candidates.length) break;
        const firstBucket = bucketKey(candidates[0]);
        let sameBucket: typeof candidates;
        if (
          candidates.length === 1 ||
          (candidates.every((c) => bucketKey(c) === firstBucket) &&
            new Set(candidates.map((c) => c.m.order)).size === candidates.length)
        ) {
          sameBucket = candidates;
        } else {
          // Each candidate's pressure is fixed during one sort; compute it once.
          const pressures = new Map(
            candidates.map((t) => [
              t,
              (t.left * t.minutes) /
                Math.max(1, opportunityFrom(singletonGroup.get(t)!, cap.date)),
            ]),
          );
          candidates.sort((a, b) => {
            const pressure = (t: typeof a) => pressures.get(t)!;
            return (
              pressure(b) * (1 + b.priority * 0.15) -
                pressure(a) * (1 + a.priority * 0.15) ||
              deadline(a).localeCompare(deadline(b)) ||
              a.m.order - b.m.order
            );
          });
          const head = candidates[0];
          sameBucket = candidates.filter((candidate) => bucketKey(candidate) === bucketKey(head));
        }
        const topPriority = sameBucket.reduce((max, candidate) => Math.max(max, candidate.priority), 0);
        const t = sameBucket
          .filter((candidate) => candidate.priority === topPriority)
          .reduce((best, candidate) => (behind(candidate, best) ? candidate : best));
        const count = normalCount(
          t,
          availableRoom(t, cap.date, cursor, end),
          taskQuotaFor(t, cursor, peerCache),
          cap,
          cursor,
        );
        if (count <= 0) break;
        const length = count * t.minutes;
        todayMinutes.set(t.m.id, (todayMinutes.get(t.m.id) ?? 0) + length);
        materialPlaced.set(t.m.id, (materialPlaced.get(t.m.id) ?? 0) + length);
        assign({
          id: nextId(),
          date: cap.date,
          start: cursor,
          end: cursor + length,
          examId: t.exam.id,
          materialId: t.m.id,
          round: t.round,
          count,
          fixed: false,
          kind: 'study',
          ...(length < policy.minimum - EPS ? { allocationReason: 'final-remainder' as const } : {}),
        });
        cursor += length;
        t.left -= count;
        used.set(bucketKey(t), (used.get(bucketKey(t)) || 0) + length);
      }
    }
    for (const [examId, minutes] of quota)
      quotaCarry.set(examId, minutes - (used.get(examId) ?? 0));
    // Review gets its own dated period and consumes the same global slots.
    const reviewExams = s.exams
      .filter(
        (e) =>
          !retention &&
          e.reviewDays > 0 &&
          cap.date >= addDays(e.target, -e.reviewDays) &&
          cap.date < e.target,
      )
      .sort((a, b) => examReviewPriority(b) - examReviewPriority(a));
    if (reviewExams.length) {
      const rest = subtractIntervals(cap.slots, [
        ...blocked,
        ...sessionsOn(cap.date).map((x) => [x.start, x.end] as Interval),
      ]);
      let index = 0;
      for (const [start, end] of rest) {
        const length = Math.min(end - start, weeklyRoom(cap.date));
        if (length < policy.minimum) continue;
        const exam = reviewExams[index++ % reviewExams.length];
        assign({
          id: nextId(),
          date: cap.date,
          start,
          end: start + length,
          examId: exam.id,
          materialId: '',
          round: 0,
          count: 0,
          fixed: false,
          kind: 'review',
        });
      }
    }
  }
  // Exhaust normal-duration opportunities across all dates before allowing short exceptions.
  for (const allowShort of [false, true]) {
    for (const cap of capacities) {
      const occupied: Interval[] = sessionsOn(cap.date).map((x) => [x.start, x.end]);
      if (cap.date === from && notBefore > 0) occupied.push([0, notBefore]);
      for (const [start, end] of subtractIntervals(cap.slots, occupied)) {
        let cursor = start;
        while (cursor < end - EPS) {
          const candidates = tasks.filter(
            (t) =>
              t.left > 0 &&
              eligible(t, cap.date) &&
              canStart(t, cap.date, cursor) &&
              t.minutes <= availableRoom(t, cap.date, cursor, end) + EPS &&
              (allowShort ||
                Math.min(
                  t.left,
                  Math.floor((availableRoom(t, cap.date, cursor, end) + EPS) / t.minutes),
                ) *
                  t.minutes >=
                  policy.minimum - EPS),
          );
          candidates.sort(
            (a, b) =>
              deadline(a).localeCompare(deadline(b)) ||
              b.priority - a.priority ||
              a.m.order - b.m.order,
          );
          const t = candidates[0];
          if (!t) break;
          const fits = Math.floor((availableRoom(t, cap.date, cursor, end) + EPS) / t.minutes);
          const count = Math.min(t.left, fits);
          const length = count * t.minutes;
          const small = length < policy.minimum - EPS;
          assign({
            id: nextId(),
            date: cap.date,
            start: cursor,
            end: cursor + count * t.minutes,
            examId: t.exam.id,
            materialId: t.m.id,
            round: t.round,
            count,
            fixed: false,
            kind: 'study',
            ...(small
              ? {
                  allocationReason:
                    t.left * t.minutes < policy.minimum - EPS && count === t.left
                      ? ('final-remainder' as const)
                      : ('deadline' as const),
                }
              : {}),
          });
          cursor += count * t.minutes;
          t.left -= count;
        }
      }
    }
  }
  // Merge a short remainder with a neighbouring session when the extra time fits that session's slot.
  const keptIds = new Set(kept.map((x) => x.id));
  for (const donor of [...sessions]) {
    if (
      keptIds.has(donor.id) ||
      !sessions.some((x) => x.id === donor.id) ||
      donor.kind !== 'study' ||
      donor.end - donor.start >= policy.minimum - EPS
    )
      continue;
    // A small extension already belongs to an unchanged retained block. Leave
    // it for the adjacent merge below instead of moving it to another date.
    if (
      retention &&
      kept.some(
        (x) =>
          !x.fixed &&
          x.kind === 'study' &&
          x.date === donor.date &&
          x.materialId === donor.materialId &&
          x.round === donor.round &&
          Math.abs(x.end - donor.start) < EPS &&
          donor.end - x.start >= policy.minimum - EPS &&
          capByDate
            .get(donor.date)
            ?.slots.some(([lo, hi]) => x.start >= lo - EPS && donor.end <= hi + EPS),
      )
    )
      continue;
    const length = donor.end - donor.start;
    const targets = sessions
      .filter(
        (x) =>
          x.id !== donor.id &&
          !keptIds.has(x.id) &&
          x.kind === 'study' &&
          x.materialId === donor.materialId &&
          x.round === donor.round,
      )
      .sort((a, b) => {
        const distance = (x: Session) =>
          Math.abs(Date.parse(x.date) - Date.parse(donor.date) + (x.start - donor.start) * 60000);
        return distance(a) - distance(b);
      });
    for (const target of targets) {
      const combined = target.end - target.start + length;
      const options = [
        { date: target.date, start: target.start, end: target.end + length },
        { date: target.date, start: target.start - length, end: target.end },
        { date: donor.date, start: donor.start, end: donor.start + combined },
        { date: donor.date, start: donor.end - combined, end: donor.end },
      ];
      const task = taskByKey.get(`${target.materialId}\u0000${target.round}`)!;
      const fit = options.find(
        ({ date, start: a, end: b }) =>
          weekFor(date).used -
            (startOfWeek(target.date) === startOfWeek(date) ? target.end - target.start : 0) -
            (startOfWeek(donor.date) === startOfWeek(date) ? length : 0) +
            combined <=
            weekFor(date).limit + EPS &&
          capByDate
            .get(date)
            ?.slots.some(([lo, hi]) => a >= lo - EPS && b <= hi + EPS) &&
          !(date === from && a < notBefore) &&
          !sessions.some(
            (x) =>
              x.id !== target.id &&
              x.id !== donor.id &&
              x.date === date &&
              a < x.end - EPS &&
              x.start < b - EPS,
          ) &&
          !sessions.some((x) => {
            if (x.kind !== 'study' || x.id === target.id || x.id === donor.id) return false;
            const other = taskByKey.get(`${x.materialId}\u0000${x.round}`);
            return (
              other &&
              ((precedes(other, task) && (x.date > date || (x.date === date && x.end > a + EPS))) ||
                (precedes(task, other) &&
                  (x.date < date || (x.date === date && x.start < b - EPS))))
            );
          }),
      );
      if (!fit) continue;
      weekFor(target.date).used -= target.end - target.start;
      weekFor(donor.date).used -= length;
      weekFor(fit.date).used += combined;
      target.date = fit.date;
      target.start = fit.start;
      target.end = fit.end;
      target.count += donor.count;
      if (target.end - target.start >= policy.minimum - EPS) delete target.allocationReason;
      sessions.splice(
        sessions.findIndex((x) => x.id === donor.id),
        1,
      );
      break;
    }
  }
  // Different allocation passes can leave adjoining cards for the same work.
  // Coalesce only new sessions inside one real concentration block.
  sessions.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
  for (let i = 1; i < sessions.length;) {
    const a = sessions[i - 1],
      b = sessions[i];
    if (
      ((!keptIds.has(a.id) && !keptIds.has(b.id)) ||
        (retention &&
          !a.fixed &&
          !b.fixed &&
          (!keptIds.has(a.id) || !keptIds.has(b.id)))) &&
      a.kind === 'study' &&
      b.kind === 'study' &&
      a.date === b.date &&
      a.materialId === b.materialId &&
      a.round === b.round &&
      a.examId === b.examId &&
      Math.abs(a.end - b.start) < EPS &&
      capByDate
        .get(a.date)
        ?.slots.some(([lo, hi]) => a.start >= lo - EPS && b.end <= hi + EPS)
    ) {
      if (retention && keptIds.has(b.id)) a.id = b.id;
      a.end = b.end;
      a.count += b.count;
      if (a.end - a.start >= policy.minimum - EPS) delete a.allocationReason;
      sessions.splice(i, 1);
    } else i++;
  }
  for (const fixed of kept.filter(
    (x) => x.fixed && (x.date > from || (x.date === from && x.start >= notBefore)),
  )) {
    const issue = fixedOrderIssue(state, fixed, sessions, from, notBefore, retention?.remaining);
    if (issue) conflicts.push(fixedIssueMessage(fixed, issue));
  }
  for (const e of s.exams.filter((e) => e.reviewDays > 0 && e.target > from))
    if (!sessions.some((x) => x.examId === e.id && x.kind === 'review' && x.date >= from))
      conflicts.push(
        `${e.name}：残りの復習期間に復習枠を確保できません。学習可能枠を見直してください。`,
      );
  for (const week of weeks.values())
    if (
      week.used > week.limit + EPS &&
      sessions.some(
        (x) =>
          startOfWeek(x.date) === week.from &&
          (x.date > from || (x.date === from && x.start >= notBefore)),
      )
    )
      conflicts.push(
        `${week.from}〜${week.to}の週の割当上限${week.limit}分を、固定・保持予定が${Math.ceil(week.used - week.limit)}分超えています。固定予定または週の学習可能枠・余裕率を見直してください。`,
      );
  const formatShortfallDuration = (minutes: number) => {
    const rounded = Math.max(0, Math.round(minutes));
    if (rounded < 60) return `${rounded}分`;
    const hours = Math.floor(rounded / 60);
    const mins = rounded % 60;
    return mins > 0 ? `${hours}時間${mins}分` : `${hours}時間`;
  };
  const shortfallReason = (t: (typeof tasks)[number]) => {
    const due = deadline(t);
    const unit = materialUnit(t.m.unit);
    const need = Math.round(t.left * t.minutes);
    const needText = formatShortfallDuration(need);
    const relevant = capacities.filter((cap) => eligible(t, cap.date));
    if (!relevant.length)
      return `${due}までが学習期限ですが、対象期間に学習できる日がありません。`;
    const raw = relevant.flatMap((cap) => cap.slots);
    if (!raw.length) return `${due}までの学習可能枠がありません。`;
    if (raw.every(([start, end]) => end - start + EPS < t.minutes))
      return `1${unit}に必要な${t.minutes}分の連続学習枠が${due}までにありません。`;
    const open = relevant.map((cap) => {
      const occupied: Interval[] = sessions
        .filter((session) => session.date === cap.date)
        .map((session) => [session.start, session.end]);
      if (cap.date === from && notBefore > 0) occupied.push([0, notBefore]);
      return { date: cap.date, slots: subtractIntervals(cap.slots, occupied) };
    });
    const free = open.flatMap((day) => day.slots);
    const total = free.reduce((sum, [start, end]) => sum + end - start, 0);
    const totalText = formatShortfallDuration(Math.floor(total));
    if (total + EPS >= t.minutes && relevant.every((cap) => weeklyRoom(cap.date) + EPS < t.minutes))
      return `${due}までの週の割当上限に、1${unit}分の${t.minutes}分を入れる空きがありません。`;
    if (total + EPS < need)
      return `${due}までの空き枠は${totalText}、未配置の必要時間は${needText}です。`;
    if (free.every(([start, end]) => end - start + EPS < t.minutes))
      return `ほかの予定を除くと、1${unit}に必要な${t.minutes}分の連続枠が${due}までに残っていません。`;
    const predecessor = tasks.find(
      (before) =>
        precedes(before, t) &&
        (before.left > 0 ||
          (retention?.unplaced?.[JSON.stringify([before.m.id, before.round])] ?? 0) > 0),
    );
    if (predecessor)
      return predecessor.m.id === t.m.id
        ? `前の周回（${predecessor.round + 1}周目）が未完了のため、${due}までに配分できません。`
        : `先行する「${predecessor.m.name}」${predecessor.round + 1}周目が未完了のため、${due}までに配分できません。`;
    // Slots after a kept successor are free in time but cannot hold this work: it must precede it.
    const { last } = taskBounds.get(t)!;
    if (last.date < due || last.time < 1440) {
      const usable = open
        .flatMap((day) => day.slots.map(([start, end]) => taskInterval(t, day.date, start, end)))
        .reduce((sum, interval) => sum + (interval ? interval[1] - interval[0] : 0), 0);
      if (usable + EPS < need) {
        const successor = kept.find(
          (x) => x.kind === 'study' && x.count > 0 && x.date === last.date && x.start === last.time,
        );
        const name = state.settings.materials.find((m) => m.id === successor?.materialId)?.name;
        return `${due}までの空き枠はありますが、${name ? `後続の「${name}」${successor!.round + 1}周目の予定` : '後続の予定'}より前に置ける枠が足りず、${needText}が未配置です。`;
      }
    }
    return `${due}までに${needText}が未配置です。残る空き枠は${totalText}、1${unit}に${t.minutes}分必要です。`;
  };
  const plan: Plan = {
    id: nextId(),
    createdAt: context.timestamp,
    calculationVersion: PLAN_CALCULATION_VERSION,
    settingsSnapshot: structuredClone(s),
    settingsUpdatedAt: state.settingsUpdatedAt,
    notBefore,
    from,
    ...(comparisons.length
      ? { comparisonSessionIds: comparisons.map((session) => session.id) }
      : {}),
    sessions: [...sessions, ...comparisons.map((session) => ({ ...session }))].sort(
      (a, b) => a.date.localeCompare(b.date) || a.start - b.start,
    ),
    capacities: [
      ...(preserve ? (state.plan?.capacities.filter((c) => c.date < from) ?? []) : []),
      ...capacities,
    ],
    conflicts: [...new Set(conflicts)],
    shortfalls: tasks
      .filter((t) => t.left > 0)
      .map((t) => ({
        materialId: t.m.id,
        round: t.round,
        count: t.left,
        minutes: t.left * t.minutes,
        reason: shortfallReason(t),
      })),
  };
  plan.progressBaseline = createProgressBaseline(plan, state.records);
  for (const session of plan.sessions) {
    const take = todayReserve.get(session.id);
    if (take)
      plan.progressBaseline.sessions[session.id] = {
        count: take,
        end: session.start + ((session.end - session.start) * take) / session.count,
      };
  }
  return plan;
}
