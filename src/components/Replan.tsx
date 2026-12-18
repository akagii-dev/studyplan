import { useState, useEffect, useMemo, useRef, useId, useLayoutEffect } from 'react';
import { RefreshCw, Undo2, CheckCircle2 } from 'lucide-react';
import { Session, today, clock } from '../domain/model';
import { shortDate, shortDayLabel } from '../domain/calendar';
import { approve, propose, proposeSettings, restartProposalStaleReason, undoPlan } from '../domain/planning';
import { Empty, Props, duration, Warning } from './common';
import { SetupImpact } from './SetupImpact';
import { PLAN_CALCULATION_VERSION } from '../domain/sessionPolicy';
import { summarizeShortfalls } from '../domain/shortfallGuidance';
import { requirePlanningInputs, setupIssues } from '../domain/setupIssues';
import { PlanInsights } from './PlanInsights';
import { GuidedRevision } from './GuidedRevision';
import { beginRevision, settingChanges, sameRevisionBase } from '../domain/revision';
import {
  fixedTimeIssue,
  fixedOrderIssue,
  fixedIssueMessage,
  ConstraintIssue,
} from '../domain/planConstraints';
import {
  beginConstraintRepair,
  beginStudyCoverageRepair,
  beginStudyGoalReview,
  refreshProposal,
  releaseFixedAndRefresh,
} from '../domain/repairPlan';
import { StudyCoverageGap } from '../domain/studyCoverage';
import { comparePlans, ScheduleChange } from '../domain/planComparison';
import { proposalUsesCurrentProgress } from '../domain/progressReflection';
import { materialUnit } from '../domain/calendarQuantity';
import { remainingWork } from '../domain/remainingWork';
import { nonComparisonSessions } from '../domain/planDisplay';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { runBusyTask } from '../hooks/busyTask';
import { check, statusText } from './ui';/** One decision step of the plan review, separated by a rule. */
const decision =
  'replan-decision border-t border-t-line py-[1.25rem] first-of-type:mt-[1.25rem] [&_h3]:mx-0 [&_h3]:mt-0 [&_h3]:mb-[0.75rem] [&_ul]:mx-0 [&_ul]:my-[0.5rem] [&_ul]:ps-[1.25rem] max-[640px]:[&_.actions]:w-full max-[640px]:[&_.actions_button]:w-full';

const groupBy = <T,>(items: T[], key: (item: T) => string): [string, T[]][] => {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return [...groups];
};

export function Replan({ state, update, onCalendar, onFuture }: Props & { onCalendar: () => void; onFuture: () => void }) {
  // Re-render as the clock moves, so the stale checks below follow the current time.
  usePlanningClock();
  const [ack, setAck] = useState(false);
  const [error, err] = useState('');
  const [undo, setUndo] = useState(false);
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState('');
  const [acting, setActing] = useState(false);
  const actingRef = useRef(false);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const conflictsHeading = useRef<HTMLHeadingElement>(null);
  const unreportedHeading = useRef<HTMLHeadingElement>(null);
  const approveButton = useRef<HTMLButtonElement>(null);
  const revisionView = useRef<HTMLDivElement>(null);
  const approvalStatusId = useId();
  const reveal = (element: HTMLElement | null) => {
    element?.scrollIntoView({ block: 'start', behavior: 'instant' });
    element?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (editing) reveal(revisionView.current);
  }, [editing]);
  useLayoutEffect(() => {
    if (result) reveal(resultHeading.current);
  }, [result]);
  const p = state.proposal;
  const plan = p?.plan;
  const planSessions = nonComparisonSessions(plan);
  const restart = p?.basis?.kind === 'restart';
  const partial = p?.basis?.kind === 'remaining-adjustment';
  const comparisonFrom = p?.basis ? p.basis.date : (plan?.from ?? today());
  const displaySettings = plan?.settingsSnapshot ?? state.settings;
  const unitFor = (id: string) => materialUnit(
    displaySettings.materials.find((m) => m.id === id)?.unit ??
    state.settings.materials.find((m) => m.id === id)?.unit,
  );
  const previousWork = useMemo(() => plan ? remainingWork(state, comparisonFrom) : [], [state, plan, comparisonFrom]);
  const candidateWork = useMemo(() => plan ? remainingWork({ ...state, plan, settings: displaySettings }, comparisonFrom) : [],
    [state, plan, displaySettings, comparisonFrom]);
  const previousUnplaced = new Map(previousWork.map((row) => [`${row.materialId}/${row.round}`, row.unplaced]));
  const stale = !!p?.settingsBase && !sameRevisionBase(p.settingsBase, state.settings);
  const progressStale = !!plan && !proposalUsesCurrentProgress(plan, state.records);
  const restartIssue = p?.basis ? restartProposalStaleReason(state) : undefined;
  // The decision view shows only when each material's current and last round end.
  const roundEnd = (materialId: string, round: number) => planSessions.reduce((end, s) =>
    s.kind === 'study' && s.count > 0 && s.materialId === materialId && s.round === round && s.date > end ? s.date : end, '');
  const finishes = displaySettings.materials.flatMap((m) => {
    const rows = candidateWork.filter((row) => row.materialId === m.id && (row.allocated > 0 || row.unplaced > 0))
      .sort((a, b) => a.round - b.round);
    if (!rows.length) return [];
    const current = { round: rows[0].round, end: roundEnd(m.id, rows[0].round) };
    const final = rows.at(-1)!.round;
    const study = planSessions.filter((x) => x.kind === 'study' && x.count > 0 && x.materialId === m.id && x.date >= comparisonFrom);
    const days = new Set(study.map((x) => x.date)).size;
    const average = days ? Math.round(study.reduce((n, x) => n + x.count, 0) / days * 10) / 10 : 0;
    return [{ id: m.id, name: m.name, unit: rows[0].unit, current, average,
      last: final === current.round ? null : { round: final, end: roundEnd(m.id, final) },
      unplaced: rows.reduce((n, row) => n + row.unplaced, 0) }];
  });
  const missingSettings = setupIssues(displaySettings).filter((i) => i.severity === 'error');
  useEffect(() => { setAck(false); }, [plan?.id]);
  const impacts = useMemo(() => plan ? comparePlans(state.plan, plan, comparisonFrom) : [], [state.plan, plan, comparisonFrom]);
  const old = new Map<string, number>();
  const next = new Map<string, number>();
  for (const impact of impacts)
    for (const round of impact.rounds)
      for (const day of round.days) {
        const key = [day.date, impact.materialId, round.round].join('｜');
        old.set(key, day.before);
        next.set(key, day.after);
      }
  const label = (key: string) => {
    const [date, id, round] = key.split('｜');
    const m = displaySettings.materials.find((m) => m.id === id);
    const exam = displaySettings.exams.find((e) => e.id === m?.examId);
    return `${date}｜${exam?.name} / ${m?.name}｜${Number(round) + 1}周目`;
  };
  const keyUnit = (key: string) => unitFor(key.split('｜')[1]);
  const sessionName = (x: Session) => x.kind === 'review'
    ? `${displaySettings.exams.find((e) => e.id === x.examId)?.name ?? '試験'} · 復習`
    : `${displaySettings.materials.find((m) => m.id === x.materialId)?.name ?? x.materialId} · ${x.round + 1}周目`;
  // One line for a set of sessions: the exact slot when single, otherwise the span and totals.
  const spanText = (sessions: Session[], unit: string) => {
    const sorted = [...sessions].sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
    const first = sorted[0], last = sorted.at(-1)!;
    const fixed = sorted.filter((x) => x.fixed).length;
    if (sorted.length === 1)
      return `${first.date} ${clock(first.start)}〜${clock(first.end)}${first.kind === 'review' ? '' : ` · ${first.count}${unit}`}${first.fixed ? '（固定）' : ''}`;
    const total = first.kind === 'review'
      ? duration(sorted.reduce((n, x) => n + x.end - x.start, 0))
      : `${sorted.reduce((n, x) => n + x.count, 0)}${unit}`;
    return `${shortDate(first.date)}〜${shortDate(last.date)} · ${sorted.length}回 · 計 ${total}${fixed ? `（固定 ${fixed}回）` : ''}`;
  };
  const signature = (s: Session) =>
    JSON.stringify([
      s.date,
      s.start,
      s.end,
      s.examId,
      s.materialId,
      s.round,
      s.count,
      s.kind,
      s.fixed,
    ]);
  const previousSessions = nonComparisonSessions(state.plan).filter(
    (s) => s.date >= comparisonFrom,
  );
  const proposedSessions = planSessions.filter((s) => s.date >= comparisonFrom);
  const previousSignatures = new Set(previousSessions.map(signature));
  const proposedSignatures = new Set(proposedSessions.map(signature));
  const detailedChanges = [
    ...previousSessions
      .filter((s) => !proposedSignatures.has(signature(s)))
      .map((s) => ({ s, change: '削除' })),
    ...proposedSessions
      .filter((s) => !previousSignatures.has(signature(s)))
      .map((s) => ({ s, change: '追加' })),
  ].sort((a, b) => a.s.date.localeCompare(b.s.date) || a.s.start - b.s.start);
  const keys = [...new Set([...old.keys(), ...next.keys()])]
    .sort()
    .filter((k) => old.get(k) !== next.get(k));
  const conditionBase = p?.settingsBase ?? state.plan?.settingsSnapshot;
  const conditionChanges = conditionBase ? settingChanges(conditionBase, displaySettings) : null;
  const materialLabel = (id: string) => {
    const material =
      displaySettings.materials.find((m) => m.id === id) ??
      state.settings.materials.find((m) => m.id === id);
    const exam =
      displaySettings.exams.find((e) => e.id === material?.examId) ??
      state.settings.exams.find((e) => e.id === material?.examId);
    return (exam?.name ?? '試験') + ' / ' + (material?.name ?? id);
  };
  const changeSummary = (change: ScheduleChange, unit: string) => (
    <ul>
      {change.before.count !== change.after.count && (
        <li>
          予定量 {change.before.count}{unit} → {change.after.count}{unit}
        </li>
      )}
      {change.before.start !== change.after.start && (
        <li>
          開始予定 {change.before.start ?? '配置なし'} → {change.after.start ?? '配置なし'}
        </li>
      )}
      {change.before.end !== change.after.end && (
        <li>
          終了予定 {change.before.end ?? '配置なし'} → {change.after.end ?? '配置なし'}
          {change.before.end &&
            change.after.end &&
            (change.after.end < change.before.end ? '（前倒し）' : '（後ろ倒し）')}
        </li>
      )}
      {change.before.unplaced !== change.after.unplaced && (
        <li>
          未配置 {change.before.unplaced}{unit} → {change.after.unplaced}{unit}
        </li>
      )}
    </ul>
  );
  const act = async (fn: Parameters<Props['update']>[0], success = '') => {
    if (actingRef.current) return;
    actingRef.current = true;
    setActing(true);
    try {
      await runBusyTask(() => update(fn));
      err('');
      setAck(false);
      setResult(success);
    } catch (e) {
      err(String(e));
    } finally {
      actingRef.current = false;
      setActing(false);
    }
  };
  const repair = async (issue?: ConstraintIssue) => {
    try {
      await update((s) => beginConstraintRepair(s, issue));
      setEditing(true);
      err('');
    } catch (e) {
      err(String(e));
    }
  };
  const repairStudy = async (gap: StudyCoverageGap) => {
    try {
      await update((s) => beginStudyCoverageRepair(s, gap));
      setEditing(true);
      err('');
    } catch (e) {
      err(String(e));
    }
  };
  // Partial proposals validate effective allocations in restartIssue, including fixed slots.
  // Their preserved comparison slots must not be revalidated as outstanding work here.
  const timeProblems = (partial ? [] : planSessions).flatMap((session) => {
    if (
      !session.fixed ||
      session.date < plan!.from ||
      (session.date === plan!.from && session.start < (plan!.notBefore ?? 0))
    )
      return [];
    const cap = plan!.capacities.find((c) => c.date === session.date);
    const issue =
      (cap ? fixedTimeIssue(displaySettings, session, cap) : null) ??
      fixedOrderIssue(
        { ...state, settings: displaySettings },
        session,
        planSessions,
        plan!.from,
        plan!.notBefore,
      );
    return issue
      ? [
          {
            session,
            issue,
            message: fixedIssueMessage(session, issue),
            legacy: `${session.date} ${session.start / 60}時の固定予定が現在の学習可能枠に収まりません。`,
          },
        ]
      : [];
  });
  // Recheck saved proposals too: older versions may not have stored these conflicts.
  const conflicts = [
    ...new Set([...(plan?.conflicts ?? []), ...timeProblems.map((x) => x.message)]),
  ];
  const approvalBlocks = [
    ...(restartIssue ? [{
      text: restartIssue,
      action: partial ? '案を作り直す' : '同じ開始日から案を作り直す',
      run: () => void act((s) => refreshProposal(s)),
    }] : []),
    ...(plan && plan.calculationVersion !== PLAN_CALCULATION_VERSION
      ? [
          {
            text: '現在の計算方式で、固定予定と学習のまとまりを確認した案を作り直してください。',
            action: '時間を基準に案を更新する',
            run: () => void act((s) => refreshProposal(s)),
          },
        ]
      : []),
    ...(stale && !restartIssue
      ? [
          {
            text: '案の作成後に設定が変わっています。',
            action: '現在の設定から案を作り直す',
            run: () =>
              void act((s) => {
                requirePlanningInputs(s.settings);
                return restart || partial ? refreshProposal(s) : propose(s, today(), '現在の設定・残数で案を作り直しました。');
              }),
          },
        ]
      : []),
    ...(progressStale && !restartIssue
      ? [
          {
            text: '案の作成後に進捗が追加・訂正・取消されています。',
            action: '現在の残数から案を作り直す',
            run: () =>
              void act((s) => {
                const candidate = s.proposal?.plan.settingsSnapshot;
                return restart || partial ? refreshProposal(s) : s.proposal?.settingsBase && candidate
                  ? proposeSettings(s, candidate, today())
                  : propose(s, today(), '現在の設定・残数で案を作り直しました。');
              }),
          },
        ]
      : []),
    ...(missingSettings.length
      ? [
          {
            text: missingSettings.map((i) => i.title).join('・'),
            action: '必要な設定を入力する',
            run: () => void repair(),
          },
        ]
      : []),
    ...(conflicts.length
      ? [
          {
            text: `予定の競合：${conflicts.length}件`,
            action: '競合の理由と修正方法を確認',
            run: () => reveal(conflictsHeading.current),
          },
        ]
      : []),
    ...(p?.unreported.length && !ack
      ? [
          {
            text: `未報告の扱い：${p.unreported.length}件が未確認`,
            action: '未報告の予定を確認',
            run: () => reveal(unreportedHeading.current),
          },
        ]
      : []),
  ];
  const summaryBlocks = approvalBlocks.filter(
    (block) =>
      block.action !== '競合の理由と修正方法を確認' && block.action !== '未報告の予定を確認',
  );
  if (editing && state.draft.revision)
    return (
      <div ref={revisionView} tabIndex={-1} className="scroll-mt-6">
        <GuidedRevision state={state} update={update} onClose={() => setEditing(false)} />
      </div>
    );
  // Auxiliary operations; with a pending proposal they sit in its details.
  const toolbar = (
    <>
      <div className="row mb-[1rem] flex-wrap items-start [&>p]:mx-0 [&>p]:my-[0.65rem] [&>p]:text-muted max-[640px]:[&_.actions]:w-full max-[640px]:[&_.actions_button]:w-full">
        <div className="actions">
          <button
            onClick={() => {
              if (state.draft.revision) setEditing(true);
              else void update(beginRevision).then(() => setEditing(true));
            }}
          >
            {state.draft.revision ? '対話の続きから見直す' : '対話で条件を見直す'}
          </button>
          <button disabled={!state.history.length || !!state.history.at(-1)!.compacted} onClick={() => setUndo(true)}>
            <Undo2 size={16} />
            前の計画へ戻す
          </button>
          <button
            data-submit
            onClick={() =>
              act((s) => {
                requirePlanningInputs(s.settings);
                return propose(s, today(), '現在の設定・残数をもとに、今後の課題を再配分します。');
              })
            }
          >
            <RefreshCw size={16} />
            設定を変えずに再計画
          </button>
          <button onClick={onCalendar}>カレンダーへ戻る</button>
        </div>
      </div>
    </>
  );
  return (
    <>
      {!plan && toolbar}
      {undo && (
        <div className="note">
          <p>前の計画に戻します。</p>
          <div className="actions">
            <button
              onClick={() => {
                void act(undoPlan);
                setUndo(false);
              }}
            >
              計画を戻す
            </button>
            <button onClick={() => setUndo(false)}>やめる</button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <SetupImpact
        settings={displaySettings}
        onConfigureStudy={(gap) => void repairStudy(gap)}
        onReviewStudyGoal={(gap, topic) => {
          void update((s) => beginStudyGoalReview(s, gap, topic))
            .then(() => setEditing(true))
            .catch((e) => err(String(e)));
        }}
      />
      {stale && (
        <Warning
          id="replan-0"
          title="計画案の作成後に設定が変更されています"
          version={[state.proposal?.plan.id, state.settings]}
        >
          現在の設定から案を作り直してください。
        </Warning>
      )}
      {!p || !plan ? (
        result ? (
          <section className={`card ${statusText}`} role="status">
            <CheckCircle2 size={24} />
            <h2 ref={resultHeading} tabIndex={-1}>
              {result}
            </h2>
            <button className="primary" onClick={onCalendar}>
              カレンダーを見る
            </button>
          </section>
        ) : (
          <Empty>
            <RefreshCw />
            <p>まだ承認待ちの変更案はありません。</p>
          </Empty>
        )
      ) : (
        <>
          <section className="card">
            <h2>計画案</h2>
            <ul className="replan-finish m-0 list-none p-0 [&_li]:py-1.5" aria-label="教材ごとの終了予定">
              {finishes.map((row) => <li key={row.id}>
                <b>{row.name}</b>{' '}
                {row.last
                  ? `${row.current.round + 1}周目 ${row.current.end ? `${shortDayLabel(row.current.end)}まで` : '未定'} · 最終${row.last.round + 1}周目 ${row.last.end ? `${shortDayLabel(row.last.end)}まで` : '未定'}`
                  : row.current.end ? `${shortDayLabel(row.current.end)}まで` : '終了日未定'}
                {row.average > 0 && ` · 1日平均 ${row.average}${row.unit}`}
                {row.unplaced > 0 && <span className="text-error"> · 未配置 {row.unplaced}{row.unit}</span>}
              </li>)}
            </ul>
            {!finishes.length && <p>今後の予定はありません。</p>}
            {(approvalBlocks.length > 0 || conflicts.length > 0 || p.unreported.length > 0) && (
              <section className={decision} aria-label="対応が必要な問題">
                {approvalBlocks.length > 0 && !summaryBlocks.length && (
                  <p id={approvalStatusId} className="sr-only">現在は更新できません。下の問題を解消してください。</p>
                )}
                {summaryBlocks.length > 0 && (
                  <section className="mt-[22px] rounded-card border border-line bg-soft p-[18px] [&_button]:text-[12px] [&_li]:flex [&_li]:flex-wrap [&_li]:items-center [&_li]:justify-between [&_li]:gap-2.5 [&_li]:px-0 [&_li]:py-2 [&_li]:text-[12px] [&_ul]:list-none [&_ul]:p-0" aria-label="承認前の確認">
                    <p id={approvalStatusId}>現在は更新できません。下の問題を解消してください。</p>
                    {summaryBlocks.length > 0 && (
                      <ul>
                        {summaryBlocks.map((block) => (
                          <li key={block.action}>
                            <span>{block.text}</span>
                            <button onClick={block.run}>{block.action}</button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
                {conflicts.length > 0 && (
                  <section className="confirmation-panel" aria-label="計画エラーの修正">
                    <h3 ref={conflictsHeading} tabIndex={-1} className="scroll-mt-6">
                      予定の競合
                    </h3>
                    {conflicts.map((message) => {
                      const problem = timeProblems.find(
                        (x) => x.message === message || x.legacy === message,
                      );
                      const historical = plan.sessions.find(
                        (s) =>
                          s.date === plan.from &&
                          s.start < (plan.notBefore ?? 0) &&
                          message ===
                            `${s.date} ${s.start / 60}時の固定予定が現在の学習可能枠に収まりません。`,
                      );
                      return (
                        <div className="plan-conflict" key={message}>
                          <p>
                            {historical
                              ? `${historical.date} ${clock(historical.start)}〜${clock(historical.end)}は開始済みの予定です。過去の予定を残して案を更新できます。`
                              : (problem?.message ?? message)}
                          </p>
                          {!historical && (
                            <div className="actions">
                              <button onClick={() => void repair(problem?.issue)}>条件を修正</button>
                              {problem && (
                                <button
                                  onClick={() =>
                                    void act((s) => releaseFixedAndRefresh(s, problem.session.id))
                                  }
                                >
                                  固定を解除して案を更新
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    <button onClick={() => void act((s) => refreshProposal(s))}>
                      今の時刻で案を更新
                    </button>
                    {restart && conflicts.some((message) => message.includes('再配分の開始前')) && (
                      <button disabled={acting} onClick={() => {
                        if (actingRef.current) return;
                        actingRef.current = true;
                        setActing(true);
                        void update((s) => ({ ...s, proposal: null }))
                          .then(onFuture)
                          .catch((error) => err(String(error)))
                          .finally(() => { actingRef.current = false; setActing(false); });
                      }}>
                        案を破棄して開始日を選び直す
                      </button>
                    )}
                  </section>
                )}
                {p.unreported.length > 0 && (
                  <div className="confirmation-panel">
                    <h3 ref={unreportedHeading} tabIndex={-1} className="scroll-mt-6">
                      未報告の予定を確認してください
                    </h3>
                    <p>
                      未報告を実績0には変換しません。実際に進めていた場合は先に記録してください。
                    </p>
                    <ul>
                      {p.unreported.map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                    </ul>
                    <label className={check}>
                      <input
                        type="checkbox"
                        checked={ack}
                        onChange={(e) => setAck(e.target.checked)}
                      />
                      未報告は記録を保留したまま、現在の残数を今後の枠へ再配置する
                    </label>
                    {ack && (
                      <div className="actions">
                        <button onClick={() => reveal(approveButton.current)}>承認操作へ戻る</button>
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}
            {conditionChanges?.length ? <p className="hint">設定の変更 {conditionChanges.length}件も同時に反映します。</p> : null}
              <div className="actions">
                <button
                  data-submit
                  ref={approveButton}
                  className="primary min-w-[min(100%,14rem)]"
                  aria-describedby={approvalBlocks.length ? approvalStatusId : undefined}
                  disabled={acting || approvalBlocks.length > 0}
                  onClick={() =>
                    act((s) => approve(s, ack), '計画を更新し、カレンダーに反映しました')
                  }
                >
                  この内容で更新
                </button>
                <button
                  disabled={acting}
                  onClick={() =>
                    act(
                      (s) => ({ ...s, proposal: null }),
                      '計画案を破棄しました。登録内容と現在の計画はそのままです。',
                    )
                  }
                >
                  案を破棄する
                </button>
              </div>
          </section>
          <details className="card replan-details">
            <summary className="flex min-h-11 cursor-pointer items-center font-[750] focus-visible:[outline:3px_solid_var(--accent)] focus-visible:outline-offset-[3px]">詳細</summary>
            {toolbar}
            <p>{p.reason}</p>
            {restart && (
              <p className="replan-restart-note">
                開始日：<time dateTime={plan.allocationStart ?? plan.from}>{plan.allocationStart ?? plan.from}</time>
              </p>
            )}
            <section className={decision} aria-labelledby="changed-settings-heading">
              <h3 id="changed-settings-heading">変更した条件</h3>
              {conditionChanges === null ? (
                <p>以前の計画に条件の記録がないため、条件差分を判定できません。</p>
              ) : conditionChanges.length ? (
                <ul>
                  {conditionChanges.map((change) => (
                    <li key={change}>{change}</li>
                  ))}
                </ul>
              ) : (
                <p>条件の変更はありません。</p>
              )}
              {conditionChanges?.length ? (
                <p className="hint">この内容で更新すると、上記の設定も計画と同時に反映します。</p>
              ) : null}
            </section>
            <section className={decision} aria-labelledby="plan-impact-heading">
              <h3 id="plan-impact-heading">計画への主な影響</h3>
              {impacts.length ? (
                <ul className="impact-list [&_li+li]:mt-[0.55rem]">
                  {impacts.map((impact) => (
                    <li key={impact.materialId}>
                      <b>{materialLabel(impact.materialId)}</b>
                      {impact.total && changeSummary(impact.total, unitFor(impact.materialId))}
                      {impact.rounds
                        // A round that only repeats the material total adds nothing; skip its heading.
                        .filter((round) => !impact.total ||
                          JSON.stringify([round.before, round.after]) !==
                            JSON.stringify([impact.total.before, impact.total.after]))
                        .map((round) => (
                          <div key={round.round}>
                            <strong>{round.round! + 1}周目</strong>
                            {changeSummary(round, unitFor(impact.materialId))}
                          </div>
                        ))}
                    </li>
                  ))}
                </ul>
              ) : state.plan ? (
                <p>
                  予定量・開始・終了・学習日・未配置に変更はありません。
                </p>
              ) : (
                <p>最初の統合計画を作成します。</p>
              )}
              <dl className="replan-totals mx-0 mt-[1rem] mb-0 flex flex-wrap gap-x-[1.5rem] gap-y-[0.75rem] max-[640px]:grid max-[640px]:grid-cols-[1fr] [&_dd]:m-0 [&_dd]:font-[750] [&_dt]:text-muted [&>div]:flex [&>div]:items-baseline [&>div]:gap-[0.5rem]">
                {candidateWork.filter((row) => row.allocated || row.unplaced || previousUnplaced.get(`${row.materialId}/${row.round}`)).map((row) => (
                  <div key={`${row.materialId}/${row.round}`}>
                    <dt>{row.name} · {row.round + 1}周目</dt>
                    <dd>予定 {row.allocated}{row.unit} · 未配置 {restart && previousUnplaced.get(`${row.materialId}/${row.round}`) !== row.unplaced
                      ? `${previousUnplaced.get(`${row.materialId}/${row.round}`) ?? 0}${row.unit} → ` : ''}{row.unplaced}{row.unit}</dd>
                  </div>
                ))}
              </dl>
            </section>
            {plan.shortfalls.length > 0 && (
              <section className="confirmation-panel" aria-labelledby="shortfall-heading">
                <h3 id="shortfall-heading">今回の案で未配置の課題</h3>
                <p>
                  {`未配置 ${plan.shortfalls.length}件・${duration(plan.shortfalls.reduce((sum, x) => sum + x.minutes, 0)).replace(' ', '')}：${summarizeShortfalls(plan.shortfalls)}`}
                </p>
                <details className="mt-2">
                  <summary>内訳を見る（{plan.shortfalls.length}件）</summary>
                  {plan.shortfalls.map((x) => (
                    <p key={`${x.materialId}-${x.round}`}>
                      {displaySettings.materials.find((m) => m.id === x.materialId)?.name} ·{' '}
                      {x.round + 1}周目：{x.count}{unitFor(x.materialId)}（{duration(x.minutes)}）
                      <small className="block">{x.reason}</small>
                    </p>
                  ))}
                </details>
              </section>
            )}
            <PlanInsights state={state} plan={plan} preview flat />
            <section className="mt-[1.5rem] min-w-0">
              <h3>日ごとの予定量の差分</h3>
              {keys.length ? (
                <ul>
                  {groupBy(keys, (k) => k.split('｜').slice(1).join('｜')).map(([work, dayKeys]) => {
                    const dates = dayKeys.map((k) => k.split('｜')[0]).sort();
                    const before = dayKeys.reduce((n, k) => n + (old.get(k) || 0), 0);
                    const after = dayKeys.reduce((n, k) => n + (next.get(k) || 0), 0);
                    return <li key={work}>
                      {label(dayKeys[0]).split('｜').slice(1).join(' · ')}：{dates.length === 1 ? dates[0] : `${shortDate(dates[0])}〜${shortDate(dates.at(-1)!)}（${dates.length}日）`}{' '}
                      {dates.length === 1 ? '' : '計 '}{before}{keyUnit(dayKeys[0])} → {after}{keyUnit(dayKeys[0])}
                    </li>;
                  })}
                </ul>
              ) : (
                <p>
                  予定量の変更はありません。設定の変更による時刻・復習枠の差も以下で確認できます。
                </p>
              )}
              <section className="mt-[1.5rem] min-w-0">
                <h4>時刻・復習を含む差分（{detailedChanges.length}件）</h4>
                <ul>
                  {groupBy(detailedChanges, ({ s: x }) => x.kind === 'review' ? `review|${x.examId}` : `${x.materialId}|${x.round}`).map(([key, changes]) => {
                    const x = changes[0].s;
                    const dates = changes.map(({ s: c }) => c.date).sort();
                    const added = changes.filter((c) => c.change === '追加').length;
                    return <li key={key}>
                      {sessionName(x)}：{dates.length === 1 ? dates[0] : `${shortDate(dates[0])}〜${shortDate(dates.at(-1)!)}`}{' '}
                      追加 {added}件・削除 {changes.length - added}件
                    </li>;
                  })}
                </ul>
              </section>
              <section className="mt-[1.5rem] min-w-0">
                <h4>変更案の予定</h4>
                <ul>
                  {groupBy(planSessions.filter((x) => x.date >= plan.from), (x) => x.kind === 'review' ? `review|${x.examId}` : `${x.materialId}|${x.round}`).map(([key, sessions]) => (
                    <li key={key}>{sessionName(sessions[0])}：{spanText(sessions, sessions[0].kind === 'review' ? '' : unitFor(sessions[0].materialId))}</li>
                  ))}
                </ul>
              </section>
            </section>
          </details>
        </>
      )}
    </>
  );
}
