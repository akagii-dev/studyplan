import { Plan, PlanProgressBaseline, Progress, Session } from './model';

const taskKey = (materialId: string, round: number) => JSON.stringify([materialId, round]);
const recordKey = (date: string, materialId: string, round: number) =>
  JSON.stringify([date, materialId, round]);

export function recordTotals(records: Progress[]) {
  const totals: Record<string, number> = {};
  for (const record of records) {
    if (record.cancelled) continue;
    const key = recordKey(record.date, record.materialId, record.round);
    totals[key] = (totals[key] ?? 0) + record.count;
  }
  return totals;
}

const plannedFromHere = (session: Session, from: string, minute: number) =>
  session.kind === 'study' &&
  (session.date > from || (session.date === from && session.start >= minute));

export function createProgressBaseline(
  plan: Plan,
  records: Progress[],
  from = plan.from,
  minute = plan.notBefore ?? 0,
): PlanProgressBaseline {
  return {
    records: recordTotals(records),
    sessions: Object.fromEntries(
      plan.sessions
        .filter((session) => !plan.comparisonSessionIds?.includes(session.id) && plannedFromHere(session, from, minute))
        .map((session) => [session.id, { count: session.count, end: session.end }]),
    ),
    shortfalls: Object.fromEntries(
      plan.shortfalls.map((shortfall) => [
        taskKey(shortfall.materialId, shortfall.round),
        { count: shortfall.count, minutes: shortfall.minutes, reason: shortfall.reason },
      ]),
    ),
  };
}

export function proposalUsesCurrentProgress(plan: Plan, records: Progress[]) {
  if (!plan.progressBaseline) return false;
  const normalize = (value: Record<string, number>) =>
    JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  return normalize(plan.progressBaseline.records) === normalize(recordTotals(records));
}

export function originalSessionCount(plan: Plan | null, session: Session) {
  return plan?.progressBaseline?.sessions[session.id]?.count ?? session.count;
}
