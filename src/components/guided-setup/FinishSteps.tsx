import { ArrowRight } from 'lucide-react';
import { ReactNode } from 'react';
import { setupIssues } from '../../domain/setupIssues';
import { MealSetup } from '../Meals';
import { RegistrationStatus } from '../RegistrationStatus';
import { SetupImpact } from '../SetupImpact';
import { BufferSelector, PresetNumberField } from '../setup/fields';
import { QuestionView, StepContext, newWindow } from './model';
import { answerSummary, statusBox } from '../ui';

export function FinishSteps(ctx: StepContext): QuestionView | undefined {
  const {
    w,
    state,
    mode,
    go,
    choice,
    setting,
    otherBuffer,
    setOtherBuffer,
    materialDraftPending,
    onGenerate,
    onClose,
    onAddMaterial,
    onReview,
    onConfigure,
  } = ctx;
  let title: string,
    content: ReactNode,
    valid = true;
  switch (w.step) {
    case 'edit.saved':
      title = '選んだ項目の修正が完了しました';
      content = (
        <>
          {state.plan && (
            <div className={statusBox}>
              <h3>計画に未反映</h3>
              <p>確定した変更は保存済みです。計画案を確認してから計画を更新します。</p>
            </div>
          )}
          <div className="actions">
            <button className="primary" onClick={onGenerate}>
              この変更を含めて計画を見直す
            </button>
            <button onClick={ctx.onEditItems}>
              別の項目を修正する
            </button>
          </div>
        </>
      );
      break;
    case 'addition.saved':
      title = `${mode === 'addExam' ? w.exam.name : w.material.name}を登録しました`;
      content = (
        <>
          {mode === 'addExam' && (
            <div className="actions">
              <button className="primary" onClick={() => onAddMaterial?.(w.exam.id)}>
                {materialDraftPending ? '入力途中の教材の追加を再開' : 'この試験の教材を追加'}
              </button>
            </div>
          )}
          {mode === 'addExam' && !state.settings.materials.some((m) => m.examId === w.exam.id) && (
            <p className="hint">この試験の学習予定は教材を追加してから作成できます。</p>
          )}
          <RegistrationStatus
            state={state}
            onGenerate={onGenerate}
            onReview={onReview!}
            onConfigure={onConfigure!}
          />
          <button onClick={onClose}>一覧へ戻る</button>
        </>
      );
      break;
    case 'buffer':
      title = 'どのくらい余裕を残しますか？';
      content = (
        <>
          <p>週全体（月〜日）の割当上限に適用します。日ごとの余裕時間は予約しません。</p>
          <BufferSelector
            buffer={state.settings.buffer}
            other={otherBuffer}
            onOther={setOtherBuffer}
            onBuffer={(b) => setting('buffer', b)}
            choice={choice}
          />
          <p className="hint">20%は初期値です。自由に変更できます。</p>
        </>
      );
      valid = state.settings.buffer >= 0 && state.settings.buffer < 1;
      break;
    case 'finish':
      title = '設定の確認';
      content = (
        <>
          <div className={answerSummary}>
            <p>
              試験 <b>{state.settings.exams.length}件</b> · 教材{' '}
              <b>{state.settings.materials.length}件</b>
            </p>
            <p>
              連続で最長 {state.settings.block}分 → 休憩 {state.settings.rest}分 → 勉強 · 余裕率{' '}
              {Math.round(state.settings.buffer * 100)}%
            </p>
          </div>
          <SetupImpact
            settings={state.settings}
            onConfigureStudy={(gap) =>
              go('window.period', {
                window: { ...newWindow(), from: gap.from, to: gap.to },
              })
            }
            onConfigure={(kind) =>
              go(kind === 'class' ? 'class.ask' : kind === 'busy' ? 'busy.ask' : 'exception.ask')
            }
          />
          <button
            data-submit
            className="primary w-full"
            onClick={onGenerate}
            disabled={setupIssues(state.settings).some((i) => i.severity === 'error')}
          >
            計画案を作成する
            <ArrowRight size={17} />
          </button>
        </>
      );
      break;
    default:
      return undefined;
  }
  return { title, content, valid };
}

export function FocusSteps(ctx: StepContext): QuestionView | undefined {
  const { w, state, update, go, choice, setting } = ctx;
  let title: string,
    content: ReactNode,
    valid = true;
  switch (w.step) {
    case 'focus.total': // Continue older in-progress setup at the new meal questions.
    case 'meals':
      title = '食事の時間も確保しましょう';
      content = <MealSetup state={state} update={update} onDone={() => go('focus.block')} />;
      break;
    case 'outside.sleep': // Older drafts may still be on the removed life-time questions.
    case 'outside.bath':
    case 'focus.block':
      title = '最長で何分続けて勉強できますか？';
      content = (
        <PresetNumberField
          presets={[25, 50, 60]}
          suffix="分"
          value={state.settings.block}
          onChange={(n) => setting('block', n)}
          choice={choice}
          label="連続で勉強できる最長時間（分）"
          min={1}
          max={1440}
        />
      );
      valid = state.settings.block > 0 && state.settings.block <= 1440;
      break;
    case 'focus.rest':
      title = '間に何分休憩しますか？';
      content = (
        <PresetNumberField
          presets={[5, 10, 15]}
          suffix="分"
          value={state.settings.rest}
          onChange={(n) => setting('rest', n)}
          choice={choice}
          label="ブロック間の休憩（分）"
          min={1}
          max={1440}
        />
      );
      valid = state.settings.rest >= 1 && state.settings.rest <= 1440;
      break;

    default:
      return undefined;
  }
  return { title, content, valid };
}
