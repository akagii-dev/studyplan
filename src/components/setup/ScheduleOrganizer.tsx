import { GripVertical, Settings as SettingsIcon } from 'lucide-react';
import {
  KeyboardEvent,
  PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { shortDate } from '../../domain/calendar';
import { materialUnit } from '../../domain/calendarQuantity';
import { Settings, remaining, today } from '../../domain/model';
import { planningKey, stalePlan } from '../../domain/planAudit';
import { applySettings, proposeSettings, simulateArrangement, undoPlan } from '../../domain/planning';
import { sameRevisionBase, settingChanges } from '../../domain/revision';
import {
  activeParallelChoice,
  hasMultiRoundInTerms,
  type MaterialTermRole,
  moveMaterialInSection,
  parallelCountOptions,
  type ParallelChoice,
  parallelModeSummary,
  reorderMaterialInSection,
  sectionMaterialRoles,
  setMaterialOutsideTerms,
  setParallelChoice,
  type TargetSection,
  targetSections,
} from '../../domain/scheduleOrganizer';
import { parallelMaterialLimit } from '../../domain/terms';
import { summarizeShortfalls } from '../../domain/shortfallGuidance';
import { runBusyTask } from '../../hooks/busyTask';
import { usePlanningClock } from '../../hooks/usePlanningClock';
import { Empty, Field, Props, Warning, duration } from '../common';
import { check, periodButton, split } from '../ui';

type PointerDragSession = {
  materialId: string;
  target: string;
  fromIndex: number;
  pointerId: number;
  startX: number;
  startY: number;
  activated: boolean;
};

function TermRoleBadge({ role }: { role: MaterialTermRole | undefined }) {
  if (!role || role.kind === 'none') return null;
  if (role.kind === 'always-parallel') {
    return (
      <span className="whitespace-nowrap rounded-full border border-accent/35 px-2 py-0.5 text-[11px] font-medium leading-tight text-accent">
        毎日並行
      </span>
    );
  }
  if (role.kind === 'all-parallel') {
    return (
      <span className="whitespace-nowrap rounded-full border border-line px-2 py-0.5 text-[11px] font-medium leading-tight text-muted">
        全並行
      </span>
    );
  }
  return (
    <span
      className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] leading-tight ${
        role.termNumber === 1
          ? 'border-accent/40 font-semibold text-accent'
          : 'border-line font-medium text-muted'
      }`}
    >
      ターム{role.termNumber}
    </span>
  );
}

export function ScheduleOrganizer({
  state,
  update,
  onFuture,
  onReview,
  onSettings,
}: Props & {
  onFuture: () => void;
  onReview: () => void;
  onSettings: () => void;
}) {
  const { date, minute } = usePlanningClock();
  const [base, setBase] = useState<Settings>(() => structuredClone(state.settings));
  const [draft, setDraft] = useState<Settings>(() => structuredClone(state.settings));
  const [ackUnreported, setAckUnreported] = useState(false);
  const [acting, setActing] = useState(false);
  const actingRef = useRef(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const listRefs = useRef(new Map<string, HTMLOListElement>());
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const sectionsRef = useRef<TargetSection[]>([]);
  const pointerDragRef = useRef<PointerDragSession | null>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const handleRefs = useRef(new Map<string, HTMLSpanElement>());
  const [dropTarget, setDropTarget] = useState<{ target: string; index: number } | null>(null);
  const [applyError, setApplyError] = useState('');
  const [applied, setApplied] = useState(false);
  const [undoNotice, setUndoNotice] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPosition, setSettingsPosition] = useState({ top: 0, left: 0 });
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const settingsPanelRef = useRef<HTMLDivElement>(null);
  const settingsId = useId();
  const listHeadingId = useId();
  const previewHeadingId = useId();

  const closeSettings = (restoreFocus = false) => {
    setSettingsOpen(false);
    if (restoreFocus) settingsButtonRef.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!settingsOpen) return;
    const place = () => {
      const button = settingsButtonRef.current?.getBoundingClientRect();
      const panel = settingsPanelRef.current?.getBoundingClientRect();
      if (!button || !panel) return;
      const below = button.bottom + 8;
      setSettingsPosition({
        top: Math.max(
          12,
          below + panel.height <= innerHeight - 12 ? below : button.top - panel.height - 8,
        ),
        left: Math.max(12, Math.min(button.right - panel.width, innerWidth - panel.width - 12)),
      });
    };
    place();
    const outside = (event: globalThis.MouseEvent) => {
      if (
        !settingsPanelRef.current?.contains(event.target as Node) &&
        !settingsButtonRef.current?.contains(event.target as Node)
      ) {
        closeSettings();
      }
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        closeSettings(true);
      }
    };
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('click', outside);
    return () => {
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('click', outside);
    };
  }, [settingsOpen]);

  useEffect(() => () => pointerCleanupRef.current?.(), []);

  const clearDrag = () => {
    pointerCleanupRef.current?.();
    pointerCleanupRef.current = null;
    pointerDragRef.current = null;
    setDraggingId(null);
    setDragOffsetY(0);
    setDropTarget(null);
  };

  const updateDropTarget = (target: string, index: number) => {
    setDropTarget((prev) =>
      prev && prev.target === target && prev.index === index ? prev : { target, index },
    );
  };

  const computeDropIndex = (target: string, clientY: number): number => {
    const ol = listRefs.current.get(target);
    const section = sectionsRef.current.find((s) => s.target === target);
    if (!ol || !section) return 0;
    const olTop = ol.getBoundingClientRect().top + ol.clientTop;
    for (let i = 0; i < section.materials.length; i++) {
      const row = rowRefs.current.get(section.materials[i].id);
      if (!row) continue;
      const mid = olTop + row.offsetTop + row.offsetHeight / 2;
      if (clientY < mid) return i;
    }
    return section.materials.length;
  };

  const staleExternal = !sameRevisionBase(base, state.settings);
  const signature = useMemo(() => planningKey(draft), [draft]);
  const effectiveMinute = (state.plan?.allocationStart ?? '') > date ? 0 : minute;
  const simKey = `${signature}|${date}|${effectiveMinute}`;

  const [simState, setSimState] = useState(() => ({
    state,
    key: simKey,
    result: simulateArrangement(state, draft),
  }));
  const isSimulating = simState.state !== state || simState.key !== simKey;
  const simulation = simState.result;

  const latestSimInputRef = useRef({ state, draft, key: simKey });
  latestSimInputRef.current = { state, draft, key: simKey };

  useEffect(() => {
    setAckUnreported(false);
  }, [signature, base]);

  useEffect(() => {
    if (!isSimulating) return;
    let cancelled = false;
    let done = false;
    let postPaintTimer = 0;
    let rafId = 0;
    const run = () => {
      if (cancelled || done) return;
      done = true;
      window.clearTimeout(fallbackTimer);
      window.clearTimeout(postPaintTimer);
      window.cancelAnimationFrame(rafId);
      const current = latestSimInputRef.current;
      if (current.key !== simKey || current.state !== state) return;
      const next = simulateArrangement(current.state, current.draft);
      if (!cancelled) {
        setSimState({ state: current.state, key: current.key, result: next });
      }
    };
    const fallbackTimer = window.setTimeout(run, 48);
    rafId = window.requestAnimationFrame(() => {
      postPaintTimer = window.setTimeout(run, 0);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(postPaintTimer);
      window.clearTimeout(fallbackTimer);
    };
  }, [isSimulating, state, draft, simKey]);

  const changes = useMemo(() => settingChanges(state.settings, draft), [state.settings, draft]);

  if (!state.settings.exams.length || !state.settings.materials.length) {
    return (
      <Empty>
        <p>先に試験と教材を登録してください。</p>
        <button type="button" className="mt-4 min-h-11" onClick={onSettings}>
          設定へ戻る
        </button>
      </Empty>
    );
  }

  const updateDraft = (fn: (current: Settings) => Settings) => {
    setDraft((current) => fn(current));
    setApplied(false);
    setUndoNotice('');
    setApplyError('');
  };

  const reloadFromState = () => {
    const fresh = structuredClone(state.settings);
    setBase(fresh);
    setDraft(structuredClone(fresh));
    clearDrag();
    setApplied(false);
    setUndoNotice('');
    setApplyError('');
    setAckUnreported(false);
  };

  const resetChanges = () => {
    setDraft(structuredClone(base));
    clearDrag();
    setApplied(false);
    setUndoNotice('');
    setApplyError('');
    setAckUnreported(false);
  };

  const liveState: typeof state = { ...state, settings: draft };
  const sections = targetSections(draft);
  sectionsRef.current = sections;
  const multiTarget = sections.length >= 2;
  const options = parallelCountOptions(draft);
  const activeChoice = activeParallelChoice(draft);
  const activeLimit = parallelMaterialLimit(draft);
  const activeLabel =
    options.find((opt) => opt.id === activeChoice)?.label ??
    (activeLimit !== undefined ? `${activeLimit}科目並行` : '制限なし');
  const hasFiniteTermSection =
    activeLimit !== undefined && sections.some((s) => activeLimit < s.materials.length);
  const multiRoundInTerms = hasMultiRoundInTerms(draft);
  const modeSummary = parallelModeSummary(draft);
  const roleByMaterialId = new Map<string, MaterialTermRole>();
  for (const section of sections) {
    for (const [id, role] of sectionMaterialRoles(section, draft)) {
      roleByMaterialId.set(id, role);
    }
  }
  const summaryByTarget = new Map(
    simulation.sectionSummaries.map((item) => [item.target, item]),
  );

  const needsApply = changes.length > 0 || !state.plan || stalePlan(state.plan, draft);
  const canApply =
    !acting &&
    !isSimulating &&
    !staleExternal &&
    simulation.ok &&
    simulation.conflicts.length === 0 &&
    needsApply &&
    (simulation.unreported.length === 0 || ackUnreported);
  const canOpenReplan = !acting && !isSimulating && !staleExternal && simulation.ok && needsApply;

  const handleApply = async () => {
    if (actingRef.current || !canApply) return;
    actingRef.current = true;
    setActing(true);
    setApplyError('');
    try {
      const committed = structuredClone(draft);
      await runBusyTask(() =>
        update((current) => {
          if (!sameRevisionBase(base, current.settings)) {
            throw new Error(
              '別の画面や操作で設定が更新されました。最新の設定を読み込んでから反映してください。',
            );
          }
          const nextFrom = [today(), current.plan?.allocationStart ?? ''].sort().at(-1)!;
          return applySettings(current, committed, nextFrom, ackUnreported);
        }),
      );
      setBase(structuredClone(committed));
      setDraft(structuredClone(committed));
      setAckUnreported(false);
      setUndoNotice('');
      setApplied(true);
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : String(err));
    } finally {
      actingRef.current = false;
      setActing(false);
    }
  };

  const handleOpenReplan = async () => {
    if (actingRef.current || !canOpenReplan) return;
    actingRef.current = true;
    setActing(true);
    setApplyError('');
    try {
      const candidate = structuredClone(draft);
      await runBusyTask(() =>
        update((current) => {
          if (!sameRevisionBase(base, current.settings)) {
            throw new Error(
              '別の画面や操作で設定が更新されました。最新の設定を読み込んでから確認してください。',
            );
          }
          const nextFrom = [today(), current.plan?.allocationStart ?? ''].sort().at(-1)!;
          return proposeSettings(current, candidate, nextFrom);
        }),
      );
      onReview();
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : String(err));
    } finally {
      actingRef.current = false;
      setActing(false);
    }
  };

  const handleUndo = async () => {
    if (actingRef.current) return;
    actingRef.current = true;
    setActing(true);
    setApplyError('');
    try {
      await runBusyTask(() => update((current) => undoPlan(current)));
      setApplied(false);
      setUndoNotice('前の計画へ戻しました。');
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : String(err));
    } finally {
      actingRef.current = false;
      setActing(false);
    }
  };

  const totalShortfallMinutes = simulation.shortfalls.reduce((sum, item) => sum + item.minutes, 0);

  return (
    <div className="space-y-4">
      {staleExternal && (
        <Warning id="organizer-stale" title="別の画面や操作で設定が更新されました">
          <button type="button" className="min-h-11" onClick={reloadFromState}>
            最新の設定を読み込む
          </button>
        </Warning>
      )}

      {state.proposal && !applied && (
        <div className="note mt-0" role="status">
          <p>確認待ちの計画案があります。</p>
          <div className="actions">
            <button type="button" className="min-h-11" onClick={onReview}>
              確認待ちの計画案を開く
            </button>
          </div>
        </div>
      )}

      {settingsOpen && options.length > 0 && (
        <div
          ref={settingsPanelRef}
          id={settingsId}
          role="dialog"
          aria-labelledby={`${settingsId}-title`}
          className="card compact organizer-display-settings fixed m-0 overflow-auto overscroll-contain rounded-card border border-line bg-surface-solid p-4 [box-shadow:var(--shadow-popover)] z-13 max-h-[calc(100dvh-24px)] w-[min(322px,calc(100vw-24px))]"
          style={settingsPosition}
          onKeyDown={(event) => {
            if (event.key === 'Tab') {
              const controls = settingsPanelRef.current?.querySelectorAll<
                HTMLButtonElement | HTMLSelectElement
              >('button, select');
              if (!controls?.length) return;
              const first = controls[0],
                last = controls[controls.length - 1];
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus({ preventScroll: true });
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus({ preventScroll: true });
              }
            }
          }}
        >
          <div className="mb-2 flex flex-row-reverse flex-wrap items-start justify-between gap-2">
            <button
              type="button"
              className="m-0 min-h-11 max-w-full"
              aria-label="配分の設定を閉じる"
              onClick={(event) => closeSettings(event.detail === 0)}
            >
              閉じる
            </button>
            <h3 className="m-0 min-w-0 text-[1.125rem]" id={`${settingsId}-title`}>
              配分の設定
            </h3>
          </div>
          <div className="grid gap-2 [&_.field]:m-0 [&_.field]:flex-row [&_.field]:flex-wrap [&_.field]:items-center [&_.field]:gap-2 [&_.field]:text-[1rem] [&_.field>label]:flex-[0_1_5.5em] [&_select]:min-h-11 [&_select]:flex-[1_1_9em] [&_select]:px-2.5 [&_select]:py-2 [&_select]:text-[max(1rem,16px)]">
            <Field label="進め方">
              <select
                value={activeChoice ?? ''}
                onChange={(e) => {
                  const val = e.target.value as ParallelChoice;
                  if (val) updateDraft((d) => setParallelChoice(d, val));
                }}
              >
                {activeChoice === null && (
                  <option value="" disabled>
                    {activeLabel}
                  </option>
                )}
                {options.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </Field>
            <div className="mt-1 space-y-1 text-[12px] leading-relaxed text-muted">
              <p className="m-0">{modeSummary}</p>
              {hasFiniteTermSection && (
                <p className="m-0">
                  行の「常に並行」をオンにした教材は、タームに含めず毎日並行します。
                </p>
              )}
              {multiRoundInTerms && (
                <p className="m-0">
                  複数周回がある教材は、1周目の全タームを終えてから2周目のターム1へ進みます。
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      <div className={split}>
        <section className="card mt-0 min-w-0" aria-labelledby={listHeadingId}>
          <div className="mb-3 flex min-h-11 flex-wrap items-center justify-between gap-2">
            <h2 id={listHeadingId} className="m-0 pb-0">
              教材の優先順位
            </h2>
            {options.length > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="text-[13px] text-muted">{activeLabel}</span>
                <button
                  ref={settingsButtonRef}
                  type="button"
                  className={`${periodButton} px-2.5 py-[7px] text-[12px]`}
                  aria-label="配分の設定"
                  aria-haspopup="dialog"
                  aria-expanded={settingsOpen}
                  aria-controls={settingsId}
                  onClick={() => setSettingsOpen((open) => !open)}
                  onKeyDown={(event) => {
                    if (settingsOpen && event.key === 'Tab' && !event.shiftKey) {
                      event.preventDefault();
                      settingsPanelRef.current
                        ?.querySelector<HTMLButtonElement>('button')
                        ?.focus({ preventScroll: true });
                    }
                  }}
                >
                  <SettingsIcon size={20} aria-hidden />
                </button>
              </div>
            )}
          </div>

          <div className={multiTarget ? 'space-y-6' : ''}>
            {sections.map((section) => {
              const summary = summaryByTarget.get(section.target);
              const showOutsideToggle =
                activeLimit !== undefined && activeLimit < section.materials.length;
              const SectionTag = multiTarget ? 'section' : 'div';
              const dragFromIndex = draggingId
                ? section.materials.findIndex((item) => item.id === draggingId)
                : -1;
              const showDropIndicator =
                dropTarget?.target === section.target &&
                dragFromIndex >= 0 &&
                dropTarget.index !== dragFromIndex &&
                dropTarget.index !== dragFromIndex + 1;

              return (
                <SectionTag
                  key={section.target}
                  data-target={section.target}
                  aria-label={multiTarget ? `${section.label}の優先順位` : undefined}
                >
                {multiTarget && (
                  <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <h3 className="m-0 text-[15px] font-bold text-ink wrap-anywhere">
                      {section.label}
                    </h3>
                    <span className="text-[12px] text-muted tabular-nums">
                      目標日 {shortDate(section.target)}
                      {summary && summary.shortfallCount > 0 && (
                        <span className="text-error"> · 未配置 {summary.shortfallCount}件</span>
                      )}
                    </span>
                  </div>
                )}

                <ol
                  ref={(node) => {
                    if (node) listRefs.current.set(section.target, node);
                    else listRefs.current.delete(section.target);
                  }}
                  onClickCapture={(e) => {
                    if (suppressClickRef.current) {
                      e.preventDefault();
                      e.stopPropagation();
                      suppressClickRef.current = false;
                    }
                  }}
                  className="relative m-0 list-none divide-y divide-line border-t border-b border-line p-0"
                >
                  {section.materials.map((m, index) => {
                    const unit = materialUnit(m.unit);
                    const rem = m.rounds.reduce(
                      (sum, _r, roundIndex) => sum + remaining(liveState, m.id, roundIndex),
                      0,
                    );
                    const role = roleByMaterialId.get(m.id);
                    const isDragging = draggingId === m.id;
                    const dropBefore = showDropIndicator && dropTarget?.index === index;
                    const dropAfter =
                      showDropIndicator &&
                      dropTarget?.index === index + 1 &&
                      index === section.materials.length - 1;
                    const rowRing = dropBefore
                      ? 'before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:z-1 before:h-[2px] before:bg-accent'
                      : dropAfter
                        ? 'after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:z-1 after:h-[2px] after:bg-accent'
                        : '';
                    return (
                      <li
                        key={m.id}
                        ref={(node) => {
                          if (node) rowRefs.current.set(m.id, node);
                          else rowRefs.current.delete(m.id);
                        }}
                        data-material-id={m.id}
                        style={
                          isDragging
                            ? { transform: `translateY(${dragOffsetY}px)`, zIndex: 10 }
                            : undefined
                        }
                        onPointerDown={(e: ReactPointerEvent<HTMLLIElement>) => {
                          if (
                            section.materials.length < 2 ||
                            !e.isPrimary ||
                            (e.pointerType === 'mouse' && e.button !== 0)
                          )
                            return;
                          if (
                            (e.target as HTMLElement | null)?.closest(
                              'select, button, input, option, label, a',
                            )
                          )
                            return;
                          clearDrag();
                          pointerDragRef.current = {
                            materialId: m.id,
                            target: section.target,
                            fromIndex: index,
                            pointerId: e.pointerId,
                            startX: e.clientX,
                            startY: e.clientY,
                            activated: false,
                          };
                          const handleMove = (ev: globalThis.PointerEvent) => {
                            const active = pointerDragRef.current;
                            if (!active || ev.pointerId !== active.pointerId) return;
                            if (!active.activated) {
                              if (
                                Math.hypot(
                                  ev.clientX - active.startX,
                                  ev.clientY - active.startY,
                                ) < 4
                              )
                                return;
                              active.activated = true;
                              window.getSelection()?.removeAllRanges();
                              setDraggingId(active.materialId);
                            }
                            ev.preventDefault();
                            setDragOffsetY(ev.clientY - active.startY);
                            updateDropTarget(
                              active.target,
                              computeDropIndex(active.target, ev.clientY),
                            );
                          };
                          const finishDrag = (ev: globalThis.PointerEvent, commit: boolean) => {
                            const active = pointerDragRef.current;
                            if (!active || ev.pointerId !== active.pointerId) return;
                            const { activated, target: dragTarget, materialId: dragId } = active;
                            clearDrag();
                            if (!activated) return;
                            suppressClickRef.current = true;
                            window.setTimeout(() => {
                              suppressClickRef.current = false;
                            }, 0);
                            if (commit) {
                              const nextIndex = computeDropIndex(dragTarget, ev.clientY);
                              updateDraft((d) =>
                                reorderMaterialInSection(d, dragId, nextIndex),
                              );
                            }
                          };
                          const handleUp = (ev: globalThis.PointerEvent) => finishDrag(ev, true);
                          const handleCancel = (ev: globalThis.PointerEvent) =>
                            finishDrag(ev, false);
                          const handleEscape = (ev: globalThis.KeyboardEvent) => {
                            if (ev.key === 'Escape') clearDrag();
                          };
                          const handleBlur = () => clearDrag();
                          window.addEventListener('pointermove', handleMove, { passive: false });
                          window.addEventListener('pointerup', handleUp);
                          window.addEventListener('pointercancel', handleCancel);
                          window.addEventListener('keydown', handleEscape);
                          window.addEventListener('blur', handleBlur);
                          pointerCleanupRef.current = () => {
                            window.removeEventListener('pointermove', handleMove);
                            window.removeEventListener('pointerup', handleUp);
                            window.removeEventListener('pointercancel', handleCancel);
                            window.removeEventListener('keydown', handleEscape);
                            window.removeEventListener('blur', handleBlur);
                          };
                        }}
                        className={`relative flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-2 py-2.5 transition-colors ${section.materials.length >= 2 ? 'select-none cursor-grab active:cursor-grabbing hover:bg-soft' : ''} ${isDragging ? 'z-10 rounded-control bg-surface/95 shadow-sm pointer-events-none' : ''} ${rowRing}`}
                      >
                        <div className="flex min-w-[10rem] flex-1 flex-wrap items-center gap-x-2 gap-y-1 select-none">
                          {section.materials.length >= 2 && (
                            <span
                              ref={(node) => {
                                if (node) handleRefs.current.set(m.id, node);
                                else handleRefs.current.delete(m.id);
                              }}
                              role="button"
                              tabIndex={0}
                              aria-label={`${m.name}の優先順位を上下キーで移動（現在${index + 1}番目）`}
                              onKeyDown={(e: KeyboardEvent<HTMLSpanElement>) => {
                                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                                if (e.key === 'ArrowUp' && index === 0) return;
                                if (e.key === 'ArrowDown' && index === section.materials.length - 1)
                                  return;
                                e.preventDefault();
                                const dir = e.key === 'ArrowUp' ? 'up' : 'down';
                                updateDraft((d) => moveMaterialInSection(d, m.id, dir));
                                window.requestAnimationFrame(() =>
                                  handleRefs.current.get(m.id)?.focus(),
                                );
                              }}
                              className="inline-flex h-8 w-8 shrink-0 touch-none items-center justify-center rounded-control text-muted hover:text-ink"
                            >
                              <GripVertical size={16} aria-hidden="true" />
                            </span>
                          )}
                          <span className="w-5 shrink-0 text-[13px] text-muted tabular-nums">
                            {index + 1}.
                          </span>
                          <strong className="min-w-0 text-[16px] font-bold text-ink wrap-anywhere">
                            {m.name}
                          </strong>
                          <TermRoleBadge role={role} />
                        </div>
                        <div className="ms-auto flex shrink-0 items-center gap-4">
                          <span
                            className={`whitespace-nowrap text-[13px] tabular-nums ${rem === 0 ? 'font-semibold text-accent' : 'text-muted'}`}
                          >
                            {rem > 0 ? `残${rem}${unit}` : '完了'}
                          </span>
                          {showOutsideToggle && (
                            <label
                              className={`${check} min-h-11 shrink-0 cursor-pointer whitespace-nowrap text-muted`}
                            >
                              <input
                                type="checkbox"
                                checked={!!m.outsideTerms}
                                onChange={(e) =>
                                  updateDraft((d) =>
                                    setMaterialOutsideTerms(d, m.id, e.target.checked),
                                  )
                                }
                              />
                              常に並行
                            </label>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
                </SectionTag>
              );
            })}
          </div>
          <div className="mt-3 space-y-0.5 text-[12px] text-muted">
            <p className="m-0">
              {modeSummary}
              {hasFiniteTermSection ? '「常に並行」にした教材は毎日並行します。' : ''}
            </p>
            {multiRoundInTerms && (
              <p className="m-0">
                複数周回は1周目の全ターム完了後に2周目のターム1へ進みます。
              </p>
            )}
            {sections.some((section) => section.materials.length >= 2) && (
              <p className="m-0">
                行のドラッグ（またはグリップ選択後に上下キー）で順序を入れ替えられます。
              </p>
            )}
          </div>
        </section>

        <section
          className="card mt-0 min-w-0 @min-[681px]:sticky @min-[681px]:top-4"
          aria-labelledby={previewHeadingId}
        >
          <div className="mb-3 flex min-h-11 items-center gap-2">
            <h2 id={previewHeadingId} className="m-0 pb-0">
              {simulation.from > date ? `${shortDate(simulation.from)}からの配分` : '明日からの配分'}
            </h2>
            {isSimulating && (
              <span role="status" className="ms-auto text-[12px] text-muted">
                計算中…
              </span>
            )}
          </div>

          {applied && (
            <div className="note mt-2 mb-4" role="status">
              <p>計画を更新しました。</p>
              <div className="actions">
                <button type="button" className="primary min-h-11" onClick={onFuture}>
                  今後の予定を見る
                </button>
                <button
                  type="button"
                  className="min-h-11"
                  disabled={acting || !state.history.length || !!state.history.at(-1)?.compacted}
                  onClick={() => void handleUndo()}
                >
                  前の計画へ戻す
                </button>
              </div>
            </div>
          )}

          {undoNotice && (
            <p className="note mt-2 mb-4" role="status">
              {undoNotice}
            </p>
          )}

          {applyError && (
            <p role="alert" className="error mb-4">
              {applyError}
            </p>
          )}

          <div aria-busy={isSimulating} className={`transition-opacity ${isSimulating ? 'opacity-65' : ''}`}>
          {!simulation.ok ? (
            <div role="alert" className="error mb-4">
              <ul className="m-0 ps-4">
                {simulation.errors.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            </div>
          ) : (
            <>
              {simulation.conflicts.length > 0 && (
                <div role="alert" className="error mb-4">
                  <ul className="m-0 ps-4">
                    {simulation.conflicts.map((message, index) => (
                      <li key={index}>{message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {simulation.shortfalls.length > 0 && (
                <section className="mb-4 border-b border-b-line pb-3" aria-label="未配置の学習">
                  <h3 className="m-0 mb-1 text-[14px] font-semibold text-warning">
                    未配置 {simulation.shortfalls.length}件・
                    {duration(totalShortfallMinutes).replace(' ', '')}
                  </h3>
                  <p className="m-0 mb-2 text-[13px] text-ink">
                    {summarizeShortfalls(simulation.shortfalls)}
                  </p>
                  <details className="mt-1">
                    <summary className="text-[12px] text-muted">内訳を見る</summary>
                    <ul className="m-0 mt-2 grid list-none gap-1.5 p-0">
                      {simulation.shortfalls.map((item) => {
                        const m = draft.materials.find((x) => x.id === item.materialId);
                        return (
                          <li key={`${item.materialId}-${item.round}`} className="text-[13px]">
                            <div className="flex items-baseline justify-between gap-2.5">
                              <span className="min-w-0 wrap-anywhere">
                                {m?.name ?? item.materialId} · {item.round + 1}周目
                              </span>
                              <strong className="whitespace-nowrap tabular-nums">
                                {item.count}
                                {materialUnit(m?.unit)}
                              </strong>
                            </div>
                            <p className="m-0 mt-0.5 text-[12px] text-muted wrap-anywhere">{item.reason}</p>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                </section>
              )}

              <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
                {simulation.materialAverages.map((item) => (
                  <li
                    key={item.materialId}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 py-3"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-semibold text-ink wrap-anywhere">{item.name}</span>
                      <TermRoleBadge role={roleByMaterialId.get(item.materialId)} />
                    </div>
                    {item.studyDays > 0 ? (
                      <strong className="whitespace-nowrap text-[15px] text-ink tabular-nums">
                        平均 {item.averagePerDay}
                        {item.unit}/日
                      </strong>
                    ) : item.todayOnlyCount > 0 ? (
                      <strong className="whitespace-nowrap text-[14px] text-ink tabular-nums">
                        {item.todayOnlyCount}
                        {item.unit}
                      </strong>
                    ) : (
                      <span className="whitespace-nowrap text-[13px] text-muted">
                        {item.remainingCount === 0 ? '完了' : '予定なし'}
                      </span>
                    )}
                    {item.studyDays > 0 && item.firstDate && item.lastDate ? (
                      <div className="col-span-full flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px] text-muted tabular-nums">
                        {item.firstDate === item.lastDate ? (
                          <span>
                            開始・終了予定{' '}
                            <strong className="text-[13px] font-bold text-ink">
                              {shortDate(item.firstDate)}
                            </strong>
                          </span>
                        ) : (
                          <>
                            <span>
                              開始{' '}
                              <strong className="text-[13px] font-bold text-ink">
                                {shortDate(item.firstDate)}
                              </strong>
                            </span>
                            <span aria-hidden="true">→</span>
                            <span>
                              終了予定{' '}
                              <strong className="text-[13px] font-bold text-ink">
                                {shortDate(item.lastDate)}
                              </strong>
                            </span>
                          </>
                        )}
                      </div>
                    ) : item.todayOnlyCount > 0 ? (
                      <div className="col-span-full text-[12px] text-muted">今日のみ</div>
                    ) : null}
                  </li>
                ))}
              </ul>

              {simulation.overallAverage.activeDays > 0 && (
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-t-line pt-3 text-[13px] tabular-nums">
                  <span className="text-muted">全体の1日平均</span>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <strong className="text-[14px] text-ink">
                      {simulation.overallAverage.unit
                        ? `${simulation.overallAverage.averageCountPerDay}${simulation.overallAverage.unit}/日`
                        : `約${duration(simulation.overallAverage.averageMinutesPerDay).replace(' ', '')}`}
                    </strong>
                    {simulation.overallAverage.unit && simulation.overallAverage.averageMinutesPerDay > 0 && (
                      <span className="text-[12px] text-muted">
                        約{duration(simulation.overallAverage.averageMinutesPerDay).replace(' ', '')}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {needsApply && simulation.unreported.length > 0 && (
                <div className="confirmation-panel my-3">
                  <p className="mt-0 font-semibold">未報告の予定を確認してください</p>
                  <ul className="mt-1 mb-2 ps-4 text-[12px]">
                    {simulation.unreported.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  <label className={`${check} min-h-11`}>
                    <input
                      type="checkbox"
                      checked={ackUnreported}
                      onChange={(e) => setAckUnreported(e.target.checked)}
                    />
                    未報告は記録を保留したまま、現在の残数を今後の枠へ再配置する
                  </label>
                </div>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-t-line pt-4">
                <button
                  type="button"
                  className="primary min-h-11"
                  disabled={!canApply}
                  onClick={() => void handleApply()}
                >
                  この配分で更新
                </button>
                <button
                  type="button"
                  className="min-h-11"
                  disabled={!canOpenReplan}
                  onClick={() => void handleOpenReplan()}
                >
                  詳しく確認
                </button>
                {changes.length > 0 && (
                  <button type="button" className="min-h-11" onClick={resetChanges}>
                    元に戻す
                  </button>
                )}
              </div>
            </>
          )}
          </div>
        </section>
      </div>
    </div>
  );
}
