import { AppState, Plan, Session, isDateKey, remaining } from './model';
import { activePlanWork, workKey } from './progressAllocation';
import { PlanningContext } from './planner/context';
import { generatePlan } from './planner/generate';
import { fixedOrderIssue } from './planConstraints';
import { requirePlanningInputs } from './setupIssues';
import { validateRevisedSettings } from './revision';

/** Rebuild all remaining work. The caller owns proposal, approval and history. */
export function calculateRestart(state: AppState, from: string, context: PlanningContext): Plan {
  if (!isDateKey(from))
    throw new Error('開始日を正しい日付で入力してください。');
  if (from < context.date) throw new Error('開始日は今日以降を指定してください。');
  requirePlanningInputs(state.settings, from);
  validateRevisedSettings(state, state.settings, context.date, context.minute);
  const notBefore = from === context.date ? context.minute : 0;
  // Keep actual historical slots; upcoming non-fixed slots before the new start
  // belong only in the caller's archived plan, never in both active allocations.
  // A restart from today is like an ordinary replan for today: the slots already
  // passed today stay, and their unrecorded work remains today's work.
  const comparisonIds = new Set(state.plan?.comparisonSessionIds ?? []);
  const keepToday = from === context.date && notBefore > 0;
  const sessions = (state.plan?.sessions ?? []).filter((s) =>
    s.date < context.date || s.fixed ||
    (keepToday && s.date === context.date && s.start < notBefore && (s.kind === 'review' || s.count > 0)));
  const active = new Map(activePlanWork(state, context.date).map((s) => [s.id, s.count]));
  const budgets = Object.fromEntries(
    state.settings.materials.flatMap((m) =>
      m.rounds.map((_, round) => [workKey(m.id, round), remaining(state, m.id, round)]),
    ),
  );
  // A passed slot ahead of an unfinished predecessor cannot stay: the predecessor
  // could never be placed before it, so the order would block the whole restart.
  // Only the slot's unrecorded work counts: a slot whose work is already recorded today
  // satisfies nothing for its successors, and one with nothing left is today's actual.
  if (keepToday) {
    const passed = (s: Session) => s.kind === 'study' && s.date === context.date && s.start < notBefore;
    const recordedToday = new Map<string, number>();
    for (const r of state.records)
      if (!r.cancelled && r.date === context.date) {
        const key = workKey(r.materialId, r.round);
        recordedToday.set(key, (recordedToday.get(key) ?? 0) + r.count);
      }
    // The same rule as generatePlan: records of today use the earlier slots up first.
    const left = { ...budgets };
    const todayUnrecorded = new Map<string, number>();
    for (const s of sessions.filter((s) => passed(s) && s.count > 0).sort((a, b) => a.start - b.start)) {
      const key = workKey(s.materialId, s.round);
      if (!(key in left)) continue;
      const recorded = recordedToday.get(key) ?? 0;
      const consumed = Math.min(recorded, s.count);
      recordedToday.set(key, recorded - consumed);
      const take = Math.min(s.count - consumed, Math.max(0, left[key]));
      if (take <= 0) continue;
      left[key] -= take;
      todayUnrecorded.set(s.id, take);
    }
    const sized = (s: Session) =>
      passed(s) ? { ...s, count: todayUnrecorded.get(s.id) ?? 0 }
        : s.kind === 'study' && s.fixed ? { ...s, count: active.get(s.id) ?? 0 } : s;
    const checked = sessions.map(sized).filter((s) => s.kind !== 'study' || s.count > 0);
    for (const s of sessions
      .filter((s) => !s.fixed && passed(s) && (todayUnrecorded.get(s.id) ?? 0) > 0)
      .sort((a, b) => a.start - b.start)) {
      const sizedSession = sized(s);
      if (!fixedOrderIssue(state, sizedSession, checked, context.date)) continue;
      sessions.splice(sessions.indexOf(s), 1);
      checked.splice(checked.findIndex((c) => c.id === s.id), 1);
    }
  }
  const plan = generatePlan(state, from, true, notBefore, 'balanced', context, {
    sessions,
    remaining: budgets,
    rebuildReviews: true,
    allowReportedDay: true,
    keepTodayBeforeStart: keepToday,
  });
  plan.allocationStart = from;
  if (keepToday) plan.keepsTodayBeforeStart = true;
  for (const fixed of sessions.filter(
    (s) =>
      s.fixed &&
      s.date >= context.date &&
      (s.kind === 'review' || active.has(s.id)) &&
      (s.date < from || (s.date === from && s.start < notBefore)),
  )) {
    plan.conflicts.push(
      `${fixed.date}の固定予定が再配分の開始前にあります。開始日を戻すか、固定予定を確認してください。`,
    );
  }
  for (const fixed of sessions.filter(
    (s) =>
      s.fixed &&
      !comparisonIds.has(s.id) &&
      s.kind === 'study' &&
      (s.date > from || (s.date === from && s.start >= notBefore)) &&
      (active.get(s.id) ?? 0) !== s.count,
  ))
    plan.conflicts.push(
      `${fixed.date}の固定予定には実施済みの量が含まれます。固定予定を確認してから作り直してください。`,
    );
  plan.conflicts = [...new Set(plan.conflicts)];
  // Only valid candidates promise R=A+U. A fixed conflict remains an explicit,
  // unapprovable candidate rather than deleting or silently moving fixed work.
  if (!plan.conflicts.length) {
    for (const [key, budget] of Object.entries(budgets)) {
      const allocated = plan.sessions
        .filter(
          (s) =>
            s.kind === 'study' &&
            !comparisonIds.has(s.id) &&
            (s.date > from || (s.date === from && s.start >= notBefore)) &&
            workKey(s.materialId, s.round) === key,
        )
        .reduce((sum, s) => sum + s.count, 0);
      const unplaced = plan.shortfalls
        .filter((s) => workKey(s.materialId, s.round) === key)
        .reduce((sum, s) => sum + s.count, 0);
      // Today's passed slots kept by a restart from today still hold their unrecorded work.
      const keptToday = keepToday
        ? plan.sessions
          .filter((s) => s.kind === 'study' && s.date === from && s.start < notBefore && workKey(s.materialId, s.round) === key)
          .reduce((sum, s) => sum + (plan.progressBaseline?.sessions[s.id]?.count ?? 0), 0)
        : 0;
      if (allocated + unplaced + keptToday !== budget)
        throw new Error('予定量と現在残量が一致しません。計画を確定できません。');
    }
  }
  return plan;
}
