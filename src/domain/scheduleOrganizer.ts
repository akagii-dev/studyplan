import {
  addDays,
  AppState,
  Exam,
  Material,
  Plan,
  remaining,
  Session,
  Settings,
} from './model';
import { materialUnit } from './calendarQuantity';
import { nonComparisonSessions } from './planDisplay';
import type { PlanningContext } from './planner/context';
import { proposeSettings } from './planner/proposal';
import { validateSettings } from './planner/validation';
import { validateRevisedSettings } from './revision';
import { requirePlanningInputs } from './setupIssues';
import { parallelMaterialLimit } from './terms';

export type ParallelChoice = '1' | '2' | '3' | 'all';

export interface ParallelChoiceOption {
  id: ParallelChoice;
  label: string;
}

export interface TargetSection {
  target: string;
  label: string;
  exams: Exam[];
  materials: Material[];
}

export interface OrganizerMaterialAverage {
  materialId: string;
  examId: string;
  name: string;
  unit: string;
  studyDays: number;
  totalCount: number;
  averagePerDay: number;
  firstDate: string | null;
  lastDate: string | null;
  todayOnlyCount: number;
  remainingCount: number;
}

export interface OrganizerOverallAverage {
  activeDays: number;
  averageCountPerDay: number;
  averageMinutesPerDay: number;
  unit: string;
}

export interface OrganizerSectionSummary {
  target: string;
  shortfallCount: number;
}

export interface OrganizerSimulation {
  ok: boolean;
  errors: string[];
  plan: Plan | null;
  from: string;
  unreported: string[];
  conflicts: string[];
  shortfalls: Plan['shortfalls'];
  sectionSummaries: OrganizerSectionSummary[];
  materialAverages: OrganizerMaterialAverage[];
  overallAverage: OrganizerOverallAverage;
}

/**
 * Partitions materials into sections by distinct `exam.target` date (ascending), preserving
 * global settings order after `material.order` so `terms.ts` and the UI match 1:1.
 */
export function targetSections(settings: Settings): TargetSection[] {
  const indexById = new Map(settings.materials.map((m, i) => [m.id, i]));
  const examsByTarget = new Map<string, Exam[]>();
  for (const exam of settings.exams) {
    const list = examsByTarget.get(exam.target);
    if (list) list.push(exam);
    else examsByTarget.set(exam.target, [exam]);
  }
  const sections: TargetSection[] = [];
  for (const target of [...examsByTarget.keys()].sort()) {
    const exams = examsByTarget.get(target)!;
    const examIds = new Set(exams.map((e) => e.id));
    const materials = settings.materials
      .filter((m) => examIds.has(m.examId))
      .sort((a, b) => a.order - b.order || indexById.get(a.id)! - indexById.get(b.id)!);
    if (!materials.length) continue;
    const names = [...new Set(exams.map((e) => e.name.trim()).filter(Boolean))];
    sections.push({
      target,
      label: names.length ? names.join('・') : '試験',
      exams,
      materials,
    });
  }
  return sections;
}

/** Distinct simultaneous-parallel options applicable to the largest target section. */
export function parallelCountOptions(settings: Settings): ParallelChoiceOption[] {
  const maxSize = Math.max(0, ...targetSections(settings).map((s) => s.materials.length));
  if (maxSize <= 1) return [];
  const options: ParallelChoiceOption[] = [{ id: '1', label: '1科目ずつ' }];
  if (maxSize >= 3) options.push({ id: '2', label: '2科目並行' });
  if (maxSize >= 4) options.push({ id: '3', label: '3科目並行' });
  options.push({ id: 'all', label: 'すべて並行' });
  return options;
}

/** Identifies which parallel preset matches the current settings, or `null` when custom. */
export function activeParallelChoice(settings: Settings): ParallelChoice | null {
  const sections = targetSections(settings);
  const maxSize = Math.max(0, ...sections.map((s) => s.materials.length));
  if (maxSize <= 1) return null;
  const limit = parallelMaterialLimit(settings);
  if (limit !== undefined) {
    if (limit === 1) return '1';
    if (limit === 2 && maxSize >= 3) return '2';
    if (limit === 3 && maxSize >= 4) return '3';
    if (limit >= maxSize) return 'all';
    return null;
  }
  if (sections.every((s) => s.exams.every((e) => s.materials.filter((m) => m.examId === e.id).length <= 1)))
    return 'all';
  if (sections.every((s) => s.exams.length === 1)) return '1';
  return null;
}

/** Applies a simultaneous-parallel choice (`1 | 2 | 3 | all`), normalizing `order` and neutralizing legacy priorities. */
export function setParallelChoice(settings: Settings, choice: ParallelChoice): Settings {
  const sections = targetSections(settings);
  const maxSize = Math.max(1, ...sections.map((s) => s.materials.length));
  const nextLimit = choice === 'all' ? Math.min(100, maxSize) : Number(choice);
  const rankMap = new Map<string, number>();
  for (const section of sections) {
    section.materials.forEach((m, index) => rankMap.set(m.id, index + 1));
  }
  return {
    ...settings,
    parallelMaterials: nextLimit,
    exams: settings.exams.map((e) => (e.priority === 2 ? e : { ...e, priority: 2 })),
    materials: settings.materials.map((m) => {
      const { priority: _oldPriority, outsideTerms, ...rest } = m;
      const next: Material = { ...rest, order: rankMap.get(m.id) ?? m.order };
      return choice !== 'all' && outsideTerms ? { ...next, outsideTerms: true } : next;
    }),
  };
}

/** Moves `materialId` to slot `targetIndex` (`0..section.materials.length`) inside its target-date section. */
export function reorderMaterialInSection(
  settings: Settings,
  materialId: string,
  targetIndex: number,
): Settings {
  const section = targetSections(settings).find((s) =>
    s.materials.some((m) => m.id === materialId),
  );
  if (!section) return settings;
  const fromIndex = section.materials.findIndex((m) => m.id === materialId);
  const clamped = Math.max(0, Math.min(targetIndex, section.materials.length));
  if (fromIndex < 0 || clamped === fromIndex || clamped === fromIndex + 1) return settings;
  const target = section.materials[fromIndex];
  const reordered = section.materials.filter((m) => m.id !== materialId);
  const insertAt = clamped > fromIndex ? clamped - 1 : clamped;
  reordered.splice(insertAt, 0, target);
  const rankMap = new Map(reordered.map((m, idx) => [m.id, idx + 1]));
  const sectionExamIds = new Set(section.exams.map((e) => e.id));
  return {
    ...settings,
    exams: settings.exams.map((e) =>
      sectionExamIds.has(e.id) && e.priority !== 2 ? { ...e, priority: 2 } : e,
    ),
    materials: settings.materials.map((m) => {
      const rank = rankMap.get(m.id);
      if (rank === undefined) return m;
      const { priority: _oldPriority, ...rest } = m;
      return { ...rest, order: rank };
    }),
  };
}

/** Moves `materialId` one step up or down inside its target-date section. */
export function moveMaterialInSection(
  settings: Settings,
  materialId: string,
  direction: 'up' | 'down',
): Settings {
  const section = targetSections(settings).find((s) =>
    s.materials.some((m) => m.id === materialId),
  );
  if (!section) return settings;
  const index = section.materials.findIndex((m) => m.id === materialId);
  if (index < 0) return settings;
  const targetIndex = direction === 'up' ? index - 1 : index + 2;
  if (targetIndex < 0 || targetIndex > section.materials.length) return settings;
  return reorderMaterialInSection(settings, materialId, targetIndex);
}

/** Toggles whether a material stays outside terms when a simultaneous limit is active. */
export function setMaterialOutsideTerms(
  settings: Settings,
  materialId: string,
  outside: boolean,
): Settings {
  return {
    ...settings,
    materials: settings.materials.map((m) => {
      if (m.id !== materialId) return m;
      const { outsideTerms: _old, ...material } = m;
      return outside ? { ...material, outsideTerms: true } : material;
    }),
  };
}

export type MaterialTermRole =
  | { kind: 'none' }
  | { kind: 'all-parallel' }
  | { kind: 'always-parallel' }
  | { kind: 'term'; termNumber: number; termCount: number };

/** Resolves each material's effective term / parallel badge within one target-date section. */
export function sectionMaterialRoles(
  section: TargetSection,
  settings: Settings,
): Map<string, MaterialTermRole> {
  const roles = new Map<string, MaterialTermRole>();
  const limit = parallelMaterialLimit(settings);
  if (limit === undefined) {
    for (const m of section.materials) roles.set(m.id, { kind: 'none' });
    return roles;
  }
  if (limit >= section.materials.length) {
    for (const m of section.materials) roles.set(m.id, { kind: 'all-parallel' });
    return roles;
  }
  const inTerm = section.materials.filter((m) => !m.outsideTerms);
  const termCount = Math.ceil(inTerm.length / limit);
  let inTermIndex = 0;
  for (const m of section.materials) {
    if (m.outsideTerms) {
      roles.set(m.id, { kind: 'always-parallel' });
    } else {
      roles.set(m.id, {
        kind: 'term',
        termNumber: Math.floor(inTermIndex / limit) + 1,
        termCount,
      });
      inTermIndex++;
    }
  }
  return roles;
}

/** Concise Japanese explanation of the active parallel/sequential allocation mode. */
export function parallelModeSummary(settings: Settings): string {
  const limit = parallelMaterialLimit(settings);
  if (limit === undefined) {
    return '試験ごとの標準順で進めます。「配分の設定」から並行する科目数を選べます。';
  }
  const maxSize = Math.max(0, ...targetSections(settings).map((s) => s.materials.length));
  if (limit >= maxSize) {
    return 'すべての教材を最初から並行して毎日配分します。上の教材ほど先に枠へ入ります。';
  }
  if (limit === 1) {
    return '上から1科目ずつ進めます（ターム1完了後にターム2へ）。';
  }
  return `上から${limit}科目ずつ同時に進めます（ターム1完了後にターム2へ）。`;
}

/** True when any sectioned term group contains a material with 2+ rounds. */
export function hasMultiRoundInTerms(settings: Settings): boolean {
  const limit = parallelMaterialLimit(settings);
  if (limit === undefined) return false;
  return targetSections(settings).some(
    (section) =>
      limit < section.materials.length &&
      section.materials.some((m) => !m.outsideTerms && m.rounds.length > 1),
  );
}

function summarizeStudySessions(studySessions: Session[]) {
  let count = 0;
  let minutes = 0;
  let firstDate: string | null = null;
  let lastDate: string | null = null;
  const days = new Set<string>();
  for (const s of studySessions) {
    count += s.count;
    minutes += s.end - s.start;
    days.add(s.date);
    if (!firstDate || s.date < firstDate) firstDate = s.date;
    if (!lastDate || s.date > lastDate) lastDate = s.date;
  }
  const activeDays = days.size;
  return {
    activeDays,
    count,
    minutes,
    averageCount: activeDays > 0 ? Math.round((count / activeDays) * 10) / 10 : 0,
    firstDate,
    lastDate,
  };
}

/** Purely simulates a candidate reorganization without mutating `state` or saving anything. */
export function simulateArrangement(
  state: AppState,
  candidate: Settings,
  context: PlanningContext,
): OrganizerSimulation {
  const effectiveFrom = [context.date, state.plan?.allocationStart ?? ''].sort().at(-1)!;
  const notBefore = effectiveFrom === context.date ? context.minute : 0;
  const fail = (errors: string[]): OrganizerSimulation => ({
    ok: false,
    errors,
    plan: null,
    from: effectiveFrom,
    unreported: [],
    conflicts: [],
    shortfalls: [],
    sectionSummaries: [],
    materialAverages: [],
    overallAverage: {
      activeDays: 0,
      averageCountPerDay: 0,
      averageMinutesPerDay: 0,
      unit: '',
    },
  });

  const validationErrors = validateSettings(candidate);
  if (validationErrors.length) return fail(validationErrors);
  try {
    requirePlanningInputs(candidate, effectiveFrom);
    validateRevisedSettings(state, candidate, effectiveFrom, notBefore);
  } catch (error) {
    return fail([error instanceof Error ? error.message : String(error)]);
  }

  let proposed: AppState;
  try {
    proposed = proposeSettings(state, candidate, effectiveFrom, context);
  } catch (error) {
    return fail([error instanceof Error ? error.message : String(error)]);
  }

  const plan = proposed.proposal!.plan;
  const sessions = nonComparisonSessions(plan);
  const sections = targetSections(candidate);

  const todaySessions =
    effectiveFrom === context.date
      ? sessions.filter(
          (s) => s.date === context.date && s.start >= notBefore && (s.kind === 'review' || s.count > 0),
        )
      : [];

  const previewStart = effectiveFrom === context.date ? addDays(context.date, 1) : effectiveFrom;

  const sectionSummaries: OrganizerSectionSummary[] = sections.map((section) => {
    const matIds = new Set(section.materials.map((m) => m.id));
    const shortfallCount = plan.shortfalls.filter((sf) => matIds.has(sf.materialId)).length;
    return {
      target: section.target,
      shortfallCount,
    };
  });

  const candidateState: AppState = { ...state, settings: candidate };
  const futureStudySessions = sessions.filter(
    (s) => s.kind === 'study' && s.count > 0 && s.date >= previewStart,
  );
  const materialAverages: OrganizerMaterialAverage[] = sections.flatMap((section) =>
    section.materials.map((m) => {
      const stats = summarizeStudySessions(
        futureStudySessions.filter((s) => s.materialId === m.id),
      );
      const todayOnlyCount =
        stats.activeDays === 0 && effectiveFrom === context.date
          ? todaySessions
              .filter((s) => s.kind === 'study' && s.count > 0 && s.materialId === m.id)
              .reduce((sum, s) => sum + s.count, 0)
          : 0;
      const remainingCount = m.rounds.reduce(
        (sum, _r, roundIndex) => sum + remaining(candidateState, m.id, roundIndex),
        0,
      );
      return {
        materialId: m.id,
        examId: m.examId,
        name: m.name,
        unit: materialUnit(m.unit),
        studyDays: stats.activeDays,
        totalCount: stats.count,
        averagePerDay: stats.averageCount,
        firstDate: stats.firstDate,
        lastDate: stats.lastDate,
        todayOnlyCount,
        remainingCount,
      };
    }),
  );

  const overallStats = summarizeStudySessions(futureStudySessions);
  const plannedMaterialIds = new Set(futureStudySessions.map((s) => s.materialId));
  const plannedUnits = new Set(
    candidate.materials
      .filter((m) => plannedMaterialIds.has(m.id))
      .map((m) => materialUnit(m.unit)),
  );
  const overallUnit = plannedUnits.size === 1 ? [...plannedUnits][0] : '';
  const overallAverage: OrganizerOverallAverage = {
    activeDays: overallStats.activeDays,
    averageCountPerDay: overallUnit ? overallStats.averageCount : 0,
    averageMinutesPerDay:
      overallStats.activeDays > 0
        ? Math.round(overallStats.minutes / overallStats.activeDays)
        : 0,
    unit: overallUnit,
  };

  return {
    ok: true,
    errors: [],
    plan,
    from: effectiveFrom,
    unreported: proposed.proposal!.unreported,
    conflicts: plan.conflicts,
    shortfalls: plan.shortfalls,
    sectionSummaries,
    materialAverages,
    overallAverage,
  };
}
