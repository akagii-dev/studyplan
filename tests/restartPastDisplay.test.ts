import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { addDays } from '../src/domain/model';
import { approve, proposeRestart, undoPlan } from '../src/domain/planner/proposal';
import { calendarQuantity, calendarDisplayQuantity } from '../src/domain/calendarQuantity';
import { remainingWork } from '../src/domain/remainingWork';
import { progressView } from '../src/domain/progressView';
import { recordAndAdjust, reconcilePlanning } from '../src/domain/progressAdjustment';
import { sundayUnlocks, weekProgress } from '../src/domain/screenTime';
import { FutureWorkspace } from '../src/fresh/FutureWorkspace';
import { Calendar } from '../src/components/Calendar';
import { adjustmentContext, adjustmentFixture, adjustmentReport, legacyRestartFixture } from './fixtures/adjustment';

it('旧形式から仕切り直すと過去予定は通常表示から外れ、実績・比較履歴・数量は保持する', () => {
  const context = adjustmentContext;
  const source = legacyRestartFixture();
  const state = approve(proposeRestart(source, addDays(context.date, 1), context), false, context);
  const before = structuredClone(state);
  const unreported = addDays(context.date, -2);
  const recorded = addDays(context.date, -1);
  expect(calendarDisplayQuantity(state, unreported, context.date).rows).toEqual([]);
  expect(calendarDisplayQuantity(state, recorded, context.date).rows).toMatchObject([
    { materialId: 'book', planned: null, remainder: null, actual: 4, reported: true },
    { materialId: 'other', planned: null, remainder: null, actual: 0, reported: true },
  ]);
  expect(calendarQuantity(state, unreported, context.date).rows.map((r) => r.planned)).toEqual([6, 9]);
  expect(calendarQuantity(state, recorded, context.date).rows.map((r) => r.planned)).toEqual([6, 9]);
  expect(state.records).toEqual(source.records);
  expect(state.history.at(-1)).toEqual(source.plan);
  expect(state.plan!.sessions.filter((s) => s.date < context.date)).toEqual(source.plan!.sessions.filter((s) => s.date < context.date).sort((a,b) => a.date.localeCompare(b.date) || a.start-b.start));
  expect(remainingWork(state, context.date)).toMatchObject([
    { total: 30, completed: 4, allocated: 26, unplaced: 0, balanced: true },
    { total: 30, completed: 0, allocated: 30, unplaced: 0, balanced: true },
    { total: 45, completed: 0, allocated: 45, unplaced: 0, balanced: true },
  ]);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(context.timestamp));
  try {
    const future = renderToStaticMarkup(createElement(FutureWorkspace, { state, update: async()=>{}, initialWeek: addDays(unreported,-6), onCalendar:()=>{}, onProposal:()=>{} }));
    expect(future).not.toContain('class="future-day"');
    {
      const html = renderToStaticMarkup(createElement(Calendar, {
        state, update: async()=>{}, onRecord:()=>{}, onReplan:()=>{},
        initialDate: unreported, revealDay: true,
      }));
      expect(html).not.toContain('未報告 / 6問');
      expect(html).not.toContain('未報告 / 9問');
      expect(html).not.toContain('まとめの復習');
    }
  } finally { vi.useRealTimers(); }
  expect(state).toEqual(before);
});

it('未承認・破棄・旧形式・計画を戻した状態では過去の予定を勝手に除外しない', () => {
  const source = legacyRestartFixture();
  const context = adjustmentContext;
  const date = addDays(context.date,-2);
  const proposal = proposeRestart(source, addDays(context.date,1), context);
  for (const state of [source, proposal, {...proposal,proposal:null}, undoPlan(approve(proposal,false,context))])
    expect(calendarDisplayQuantity(state,date,context.date)).toEqual(calendarQuantity(state,date,context.date));
});

it('当日開始の仕切り直しは経過済みの今日の予定を今日に残し、翌日は通常の日として示す', () => {
  const context=adjustmentContext;
  const approved=approve(proposeRestart(adjustmentFixture(),context.date,context),false,context);
  expect(calendarDisplayQuantity(approved,context.date,context.date).rows.map((r)=>[r.materialId,r.planned])).toEqual([['book',6],['other',9]]);
  const next={...context,date:addDays(context.date,1),timestamp:`${addDays(context.date,1)}T03:00:00Z`};
  const state=reconcilePlanning(approved,next);
  expect(calendarDisplayQuantity(state,context.date,next.date).rows.map((r)=>[r.materialId,r.planned,r.reported])).toEqual([['book',6,false],['other',9,false]]);
  expect(calendarQuantity(state,context.date,next.date).rows.map((r)=>r.planned)).toEqual([6,9]);
  expect(remainingWork(state,next.date).every((r)=>r.balanced)).toBe(true);
});

it('開始日へ新配置した6問は翌日も残し、仕切り直し前実績4を比率や不足へ流用しない', () => {
  const context={...adjustmentContext,minute:0};
  const source=recordAndAdjust(adjustmentFixture(),adjustmentReport(4),context);
  const approved=approve(proposeRestart(source,context.date,context),false,context);
  const next={...context,date:addDays(context.date,1),timestamp:`${addDays(context.date,1)}T00:00:00Z`};
  const state=reconcilePlanning(approved,next);
  const row=calendarDisplayQuantity(state,context.date,next.date).rows.find((r)=>r.materialId==='book' && r.round===0)!;
  expect(row).toMatchObject({planned:null,actual:4,remainder:null,restartPlanned:6});
  expect(progressView(row,context.date,next.date)).toMatchObject({text:'予定 6問 · 実績 4問',progressRatio:null,deficit:null,prefill:0});
  expect(calendarQuantity(state,context.date,next.date).rows.find((r)=>r.materialId==='book')?.planned).toBe(6);
  expect(state.records).toEqual(source.records);
  expect(remainingWork(state,next.date).every((r)=>r.balanced)).toBe(true);
});

it('開始時刻より前の完了fixedは保存し、翌日は予定どおり完了した日として示す', () => {
  const context=adjustmentContext;
  const source=adjustmentFixture();
  source.plan!.sessions[0].fixed=true;
  const recorded=recordAndAdjust(source,adjustmentReport(6),context);
  const approved=approve(proposeRestart(recorded,context.date,context),false,context);
  const next={...context,date:addDays(context.date,1),timestamp:`${addDays(context.date,1)}T03:00:00Z`};
  const state=reconcilePlanning(approved,next);
  expect(state.plan!.sessions.some((s)=>s.id==='book-0' && s.fixed)).toBe(true);
  const row=calendarDisplayQuantity(state,context.date,next.date).rows.find((r)=>r.materialId==='book')!;
  // A restart from today keeps today as an ordinary day (issue #12): planned 6, done 6.
  expect(row).toMatchObject({actual:6,planned:6,remainder:0});
  expect(row.restartPlanned).toBeUndefined();
  expect(remainingWork(state,next.date).every((r)=>r.balanced)).toBe(true);
});

it('開始日の新予定でも試験の絞り込みを維持する', () => {
  const context={...adjustmentContext,minute:0};
  const state=approve(proposeRestart(adjustmentFixture(),context.date,context),false,context);
  const reference=addDays(context.date,1);
  const all=calendarDisplayQuantity(state,context.date,reference).rows;
  expect(all.some((r)=>r.examId==='a')).toBe(true);
  expect(all.some((r)=>r.examId==='b')).toBe(true);
  for (const exam of ['a','b'])
    expect(calendarDisplayQuantity(state,context.date,reference,exam).rows).toEqual(all.filter((r)=>r.examId===exam));
});

it('過去日の未達成は、明日開始の仕切り直しを承認してもスクリーンタイムで達成に変わらない', () => {
  const context = adjustmentContext;
  const source = legacyRestartFixture();
  // 2030-10-05 (Sat) was planned and never reported; 2030-10-06 (Sun) is the day its week unlocks.
  const saturday = addDays(context.date, -2), sunday = addDays(context.date, -1);
  const lock = '2030-09-30';
  source.screenTime = { enabled: true, code: '5830', issuedOn: lock, pending: false, setOn: lock };
  const missedOn = (state: typeof source) =>
    weekProgress(state, saturday, context.date).find((day) => day.date === saturday)?.status;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(context.timestamp));
  try {
    expect([missedOn(source), sundayUnlocks(source, sunday)]).toEqual(['missed', false]);
    const state = approve(proposeRestart(source, addDays(context.date, 1), context), false, context);
    expect([missedOn(state), sundayUnlocks(state, sunday)]).toEqual(['missed', false]);
  } finally { vi.useRealTimers(); }
});
