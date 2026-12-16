import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ScheduleOrganizer } from '../src/components/setup/ScheduleOrganizer';
import { demoInitialState } from '../src/demoStore';
import { parseBackup } from '../src/domain/backup';
import { addDays, initialState, Settings } from '../src/domain/model';
import { samePlanningSettings, sameSettings, stalePlan } from '../src/domain/planAudit';
import type { PlanningContext } from '../src/domain/planner/context';
import { approve, generatePlan, proposeSettings, undoPlan } from '../src/domain/planning';
import { examDeletionBlocker, settingChanges, validateRevisedSettings } from '../src/domain/revision';
import {
  activeParallelChoice,
  hasMultiRoundInTerms,
  moveMaterialInSection,
  parallelCountOptions,
  parallelModeSummary,
  reorderMaterialInSection,
  sectionMaterialRoles,
  setMaterialOutsideTerms,
  setParallelChoice,
  simulateArrangement,
  targetSections,
} from '../src/domain/scheduleOrganizer';
import { studyTerms, workPrecedence } from '../src/domain/terms';

const baseDate = '2026-10-05';

function makeFixture() {
  const s = initialState();
  s.settings.exams = [
    {
      id: 'e1',
      name: '論文',
      start: baseDate,
      target: addDays(baseDate, 10),
      priority: 3,
      color: '#287569',
      reviewDays: 0,
    },
    {
      id: 'e2',
      name: '短答',
      start: baseDate,
      target: addDays(baseDate, 10),
      priority: 1,
      color: '#6870b5',
      reviewDays: 0,
    },
  ];
  s.settings.materials = [
    {
      id: 'm1',
      examId: 'e1',
      name: '民法',
      total: 20,
      order: 1,
      rounds: [{ completed: 0, minutes: 30 }],
    },
    {
      id: 'm2',
      examId: 'e2',
      name: '短答民法',
      total: 40,
      order: 1,
      rounds: [{ completed: 0, minutes: 10 }],
    },
  ];
  s.settings.windows = [
    {
      id: 'study',
      name: '学習枠',
      kind: 'study',
      from: baseDate,
      to: addDays(baseDate, 20),
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start: 540,
      end: 780,
    },
  ];
  s.plan = generatePlan(s, baseDate);
  return s;
}

describe('配分・組み替えのバグ再現とドメインロジック', () => {
  it('教材を別試験へ移しても過去セッションのexamIdが新settingsSnapshotと一致し、空試験の削除可否を正しく判定する', () => {
    const s = makeFixture();
    const replanFrom = addDays(baseDate, 2);
    const candidate: Settings = structuredClone(s.settings);
    candidate.materials[1] = { ...candidate.materials[1], examId: 'e1', order: 2 };
    candidate.exams = candidate.exams.filter((e) => e.id !== 'e2');

    expect(examDeletionBlocker(s, candidate, 'e2', replanFrom, 0)).toBeNull();
    expect(() => validateRevisedSettings(s, candidate, replanFrom, 0)).not.toThrow();

    const approved = approve(proposeSettings(s, candidate, replanFrom), true);
    const studySessions = approved.plan!.sessions.filter((x) => x.kind === 'study');
    const examByMaterial = new Map(
      approved.plan!.settingsSnapshot!.materials.map((m) => [m.id, m.examId]),
    );
    expect(studySessions.some((x) => x.date < replanFrom && x.materialId === 'm2')).toBe(true);
    for (const session of studySessions) {
      expect(session.examId).toBe(examByMaterial.get(session.materialId));
    }
    const prior = approved.history.at(-1)!;
    expect(prior.settingsSnapshot!.materials.find((m) => m.id === 'm2')!.examId).toBe('e2');
    expect(prior.sessions.some((x) => x.materialId === 'm2' && x.examId === 'e2')).toBe(true);

    expect(examDeletionBlocker(s, s.settings, 'e2', replanFrom, 0)).toContain('教材が残っている');
    const onlyOne: Settings = { ...candidate, exams: [], materials: [] };
    expect(examDeletionBlocker(s, onlyOne, 'e1', replanFrom, 0)).toContain('最後の試験');

    const withPastReview = makeFixture();
    withPastReview.plan!.sessions.push({
      id: 'rev-1',
      date: baseDate,
      start: 540,
      end: 600,
      examId: 'e2',
      materialId: '',
      round: 0,
      count: 0,
      fixed: false,
      kind: 'review',
    });
    expect(examDeletionBlocker(withPastReview, candidate, 'e2', replanFrom, 0)).toContain('復習予定');
    expect(() => validateRevisedSettings(withPastReview, candidate, replanFrom, 0)).toThrow('復習予定');

    const withLegacyHistory = makeFixture();
    const legacyPlan = structuredClone(withLegacyHistory.plan!);
    delete legacyPlan.settingsSnapshot;
    withLegacyHistory.history = [legacyPlan];
    expect(examDeletionBlocker(withLegacyHistory, candidate, 'e2', replanFrom, 0)).toContain('旧形式の履歴');
    expect(() => validateRevisedSettings(withLegacyHistory, candidate, replanFrom, 0)).toThrow('旧形式の履歴');
  });

  it('parallelMaterials・order・outsideTerms変更を検知して設定差分に記録し、旧3段階優先度は出さない', () => {
    const s = makeFixture();
    const changed: Settings = { ...structuredClone(s.settings), parallelMaterials: 1 };
    expect(sameSettings(s.settings, changed)).toBe(false);
    expect(samePlanningSettings(s.settings, changed)).toBe(false);
    expect(stalePlan(s.plan, changed)).toBe(true);

    changed.materials[1] = { ...changed.materials[1], order: 3, outsideTerms: true };
    const diff = settingChanges(s.settings, changed);
    expect(diff).toContain('同時に進める教材数：制限なし → 1教材');
    expect(diff).toContain('短答民法 / 順序：1 → 3');
    expect(diff).toContain('短答民法 / ターム：タームで進める → 常に並行');
    expect(diff.some((line) => line.includes('優先度'))).toBe(false);
  });

  it('目標日別の見出し分け・同時並行数・並び順優先・ターム境界分離を入力非破壊で正しく扱う', () => {
    const s = makeFixture();
    s.settings.materials = [
      { id: 'a', examId: 'e1', name: 'A', total: 10, order: 5, priority: 3, rounds: [{ completed: 0, minutes: 20 }] },
      { id: 'b', examId: 'e1', name: 'B', total: 10, order: 5, rounds: [{ completed: 0, minutes: 20 }] },
      { id: 'c', examId: 'e1', name: 'C', total: 10, order: 9, rounds: [{ completed: 0, minutes: 20 }] },
      { id: 'd', examId: 'e2', name: 'D', total: 10, order: 12, rounds: [{ completed: 0, minutes: 20 }] },
    ];
    const snapshot = structuredClone(s.settings);

    // Same target merges e1 & e2 into a single flat priority section
    const flatSections = targetSections(s.settings);
    expect(flatSections).toHaveLength(1);
    expect(flatSections[0].materials.map((m) => m.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(parallelCountOptions(s.settings).map((o) => o.id)).toEqual(['1', '2', '3', 'all']);
    expect(activeParallelChoice(s.settings)).toBeNull();

    // Move 'b' up before 'a' -> [b(1), a(2), c(3), d(4)], neutralizing hidden priority
    const reordered = moveMaterialInSection(s.settings, 'b', 'up');
    expect(s.settings).toEqual(snapshot);
    expect(targetSections(reordered)[0].materials.map((m) => [m.id, m.order])).toEqual([
      ['b', 1],
      ['a', 2],
      ['c', 3],
      ['d', 4],
    ]);
    expect(reordered.materials.every((m) => m.priority === undefined)).toBe(true);
    expect(reordered.exams.every((e) => e.priority === 2)).toBe(true);
    expect(moveMaterialInSection(reordered, 'b', 'up')).toBe(reordered);

    // Drag placement: adjacent drops are no-ops; moving 'd' to top puts [d, b, a, c]
    expect(reorderMaterialInSection(reordered, 'b', 0)).toBe(reordered);
    expect(reorderMaterialInSection(reordered, 'b', 1)).toBe(reordered);
    const topDragged = reorderMaterialInSection(reordered, 'd', 0);
    expect(targetSections(topDragged)[0].materials.map((m) => [m.id, m.order])).toEqual([
      ['d', 1],
      ['b', 2],
      ['a', 3],
      ['c', 4],
    ]);

    // Parallel choices (2 -> 3 -> 1 -> all) and always-parallel flag
    const p2 = setMaterialOutsideTerms(setParallelChoice(topDragged, '2'), 'c', true);
    expect(p2.parallelMaterials).toBe(2);
    expect(activeParallelChoice(p2)).toBe('2');
    expect(p2.materials.find((m) => m.id === 'c')!.outsideTerms).toBe(true);
    const p3 = setParallelChoice(p2, '3');
    expect(p3.parallelMaterials).toBe(3);
    expect(activeParallelChoice(p3)).toBe('3');
    expect(p3.materials.find((m) => m.id === 'c')!.outsideTerms).toBe(true);
    const pAll = setParallelChoice(p3, 'all');
    expect(pAll.parallelMaterials).toBe(4);
    expect(activeParallelChoice(pAll)).toBe('all');
    expect(pAll.materials.find((m) => m.id === 'c')!.outsideTerms).toBeUndefined();
    const p1 = setParallelChoice(pAll, '1');
    expect(p1.parallelMaterials).toBe(1);
    expect(activeParallelChoice(p1)).toBe('1');

    // Distinct exam targets split into target-date sections & isolate term precedence per target cohort
    const multiState = structuredClone(s);
    multiState.settings.parallelMaterials = 1;
    multiState.settings.exams[1] = {
      ...multiState.settings.exams[1],
      id: 'e-later',
      name: '先の日程',
      target: addDays(baseDate, 30),
    };
    multiState.settings.materials = [
      { id: 'late-first', examId: 'e-later', name: '後日程A', total: 10, order: 1, rounds: [{ completed: 0, minutes: 20 }] },
      { id: 'near-first', examId: 'e1', name: '近日程B', total: 10, order: 2, rounds: [{ completed: 0, minutes: 20 }] },
      { id: 'near-second', examId: 'e1', name: '近日程C', total: 10, order: 3, rounds: [{ completed: 0, minutes: 20 }] },
    ];
    const sections = targetSections(multiState.settings);
    expect(sections.map((sec) => sec.label)).toEqual(['論文', '先の日程']);
    const precedes = workPrecedence(multiState.settings);
    // Different target cohorts must not block each other
    expect(precedes({ materialId: 'near-first', round: 0 }, { materialId: 'late-first', round: 0 })).toBe(false);
    expect(precedes({ materialId: 'late-first', round: 0 }, { materialId: 'near-first', round: 0 })).toBe(false);
    // Same target cohort keeps sequential term precedence
    expect(precedes({ materialId: 'near-first', round: 0 }, { materialId: 'near-second', round: 0 })).toBe(true);
    expect(studyTerms(multiState).map((t) => t.items[0].material.id)).toEqual([
      'near-first',
      'near-second',
      'late-first',
    ]);

    // Organizer renders flat list when 1 target and target-date sections when 2+ targets
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(`${baseDate}T09:00:00+09:00`));
      const singleMarkup = renderToStaticMarkup(
        createElement(ScheduleOrganizer, {
          state: { ...s, settings: topDragged },
          update: async () => {},
          onFuture: () => {},
          onReview: () => {},
          onSettings: () => {},
        }),
      );
      expect(singleMarkup).toContain('教材の優先順位');
      expect(singleMarkup).toContain('aria-label="配分の設定"');
      expect(singleMarkup).toContain('明日からの配分');
      expect(singleMarkup).not.toContain('（試算）');
      expect(singleMarkup).not.toContain('--exam-color:');
      expect(singleMarkup).not.toContain('border-left-color:');
      expect(singleMarkup).not.toContain('カスタム');
      expect(singleMarkup).not.toContain('目標日 ');
      expect(singleMarkup).not.toContain('1つ上へ');
      expect(singleMarkup).not.toContain('1つ下へ');
      expect(singleMarkup).toContain('平均 ');
      expect(singleMarkup).toContain('全体の1日平均');
      expect(singleMarkup).toContain('開始');
      expect(singleMarkup).toContain('終了予定');

      const multiMarkup = renderToStaticMarkup(
        createElement(ScheduleOrganizer, {
          state: multiState,
          update: async () => {},
          onFuture: () => {},
          onReview: () => {},
          onSettings: () => {},
        }),
      );
      expect(multiMarkup).toContain('論文の優先順位');
      expect(multiMarkup).toContain('先の日程の優先順位');
      expect(multiMarkup).toContain('目標日 ');
      expect(multiMarkup).not.toContain('--exam-color:');
      expect(multiMarkup).not.toContain('border-left-color:');
    } finally {
      vi.useRealTimers();
    }
  });

  it('simulateArrangement・applySettingsは整合と復元を保ち、ドラッグ順がそのまま計画の優先順位として効く', async () => {
    const s = makeFixture();
    s.settings.materials = [
      { id: 'first', examId: 'e1', name: '最初に学ぶ', total: 10, order: 1, rounds: [{ completed: 0, minutes: 30 }] },
      { id: 'second', examId: 'e2', name: '二番目に学ぶ', total: 10, order: 2, rounds: [{ completed: 0, minutes: 30 }] },
      { id: 'third', examId: 'e1', name: '三番目に学ぶ', total: 10, order: 3, rounds: [{ completed: 0, minutes: 30 }] },
    ];
    s.plan = generatePlan(s, baseDate);
    s.draft.exam = { ...structuredClone(s.settings.exams[1]), id: 'removed-exam' };
    s.draft.material = { ...structuredClone(s.settings.materials[1]), examId: 'removed-exam' };
    const before = structuredClone(s);

    const ctx: PlanningContext = {
      date: baseDate,
      minute: 540,
      timestamp: `${baseDate}T09:00:00.000Z`,
      idPrefix: 'sim',
    };

    const reorganized = setParallelChoice(reorderMaterialInSection(s.settings, 'third', 0), '2');
    expect(targetSections(reorganized)[0].materials.map((m) => m.id)).toEqual(['third', 'first', 'second']);

    const sim = simulateArrangement(s, reorganized, ctx);
    expect(s).toEqual(before);
    expect(sim.ok).toBe(true);
    expect(sim.conflicts).toEqual([]);
    // 'second' (position 3) waits for term 2 while top 2 ('third', 'first') run immediately
    expect([
      ...new Set(
        sim.plan!.sessions
          .filter((x) => x.kind === 'study' && x.date === baseDate)
          .map((x) => x.materialId),
      ),
    ]).toEqual(['third', 'first']);
    expect(sim.sectionSummaries).toEqual([{ target: addDays(baseDate, 10), shortfallCount: 0 }]);
    expect(sim.materialAverages.map((item) => item.materialId)).toEqual(['third', 'first', 'second']);
    for (const item of sim.materialAverages) {
      expect(item.studyDays).toBeGreaterThan(0);
      expect(item.averagePerDay).toBeGreaterThan(0);
      expect(item.firstDate).not.toBeNull();
      expect(item.lastDate).not.toBeNull();
    }
    expect(sim.materialAverages[0].firstDate! <= sim.materialAverages[2].firstDate!).toBe(true);
    expect(sim.overallAverage.activeDays).toBeGreaterThan(0);
    expect(sim.overallAverage.averageCountPerDay).toBeGreaterThan(0);
    expect(sim.overallAverage.averageMinutesPerDay).toBeGreaterThan(0);
    expect(sim.overallAverage.unit).toBe('問');

    // Invalid state fails cleanly with ok=false
    const broken = { ...structuredClone(s.settings), exams: [] };
    const invalidSim = simulateArrangement(s, broken, ctx);
    expect(invalidSim.ok).toBe(false);
    expect(invalidSim.errors.length).toBeGreaterThan(0);

    // Apply atomically via applySettings and verify backup + undo
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(`${baseDate}T09:00:00+09:00`));
      const { applySettings } = await import('../src/domain/planning');
      const applied = applySettings(s, reorganized, baseDate, true);
      expect(applied.proposal).toBeNull();
      expect(applied.settings).toEqual(reorganized);
      expect(applied.studyDayBaselines?.[baseDate]).toBeDefined();
      expect(applied.draft.exam).toBeUndefined();
      expect(applied.draft.material).toBeUndefined();

      const backup = parseBackup(
        JSON.stringify({
          format: 'StudyPlanBackup',
          version: 1,
          createdAt: `${baseDate}T09:00:00.000Z`,
          appVersion: '2.3.0',
          data: applied,
        }),
      );
      const snapMaterials = new Map(
        backup.data.plan!.settingsSnapshot!.materials.map((m) => [m.id, m]),
      );
      for (const session of backup.data.plan!.sessions) {
        if (session.kind === 'study') {
          expect(session.examId).toBe(snapMaterials.get(session.materialId)!.examId);
        }
      }

      const restored = undoPlan(applied);
      expect(restored.plan).toEqual(s.plan);
    } finally {
      vi.useRealTimers();
    }

    // With all materials running simultaneously under tight daily time, lower order (higher rank) leads on day 1
    const tightState = makeFixture();
    tightState.settings.exams = tightState.settings.exams.map((e) => ({ ...e, priority: 2 }));
    tightState.settings.materials = [
      { id: 'rank2', examId: 'e1', name: '順位2', total: 20, order: 2, rounds: [{ completed: 0, minutes: 30 }] },
      { id: 'rank1', examId: 'e2', name: '順位1', total: 20, order: 1, rounds: [{ completed: 0, minutes: 30 }] },
    ];
    tightState.settings.windows[0].end = 600; // 60 minutes per day
    const orderedPlan = generatePlan(tightState, baseDate, false);
    const day1First = orderedPlan.sessions
      .filter((x) => x.kind === 'study' && x.date === baseDate)
      .sort((a, b) => a.start - b.start)[0];
    expect(day1First?.materialId).toBe('rank1');
  });

  it('複数試験が同じ目標日でタームを組んでも先行タームを期限まで引き延ばさず後続へ引き継ぐ', () => {
    const baseDay = '2026-12-04';
    const demo = demoInitialState(baseDay);
    const ctx: PlanningContext = {
      date: baseDay,
      minute: 1280,
      timestamp: `${baseDay}T12:20:00.000Z`,
      idPrefix: 'demo-sim',
    };

    const two = simulateArrangement(demo, setParallelChoice(demo.settings, '2'), ctx);
    expect(two.ok).toBe(true);
    expect(two.materialAverages).toHaveLength(3);
    const [m1, m2, m3] = two.materialAverages;
    expect(m1.firstDate).toBe('2026-12-05');
    expect(m2.firstDate).toBe('2026-12-05');
    expect(m1.lastDate! < '2026-12-23').toBe(true);
    expect(m2.lastDate! < '2026-12-23').toBe(true);
    expect(m3.firstDate! > '2026-12-05').toBe(true);
    expect(m3.studyDays).toBeGreaterThanOrEqual(4);
    expect(m3.averagePerDay).toBeLessThan(25);

    const one = simulateArrangement(demo, setParallelChoice(demo.settings, '1'), ctx);
    expect(one.ok).toBe(true);
    const [o1, o2, o3] = one.materialAverages;
    expect(o1.studyDays).toBeGreaterThanOrEqual(4);
    expect(o2.studyDays).toBeGreaterThanOrEqual(4);
    expect(o3.studyDays).toBeGreaterThanOrEqual(4);
    expect(o1.lastDate! <= o2.firstDate!).toBe(true);
    expect(o2.lastDate! <= o3.firstDate!).toBe(true);

    const all = simulateArrangement(demo, setParallelChoice(demo.settings, 'all'), ctx);
    expect(all.ok).toBe(true);
    for (const item of all.materialAverages) {
      expect(item.firstDate).toBe('2026-12-05');
      expect(item.studyDays).toBeGreaterThanOrEqual(15);
    }
  });

  it('sectionMaterialRoles・parallelModeSummary・hasMultiRoundInTermsは並行数と常に並行の役割を正確に返す', () => {
    const s = makeFixture();
    s.settings.materials = [
      { id: 'a', examId: 'e1', name: 'A', total: 10, order: 1, rounds: [{ completed: 0, minutes: 20 }, { completed: 0, minutes: 20 }] },
      { id: 'b', examId: 'e1', name: 'B', total: 10, order: 2, rounds: [{ completed: 0, minutes: 20 }] },
      { id: 'c', examId: 'e1', name: 'C', total: 10, order: 3, rounds: [{ completed: 0, minutes: 20 }] },
      { id: 'd', examId: 'e1', name: 'D', total: 10, order: 4, rounds: [{ completed: 0, minutes: 20 }] },
    ];

    const secUnset = targetSections(s.settings)[0];
    expect([...sectionMaterialRoles(secUnset, s.settings).values()]).toEqual([
      { kind: 'none' },
      { kind: 'none' },
      { kind: 'none' },
      { kind: 'none' },
    ]);
    expect(parallelModeSummary(s.settings)).toContain('試験ごとの標準順');
    expect(hasMultiRoundInTerms(s.settings)).toBe(false);

    const p1 = setParallelChoice(s.settings, '1');
    expect([...sectionMaterialRoles(targetSections(p1)[0], p1).values()]).toEqual([
      { kind: 'term', termNumber: 1, termCount: 4 },
      { kind: 'term', termNumber: 2, termCount: 4 },
      { kind: 'term', termNumber: 3, termCount: 4 },
      { kind: 'term', termNumber: 4, termCount: 4 },
    ]);
    expect(parallelModeSummary(p1)).toContain('上から1科目ずつ');
    expect(hasMultiRoundInTerms(p1)).toBe(true);

    const p2 = setParallelChoice(s.settings, '2');
    expect([...sectionMaterialRoles(targetSections(p2)[0], p2).values()]).toEqual([
      { kind: 'term', termNumber: 1, termCount: 2 },
      { kind: 'term', termNumber: 1, termCount: 2 },
      { kind: 'term', termNumber: 2, termCount: 2 },
      { kind: 'term', termNumber: 2, termCount: 2 },
    ]);
    expect(parallelModeSummary(p2)).toContain('上から2科目ずつ');
    expect(hasMultiRoundInTerms(p2)).toBe(true);

    // outsideTerms removes 'a' from terms and promotes 'b' and 'c' into Term 1
    const p2Outside = setMaterialOutsideTerms(p2, 'a', true);
    expect([...sectionMaterialRoles(targetSections(p2Outside)[0], p2Outside).values()]).toEqual([
      { kind: 'always-parallel' },
      { kind: 'term', termNumber: 1, termCount: 2 },
      { kind: 'term', termNumber: 1, termCount: 2 },
      { kind: 'term', termNumber: 2, termCount: 2 },
    ]);
    expect(hasMultiRoundInTerms(p2Outside)).toBe(false);

    const p3 = setParallelChoice(s.settings, '3');
    expect([...sectionMaterialRoles(targetSections(p3)[0], p3).values()]).toEqual([
      { kind: 'term', termNumber: 1, termCount: 2 },
      { kind: 'term', termNumber: 1, termCount: 2 },
      { kind: 'term', termNumber: 1, termCount: 2 },
      { kind: 'term', termNumber: 2, termCount: 2 },
    ]);

    const pAll = setParallelChoice(s.settings, 'all');
    expect([...sectionMaterialRoles(targetSections(pAll)[0], pAll).values()]).toEqual([
      { kind: 'all-parallel' },
      { kind: 'all-parallel' },
      { kind: 'all-parallel' },
      { kind: 'all-parallel' },
    ]);
    expect(parallelModeSummary(pAll)).toContain('すべての教材を最初から並行');
    expect(hasMultiRoundInTerms(pAll)).toBe(false);
  });

  it('多科目・複数周回の長期計画でも1科目ずつ〜すべて並行のsimulateArrangementが未配置なく高速に完了する', () => {
    const s = initialState();
    s.settings.exams = [
      {
        id: 'e1',
        name: '司法試験',
        start: baseDate,
        target: addDays(baseDate, 210),
        priority: 2,
        color: '#287569',
        reviewDays: 14,
      },
    ];
    s.settings.materials = Array.from({ length: 8 }, (_, i) => ({
      id: `m${i}`,
      examId: 'e1',
      name: `科目${i + 1}`,
      total: 100,
      order: i + 1,
      rounds: [
        { completed: 0, minutes: 20 },
        { completed: 0, minutes: 15 },
        { completed: 0, minutes: 10 },
      ],
    }));
    s.settings.windows = [
      {
        id: 'study',
        name: '学習',
        kind: 'study',
        from: baseDate,
        to: addDays(baseDate, 220),
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        start: 540,
        end: 900,
      },
    ];
    s.plan = generatePlan(s, baseDate);
    const ctx: PlanningContext = {
      date: baseDate,
      minute: 540,
      timestamp: `${baseDate}T09:00:00.000Z`,
      idPrefix: 'perf',
    };

    for (const choice of ['1', '2', '3', 'all'] as const) {
      const candidate = setParallelChoice(s.settings, choice);
      const t0 = performance.now();
      const sim = simulateArrangement(s, candidate, ctx);
      const elapsed = performance.now() - t0;
      expect(sim.ok).toBe(true);
      expect(sim.shortfalls).toEqual([]);
      expect(sim.plan!.sessions.length).toBeGreaterThan(0);
      expect(elapsed).toBeLessThan(500);
    }
  });
});
