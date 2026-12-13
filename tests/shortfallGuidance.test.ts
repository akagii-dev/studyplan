import { describe, expect, it } from 'vitest';
import { summarizeShortfalls } from '../src/domain/shortfallGuidance';

describe('未配置の対処ガイド要約', () => {
  it('空配列のときは空文字を返す', () => {
    expect(summarizeShortfalls([])).toBe('');
  });

  it('連鎖的な先行教材未完了だけでなく根本原因を優先して1行の対処を示す', () => {
    expect(
      summarizeShortfalls([
        {
          reason: '先行する「実務基礎科目」1周目が未完了のため、2027-03-30までに配分できません。',
        },
        {
          reason: '2027-03-30までに75分が未配置です。残る空き枠は12178分、1問に25分必要です。',
        },
      ]),
    ).toBe('学習枠を増やすか、余裕率・教材量を見直してください。');
  });

  it('学習枠なし・期限・連続時間・週上限・固定予定の各種原因に端的な対処を返す', () => {
    expect(summarizeShortfalls([{ reason: '2027-03-30までの学習可能枠がありません。' }])).toBe(
      '勉強できる時間枠を追加してください。',
    );
    expect(
      summarizeShortfalls([
        { reason: '2027-03-30までが学習期限ですが、再配分の対象日に学習できる日がありません。' },
      ]),
    ).toBe('目標日か開始日を見直してください。');
    expect(
      summarizeShortfalls([{ reason: '1問に必要な60分の連続学習枠が2027-03-30までにありません。' }]),
    ).toBe('連続学習時間か1問あたりの時間を見直してください。');
    expect(
      summarizeShortfalls([
        { reason: '2027-03-30までの週の割当上限に、1問分の30分を入れる空きがありません。' },
      ]),
    ).toBe('余裕率を下げるか、学習枠を増やしてください。');
    expect(
      summarizeShortfalls([
        { reason: '2027-03-30までの空き枠はありますが、後続の予定より前に置ける枠が足りず、30分が未配置です。' },
      ]),
    ).toBe('固定予定を見直すか、計画を仕切り直してください。');
    expect(
      summarizeShortfalls([
        { reason: '先行する「民法」1周目が未完了のため、2027-03-30までに配分できません。' },
      ]),
    ).toBe('先行教材の順や学習枠を見直してください。');
  });
});
