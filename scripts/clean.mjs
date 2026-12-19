// 再生成できるビルド出力とテスト出力を消し、作業フォルダーの肥大化を抑える。
// 既定: Rust の debug ビルド（差分ビルドのキャッシュで膨らむ）、古いインストーラー、テスト出力を消す。
//       release のビルドキャッシュは pnpm desktop:build を速く保つため残す。
// --all: src-tauri/target を丸ごと消す（次のビルドは全体を作り直す）。
import { existsSync, readdirSync, readFileSync, rmSync, statSync, statfsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const all = process.argv.includes('--all');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const targetDir = join(root, 'src-tauri/target');
const bundleDir = join(targetDir, 'release/bundle/nsis');
const releaseDir = join(root, 'release');
const testDataDir = join(root, '.test-data');

const entries = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []);
const files = (dir, pattern) =>
  entries(dir)
    .filter((entry) => entry.isFile() && pattern.test(entry.name))
    .map((entry) => join(dir, entry.name));

const targets = [];
if (all) {
  targets.push(targetDir);
} else {
  targets.push(join(targetDir, 'debug'));
  // ローカルビルドのインストーラーは最新の1つだけ残す。
  const installers = files(bundleDir, /-setup\.exe$/).sort(
    (a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs,
  );
  targets.push(...installers.slice(1));
}
// 公開用インストーラーは現在の版だけ残す（過去の版は GitHub Releases にある）。
const currentInstaller = join(releaseDir, `StudyPlan-${version}-setup.exe`);
targets.push(
  ...files(releaseDir, /^StudyPlan-.+-setup\.exe$/).filter((p) => p !== currentInstaller),
);
targets.push(join(root, 'test-results'), join(root, 'playwright-report'));
// テストが作る一時フォルダーだけ消し、pnpm release が作る公開文（ファイル）は残す。
targets.push(
  ...entries(testDataDir)
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(testDataDir, entry.name)),
);

const existing = targets.filter((path) => existsSync(path));
if (existing.length === 0) {
  console.log('片付けるものはありません。');
  process.exit(0);
}

const freeBytes = () => {
  const { bavail, bsize } = statfsSync(root);
  return Number(bavail) * Number(bsize);
};
const formatBytes = (bytes) => {
  if (bytes >= 1024 ** 3) return `約${(bytes / 1024 ** 3).toFixed(1)}GB`;
  if (bytes >= 1024 ** 2) return `約${Math.round(bytes / 1024 ** 2)}MB`;
  return '1MB未満';
};

const before = freeBytes();
let failed = 0;
for (const path of existing) {
  process.stdout.write(`削除中 ${relative(root, path)} … `);
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    console.log('完了');
  } catch (error) {
    failed += 1;
    console.log(`失敗（${error.code ?? error.message}）`);
  }
}

console.log(`空き容量の増加: ${formatBytes(Math.max(0, freeBytes() - before))}`);
if (failed > 0) {
  console.error(
    '使用中で消せないものがありました。StudyPlan やテストを終了してから再実行してください。',
  );
  process.exit(1);
}
if (all || existing.includes(join(targetDir, 'debug'))) {
  console.log('pnpm test:ui の前には cargo build で debug 版を作り直してください。');
}
