import { AppState, Material, Settings, remaining } from './model';

export interface WorkRef {
  materialId: string;
  round: number;
}
export interface TermItem {
  material: Material;
  round: number;
  left: number;
}
export interface StudyTerm {
  index: number;
  items: TermItem[];
}

/** A positive integer enables terms. Omitted keeps the original per-exam order. */
export function parallelMaterialLimit(settings: Pick<Settings, 'parallelMaterials'>) {
  const limit = settings.parallelMaterials;
  return Number.isInteger(limit) && limit! >= 1 ? limit! : undefined;
}

/** Materials kept outside terms are always studied in parallel with the current term. */
export const inTerms = (material: Material) => !material.outsideTerms;

/**
 * Term materials of one target-date cohort in configured order (then settings order),
 * partitioned into fixed-size terms. Isolating cohorts by `exam.target` ensures a later
 * exam never blocks an earlier-deadline exam.
 */
function termCohorts(settings: Settings, limit: number) {
  const targetOf = new Map(settings.exams.map((exam) => [exam.id, exam.target]));
  const cohortOrder = [...new Set(settings.exams.map((exam) => exam.target))].sort();
  const byCohort = new Map<string, { material: Material; index: number }[]>();
  settings.materials.forEach((material, index) => {
    if (!inTerms(material)) return;
    const cohort = targetOf.get(material.examId) ?? material.examId;
    const list = byCohort.get(cohort);
    if (list) list.push({ material, index });
    else byCohort.set(cohort, [{ material, index }]);
  });
  const orderedKeys = [...byCohort.keys()].sort((a, b) => {
    const ia = cohortOrder.indexOf(a);
    const ib = cohortOrder.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return orderedKeys.map((cohort) => {
    const sorted = byCohort
      .get(cohort)!
      .sort((a, b) => a.material.order - b.material.order || a.index - b.index)
      .map(({ material }) => material);
    const groups: Material[][] = [];
    for (let i = 0; i < sorted.length; i += limit) groups.push(sorted.slice(i, i + limit));
    return { cohort, groups };
  });
}

/** Material groups of one round cycle across target cohorts, for settings preview. Empty when terms are off. */
export function materialTermGroups(settings: Settings) {
  const limit = parallelMaterialLimit(settings);
  return limit ? termCohorts(settings, limit).flatMap((entry) => entry.groups) : [];
}

/**
 * Cohort + term rank of each material round. Rounds are term-major within each cohort:
 * group 1 round 1, group 2 round 1, …, group 1 round 2, ….
 */
function termIndexes(settings: Settings) {
  const limit = parallelMaterialLimit(settings);
  if (!limit) return undefined;
  const cohorts = termCohorts(settings, limit);
  // Material id → cohort key, within-cohort precedence rank per round, and global display term index.
  const indexes = new Map<string, { cohort: string; rank: number[]; display: number[] }>();
  let displayOffset = 0;
  for (const { cohort, groups } of cohorts) {
    let maxRounds = 0;
    for (const group of groups)
      for (const material of group) maxRounds = Math.max(maxRounds, material.rounds.length);
    groups.forEach((group, g) =>
      group.forEach((material) =>
        indexes.set(material.id, {
          cohort,
          rank: material.rounds.map((_, round) => round * groups.length + g),
          display: material.rounds.map((_, round) => displayOffset + round * groups.length + g),
        }),
      ),
    );
    displayOffset += maxRounds * groups.length;
  }
  return indexes;
}

/**
 * Shared precedence used by planning, adjustment and fixed-order checks.
 * With terms, every round of an earlier term precedes every round of a later term
 * within the same exam target date, and a material outside terms only keeps the order of its own rounds.
 * Without terms, the original rule applies within one exam.
 */
const precedenceCache = new WeakMap<Settings, (a: WorkRef, b: WorkRef) => boolean>();
export function workPrecedence(settings: Settings) {
  const cached = precedenceCache.get(settings);
  if (cached) return cached;
  const precedes = createWorkPrecedence(settings);
  precedenceCache.set(settings, precedes);
  return precedes;
}
function createWorkPrecedence(settings: Settings) {
  const indexes = termIndexes(settings);
  const materials = new Map(settings.materials.map((material) => [material.id, material]));
  return (a: WorkRef, b: WorkRef) => {
    if (indexes) {
      const ia = indexes.get(a.materialId);
      const ib = indexes.get(b.materialId);
      const ta = ia?.rank[a.round];
      const tb = ib?.rank[b.round];
      if (ia && ib && ia.cohort === ib.cohort && ta !== undefined && tb !== undefined) return ta < tb;
      return a.materialId === b.materialId && a.round < b.round;
    }
    const ma = materials.get(a.materialId);
    const mb = materials.get(b.materialId);
    return (
      !!ma &&
      !!mb &&
      ma.examId === mb.examId &&
      (ma.order < mb.order ||
        (ma.order === mb.order && (ma.id < mb.id || (ma.id === mb.id && a.round < b.round))))
    );
  };
}

/** Terms in order, with the remaining quantity of each material round from records. */
export function studyTerms(state: AppState): StudyTerm[] {
  const { settings } = state;
  const indexes = termIndexes(settings);
  if (!indexes) return [];
  const terms = new Map<number, TermItem[]>();
  for (const material of settings.materials.filter(inTerms))
    material.rounds.forEach((_, round) => {
      const index = indexes.get(material.id)!.display[round];
      terms.set(index, [
        ...(terms.get(index) ?? []),
        { material, round, left: remaining(state, material.id, round) },
      ]);
    });
  return [...terms].sort(([a], [b]) => a - b).map(([index, items]) => ({ index, items }));
}

/** The first round with remaining work of each material outside terms. */
export function parallelItems(state: AppState): TermItem[] {
  if (!parallelMaterialLimit(state.settings)) return [];
  return state.settings.materials.filter((material) => !inTerms(material)).flatMap((material) => {
    const round = material.rounds.findIndex((_, i) => remaining(state, material.id, i) > 0);
    return round < 0 ? [] : [{ material, round, left: remaining(state, material.id, round) }];
  });
}

/** The first term with remaining work is current; the next unfinished term follows it. */
export function currentTerms(state: AppState) {
  const open = studyTerms(state).filter((term) => term.items.some((item) => item.left > 0));
  return { current: open[0], next: open[1], parallel: parallelItems(state) };
}

export const termItemLabel = (item: TermItem) =>
  item.material.rounds.length > 1
    ? `${item.material.name}（${item.round + 1}周目）`
    : item.material.name;
