import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const baseVersion = String(packageJson.version ?? '');
const match = /^(\d+)\.(\d+)\.(\d+)(?:-.*)?$/.exec(baseVersion);
if (!match) {
  console.error(`package.json の version が不正です: ${baseVersion}`);
  process.exit(1);
}

const exact = process.argv.includes('--exact');
// --install: ビルド後にインストーラーをサイレント実行し、手元のインストール版を置き換える。
const install = process.argv.includes('--install');
const tauriCli = resolve(root, 'node_modules/@tauri-apps/cli/tauri.js');

// 起動中は置き換えない。強制終了すると終了時の保存・同期が飛ぶため、利用者に閉じてもらう。
function assertAppClosed() {
  const { stdout } = spawnSync(
    'tasklist',
    ['/FI', 'IMAGENAME eq studyplan.exe', '/FO', 'CSV', '/NH'],
    { encoding: 'latin1' },
  );
  if (/"studyplan\.exe"/i.test(stdout ?? '')) {
    console.error('StudyPlan が起動中です。終了してから再実行してください。');
    process.exit(1);
  }
}

if (install) {
  assertAppClosed();
}

function localStamp(now) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

const env = { ...process.env };
let buildVersion;
let tempConfigPath = null;
const tauriArgs = ['build', '--bundles', 'nsis'];

if (exact) {
  buildVersion = baseVersion;
  delete env.VITE_APP_VERSION;
  delete env.STUDYPLAN_APP_VERSION;
} else {
  const [, major, minor, patch] = match;
  buildVersion = `${major}.${minor}.${Number(patch) + 1}-local.${localStamp(new Date())}`;
  tempConfigPath = resolve(tmpdir(), `studyplan-tauri-local-${process.pid}.json`);
  writeFileSync(tempConfigPath, `${JSON.stringify({ version: buildVersion })}\n`, 'utf8');
  env.VITE_APP_VERSION = buildVersion;
  env.STUDYPLAN_APP_VERSION = buildVersion;
  tauriArgs.push('--config', tempConfigPath);
}

let result;
try {
  result = spawnSync(process.execPath, [tauriCli, ...tauriArgs], {
    cwd: root,
    env,
    stdio: 'inherit',
  });
} finally {
  if (tempConfigPath) {
    rmSync(tempConfigPath, { force: true });
  }
}

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

const installerPath = resolve(
  root,
  `src-tauri/target/release/bundle/nsis/StudyPlan_${buildVersion}_x64-setup.exe`,
);
if (!existsSync(installerPath)) {
  console.error(`生成されたインストーラーが見つかりません: ${installerPath}`);
  process.exit(1);
}

console.log(`ローカルビルド完了: v${buildVersion}`);
console.log(`インストーラー: ${installerPath}`);

if (install) {
  assertAppClosed();
  console.log('インストール中…');
  const installed = spawnSync(installerPath, ['/S'], { stdio: 'inherit' });
  // NSIS がアンインストール情報へ書く版で、置き換わったことを確かめる。
  const { stdout } = spawnSync(
    'reg',
    [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\StudyPlan',
      '/v',
      'DisplayVersion',
    ],
    { encoding: 'latin1' },
  );
  const installedVersion = /DisplayVersion\s+REG_SZ\s+(\S+)/.exec(stdout ?? '')?.[1];
  if (installed.status !== 0 || installedVersion !== buildVersion) {
    console.error(
      `インストールを確認できません（終了コード ${installed.status ?? installed.error}、登録版 ${installedVersion ?? 'なし'}）`,
    );
    process.exit(1);
  }
  console.log(`インストール完了: v${buildVersion}（%LOCALAPPDATA%\\StudyPlan）`);
}
