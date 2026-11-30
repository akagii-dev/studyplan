import type { ReactNode } from 'react';
import {
  AppState,
  Exam,
  Exception,
  Material,
  ScheduleAnswer,
  ScheduleKind,
  WindowRule,
  addDays,
  examColors,
  today,
  uid,
} from '../../domain/model';
import type { Props } from '../common';
export type Step =
  | 'exam.name'
  | 'exam.target'
  | 'exam.start'
  | 'exam.priority'
  | 'exam.color'
  | 'exam.review'
  | 'exam.reviewDays'
  | 'exam.done'
  | 'window.period'
  | 'window.days'
  | 'window.time'
  | 'window.done'
  | 'class.ask'
  | 'class.period'
  | 'class.times'
  | 'class.grid'
  | 'busy.ask'
  | 'busy.name'
  | 'busy.period'
  | 'busy.days'
  | 'busy.time'
  | 'busy.done'
  | 'exception.ask'
  | 'exception.date'
  | 'exception.kind'
  | 'exception.time'
  | 'exception.done'
  | 'meals'
  | 'outside.sleep'
  | 'outside.bath'
  | 'focus.total'
  | 'focus.block'
  | 'focus.rest'
  | 'material.exam'
  | 'material.name'
  | 'material.total'
  | 'material.rounds'
  | 'material.completed'
  | 'material.minutes'
  | 'material.custom'
  | 'material.roundMinutes'
  | 'material.order'
  | 'material.done'
  | 'buffer'
  | 'addition.saved'
  | 'edit.saved'
  | 'finish';
export interface Wizard {
  editScope?:
    | 'exam'
    | 'material'
    | 'window'
    | 'class'
    | 'busy'
    | 'exception'
    | 'meals'
    | 'outside'
    | 'focus'
    | 'buffer';
  step: Step;
  trail: { step: Step; roundIndex: number }[];
  exam: Exam;
  window: WindowRule;
  exception: Exception;
  material: Material;
  roundIndex: number;
  classEditingPeriod?: { from: string; to: string };
  classFrom: string;
  classTo: string;
}
export const newExam = (): Exam => ({
  id: uid(),
  name: '',
  start: today(),
  target: addDays(today(), 90),
  priority: 2,
  color: examColors[0].value,
  reviewDays: 0,
});
export const newWindow = (kind: WindowRule['kind'] = 'study'): WindowRule => ({
  id: uid(),
  kind,
  name: kind === 'study' ? '学習可能枠' : '定期予定',
  from: today(),
  to: addDays(today(), 180),
  weekdays: [1, 2, 3, 4, 5],
  start: 1080,
  end: 1260,
});
export const newMaterial = (examId: string): Material => ({
  id: uid(),
  examId,
  name: '',
  total: 100,
  order: 1,
  rounds: [{ completed: 0, minutes: 2 }],
});
export type Addition = 'addExam' | 'addMaterial';
export function initialWizard(state: AppState, mode?: Addition, examId?: string): Wizard {
  return {
    step: mode === 'addMaterial' && state.settings.exams.length !== 1 ? 'material.exam' :
      mode === 'addMaterial' ? 'material.name' : 'exam.name',
    trail: [],
    exam: mode ? newExam() : (state.settings.exams[0] ?? newExam()),
    window: newWindow(),
    exception: { id: uid(), name: '勉強できない予定', date: today(), start: 0, end: 1440 },
    material: mode
      ? newMaterial(examId ?? state.settings.exams[0]?.id ?? '')
      : (state.settings.materials[0] ?? newMaterial(state.settings.exams[0]?.id ?? '')),
    roundIndex: 0,
    classFrom: today(),
    classTo: addDays(today(), 90),
  };
}
export function beginAddition(state: AppState, mode: Addition, examId?: string): AppState {
  const existing = state.draft[mode] as Wizard | undefined;
  if (existing && existing.step !== 'addition.saved') return state;
  return { ...state, draft: { ...state.draft, [mode]: initialWizard(state, mode, examId) } };
}
type GuidedSetupProps = Props & {
  onGenerate: () => void;
  mode?: Addition;
  onClose?: () => void;
  onAddMaterial?: (id: string) => void;
  onReview?: () => void;
  onConfigure?: (kind: string) => void;
};
export type QuestionView = { title: string; content: ReactNode; valid: boolean };
export type StepContext = GuidedSetupProps & {
  onEditItems: () => void;
  w: Wizard;
  exam: (p: Partial<Exam>) => void;
  win: (p: Partial<WindowRule>) => void;
  mat: (p: Partial<Material>) => void;
  patch: (p: Partial<Wizard>) => void;
  go: (s: Step, p?: Partial<Wizard>) => void;
  choice: (label: string, selected: boolean, action: () => void) => ReactNode;
  setting: (key: 'focus' | 'block' | 'rest' | 'buffer', value: number) => void;
  saveAndGo: (
    kind: 'exam' | 'window' | 'material' | 'exception',
    next: Step,
    partial?: Partial<Wizard>,
  ) => Promise<void>;
  answerAndGo: (kind: ScheduleKind, answer: ScheduleAnswer, step: Step) => void;
  editTimes: boolean;
  setEditTimes: (v: boolean) => void;
  otherBuffer: boolean;
  setOtherBuffer: (v: boolean) => void;
  savingItem: boolean;
  materialDraftPending: boolean;
};
