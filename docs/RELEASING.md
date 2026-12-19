# リリース手順

個人開発・個人利用のため、普段はリリースせず、手元でビルドしたインストーラーをインストールして使う。GitHub Releasesへの公開は、依頼された場合だけ以下の手順で行う。

## 普段の運用（ローカルビルド）

1. 変更ごとに`pnpm verify`と変更に応じた検証を行い、mainへコミットする（pushしてよい）。リポジトリの4ファイル（`package.json`・`src-tauri/tauri.conf.json`・`src-tauri/Cargo.toml`・`src-tauri/Cargo.lock`）の版番号は公開版のまま据え置き、タグも作らない。
2. 変更点は`CHANGELOG.md`の「## 未リリースの変更」へ追記する。`README.md`の最新版リンクと`docs/VALIDATION.md`の版ごとの記録は、リリースするときにまとめて更新する。
3. 手元で使うときは`pnpm desktop:build`を実行する。ビルド時だけ自動でローカル用版番号（`X.Y.(Z+1)-local.<YYYYMMDDHHmmss>`）を付け、`src-tauri/target/release/bundle/nsis/StudyPlan_X.Y.(Z+1)-local.<日時>_x64-setup.exe`を生成する（アプリ下部の版表示とバックアップの`appVersion`にも同じ番号が入る）。SemVer上、直前の公開版および前回のローカルビルドより常に新しく、将来の正式リリース（`X.Y.(Z+1)`や`X.(Y+1).0`）より前とみなされるため、通常の更新としてそのまま上書きインストールでき、後の正式リリース時もダウングレード拒否に引っかからない。学習データ（`%APPDATA%\jp.local.studyplan\`）は保持される。
4. ビルドから手元のインストール版（`%LOCALAPPDATA%\StudyPlan`）の置き換えまでを一度に行うときは`pnpm desktop:install`を使う。ビルド後にインストーラーを`/S`でサイレント実行し、アンインストール情報の版が今回の版になったことを確かめる。StudyPlanの起動中は、終了時の保存・同期を飛ばさないよう強制終了せずに中止する。

## GitHub Releasesへの公開（依頼時のみ）

版番号は、前回のリリースからの変更が不具合・不便の修正だけならpatch、UI変更を含むならminorを上げる。

公開済みリリースの内容とタグは書き換えない。古いリリースはユーザーの指示があれば削除してよい（タグは残す）。配布物はWindows用インストーラー`StudyPlan-X.Y.Z-setup.exe`の1点だけとする。

1. `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`のアプリ版を揃え、仕様・境界・UI契約に影響する変更がある場合は`CLAUDE.md`・`docs/SPEC.md`・`docs/ARCHITECTURE.md`を同期する。あわせて`CHANGELOG.md`の「## 未リリースの変更」を「## vX.Y.Z の変更」へ改め、`README.md`の最新版リンクと`docs/VALIDATION.md`の検証記録を更新する。デスクトップ配布版に含まれる任意のGoogleカレンダー同期機能は、ユーザーが設定・操作しない限り外部通信を行わない。
2. `pnpm verify`と変更に応じた検証を行い、mainへコミットする。
3. `pnpm release`でインストーラーを作成する。版番号の一致・CHANGELOGの対象版・未コミット変更なしを確認し、`release/StudyPlan-X.Y.Z-setup.exe`と公開文`.test-data/release-notes.md`を作る。
4. `pnpm release -Publish`でタグ付け・main/タグのpush・GitHub Releasesへの公開・添付の確認まで行う。mainのpushでデモ配信が走るため、その結果も確認する。

インストーラー（NSIS）はユーザー単位でインストールし、管理者権限を要求しない。更新は新しい版のインストーラーを実行する。旧版への上書き（ダウングレード）は拒否する。学習データは`%APPDATA%\jp.local.studyplan\`にあり、インストール・更新では変更しない。アンインストール時の「アプリデータを削除する」は既定で無効のまま変更しない。

配布インストーラーの起動・インストール試験は通常アカウントの保存先を使うため、隔離Windowsアカウントでのみ行う。未実施は検証記録に明記する。CMDランチャー・独立した`SHA256SUMS.txt`・更新ZIPは生成・添付しない。

## LAN版のローカル配信

### 配布版から公開する

v0.6.3以降は公開中の設定欄にAPIキー付き接続QRを表示する。ポップアップではなく、設定へ戻って再確認できる。QRはアプリ内で生成し外部送信しない。停止で表示を消し、再開時は新キーへ切り替える。QR画像も接続権限を含むため公開しない。

v0.6.0以降は「設定」→「LAN公開」から開始・停止できる。Node.js・pnpm・Rustは利用者に不要。複数のLAN IPv4がある場合はWi-Fi側を選ぶ。配信先は `http://<選択したIPv4>:4178/studyplan-lan/`。アプリに表示した接続リンクを同じLANのiPhoneで開く。APIキーを知る人は学習データの閲覧・変更・復元ができるため、リンクとキーを公開しない。HTTPは暗号化されず、信頼できる個人LANに限って使う。

公開は明示操作で開始し、選択した接続中のIPv4にのみbindする。private/globalで候補を制限せず、`InterfaceAlias — IPv4`で表示する。デフォルトゲートウェイのある実Wi-Fi/Ethernetを優先し、仮想NICも下位の候補として選択できる。アプリの終了で停止し、次の公開開始時には新しいキーを発行する。キーはメモリ内だけに保持し、AppState・SQLite・バックアップ・ログへ保存しない。Windowsファイアウォール、ルーター、Tailscaleの設定をアプリが変更することはない。接続できない場合はPCとiPhoneのWi-Fi、既存の4178番許可を確認する。

LANファイルはビルド時にallowlistとハッシュを検証してEXEへ内蔵し、実行時にリポジトリやディスク上の任意ファイルを公開しない。`pnpm desktop:build` はLAN資材とDesktop資材を順にビルドする。開発用の直接Cargoビルド前は `pnpm lan:assets` を実行する。テストは専用保存先を指定したdebug版だけで行う。

旧ホストの`node.exe`だけを許可していた場合、その許可は配布版へ引き継がれない。別端末で開けない場合は、Windowsの受信規則をStudyPlanのTCP 4178・利用する同一LANの範囲に限定して確認する。全ポート・インターネット全体への許可は不要。

### LAN API

すべて`POST /studyplan-lan/api/<操作>`、`Authorization: Bearer <接続キー>`、JSON body。成功は`{ok:true,value}`、失敗は`{ok:false,error,code?}`。保存競合409、キー不正401、接続元不正403、不正データ422、サイズ超過413。API応答は常に`no-store`。

| 操作 | 入力 | 結果 |
| --- | --- | --- |
| load_state / revision | `{}` | Envelopeまたはnull／revision数値 |
| commit_state | data, expected, requestId | 保存済みEnvelope |
| export_backup | `{}` | 既存StudyPlanBackup packet |
| validate_backup | text | 検証成功、状態変更なし |
| load_restore_point | `{}` | 復元前のdata・savedAtまたはnull |
| restore_backup / undo_restore | expected, requestId（restoreはtextも） | 退避を伴う保存済みEnvelope |

アプリ内のLAN公開は実機試験（`tests/desktop-lan.e2e.ts`）で検証し、通常SQLiteを使用しない。iOS Safari／ホーム画面の確認結果は[動作確認記録](VALIDATION.md)を参照。
