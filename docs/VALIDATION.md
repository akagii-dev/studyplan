# 動作確認記録

各版の検証の要点と、まだ確認できていないことを残す。v0.11.1以前の記録はGitの履歴（`git log -p -- docs/VALIDATION.md`）を参照。

## 検証の方法

- `pnpm verify`：lint・型検査・単体テスト・通常ビルド。
- `pnpm verify:ui`：デモをビルドし、隔離ブラウザーで画面横断テストとカレンダー部品テストを行う（Windowsでは`PLAYWRIGHT_CHANNEL=msedge`）。SQLiteや保存ダイアログの実機試験の代わりにはならない。
- `pnpm test:ui`：Windows/Tauriの実機テスト。専用SQLite（`.test-data/`）だけを使う。既定はウィンドウを画面外で動かすバックグラウンド実行（表示するときは`STUDYPLAN_TEST_FOREGROUND=1`）。

## まだ確認できていないこと

- iPhone実機のSafari・ホーム画面、別の端末からのLAN接続。
- 配布インストーラーのインストール・起動（隔離したWindowsアカウントがないため）。
- スクリーンリーダーでの読み上げ。

## 各版の記録

### v2.18.0（2027-01-01）

- `deslop-ui` 基準の UI 点検（摺りガラス以外）と日本語・不足分（未配置）エラー全体の見直しを実施（`src/domain/planner/generate.ts`・`src/domain/progressAllocation.ts`・`src/domain/shortfallGuidance.ts`・`src/domain/setupIssues.ts`・`src/components/common.tsx`・`src/components/Toast.tsx`・`src/components/Replan.tsx`・`src/components/ProgressReceiptView.tsx`・`src/components/Calendar.tsx`・`src/components/CalendarDaySummary.tsx`・`src/components/GoogleCalendarSync.tsx`・`src/components/Backup.tsx`・`src/components/LanSharing.tsx`・`src/components/ResetSetup.tsx`・`src/components/Startup.tsx`・`src/components/SaveRecovery.tsx`・`src/components/GuidedRevision.tsx`・`src/components/setup/*`・`src/components/guided-setup/FinishSteps.tsx`・`src/fresh/*`・`src/app/App.tsx`・`src/app/navigation.ts`・`src/styles/base.css`）。
- `pnpm verify` 成功（`eslint . --max-warnings 0`・`tsc --noEmit`・`vitest run` 43ファイル・501件・`vite build`）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui` 成功（106件、広幅・狭幅・WCAG 2.2 AA 検査含む）。
- 未実施：Windows/Tauri ネイティブ WebView2 E2E（`pnpm test:ui`）、配布インストーラー（`StudyPlan-2.18.0-setup.exe`）の隔離アカウントでの起動・インストール試験、iPhone 実機の LAN 接続、スクリーンリーダーでの読み上げ。

### v2.17.0（2027-01-01）

- Google カレンダー同期の固まりとレート制限対策を実装（`src-tauri/src/google_calendar.rs`・`src-tauri/src/lib.rs`・`src/desktopGoogleCalendar.ts`・`src/components/GoogleCalendarSync.tsx`・`src/hooks/useCloseAfterSave.ts`・`src/hooks/usePersistentAppState.ts`・`src/app/App.tsx`）。OAuth 待機中の共通ロック保持を廃止し、ローカル状態読書きロックと同期ロックの分離、`google_calendar_cancel_auth` / `google_calendar_cancel_sync` による即時キャンセル、書込み間隔 0.2 秒以上のペーシング、レート制限時の指数バックオフ再試行（1・2・4・8 秒、最大 5 回）とエラー文改善、書込み件数に応じたタイムアウト延長、終了時同期オーバーレイ・同期ダイアログ・再認証ダイアログからの中断／「同期せずに終了」操作を追加。
- v2.16.1 以降の累積変更として、「今日」画面の通常行での予定超過同時相殺・記録済み追加分からの後付け相殺（`Plan.todayOffsetUsed`）、終了時同期の認証切れからの再認証、前面ダイアログ・通知の不透明化、カレンダー上部の試験凡例削除、設定の二重線解消、ローカルビルド自動版番号・`pnpm desktop:install`・`pnpm clean` を含む。
- `pnpm lan:assets` 成功、`cargo test` 成功（59件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）、`pnpm verify` 成功（`eslint . --max-warnings 0`・`tsc --noEmit`・`vitest run` 43ファイル・500件・`vite build`）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui` 成功（106件、認証・同期キャンセル・終了時オーバーレイ中止／同期せず終了・Axe WCAG 2.2 AA 検査含む）、`pnpm demo:smoke` 成功。
- `pnpm test:ui`（Windows/Tauri ネイティブ E2E）は 15 件中 13 件成功・2 件失敗。失敗 2 件はいずれも既存テストが最新 UI に追従していないもの（表示色 16 色期待と非表示の週間予定参照）で、今回の変更起因ではない。
- 未実施：実 Google アカウントでの手動同期確認、配布インストーラー（`StudyPlan-2.17.0-setup.exe`）の隔離アカウントでの起動・インストール試験、iPhone 実機の LAN 接続、スクリーンリーダーでの読み上げ。

### v2.16.1（2026-12-16）

- 「配分・組み替え」（`ScheduleOrganizer`）の HTML5 ネイティブ D&D をポインターイベント方式へ置き換え、`src-tauri/tauri.conf.json` へ `"dragDropEnabled": false` を追加して Windows デスクトップ版 WebView2 のドロップ干渉を解消。
- `generatePlan()`（`src/domain/planner/generate.ts`）の出力を変えずに事前索引・キャッシュ・単一バケットソート省略で高速化し、`ScheduleOrganizer` の試算を描画後非同期化（`計算中…` 表示）して科目並行選択時の引っかかりを解消。あわせて `sectionMaterialRoles()`・`parallelModeSummary()`・`hasMultiRoundInTerms()`（`src/domain/scheduleOrganizer.ts`）を追加し、一覧・右プレビューの役割バッジ（`ターム1`／`ターム2`…／`毎日並行`／`全並行`）とルール説明を表示。
- 通常調整成功時の「予定の変更を見る」開示を廃止し（確認が必要な未配置・競合・失敗時の開示は維持）、予定外学習の一部相殺通知・確認欄で対象教材名（同教材複数周回時は周回付き）を明示（`src/fresh/TodayWorkspace.tsx`・`src/fresh/HistoryWorkspace.tsx`・`src/components/Progress.tsx`・`src/components/ProgressReceiptView.tsx`・`src/domain/todayScheduleEdit.ts`・`src/fresh/TodaySchedulePage.tsx`）。
- `pnpm lan:assets` 成功、`cargo test` 成功（55件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）、`pnpm verify` 成功（`eslint . --max-warnings 0`・`tsc --noEmit`・`vitest run` 43ファイル・498件・`vite build`）、`pnpm verify:ui` 成功（Chromium 96件、ポインター D&D・役割バッジ・相殺教材名明示・Axe WCAG 2.2 AA 検査含む）、`pnpm demo:smoke` 成功。
- 未実施：Windows/Tauri ネイティブ WebView2 E2E（`pnpm test:ui`）、配布インストーラー（`StudyPlan-2.16.1-setup.exe`）の隔離アカウントでの起動・インストール試験、iPhone 実機の LAN 接続、スクリーンリーダーでの読み上げ。

### v2.16.0（2026-12-16）

- 「今日のスケジュール」の単一ブロック D&D の既定動作を順々スワップ化（上下双方で他予定を押し下げず順序入替・空き枠単独移動・`workPrecedence` 尊重）し、ドラッグ中のライブスワップ滞留ディレイ・非ドラッグ要素の順次 CSS トランジションディレイ・ドロップ先アウトラインを追加。さらに `Ctrl`+クリックによる複数選択と一括ドラッグ／インスペクタ／矢印キーでのまとめて移動を実装（`src/domain/todayScheduleEdit.ts`・`src/fresh/DuskTimeline.tsx`・`src/fresh/TodaySchedulePage.tsx`・単体テスト `tests/todayScheduleEdit.test.ts`・Web 契約 E2E `tests/web/now-schedule.spec.ts`）。
- 予定外の学習の追加（「今日のスケジュール」）および記録（「今日」画面）の双方で、学習時間の範囲内で他の当日予定を一部相殺できる機能（当日予定枠の短縮／削除＋減らした分を元の教材の残量として翌日以降へ自動繰越、両画面タイムライン連動・元戻し対応）を実装（`src/domain/todayScheduleEdit.ts`・`src/domain/planning.ts`・`src/hooks/useStudyRecord.ts`・`src/components/PartialOffsetPicker.tsx`・`src/components/StudyRecordForm.tsx`・`src/fresh/TodayWorkspace.tsx`・`src/fresh/TodaySchedulePage.tsx`）。
- `pnpm lan:assets` 成功、`cargo test` 成功（55件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）、`pnpm verify` 成功（`eslint . --max-warnings 0`・`tsc --noEmit`・`vitest run` 43ファイル・496件・`vite build`）、`pnpm verify:ui` 成功（Chromium 96件、順々スワップ・アニメーション遅延・Ctrl複数選択シフト・予定外追加/記録＋一部相殺の両画面連動・Axe WCAG 2.2 AA 検査含む）、`pnpm demo:smoke` 成功。
- 未実施：Windows/Tauri ネイティブ WebView2 E2E（`pnpm test:ui`）、配布インストーラー（`StudyPlan-2.16.0-setup.exe`）の隔離アカウントでの起動・インストール試験、iPhone 実機の LAN 接続、スクリーンリーダーでの読み上げ。

### v2.15.0（2026-12-16）

- 「今日」画面の「今日のスケジュール」ボタンを編集マークへ変更し、「今日のスケジュール」画面（`src/fresh/TodaySchedulePage.tsx`・`src/fresh/DuskTimeline.tsx`・`src/components/TimelineAllDay.tsx`・`src/domain/todayScheduleEdit.ts`）で1日のタイムラインのドラッグ＆ドロップ／矢印キー／時刻入力による移動と、勉強できない時間（`Settings.exceptions`）の追加・ドラッグ移動・上下伸縮・削除、衝突する後続予定の自動シフト（昼食・授業・連続学習上限と休憩・順序を保持、学習枠外や終日収まらない場合の再計画案内、ローカル元戻し）を実装（`src/domain/planDisplay.ts`・`src/domain/nowSchedule.ts`・`src/domain/remainingAllocation.ts` の関連拡張、単体テスト `tests/todayScheduleEdit.test.ts` 4件・Web 契約 E2E `tests/web/now-schedule.spec.ts` 追加を含む）。
- デスクトップ起動時の明暗ちらつき防止を補強するため、`src-tauri/src/lib.rs` へ保存済み・システム設定に応じた起動時初期 `background_color`（`set_window_appearance` 時の背景色同期含む）および初回描画前の `initialization_script` 注入を追加し、`src/fresh/displayTuning.ts` が注入済み初期テーマを優先適用するよう更新。
- `pnpm lan:assets` 成功、`cargo test` 成功（55件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）、`pnpm verify` 成功（`eslint . --max-warnings 0`・`tsc --noEmit`・`vitest run` 43ファイル・493件・`vite build`）、`pnpm verify:ui` 成功（Chromium 92件、編集操作・ドラッグシフト・リロード永続化・元戻し・Axe WCAG 2.2 AA 検査含む）、`pnpm demo:smoke` 成功。
- 未実施：Windows/Tauri ネイティブ WebView2 E2E（`pnpm test:ui`）、配布インストーラー（`StudyPlan-2.15.0-setup.exe`）の隔離アカウントでの起動・インストール試験、iPhone 実機の LAN 接続、スクリーンリーダーでの読み上げ。

### v2.14.0（2026-12-14）

- ゲームUI一式・画面スタイル切替UI・`@fontsource/montserrat` / `@fontsource/zen-kaku-gothic-new` を `archive/game-ui` ブランチへ退避のうえ `main` から廃止し、Fresh-UI（Dusk）へ一本化（旧データ・バックアップ互換項目 `uiStyle`・`rewards`・`screenTime`・`dayOffsets` と `settleRewards` 互換計算は維持）。
- Windows 11 最大化時のネイティブ閉じるボタン重なり不具合を解消するため、`transparent: true`（`src-tauri/tauri.conf.json`）および `DwmExtendFrameIntoClientArea(-1)` / `DWMSBT_TRANSIENTWINDOW` Acrylic（`src-tauri/src/lib.rs`）を廃止して通常の不透明ネイティブウィンドウ＋タイトルバー明暗追従（`DWMWA_USE_IMMERSIVE_DARK_MODE`）のみへ改め、すりガラス表現をアプリ内の光学フィールド＋Liquid Glass パネルへ統一（`src/fresh/displayTuning.ts`・`src/styles/tokens.css`）。
- `pnpm lan:assets` 成功（59ファイル）、`pnpm verify` 成功（`eslint . --max-warnings 0`・`tsc --noEmit`・`vitest run` 42ファイル・489件・`vite build`）、`pnpm verify:ui`（Chromium 90件・Edge 90件、旧 `uiStyle: 'game'` 読込互換検査・Axe WCAG 2.2 AA 検査含む）成功、`pnpm demo:smoke` 成功、`cargo test` 成功（53件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）。
- 未実施：Windows/Tauri ネイティブ WebView2 E2E（`pnpm test:ui`）、配布インストーラー（`StudyPlan-2.14.0-setup.exe`）の隔離アカウントでの起動・インストール試験、iPhone 実機の LAN 接続、スクリーンリーダーでの読み上げ。

### v2.12.0（2026-12-12）

- Fresh-UI の「コントラスト」（既定 90%）・「ガラスの不透明度」（既定 80%）スライダー、終了時 Google カレンダー同期の同時送信（最大 5 件）と利用量制限の再試行、エラー・未配置の右下通知（約 9 秒で消える、ホバー・フォーカス中は保持）を反映。デスクトップ（1280×800・ダーク）・狭幅（390×844・下部ドックの上に通知）・ゲーム UI の実画面を目視確認。
- ネイティブ E2E で、ウィンドウ背景を透過させると文字のコントラストが背後に左右される（Axe 2.08〜3.93）ことを検出。既定以上の不透明度ではウィンドウ背景を不透明に保つよう修正し、該当の LAN 試験は通過した。
- `pnpm lan:assets` 成功、`pnpm verify` 成功（`eslint --max-warnings 0`・`tsc --noEmit`・`vitest run` 41ファイル・485件・`vite build`）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui` 成功（88件）、`pnpm demo:smoke` 成功、`cargo test` 成功（50件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）。
- `pnpm test:ui`（ネイティブ E2E）は 15 件中 13 件成功・2 件失敗。失敗の 2 件はいずれも v2.11.0 の変更に試験が追従していないもので、今回の変更が原因ではない。1 件は試験色を 16 色と期待しているが、v2.11.0 で 24 色にした（`tests/desktop.e2e.ts:425`）。もう 1 件は上部ナビの「バックアップ」を開こうとするが、Fresh-UI の上部ナビにその項目がない（`tests/desktop.e2e.ts:1205`）。既存試験は依頼なく変更しない方針のため、そのまま残した。
- 未実施：実際の Google アカウントでの終了時同期、配布インストーラー（`StudyPlan-2.12.0-setup.exe`）の隔離アカウントでの起動・インストール試験、iPhone 実機の LAN 接続、スクリーンリーダーでの読み上げ。

### v2.11.0（2026-12-12）

- Fresh-UI（`data-ui="fresh"`）を Hallmark `Dusk` テーマ基準で 0 ベース全面再構築（`src/fresh/` 一式・`src/styles/tokens.css`・`src/styles/base.css`・`src/styles/components.css`・`@fontsource/wix-madefor-display` / `@fontsource/wix-madefor-text` 同梱）、Google カレンダー風コンパクトタイムライン（赤丸＋赤線の現在時刻ラインのみ、短時間連続ブロックの横並び分割、`NowScheduleBanner` 削除）と Google カレンダー 24 色試験パレット＋自動高コントラスト文字色 `contrastTextOn` を実装。あわせてカラーテーマ選択の廃止（表示モードのみへ整理）、「週間予定」ビューのコメントアウト廃止と「今後の予定」のカレンダー表示一本化（`src/components/PlanRestartDisclosure.tsx` 統合）、およびゲーム UI の複数選択トグル・時間割コマ・`<select>` の高コントラスト化を反映。
- Hallmark `sloplint.mjs`（`--scope app --genre modern-minimal`）は `src/fresh/*.tsx` および Fresh-UI CSS で 0 FAIL / 0 WARN。デスクトップ（1280×800・ダーク／ライト）・モバイル（390×844）・ゲーム UI の実画面スクリーンショットを目視検証済み。
- `pnpm lan:assets` 成功、`pnpm verify` 成功（`eslint --max-warnings 0` 0警告・`tsc --noEmit`・`vitest run` 41ファイル・484件・`vite build`）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui` 成功（88件、広幅・狭幅・タイムライン・24色パレット・カレンダー一本化・ゲームUI複数選択・Axe WCAG 検査含む）、`pnpm demo:smoke` 成功、`cargo test` 成功（49件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）。
- 未実施：Rust／SQLite 保存ロジックに変更なしのため Windows/Tauri ネイティブ E2E（`pnpm test:ui`）は `v2.7.0` 時点（15件・スキップ0件）を引き継ぎ、配布インストーラー（`StudyPlan-2.11.0-setup.exe`）の隔離アカウントでの起動・インストール試験、iPhone 実機の Safari・ホーム画面と他端末からの LAN 接続、スクリーンリーダーでの読み上げ。

### v2.10.0（2026-12-12、ThinkPad-E14）

- 現在時刻に連動した今日のスケジュール表示（`src/domain/nowSchedule.ts`・`src/components/NowScheduleBanner.tsx`・`src/app/AppShell.tsx`・`src/app/Dashboard.tsx`・`src/components/TodayRecorder.tsx`・`src/components/Calendar.tsx`）と、全テーマ・明暗（Fresh-UI／ゲーム UI × 朱・藍・若草）の約 20% 以上のハイコントラスト化および WCAG 重視ポリシーへの更新（`src/styles/tokens.css`・`src/components/ui.ts`・`CLAUDE.md`・`docs/SPEC.md`）、あわせて Hallmark・`better-*`・LLM UI Smells 基準に基づく装飾ピル・経過バー・カード内カード等の整理を実装。単体テスト `tests/nowSchedule.test.ts`（3件）およびブラウザ契約テスト `tests/web/now-schedule.spec.ts`（2件）を追加。
- `pnpm lan:assets` 成功、`pnpm verify` 成功（`eslint --max-warnings 0` 0警告・`tsc --noEmit`・`vitest run` 41ファイル・484件・`vite build`）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui` 成功（88件、広幅・狭幅・現在時刻連動状態遷移・Fresh／ゲームUI 明暗・Axe WCAG 検査含む）、`pnpm demo:smoke` 成功、`cargo test` 成功（49件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）。
- 未実施：Rust／SQLite 保存ロジックに変更なしのため Windows/Tauri ネイティブ E2E（`pnpm test:ui`）は `v2.7.0` 時点（15件・スキップ0件）を引き継ぎ、配布インストーラー（`StudyPlan-2.10.0-setup.exe`）の隔離アカウントでの起動・インストール試験、iPhone 実機の Safari・ホーム画面と他端末からの LAN 接続、スクリーンリーダーでの読み上げ。

### v2.9.0（2026-12-10、ThinkPad-E14）

- Hallmark 監査に基づき Google カレンダー同期 UI を再設計し、旧 Google タスク由来の 3 機能（「4日目以降の残量」「一覧をコピー」「変更内容を確認（dry-run）」）を削除（`src/components/GoogleCalendarSync.tsx`・`src/components/Calendar.tsx`・`src/app/App.tsx`・`src/styles/base.css`・`tests/web/google-calendar-sync.spec.ts`）。読み込み中スケルトン・読込失敗時再試行・初回設定・接続済みの 4 状態整理、同心円セグメント期間切替（`3日 / 7日 / 14日 / 30日`）、単一主操作「今すぐ同期」と 4 列同期結果、既定折りたたみの予定プレビュー・詳細設定・インラインリセット確認、`rem` 文字サイズ対応、Escape 閉じる時のフォーカス復帰修正、終了時同期エラーのネイティブ `<dialog>` 化およびカレンダーツールバーのボタン統一を実装。
- `pnpm lan:assets` 成功、`pnpm verify` 成功（`eslint --max-warnings 0` 0警告・`tsc --noEmit`・`vitest run` 40ファイル・481件・`vite build`）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui` 成功（84件、新規 `tests/web/google-calendar-sync.spec.ts` を含む広幅・狭幅・Fresh／ゲームUI・ライト／ダーク・200%文字拡大・Axe WCAG 2.2 AA 検査）、`pnpm demo:smoke` 成功、`cargo test` 成功（49件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）。
- 未実施：Rust／SQLite 保存ロジックに変更なしのため Windows/Tauri ネイティブ E2E（`pnpm test:ui`）は `v2.7.0` 時点（15件・スキップ0件）を引き継ぎ、配布インストーラー（`StudyPlan-2.9.0-setup.exe`）の隔離アカウントでの起動・インストール試験、実 Google アカウント／実ブラウザーでの OAuth・API 本番 E2E 試験（Tauri モック応答による Web 契約テストおよび既存 Rust 単体テストで代替検証）、iPhone 実機の Safari・ホーム画面と他端末からの LAN 接続、スクリーンリーダーでの読み上げ。

### v2.8.0（2026-12-10、B650M-PG-LIGHTN）

- Fresh-UI をゼロベース再設計（Quiet Editorial Workbench）し、桜井 UI 原則・Hallmark・`better-*` スキルの基準を反映（`src/styles/tokens.css`・`src/styles/base.css`・`src/styles/components.css`・`src/index.css`・`src/app/AppShell.tsx`・`src/app/Dashboard.tsx`・`src/app/Future.tsx`・`src/app/SettingsHub.tsx`・`src/components/TodayRecorder.tsx`・`src/components/Calendar.tsx`・`src/components/CalendarDaySummary.tsx`・`src/components/Progress.tsx`・`src/components/StudyNote.tsx`・`src/components/GoogleCalendarSync.tsx`・`src/components/common.tsx`）。2 層サーフェス、同心円角丸（`12px` / `8px` / `10px`+`6px`）、中央揃えコンテナ（通常 `1000px`／カレンダー `1240px`）、フラット固定ウェイトナビ、ダークモードのカード影廃止と純白・純黒排除、週間予定の今日左 `3px` アクセント線・日別合計問数・過去日トーン調整・教材名＋周回タグ＋試験カラー細バー統一・カレンダー切替時の今日初期選択を実装（ゲーム UI は維持）。
- `pnpm lan:assets` 成功、`pnpm verify` 成功（`eslint --max-warnings 0` 0警告・`tsc --noEmit`・`vitest run` 40ファイル・481件・`vite build`）、`pnpm verify:ui` 成功（80件、広幅・狭幅・ライト／ダーク・全3テーマ・Fresh／ゲームUI・200%拡大・文字間隔・Axe WCAG 2.2 AA 検査含む）、`pnpm demo:smoke` 成功、`cargo test` 成功（49件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）。
- 未実施：Rust／SQLite 保存ロジックに変更なしのため Windows/Tauri ネイティブ E2E（`pnpm test:ui`）は `v2.7.0` 時点（15件・スキップ0件）を引き継ぎ、配布インストーラー（`StudyPlan-2.8.0-setup.exe`）の隔離アカウントでの起動・インストール試験、iPhone 実機の Safari・ホーム画面と他端末からの LAN 接続、スクリーンリーダーでの読み上げ。

### v2.7.0（2026-12-09、B650M-PG-LIGHTN）

- Google タスク同期を Google Calendar API v3 片方向同期へ置き換え（`src/domain/googleCalendarSync.ts`・`src/desktopGoogleCalendar.ts`・`src-tauri/src/google_calendar.rs`・`src/components/GoogleCalendarSync.tsx`・`tests/googleCalendarSync.test.ts`）。専用サブカレンダーの保護（`primary` 変更禁止）、開始〜終了時刻付きセッション登録、完了時 `✓ ` 更新、`[studyplan:v2 key=...]` 管理タグ、`syncOnClose`、旧 `google-tasks/client_secret.json` 読取フォールバックを実装。
- Fresh-UI 全体の整頓・アクセシビリティ刷新（`--control-border` / `--busy-border` の 3:1 以上対比、`--backdrop` / `--shadow-*` トークン化、全画面角丸 2px・最小 12px 統一、700px 以下入力 `max(1rem, 16px)`、テーマ切替時トランジション抑止、`GoogleCalendarSync` のネイティブ `<dialog>`・単一スクロール・フラット階層・通信中進行バー・インライン確認）および桜井 UI 原則の応用（文字サイズ `textScale: 'standard' | 'large'` のモデル／バックアップスキーマ／Rust 境界対応、設定「表示」ライブプレビュー、集中時間プリセット、設定重みづけ、「今日」記録行最優先配置と Fresh-UI 全完了サマリー、スタイル切替待機短縮）を反映。全 7 本の Markdown 文書を同期。
- `pnpm lan:assets` 成功（261 files）、`pnpm verify` 成功（`eslint --max-warnings 0` 0警告・`tsc --noEmit`・`vitest run` 40ファイル・481件・`vite build`）、`pnpm verify:ui` 成功（80件、`textScale=large` 永続化・設定ライブプレビュー Axe WCAG 2.2 AA 検査含む）、`pnpm demo:smoke` 成功、`cargo test` 成功（49件、新規 Google カレンダーバックエンドテスト5件含む）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）、`cargo build` 成功、`pnpm test:ui` 成功（15件・スキップ0件）。
- 未実施：配布インストーラー（`StudyPlan-2.7.0-setup.exe`）の隔離アカウントでの起動・インストール試験、実 Google アカウント／実ブラウザーを使った本番環境での OAuth・API E2E 試験（ローカルモックサーバーおよびドメイン・Rust 単体テストで代替検証）、iPhone 実機の Safari・ホーム画面と他端末からの LAN 接続、スクリーンリーダーでの読み上げ。

### v2.6.2（2026-12-08、ThinkPad-E14）

- Google タスクのタイトルを「開始時刻＋教材名＋予定数」のみへ簡素化し、メモ欄を完全空欄に変更（`src/domain/googleTasksSync.ts`・`src/components/GoogleTasksSync.tsx`・`tests/googleTasksSync.test.ts`）。`taskId` ベースの同期追跡と旧 `[studyplan:v1/v2 ...]` マーカー読取互換を維持し、リセット確認ダイアログの案内文を更新。
- 版番号更新後の検証：`pnpm lan:assets` 成功、`pnpm verify` 成功（`eslint --max-warnings 0`・`tsc --noEmit`・`vitest run` 40ファイル・482件・`vite build`）、`pnpm demo:smoke` 成功、`cargo test` 成功（49件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）。UIレイアウト／Rust ロジック変更なしのため `PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`（80件）・`pnpm test:ui`（15件・スキップ0件）は `0e711ae` 時点を引き継ぎ。
- 未実施：配布インストーラーの隔離アカウントでの起動・インストール試験、実 Google アカウント／実ブラウザを使った本番環境での E2E UI 操作試験、iPhone 実機の Safari・ホーム画面と他端末からの LAN 接続、スクリーンリーダーでの読み上げ。

### v2.6.1（2026-12-08、ThinkPad-E14）

- Google タスク同期のメモ欄からタイトル重複行・「進捗」行・ラベルを削除し、`試験名 / N/M枠・計X問`（単一枠なら `試験名`）の 1 行補足＋末尾 `[studyplan:v2 ...]` タグへ簡素化（`src/domain/googleTasksSync.ts`・`tests/googleTasksSync.test.ts`）。
- 版番号更新後の検証：`pnpm lan:assets` 成功、`pnpm verify` 成功（`eslint --max-warnings 0`・`tsc --noEmit`・`vitest run` 40ファイル・482件・`vite build`）、`pnpm demo:smoke` 成功、`cargo test` 成功（49件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）。UI/Rust ロジック変更なしのため `PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`（80件）・`pnpm test:ui`（15件・スキップ0件）は `0e711ae` 時点を引き継ぎ。
- 未実施：配布インストーラーの隔離アカウントでの起動・インストール試験、実 Google アカウント／実ブラウザを使った本番環境での E2E UI 操作試験、iPhone 実機の Safari・ホーム画面と他端末からの LAN 接続、スクリーンリーダーでの読み上げ。

### v2.6.0（2026-12-08、ThinkPad-E14）

- Google タスク同期を既定 3 日分（`3日／7日／14日／30日`）かつ学習セッション単位（`[studyplan:v2 key=date|materialId|round|sN]`）へ刷新し、時間帯・内容明記のタイトル／メモ、2 パス進捗帰属（`assignSessionCredits`）による同日複数枠の順不同完了と手入力保護、v1 同期状態（`days: 14`・旧未完了タスク）からの自動移行に対応（`schemaVersion: 2`）。
- 同期ダイアログ（`GoogleTasksSync`）に日別調整余白表示、`days + 1` 日目以降の残量総量・未配置表示・内訳展開、転記用テキスト出力（`formatPlainTaskList`）と「一覧をコピー」を追加。
- 版番号更新後の検証：`pnpm lan:assets` 成功、`pnpm verify` 成功（`eslint --max-warnings 0`・`tsc --noEmit`・`vitest run` 40ファイル・482件・`vite build`）、`pnpm demo:smoke` 成功、`cargo test` 成功（49件）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）。コード本体最終変更（`0e711ae`）時点で `PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`（80件）・`cargo build`・`pnpm test:ui`（15件・スキップ0件）を通過。
- 未実施：版番号メタデータ変更後の `pnpm verify:ui` / `pnpm test:ui` 再実行（UI/ロジック変更なしのためコード変更コミット `0e711ae` 時点の結果を引き継ぎ）、配布インストーラーの隔離アカウントでの起動・インストール試験、実 Google アカウント／実ブラウザを使った本番環境での E2E UI 操作試験、iPhone 実機の Safari・ホーム画面と他端末からの LAN 接続、スクリーンリーダーでの読み上げ。

### v2.5.0（2026-12-08、ThinkPad-E14）

- Windows デスクトップ版のカレンダー画面ツールバーに「Googleタスク」ボタンと設定・同期ダイアログ（`GoogleTasksSync`）を追加し、Google Cloud OAuth 2.0（PKCE・デスクトップ アプリ JSON 取込）・直近予定プレビュー（7日／14日／30日）・ドライラン・手動双方向同期に対応（認証情報・同期状態は `%APPDATA%\jp.local.studyplan\google-tasks\` に分離保存し、旧トークン形式 `token.json` との読込互換を維持）。
- 同ダイアログに任意設定の「アプリ終了時に自動で同期する」（既定 OFF）を追加し、有効時は保存完了後に共有ランナー（`executeGoogleTasksSync`・20秒タイムアウト）で自動同期を実行し、失敗時（オフライン・7日失効等）は保存済みデータを保ったまま「同期せずに終了」「終了を中止して戻る」を選択可能にした。
- Google Tasks での完了チェックを StudyPlan の実績記録・翌日以降再配分へ反映し、同期由来の完了取消時は同期作成レコードのみを取消して手入力記録を保護する純粋ドメイン同期ロジック（`src/domain/googleTasksSync.ts`）と Rust バックエンド（`src-tauri/src/google_tasks.rs`）を実装。
- `pnpm lan:assets` 成功、`pnpm verify` 成功（`eslint --max-warnings 0`・`tsc --noEmit`・`vitest run` 40ファイル・481件・`vite build`）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui` 成功（80件）、`pnpm demo:smoke` 成功、`cargo test` 成功（49件、新規 Google Tasks バックエンドテスト5件含む）、`cargo clippy --all-targets -- -D warnings` 成功（0警告）、`cargo build` 成功、`pnpm test:ui` 成功（15件・スキップ0件・終了契約テスト2件を含む）。
- 未実施：配布インストーラーの隔離アカウントでの起動・インストール試験、実 Google アカウント／実ブラウザを使った本番環境での E2E UI 操作試験（OAuth・API 動作はローカルモック HTTP サーバーおよびドメイン単体テストで検証）、実 Google API を使ったアプリ終了時自動同期の UI E2E 試験（既存終了契約 E2E で未設定・無効時の非干渉と保存待機・失敗復旧を維持検証）、iPhone 実機の Safari・ホーム画面と他端末からの LAN 接続、スクリーンリーダーでの読み上げ。

### v2.4.0（2026-12-05、ThinkPad-E14）

- 設定に「配分・組み替え」画面を追加（ドラッグ＆ドロップおよびキーボード上下キーによる優先順位変更、右上歯車ボタンからの進め方選択「1科目ずつ／2科目並行／3科目並行／すべて並行」・「常に並行」切替、目標日別セクション分け、明日からの1日平均と開始・終了予定日の表示、1クリックでの計画更新）。
- 試験ごとの3段階優先度入力を廃止し、「配分・組み替え」の並び順を優先順位として扱うように変更（旧データの優先度設定は読込互換を維持）。同じ目標日の複数試験でタームを組む際の順序独立化と日次配分枠の共有、教材の試験間移動時の過去・開始済み・固定予定の`examId`同期、空試験削除ガードを実装。カレンダーの試験表示を淡い試験色背景へ、試験一覧カードを丸ドット表示へ整理。
- `pnpm lan:assets`成功、`pnpm verify`成功（39ファイル・476件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（80件）、`pnpm demo:smoke`成功、`cargo test`成功（44件）、`cargo clippy --all-targets -- -D warnings`成功、`cargo build`成功、`pnpm test:ui`成功（15件・スキップ0件）、`pnpm build`成功。
- 未実施：配布インストーラーの起動・インストール試験（隔離アカウント）、iPhone実機のSafari・ホーム画面と他端末からのLAN接続、スクリーンリーダーでの読み上げ。

### v2.3.0（2026-11-30、ThinkPad-E14）

- `backupSchema.json` の `$ref` / `$defs` 圧縮（14,103行→2,291行）と Rust 側の `#/$defs` 参照解決対応、廃止済みの 24 時間内訳（`DailyTime`・`OutsideTime`・区間名編集）と旧 `dailyWaterfill` 実行コードの削除（旧保存・バックアップ読込互換は維持）、設定 UI の共通入力部品化と小モジュール統合、`CLAUDE.md`・設計文書を更新。
- `pnpm lan:assets`成功、`pnpm verify`成功（471件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（78件）、`pnpm demo:smoke`成功、`cargo test`成功（44件）、`cargo clippy --all-targets -- -D warnings`成功、`pnpm test:ui`成功（15件・スキップ0件）。
- 未実施：配布インストーラーの起動・インストール試験（隔離アカウント）、iPhone実機のSafari・ホーム画面と他端末からのLAN接続、スクリーンリーダーでの読み上げ。

### v2.2.2（2026-11-30、ThinkPad-E14）

- 今日からの仕切り直しで先行枠に記録があるときの順序違反判定と未配置理由、明日以降からの仕切り直し後のスクリーンタイム過去日判定、全試験終了後の古い調整警告残留、記録日の暦日検査、記録送信時の入力フォーカス復帰、保存フックの外部更新誤検知とエラー表記、Rustストレージコマンドの`spawn_blocking`化・SQLite WAL上限設定・LAN定数時間比較、CI・スモーク試験・仕様書を整備し、廃止済みのCLIヘルパー残骸・旧前倒し反映コード・到達不能テスト・不要依存を削除。
- `pnpm verify`成功（491件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（78件）、`pnpm demo:smoke`成功、`cargo test`成功（43件）、`cargo clippy --all-targets -- -D warnings`成功、`pnpm test:ui`成功（15件・スキップ1件）。
- 未実施：配布インストーラーの起動・インストール試験（隔離アカウント）、iPhone実機のSafari・ホーム画面と他端末からのLAN接続、スクリーンリーダーでの読み上げ。

### v2.2.1（2026-11-21、ThinkPad-E14）

- 今日からの仕切り直しで、未完了の先行周回より前にある経過済みの後続周回の枠を残さないよう修正。
- `pnpm verify`成功（494件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（78件）。再現テストが修正前に失敗することを確認。
- 未実施：`cargo test`と`pnpm test:ui`（Rust・保存経路の変更なし）、デスクトップ版での目視、配布インストーラーの起動・インストール試験（隔離アカウント）。

### v2.2.0（2026-11-21、ThinkPad-E14）

- 周回数の一括変更、予定外の記録を追加分の相殺に使う変更（ゲームUI）、予定外の記録行の表示を「記録済み N問」に変更（#14）。
- `pnpm verify`成功（493件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（78件）。デモの実画面で一括変更の適用・メッセージ・狭幅表示を確認。予定外の記録による相殺は単体テスト（修正前に失敗することを確認）で確認。
- 未実施：`cargo test`と`pnpm test:ui`（Rust・保存経路の変更なし）、デスクトップ版での目視、配布インストーラーの起動・インストール試験（隔離アカウント）。

### v2.1.0（2026-11-12、ThinkPad-E14）

- 目標日を過ぎた試験の自動削除（教材・記録・予定・過去日の基準を含む。獲得済みのポイントは保持）、試験編集の表示色の丸のつぶれの修正、見出しの文言変更。
- `pnpm verify`成功（490件）、`PLAYWRIGHT_CHANNEL`未指定の`pnpm verify:ui`成功（78件）。デモの実画面で、表示色の丸が広幅・狭幅とも40×40pxの正円であること、見出しの文言、目標日を前日にした試験が読込時に教材・予定ごと消え、残る試験の今日の予定が表示されることを確認。
- 未実施：`cargo test`と`pnpm test:ui`（Rust・保存経路の変更なし）、デスクトップ版での目視、配布インストーラーの起動・インストール試験（隔離アカウント）。

### v2.0.0（2026-10-26、B650）

- ゲームUI版（v1.x）を統合。設定「画面のスタイル」でFresh-UI（既定）とゲームUIをロード画面を挟んで切り替え、ゲーム機能（ミッション・CLEAR札・ログインボーナス・報酬レベル・スクリーンタイム・相殺・獲得ポイント）はゲームUIの時だけ表示。UI強化は廃止。書体は別ファイルで出力（ビルドのCSSに`data:`の書体がないことを確認）。
- `pnpm verify`成功（486件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（78件、切替・保存・ゲーム機能の出し分け・ゲームUIのaxe・動きを減らす設定を含む）、`cargo test`成功（44件）、`pnpm test:ui`成功（15件・スキップ1件）。デモで切替の順序（幕を閉じる→保存・適用→開く）と選択欄のフォーカス保持を確認。
- 未実施：画面の目視（ブラウザーのペインが非表示でスクリーンショット不可）、デスクトップ版でのゲームUIの目視、配布インストーラーの起動・インストール試験（隔離アカウント）。

### v0.18.0（2026-10-26、B650）

- 使う場面が少なく重い機能の整理：過去分の一括調整・量をそろえる・最小削減・調整履歴、開発用CLIのLAN配信、週間レポート・ICS書き出し・表示密度・警告の非表示管理・チュートリアル、「過去日の学習を記録」の旧下書き移行を削除。旧形式の履歴（計算方式v3〜v12・進捗基準なしの計画）の互換は実データ（読み取りのみで確認）に必要なため残した。
- 試験を守る契約に絞った（試験行数は本番の77%→58%）。実機E2Eはネイティブ固有の15本だけを残し、画面の流れはWeb E2Eと単体試験で確かめる。
- `pnpm verify`成功（468件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（74件）、`cargo test`成功（44件）、`pnpm test:ui`成功（15件・スキップ1件＝区間名の編集の試験）。
- 未実施：配布インストーラーの起動・インストール試験（隔離アカウント）。

### v0.17.2（2026-10-24、B650）

- 設定以外の画面（今日・今後の予定・記録履歴・カレンダー・計画案）の補足説明文を削減。今日の記録欄の「今回解いた問題数」の表示、今日の詳細の量（「未報告 / 6問」）を学習予定の時刻の下へ移す変更、「時刻・通学の内訳を見る」のコメントアウト（復活手順は`DailyTime.tsx`と仕様書）、ターム未設定時のターム欄の非表示。
- `pnpm verify`成功（567件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）、`pnpm verify:lan`成功（34件・ホスト2件）。デモで記録欄・今日の詳細の表示を確認。
- 未実施：`pnpm test:ui`（文言と表示だけの変更で、デバッグ版の作り直しが必要なため。内訳欄を検査していた実機試験2本は`test.skip`）、配布インストーラーの起動・インストール試験（隔離アカウント）。

### v0.17.1（2026-10-19、B650）

- 今日から「計画を仕切り直す」と、今日の経過済みの予定を外して先へ送っていたため、記録していない教材が今日から消え、記録した教材も「完了」にならなかった（issue #12、v0系・v1系の実データで報告）。通常の再計画と同じく今日の予定を残し、未記録の分を今日に確保する形に変更（`Plan.keepsTodayBeforeStart`）。
- `pnpm verify`成功（567件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）、`pnpm verify:lan`成功（34件・ホスト2件）、`pnpm test:ui`成功（66件。初回は2件が一時的に失敗し、再実行で全件成功）。
- 配布インストーラーの起動・インストール試験は隔離アカウントで未実施。

### v0.17.0（正式版、2026-10-17）

- 試用版 v0.17.0-beta.1・beta.2 の内容（以下の4項目）をそのまま正式版にした。正式版としての追加の変更はない。PR #10のCI（verify）成功。

### 並行の教材を回り持ちで進める（2026-10-13、B650、計算方式14）

- 実データ（読み取りのみ）で、10/14の予備試験の4枠がすべて憲法になり、実務基礎科目は10/15、倒産法は10/19〜20まで置かれなかった。枠ごとに「残りの量が最も多い教材」を選んでいたため、量の多い教材が独占し、量の少ない教材ほど後回しになっていた。同じ試験の中では、その日の時間が少ない教材、次に教材全体の進み具合が遅れている教材を先にする形に変更。写しで10/14は憲法2・実務基礎2・倒産法1問、憲法は11〜12月に週33問前後で安定（変更前は12月に1日10問の詰め込み）、未配置なし。進み具合を周回ごとに数える案は、新しい周回が常に遅れ扱いになり憲法が止まったため不採用。
- `pnpm verify`成功（567件、回り持ちの単体テストを追加）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）、`pnpm verify:lan`成功（34件・ホスト2件）、`pnpm test:ui`成功（66件）。

### 優先度の高い試験の時間を先に確保する（2026-10-13、B650、計算方式14）

- 実データ（読み取りのみ）で、優先度「高い」の行政書士（11/8、復習7日）より「ふつう」の予備試験が10月中に1日1.5〜4時間を使い、行政書士の学習期限10/31に過去問題集132問（約9時間）の詰め込みが生じていた。日の時間を期限上必要な分のあと優先度の高い順に、各試験の期限まで均等な取り分で配る形に変更。写しで再計画すると10/31は71問、10/14〜10/31は1日40〜72問に均され、予備試験は残りの時間を使う（未配置なし）。同じ優先度どうしの配分は従来どおり。
- `pnpm verify`成功（566件、優先度の配分の単体テスト2件を追加）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）、`pnpm verify:lan`成功（34件・ホスト2件）、`pnpm test:ui`成功（66件）。

### 今日の途中で作り直しても今日の分を残す（2026-10-13、B650）

- 実データ（ユーザー提供のバックアップ、読み取りのみ）で、20:36に並行教材を倒産法から憲法へ切り替えて承認すると、今日の画面が「過去問題集 あと6問」だけになった。作り直した時刻より前の今日の枠を履歴扱いにし、未記録の分（過去問題集55・商法3・実務基礎1問）を明日以降へ配り直していたため。普段の「今日の未完了は日付が変わるまで今日の分」と食い違うので、今日の未記録分を今日に残し、計画の今日の基準にも含めるよう変更。写しで再計画すると今日は過去問題集65・商法3・実務基礎1問になり、各教材で「今日に残した分＋以後の配置＝残り」を確認。
- `pnpm verify`成功（564件、今日に残す単体テスト2件を追加し、旧約束を確かめていた1件を書き換え）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）、`pnpm verify:lan`成功（34件・ホスト2件）、`pnpm test:ui`成功（66件）。

### 画面の作り直し 試用版1（2026-10-13、B650、v0.17.0-beta.1、ブランチ claude/fresh-ui）

- 仕様書の画面作法に従わず、配色・共通部品・画面の枠をゼロから作り直した。温かみのある灰色と強調色1つ、主ボタンは灰色、角丸2px、見出しの色線・ナビのアイコン・完了マークを廃止し、横のメニューを上部の文字タブ（狭幅は下部）にした。補足文の灰色は色付きのカレンダーのマスでも4.5:1以上になる#605e58。狭幅で日付詳細が上部操作を覆う問題と、スクロールに追従する上部の帯が操作を隠す問題は、詳細欄の高さ45%・帯の追従なしで解消。
- `pnpm verify`成功（562件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）、`pnpm verify:lan`成功（34件・ホスト2件）、`pnpm test:ui`成功（66件）。横のメニュー・折りたたみ・テーマごとの主ボタン色・完了マークを前提にしたテストは、新しい約束に合わせて直した。デモで広幅・スマホ幅・ダークを撮影して確認。



### 計画案の確認画面を終了日だけに絞る（2026-10-11、B650、v0.16.0）

- 標準表示を教材ごとの「今の周回と最後の周回の終了日」と未配置量、承認・破棄の操作に絞り、理由・条件・影響・合計・日別配置などは閉じた「詳細」へ移した。承認を止める問題（競合・未報告・削減の確認など）はある場合だけ標準表示に出す。中身のない「更新できません」の枠は出さず、読み上げ用の一文だけにした。
- `pnpm verify`成功（563件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）。`pnpm test:ui`成功（66件）。詳細へ移した欄を確かめていた実機テストは、詳細を開く形・未配置を終了予定の行で確かめる形・更新ボタンの説明で理由を確かめる形に直した。デモで広幅・375px幅の表示と横溢れなしを確認。

### 完了行の記録欄の縦位置（2026-10-13、B650、v0.16.0）

- 完了した教材行で「追加で解いた問題数を記録」が「追加n問」より下にずれていた。閉じた記録フォームがフェード中も高さを占めていたことと、展開欄の共通の上余白が原因。閉じたフォームを配置から外し、余白を0にして中心を揃えた（デモの広幅で一致を計測）。`pnpm verify`・`verify:ui`（84＋2）・`test:ui`（66件）成功。

### 開閉と一覧の削減（2026-10-13、B650、v0.16.0）

- 開閉の中の開閉（予定調整の履歴の1件ごと、計画案詳細の日別配置）と、短い理由・影響の開閉（未配置の理由、設定の影響・期間と影響）をなくした。記録後の「予定の変更を見る」、計画案の詳細の差分・配置・全予定を教材・周回ごとの1行にまとめ、影響欄の日別行は外した。使われなくなった`mainDailyChanges`を削除。完了行の記録欄のずれの原因は展開欄の共通上余白で、フォームを配置から外す修正はフェード中に重なるため取り消した。
- `pnpm verify`成功（562件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）、`pnpm verify:lan`成功（34件・ホスト2件）、`pnpm test:ui`成功（65件＋修正後に再実行した1件）。デモで記録直後・記録後の変更・計画案と詳細を撮影して確認。

### 計画案の行を終わる日と1日平均に（2026-10-13、B650、v0.16.0）

- 計画案の教材行を「終わる日・1日平均」にし（周回が複数なら今と最後の周回の終了日）、上部の条件修正・復元・再計画・カレンダーへ戻るは案があるとき「詳細」へ移した。`pnpm verify`（562件）・`verify:ui`（84＋2）・`verify:lan`（34件・ホスト2件）・`test:ui`（66件）成功。デモで撮影して確認。

### コードの重複整理と再計算の削減（2026-10-11、B650、v0.15.0）

- 日付の妥当性チェック・優先度の表記・ローカル日付・時刻整形を共通の関数にまとめ、量をそろえる対象の判定を1つにした。計画案の変更抽出を集合で引き、今日の行・週の数量・残量の条件判定を1回だけ計算する。量をそろえる開始日の下限を、再配置の開始日（allocationStart）にそろえた。
- `pnpm verify`成功（563件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）。画面の分割読込は、画面移動直後の見出しへのフォーカスが遅れる危険に比べて効果が小さいため見送った。

### 計画計算の高速化・日曜の実機テスト・計算中の表示（2026-10-11、B650、v0.15.0）

- 計画生成・記録の反映・残量計算の全件走査を索引とキャッシュに置き換えた。架空データ4種（30日分の記録・訂正・日付切替、計画案・仕切り直し・量をそろえる案）で変更前後の結果が文字単位で一致。計画案の作成は約240→133ms、残量計算は約57→9ms、60日分の記録の再現は約18→7秒。
- 日曜に失敗していた実機テスト3件は製品の不具合ではなく、テストが曜日に依存していた（前倒し後の配分の形、週表示で明日が翌週になる、日曜の遅い時刻に今週の予定が残らない）。保存された計画から期待値を作る・翌週へ移る形に直した。途中でライムテーマの無効な主ボタンが有効と同じ色になる不具合を見つけて修正。
- 計算中に右下へ回転する円を出す。記録と訂正・取消は、包むと完了時のフォーカス移動や直後の保存確認がずれたため対象外。英語・装飾的な小見出しと語りかけ調の文を削除。
- `pnpm verify`成功（563件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）、`pnpm test:ui`成功（66件、日曜に実施）。円はデモで位置・大きさ・回転・読み上げ文・終了後の消去・狭幅で下部ナビと重ならないことを確認。

### 量をそろえる開始日を今日からに・基本設定の線（2026-10-11、B650、v0.14.0）

- 「教材の今後の量を日ごとにそろえる」（旧「対象の未来配分を均す」）の開始日が画面側だけ明日以降に制限されていたため、既定・最小を今日へ変更。計算側は今日を開始日にでき、現在時刻より後の未開始枠を対象にし、記録済み・開始済み・固定は残す。案内・エラー文の「均等配分／均す」を平易な表記へ。設定の基本設定は見出しの青い線の直下にあった灰色の線を外した。
- 単体テストに今日開始（実績0問・今日2問記録済み）の数量保存・新規配置の日差1以内を追加。`pnpm verify`成功（563件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）。架空データのデモで開始日の既定・最小が今日、今日からの案作成（未配置0）、基本設定の見出し下の線が3pxの青だけになること、375px幅で横溢れなしを確認。ネイティブ実機（`pnpm test:ui`）は保存・ネイティブを変えていないため未実施。

### 週間予定の罫線と背景色の統一（2026-10-11、B650、v0.13.0）

- 空色・ライム・ダークで本文の背景がサイドバーと別色だったため、`--page`を全テーマで面の色（`--surface`）にそろえた。ナビ・チュートリアルのホバーは背景と同色になるため淡いアクセント面へ変更。今後の予定は未配置欄の上下・各行の線と展開欄の下線を外し、日付の間の線だけを残す。
- 架空データのデモでライム・ライム＋ダークの本文とサイドバーの背景が一致することを確認。`pnpm verify`成功、`pnpm verify:ui`成功（84＋2）。ネイティブ実機（`pnpm test:ui`）は保存・ネイティブを変えていないため未実施。

### スタイルのTailwind一本化（2026-10-11、B650、v0.12.1）

- 画面ごとの旧CSS（設定・起動/保存表示・週間予定・記録・1日の時間・再計画/週報/通知・設定編集/初期設定/チュートリアル・画面の枠）をJSXのユーティリティへ移し、内容別の旧CSS 14ファイルを廃止。残りは色の変数・要素の初期値（base層）と共通部品（components層）の3ファイル（計513行）。繰り返す並びは`src/components/ui.ts`の定数とファイル内の定数にまとめた。未使用の進捗リングと効いていなかった指定を削除。
- 架空データのデモで、各段階の前後に全要素の計算済みスタイルを比較し一致（約100の画面・状態：広幅・中間・狭幅・1120/1000/960/720/650px、ダーク、空色・ライム、サイドバー折りたたみ、設定の各画面、初期設定の質問の巡回、条件の見直し、1日の時間内訳）。計画案の確認画面は作成時刻で内容が変わるため要素数が異なる回があり、その回は比較対象外。
- 各段階で`pnpm verify`成功（561件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）。HTML文字列を完全一致で比べていた単体テストと、クラスを完全一致で比べていた画面テストを、クラス追加に左右されない形へ更新。デモに出ないLAN公開・バックアップ・ICS書き出しは画面テストと部品テストで確認。
- ネイティブ実機（`pnpm test:ui`、専用SQLite）は63件成功・3件失敗。失敗3件は日曜日に起きる既知の日付依存（v0.12.0の記録と同じ3件、別作業で修正中）で、スタイル変更とは無関係。

### スタイルのTailwind移行と分割（2026-10-11、B650、v0.12.0）

- 今日・週間予定・カレンダー（日付詳細・表示設定・日別の量を含む）をTailwindへ移行し、未使用の指定を削除。残りの`src/style.css`を内容別の14ファイル（`src/styles/`、各約15〜350行）へ分割。共通の要素向け指定は前、狭いコンテナ向けの共通指定とデザイン基盤は後ろに置き、元の優先順位を保った。
- 架空データのデモで、移行の各段階で広幅・狭幅・ダークの画面を変更前と画素比較し一致。分割は48の画面・状態（設定の各画面を含む）で全要素の計算済みスタイルを比較し一致。日付詳細と表示設定のパネルはデザイン刷新で背景が透けていたため、背景・枠・余白を付けた（意図した変更）。
- `pnpm verify`成功（561件）、`PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）。カレンダーの部品テストは本番と同じ`src/index.css`を読み込むよう変更。ネイティブ実機（`pnpm test:ui`、専用SQLite）は63件成功・3件失敗。失敗3件（予定6への追加4・2・2、部分記録の翌日配置、初期設定〜再起動の週表示）は日曜日に翌日が今週表示に入らない等の日付依存で、v0.11.1のmainのコードでも同じく失敗することを確認。配布インストーラーの起動試験は隔離アカウントがないため未実施。公開後のデモ配信CIで、明暗切替直後のボタン背景の色遷移途中をaxeが検査してコントラスト違反となったため、該当画面テストで色遷移を完了させてから検査するよう修正（アプリ本体は変更なし）。

### 画面のデジタル庁ベース化とカレンダー配色（2026-10-10、B650、v0.12.0）

- frontend-design（Anthropic公式、`.claude/skills/`へ配置）で案を作成し、ユーザー選択のデジタル庁ベース（D案）を全画面へ適用。白地・見出し下のテーマ色の線と罫線で区切り、角の小さい操作部品、ナビは淡色面＋テーマ色の線。カレンダーは白いマス、選択日は枠、前後の月は控えめな日付色、予定は試験色の帯＋淡色背景。今のタームの帯・土日の色はユーザー判断で不採用。書体・14px・3テーマは不変。
- `PLAYWRIGHT_CHANNEL=msedge pnpm verify:ui`成功（84＋2）。前後の月を半透明にした案はaxeのコントラスト違反で不採用とし控えめな文字色へ。完了行の背景色を確かめる画面テストをチェックアイコンの確認へ更新。曜日により失敗していた既存単体テスト（復習を今日の2日後に置き今週表示を確認）を、明日の週で確認する形に修正。
