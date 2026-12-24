import { AppState, Progress, Settings, today, uid } from './model';
import {
  correctAndAdjust as correctAndAdjustWithContext,
  recordAndAdjust as recordAndAdjustWithContext,
  reconcilePlanning as reconcilePlanningWithContext,
} from './progressAdjustment';
import { PlanningContext } from './planner/context';
import { generatePlan as generate } from './planner/generate';
import * as proposals from './planner/proposal';
import { settleRewards } from './rewards';
import { removeFinishedExams } from './finishedExams';
import { simulateArrangement as simulate } from './scheduleOrganizer';
import {
  addTodayUnplannedStudy as addTodayUnplannedStudyWithContext,
  applyRecordedOffsets as applyRecordedOffsetsWithContext,
  recordUnplannedWithOffsets as recordUnplannedWithOffsetsWithContext,
  type AddTodayUnplannedInput,
  type PartialOffsetSpec,
} from './todayScheduleEdit';

export * from './planner/intervals';
export * from './planner/capacity';
export * from './planner/validation';
export function undoPlan(state: AppState) {
  return proposals.undoPlan(state, today());
}

/** The only planning entry point that reads time/randomness. No persistence or UI here. */
function context(): PlanningContext {
  const now = new Date();
  return {
    timestamp: now.toISOString(),
    date: today(),
    minute: now.getHours() * 60 + now.getMinutes(),
    idPrefix: uid(),
  };
}
export function generatePlan(
  state: AppState,
  from: string,
  preserve = true,
  notBefore = 0,
  allocation: 'balanced' | 'earliest' = 'balanced',
) {
  return generate(state, from, preserve, notBefore, allocation, context());
}
export function propose(state: AppState, from: string, reason: string) {
  return proposals.propose(state, from, reason, context());
}
export function proposeRestart(state: AppState, from: string) {
  return proposals.proposeRestart(state, from, context());
}
export function restartProposalStaleReason(state: AppState) {
  return proposals.restartProposalStaleReason(state, context());
}
/** Load/date boundary: finished exams leave first, then past work is settled for the rest. */
export function reconcilePlanning(state: AppState) {
  const ctx = context();
  return reconcilePlanningWithContext(removeFinishedExams(state, ctx.date), ctx);
}
export function proposeSettings(
  state: AppState,
  settings: Settings,
  from: string,
  reason?: string,
) {
  return proposals.proposeSettings(state, settings, from, context(), reason);
}
export function applySettings(
  state: AppState,
  settings: Settings,
  from: string,
  acknowledge = false,
  reason?: string,
) {
  return proposals.applySettings(state, settings, from, acknowledge, context(), reason);
}
export function simulateArrangement(state: AppState, settings: Settings) {
  return simulate(state, settings, context());
}
export function approve(state: AppState, acknowledge = false) {
  return proposals.approve(state, acknowledge, context());
}
/** Records and corrections also settle the reward points in the same saved state. */
export function recordAndAdjust(state: AppState, entry: Progress) {
  const ctx = context();
  const next = recordAndAdjustWithContext(state, entry, ctx);
  return next === state ? state : settleRewards(next, ctx.date);
}
export function correctAndAdjust(state: AppState, id: string, count: number, cancelled = false) {
  const ctx = context();
  const next = correctAndAdjustWithContext(state, id, count, cancelled, ctx);
  return next === state ? state : settleRewards(next, ctx.date);
}
export function addTodayUnplannedStudy(state: AppState, date: string, input: AddTodayUnplannedInput) {
  return addTodayUnplannedStudyWithContext(state, date, input, context());
}
export function recordUnplannedWithOffsets(
  state: AppState,
  entry: Progress,
  offsets: readonly PartialOffsetSpec[],
) {
  return recordUnplannedWithOffsetsWithContext(state, entry, offsets, context());
}
export function applyRecordedOffsets(
  state: AppState,
  date: string,
  offsets: readonly PartialOffsetSpec[],
) {
  return applyRecordedOffsetsWithContext(state, date, offsets, context());
}
