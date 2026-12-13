import { clearRecordMemory, createRecordMemory, deleteRecordInput, StudyRecordMemory } from '../hooks/useStudyRecord';
import { RecordTarget } from '../components/TodayRecorder';
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { Calendar } from '../components/Calendar';
import { CommuteSettings } from '../components/CommuteSettings';
import { GuidedSetup } from '../components/guided-setup/GuidedSetup';
import { Addition, beginAddition } from '../components/guided-setup/model';
import { Meals } from '../components/Meals';
import { NumericDraftProvider } from '../components/NumberInput';
import { History, Progress } from '../components/Progress';
import { RegistrationStatus } from '../components/RegistrationStatus';
import { Replan } from '../components/Replan';
import { SaveRecovery, saveOverlay } from '../components/SaveRecovery';
import { Availability } from '../components/setup/Availability';
import { Exams } from '../components/setup/Exams';
import { Buffer, Focus } from '../components/setup/Focus';
import { Materials } from '../components/setup/Materials';
import { ScheduleOrganizer } from '../components/setup/ScheduleOrganizer';
import { Startup } from '../components/Startup';
import { CalendarView, Session, addDays, today } from '../domain/model';
import { stalePlan } from '../domain/planAudit';
import { propose, proposeRestart } from '../domain/planning';
import { currentPlanReconciliation, currentProgressAdjustment } from '../domain/progressAdjustment';
import { requirePlanningInputs } from '../domain/setupIssues';
import { usePersistentAppState } from '../hooks/usePersistentAppState';
import { runBusyTask, useBusyTask } from '../hooks/busyTask';
import { AppShell } from './AppShell';
import { Dashboard } from './Dashboard';
// 週間予定（復活時はコメント解除）:
// import { Future, type FutureSelection } from './Future';
import { AvailabilityTarget, SettingsHub } from './SettingsHub';
import { Page, pageNames } from './navigation';
import { UiStyleProvider } from './uiStyle';
import { Warning } from '../components/common';
import { DuskShell } from '../fresh/DuskShell';
import { TodayWorkspace } from '../fresh/TodayWorkspace';
import { TodaySchedulePage } from '../fresh/TodaySchedulePage';
// 週間予定（復活時はコメント解除）:
// import { FutureWorkspace } from '../fresh/FutureWorkspace';
import { CalendarWorkspace } from '../fresh/CalendarWorkspace';
import { HistoryWorkspace } from '../fresh/HistoryWorkspace';
import { SettingsWorkspace } from '../fresh/SettingsWorkspace';
const Backup = lazy(() =>
  import('../components/Backup').then((module) => ({ default: module.Backup })),
);
const mainPages = new Set<Page>(['dashboard', 'future', 'history', 'settings']);
const directDetails = new Set<Page>(['calendar', 'progress', 'replan', 'today']);
const directPage = (): Page => {
  const hash = window.location.hash.slice(1) as Page;
  return directDetails.has(hash) ? hash : 'dashboard';
};
const fallbackFor = (page: Page): Page =>
  page === 'calendar' || page === 'replan' ? 'future' :
    page === 'progress' ? 'history' : page === 'today' ? 'dashboard' : 'settings';
type ReturnPoint = { page: Page; top: number; focus: HTMLElement | null; focusKey?: string; day?: string };
/** Each page fades in on arrival unless reduced motion is requested. */
const pageFade = 'page-transition animate-page-fade motion-reduce:animate-none';

/** A small spinning ring at the bottom right while a planning calculation runs. */
function BusyIndicator() {
  const busy = useBusyTask();
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-50 max-[700px]:bottom-[calc(76px+env(safe-area-inset-bottom,0px))]">
      {busy && (
        <>
          <span
            aria-hidden="true"
            className="block size-6 rounded-full border-[3px] border-line border-t-accent motion-safe:animate-spin"
          />
          <span className="sr-only">計算しています</span>
        </>
      )}
    </div>
  );
}

/** Native dialog shown when auto-sync fails on close so recovery choices keep focus trapped. */
function CloseSyncErrorDialog({
  message,
  onCloseWithoutSync,
  onDismiss,
}: {
  message: string;
  onCloseWithoutSync: () => void;
  onDismiss: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
    cancelRef.current?.focus({ preventScroll: true });
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-label="終了時の同期に失敗しました"
      className="fixed inset-0 m-auto w-[min(30rem,calc(100vw-32px))] rounded-card border-0 bg-surface p-0 text-ink [box-shadow:var(--shadow-dialog)] backdrop:bg-backdrop game:rounded-none game:border-2 game:border-ink game:shadow-[8px_8px_0_var(--ink)]"
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
    >
      <div className="grid gap-3 p-6 max-[600px]:p-4">
        <h2 className="m-0 border-0 pb-0 text-[1.125rem] leading-[1.4]">
          終了時のGoogleカレンダー同期に失敗しました
        </h2>
        <p className="m-0 text-[0.9375rem] text-ink">StudyPlan本体の学習データは保存済みです。</p>
        <p className="error m-0 whitespace-pre-wrap" role="alert">
          {message}
        </p>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            ref={cancelRef}
            type="button"
            className="primary min-h-11 whitespace-nowrap"
            onClick={onDismiss}
          >
            終了を中止して戻る
          </button>
          <button
            type="button"
            className="min-h-11 whitespace-nowrap"
            onClick={onCloseWithoutSync}
          >
            同期せずに終了
          </button>
        </div>
      </div>
    </dialog>
  );
}

export default function App() {
  const recordMemory = useRef(createRecordMemory());
  const [recordTarget, setRecordTarget] = useState<RecordTarget | null>(null);
  const [page, setPageState] = useState<Page>(directPage);
  const [restorePosition, setRestorePosition] = useState<(ReturnPoint & { key: number }) | null>(null);
  const [origin, setOrigin] = useState<ReturnPoint | null>(null);
  const originStack = useRef<ReturnPoint[]>([]);
  // 週間予定（復活時はコメント解除）:
  // const [futureSelection, setFutureSelection] = useState<FutureSelection | null>(null);
  // const calendarVisited = useRef(page === 'calendar');
  const [calendarDate, setCalendarDate] = useState(today());
  const [calendarRevealDay, setCalendarRevealDay] = useState(false);
  const [calendarView, setCalendarView] = useState<CalendarView>('month');
  const [calendarFilter, setCalendarFilter] = useState('all');
  const [availabilityTarget, setAvailabilityTarget] = useState<AvailabilityTarget | null>(null);
  const setPage = (destination: Page, keepAvailability = false) => {
    // 週間予定（復活時はコメント解除）: if (destination === 'future') setFutureSelection(null);
    if (destination === page) return;
    if (destination !== 'dashboard') setRecordTarget(null);
    if (destination === 'calendar' || destination === 'future') setCalendarRevealDay(false);
    if (mainPages.has(destination)) originStack.current = [];
    else {
      const focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      originStack.current.push({ page, top: window.scrollY, focus, day: today(),
        focusKey: focus?.dataset.returnFocus });
    }
    setOrigin(originStack.current.at(-1) ?? null);
    setRestorePosition(null);
    if (!keepAvailability) setAvailabilityTarget(null);
    setPageState(destination);
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${directDetails.has(destination) ? `#${destination}` : ''}`);
  };
  const goBack = () => {
    const previous = originStack.current.pop() ?? { page: fallbackFor(page), top: 0, focus: null };
    setOrigin(originStack.current.at(-1) ?? null);
    setAvailabilityTarget(null);
    setRestorePosition(previous.page === 'future' && previous.day !== today()
      ? { page: 'future', top: 0, focus: null, key: Date.now() }
      : { ...previous, key: Date.now() });
    setPageState(previous.page);
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${directDetails.has(previous.page) ? `#${previous.page}` : ''}`);
  };
  useEffect(() => {
    const onHashChange = () => {
      originStack.current = [];
      setOrigin(null);
      setRestorePosition(null);
      setPageState(directPage());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  const [settingsInputTarget, setSettingsInputTarget] = useState<'addExam' | 'addMaterial' | 'exam' | 'material' | null>(null);
  useEffect(() => {
    if (!settingsInputTarget) return;
    const expectedPage = settingsInputTarget === 'exam' ? 'exams' :
      settingsInputTarget === 'material' ? 'materials' : settingsInputTarget;
    if (page !== expectedPage) return;
    const selector = settingsInputTarget === 'exam' || settingsInputTarget === 'material'
      ? `[data-settings-edit="${settingsInputTarget}"]`
      : '.guided-setup input:not([type="hidden"]), .guided-setup select';
    // AppShell moves focus to the heading first; the requested input wins in the same frame.
    const frame = requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(selector);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'center' });
      setSettingsInputTarget(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [page, settingsInputTarget]);
  const {
    state,
    update,
    error,
    setError,
    confirmSavedRecord,
    startupError,
    loading,
    initialize,
    saving,
    saved,
    restoring,
    recovery,
    closing,
    closeSyncError,
    dismissCloseSyncError,
    closeWithoutSaving,
    closeWithoutSync,
    readSavedState,
    restore,
    exportSaved,
    externalRevision,
    connectionError,
    checkConnection,
    reloadEpoch,
  } = usePersistentAppState();
  const lastReconciliation = useRef<string | null>(null);
  const [reconciliationNotice, setReconciliationNotice] = useState('');
  const reconciliation = state ? currentPlanReconciliation(state) : undefined;
  const reconciliationKey = JSON.stringify([state?.plan?.id, reconciliation]);
  useEffect(() => {
    if (!state) return;
    if (lastReconciliation.current === null) { lastReconciliation.current = reconciliationKey; return; }
    if (saving || !saved || error || recovery) return;
    if (lastReconciliation.current !== reconciliationKey) {
      lastReconciliation.current = reconciliationKey;
      setReconciliationNotice(reconciliation?.status === 'applied' ? reconciliationKey : '');
    }
  }, [state, reconciliationKey, reconciliation?.status, saving, saved, error, recovery]);
  useEffect(() => {
    if (!reconciliationNotice) return;
    const timer = setTimeout(() => setReconciliationNotice(''), 6000);
    return () => clearTimeout(timer);
  }, [reconciliationNotice]);
  useEffect(() => {
    recordMemory.current.confirmed = confirmSavedRecord;
  }, [confirmSavedRecord]);
  const generate = () => {
    void runBusyTask(() => update((s) => {
      requirePlanningInputs(s.settings);
      return propose(
        s,
        today(),
        s.plan
          ? '変更した設定をもとに、今後の課題を再配分します。'
          : '登録した目標・教材・時間枠から最初の統合計画を作成しました。',
      );
    }))
      .then(() => setPage('replan'))
      .catch(() => {});
  };
  const reviewAdjustment = () => {
    if (state?.proposal) {
      setPage('replan');
      return;
    }
    void runBusyTask(() => update((current) => propose(current, addDays(today(), 1), '実績を踏まえた今後の予定を確認します。')))
      .then(() => setPage('replan'))
      .catch(() => {});
  };
  const restartPlan = async (from: string) => {
    await runBusyTask(() => update((current) => proposeRestart(current, from)));
    setPage('replan');
  };
  const onRecord = (session: Pick<Session, 'date' | 'materialId' | 'round'>) => {
    if (session.date === today()) {
      setRecordTarget({ materialId: session.materialId, round: session.round, token: Date.now() });
      setPage('dashboard');
      return;
    }
    deleteRecordInput(recordMemory.current, 'progress/input');
    void update((s) => ({
      ...s,
      draft: {
        ...s.draft,
        progress: {
          date: session.date,
          materialId: session.materialId,
          round: session.round,
          choice: '',
          custom: '',
        },
      },
    })).then(() => setPage('progress'));
  };
  const replanOrFuture = () => {
    if (!state) return;
    if (currentProgressAdjustment(state)?.status === 'failed') setPage('future');
    else if (state.proposal) setPage('replan');
    else generate();
  };
  const addItem = (mode: Addition, examId?: string) => {
    void update((s) => beginAddition(s, mode, examId))
      .then(() => setPage(mode))
      .catch(() => {});
  };
  const openAvailability = (target: AvailabilityTarget, itemId?: string) => {
    setAvailabilityTarget(target);
    if (target === 'meals' || itemId) {
      void update((current) => ({
        ...current,
        draft: {
          ...current.draft,
          ...(target === 'meals' ? { mealOpen: true } : {}),
          ...(itemId && target === 'exception'
            ? { exception: current.settings.exceptions.find((exception) => exception.id === itemId) }
            : itemId
              ? { window: current.settings.windows.find((window) => window.id === itemId) }
              : {}),
        },
      }))
        .then(() => setPage('availability', true))
        .catch(() => setAvailabilityTarget(null));
    } else setPage('availability', true);
  };
  const editSettingItem = (kind: 'exam' | 'material', id: string) => {
    setSettingsInputTarget(kind);
    void update((current) => {
      const item = kind === 'exam'
        ? current.settings.exams.find((exam) => exam.id === id)
        : current.settings.materials.find((material) => material.id === id);
      return item
        ? { ...current, draft: { ...current.draft, [kind]: item } }
        : current;
    })
      .then(() => setPage(kind === 'exam' ? 'exams' : 'materials'))
      .catch(() => {});
  };
  const configureRegistration = (kind: string) => {
    if (kind === 'commute') {
      setPage('commute');
      return;
    }
    if (kind === 'exams') addItem('addExam');
    else if (kind === 'materials') addItem('addMaterial');
    else setPage('availability');
  };
  if (!state) return <Startup error={startupError} loading={loading} retry={initialize} />;
  const props = { state, update };
  const guided = state.draft[page === 'setup' ? 'guided' : page] as
    | { step?: string; roundIndex?: number; material?: { id: string }; exam?: { id: string } }
    | undefined;
  const numericScope = ['setup', 'addExam', 'addMaterial'].includes(page)
    ? `${page}/${guided?.step ?? 'exam.name'}/${guided?.roundIndex ?? 0}/${guided?.material?.id ?? ''}/${guided?.exam?.id ?? ''}`
    : `${page}/${(state.draft.material as { id?: string })?.id ?? ''}/${(state.draft.exam as { id?: string })?.id ?? ''}`;
  const isGame = state.uiStyle === 'game';
  const Shell = isGame ? AppShell : DuskShell;
  const subpageHeading = !isGame && !['dashboard', 'today', 'future', 'calendar', 'history', 'settings'].includes(page) && (
    <h1 tabIndex={-1} className="mb-6">
      {pageNames[page]}
    </h1>
  );
  const wrapSubpage = (content: ReactNode) =>
    isGame ? content : (
      <div className="dusk-pane liquid-glass rounded-[22px] bg-surface p-7 [box-shadow:var(--dusk-pane-shadow)] max-[520px]:p-5">
        {content}
      </div>
    );
  return (
    <>
      {recovery && !closing && !restoring && (
        <SaveRecovery
          {...recovery}
          retry={() => void readSavedState()}
          closeWithoutSaving={closeWithoutSaving}
        />
      )}
      {(closing || restoring) && (
        <div
          className={saveOverlay}
          role="dialog"
          aria-modal="true"
          aria-label={
            closing === 'syncing'
              ? 'Google カレンダーと同期して終了'
              : closing
                ? '保存して終了'
                : 'データの復元'
          }
        >
          <section>
            <h2>
              {closing === 'syncing'
                ? 'Google カレンダーへ同期してから終了します…'
                : closing
                  ? '保存してから終了します…'
                  : 'データを復元しています…'}
            </h2>
            <div aria-hidden="true" className="mt-3 h-0.5 w-full overflow-hidden bg-line">
              <span className="block h-full w-1/3 animate-curtain-bar bg-accent motion-reduce:w-full motion-reduce:animate-none" />
            </div>
          </section>
        </div>
      )}
      {closeSyncError && !closing && !restoring && !recovery && (
        <CloseSyncErrorDialog
          message={closeSyncError}
          onCloseWithoutSync={() => void closeWithoutSync().catch((cause) => setError(String(cause)))}
          onDismiss={dismissCloseSyncError}
        />
      )}
        <UiStyleProvider style={isGame ? 'game' : 'fresh'} update={update}>
        <Shell
          {...props}
          page={page}
          setPage={setPage}
          onBack={page !== 'calendar' && !mainPages.has(page) ? goBack : undefined}
          backLabel={origin ? pageNames[origin.page] : pageNames[fallbackFor(page)]}
          restorePosition={restorePosition?.page === page ? restorePosition : null}
          blocked={!!closing || restoring || !!recovery || !!closeSyncError}
          recovering={!!recovery}
          saving={saving}
          saved={saved}
          error={error}
          dismissError={() => setError('')}
          externalUpdate={externalRevision !== null}
          reloadExternal={() => {
            if (window.confirm('記録欄の入力を保持し、Windowsに保存された最新の内容を読み込みますか？ 未保存の設定変更は取り消されます。'))
              void readSavedState();
          }}
          connectionError={connectionError}
          checkConnection={checkConnection}
        >
          {subpageHeading}
          {typeof state.draft.replanError === 'string' && state.draft.replanError && (
            <Warning
              id="replan-error"
              title="再計画を確認してください"
              version={state.draft.replanError}
            >
              {state.draft.replanError}
            </Warning>
          )}
          {['dashboard', 'today', 'future', 'calendar', 'replan'].includes(page) &&
            stalePlan(state.plan, state.settings) && (
              <section
                className="stale-plan-notice my-3 flex flex-wrap items-center justify-between gap-3 rounded-[14px] bg-soft/65 px-4 py-2.5 text-[13px] text-ink game:rounded-none game:border-s-[4px] game:border-s-warning game:bg-warning-bg"
                aria-label="変更が計画に未反映です"
                role="status"
              >
                <span className="flex min-w-0 items-center gap-2 font-medium">
                  <span aria-hidden="true" className="inline-block size-1.5 shrink-0 rounded-full bg-warning game:hidden" />
                  <span>変更が計画に未反映です</span>
                </span>
                {page !== 'replan' && (
                  <button type="button" className="min-h-9 px-3.5 py-1 text-[13px]" onClick={generate}>
                    計画を作り直す
                  </button>
                )}
              </section>
            )}
          <StudyRecordMemory.Provider value={recordMemory.current}>
          <NumericDraftProvider key={reloadEpoch} state={state} update={update} scope={numericScope}>
            {page === 'dashboard' && (
              <div className={pageFade}>
                {isGame ? (
                  <Dashboard {...props} navigate={setPage} onReview={reviewAdjustment} recordTarget={recordTarget} onRecord={onRecord} />
                ) : (
                  <TodayWorkspace {...props} navigate={setPage} onReview={reviewAdjustment} recordTarget={recordTarget} onRecord={onRecord} />
                )}
              </div>
            )}{' '}
            {/* 週間予定（復活時はコメント解除）:
            {page === 'future' && (
              <div className={pageFade}>
                {isGame ? (
                  <Future {...props} onRestart={restartPlan} adjustmentNotice={!!reconciliationNotice && reconciliation?.status === 'applied' && !saving && !error && !recovery} selection={futureSelection} onWeekChange={(from) => setFutureSelection({ from, selectedOn: today() })} onCalendar={(date, revealDay = !!date) => { if (revealDay || !calendarVisited.current) setCalendarDate(date ?? today()); calendarVisited.current = true; if (revealDay) { setCalendarView('month'); setCalendarFilter('all'); } setCalendarRevealDay(revealDay); setPage('calendar'); }} onProposal={() => setPage('replan')} />
                ) : (
                  <FutureWorkspace {...props} onRestart={restartPlan} adjustmentNotice={!!reconciliationNotice && reconciliation?.status === 'applied' && !saving && !error && !recovery} selection={futureSelection} onWeekChange={(from) => setFutureSelection({ from, selectedOn: today() })} onCalendar={(date, revealDay = !!date) => { if (revealDay || !calendarVisited.current) setCalendarDate(date ?? today()); calendarVisited.current = true; if (revealDay) { setCalendarView('month'); setCalendarFilter('all'); } setCalendarRevealDay(revealDay); setPage('calendar'); }} onProposal={() => setPage('replan')} />
                )}
              </div>
            )}
            */}
            {(page === 'settings' || originStack.current.some((entry) => entry.page === 'settings')) && (
              <div hidden={page !== 'settings'} className={page === 'settings' ? pageFade : undefined}>
                {isGame ? (
                  <SettingsHub
                    {...props}
                    navigate={(destination) =>
                      destination === 'availability' ? openAvailability('study') : setPage(destination)
                    }
                    addExam={() => {
                      setSettingsInputTarget('addExam');
                      addItem('addExam');
                    }}
                    addMaterial={() => {
                      setSettingsInputTarget('addMaterial');
                      addItem('addMaterial');
                    }}
                    editItem={editSettingItem}
                    openAvailability={openAvailability}
                    generate={generate}
                  />
                ) : (
                  <SettingsWorkspace
                    {...props}
                    navigate={(destination) =>
                      destination === 'availability' ? openAvailability('study') : setPage(destination)
                    }
                    addExam={() => {
                      setSettingsInputTarget('addExam');
                      addItem('addExam');
                    }}
                    addMaterial={() => {
                      setSettingsInputTarget('addMaterial');
                      addItem('addMaterial');
                    }}
                    editItem={editSettingItem}
                    openAvailability={openAvailability}
                    generate={generate}
                  />
                )}
              </div>
            )}
            {page === 'setup' &&
              wrapSubpage(<GuidedSetup {...props} onGenerate={generate} onConfigure={configureRegistration} />)}{' '}
            {(page === 'exams' || page === 'materials') && (
              <RegistrationStatus
                state={state}
                onGenerate={generate}
                onReview={() => setPage('replan')}
                onConfigure={configureRegistration}
              />
            )}
            {page === 'exams' &&
              wrapSubpage(
                <Exams
                  {...props}
                  onAdd={() => addItem('addExam')}
                  onAddMaterial={(id) => addItem('addMaterial', id)}
                />,
              )}{' '}
            {page === 'materials' && wrapSubpage(<Materials {...props} onAdd={() => addItem('addMaterial')} />)}{' '}
            {page === 'organize' && (
              <div className={pageFade}>
                <ScheduleOrganizer
                  {...props}
                  onFuture={() => setPage('future')}
                  onReview={() => setPage('replan')}
                  onSettings={() => setPage('settings')}
                />
              </div>
            )}{' '}
            {(page === 'addExam' || page === 'addMaterial') &&
              wrapSubpage(
                page === 'addMaterial' && !state.settings.exams.length ? (
                  <section className="card">
                    <h2>先に試験を追加しましょう</h2>
                    <button type="button" className="primary" onClick={() => addItem('addExam')}>
                      試験を追加
                    </button>
                  </section>
                ) : (
                  <GuidedSetup
                    key={page}
                    {...props}
                    mode={page}
                    onGenerate={generate}
                    onClose={() => setPage(page === 'addExam' ? 'exams' : 'materials')}
                    onAddMaterial={(id) => addItem('addMaterial', id)}
                    onReview={() => setPage('replan')}
                    onConfigure={configureRegistration}
                  />
                ),
              )}
            {page === 'availability' &&
              wrapSubpage(
                <>
                  <Availability {...props} focusTarget={availabilityTarget} />
                  <Meals {...props} />
                </>,
              )}{' '}
            {page === 'focus' &&
              wrapSubpage(
                <>
                  <Focus {...props} />
                  <Buffer {...props} />
                </>,
              )}{' '}
            {page === 'today' && (
              <div className={pageFade}>
                {isGame ? (
                  <Calendar
                    {...props}
                    todayOnly
                    initialDate={today()}
                    onRecord={onRecord}
                    onReplan={() => setPage('replan')}
                  />
                ) : (
                  <TodaySchedulePage state={state} onRecord={onRecord} />
                )}
              </div>
            )}
            {(page === 'future' || page === 'calendar') && (
              <div className={pageFade}>
                {isGame ? (
                  <Calendar
                    {...props}
                    onRestart={restartPlan}
                    adjustmentNotice={
                      !!reconciliationNotice &&
                      reconciliation?.status === 'applied' &&
                      !saving &&
                      !error &&
                      !recovery
                    }
                    onProposal={() => setPage('replan')}
                    initialDate={calendarDate}
                    initialView={calendarView}
                    onViewChange={setCalendarView}
                    initialFilter={calendarFilter}
                    onFilterChange={setCalendarFilter}
                    revealDay={calendarRevealDay}
                    onDetailChange={setCalendarRevealDay}
                    onDateChange={setCalendarDate}
                    onRecord={onRecord}
                    onReplan={() => setPage('replan')}
                  />
                ) : (
                  <CalendarWorkspace
                    {...props}
                    onRestart={restartPlan}
                    adjustmentNotice={
                      !!reconciliationNotice &&
                      reconciliation?.status === 'applied' &&
                      !saving &&
                      !error &&
                      !recovery
                    }
                    onProposal={() => setPage('replan')}
                    initialDate={calendarDate}
                    initialView={calendarView}
                    onViewChange={setCalendarView}
                    initialFilter={calendarFilter}
                    onFilterChange={setCalendarFilter}
                    revealDay={calendarRevealDay}
                    onDetailChange={setCalendarRevealDay}
                    onDateChange={setCalendarDate}
                    onRecord={onRecord}
                    onReplan={() => setPage('replan')}
                  />
                )}
              </div>
            )}{' '}
            {page === 'commute' &&
              wrapSubpage(<CommuteSettings {...props} onReview={() => setPage('replan')} />)}
            {page === 'progress' &&
              wrapSubpage(
                <Progress
                  {...props}
                  onHistory={() => setPage('history')}
                  onReplan={replanOrFuture}
                />,
              )}{' '}
            {page === 'history' && (
              <div className={pageFade}>
                {isGame ? (
                  <History
                    {...props}
                    onReplan={replanOrFuture}
                    onRecordPast={() => setPage('progress')}
                  />
                ) : (
                  <HistoryWorkspace
                    {...props}
                    onReplan={replanOrFuture}
                    onRecordPast={() => setPage('progress')}
                  />
                )}
              </div>
            )}{' '}
            {page === 'backup' &&
              wrapSubpage(
                <Suspense fallback={<p>読み込んでいます…</p>}>
                  <Backup
                    state={state}
                    saving={saving > 0}
                    saved={saved}
                    onRestore={async (text) => {
                      await restore(text);
                      clearRecordMemory(recordMemory.current);
                    }}
                    onExport={exportSaved}
                  />
                </Suspense>,
              )}
            {page === 'replan' &&
              wrapSubpage(<Replan {...props} onCalendar={() => setPage('calendar')} onFuture={() => setPage('future')} />)}{' '}
            {['availability', 'focus'].includes(page) && (
              <div className="mt-4 flex flex-wrap items-center justify-end gap-3 [&>span]:me-auto [&>span]:text-[12px] [&>span]:text-muted">
                <span>設定の変更は保存済みの計画を自動で書き換えません。</span>
                <button type="button" data-submit className="primary" onClick={generate}>
                  設定から計画案を作成
                </button>
              </div>
            )}
          </NumericDraftProvider>
          </StudyRecordMemory.Provider>
        </Shell>
        </UiStyleProvider>
        <BusyIndicator />
    </>
  );
}
