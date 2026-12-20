#!/usr/bin/env node
/**
 * 生成 macOS DMG 安装包（跨平台安全：非 macOS 直接跳过）。
 *
 * 背景：Tauri 2.x 内置的 bundle_dmg.sh 依赖 hdiutil attach + 正则从 `hdiutil info`
 * 查找挂载卷，在 macOS 26/27 上会因 hdiutil 弃用警告 / 输出格式变化（以及带颜色的
 * grep 输出）导致 "interstitial disk image was not found" 打包失败。
 *
 * 这里改为把 tauri build 产出的 .app 复制到临时目录（附带 /Applications 快捷链接），
 * 直接用系统磁盘工具生成 UDZO 压缩镜像，不再走 mount/AppleScript 流程。
 *
 * 用法：
 *   node scripts/create-dmg.mjs                # 打包 target/release
 *   node scripts/create-dmg.mjs --debug        # 打包 target/debug
 *   node scripts/create-dmg.mjs --target aarch64-apple-darwin
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const log = (msg) => console.log(`[create-dmg] ${msg}`);

function parseArgs(argv) {
  const options = { debug: false, target: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--debug') {
      options.debug = true;
    } else if (arg === '--target') {
      options.target = argv[++i];
      if (!options.target) {
        console.error('[create-dmg] --target 需要一个 target triple 参数');
        process.exit(1);
      }
    } else if (arg.startsWith('--target=')) {
      options.target = arg.slice('--target='.length);
    } else if (arg === '-h' || arg === '--help') {
      log('用法: node scripts/create-dmg.mjs [--debug] [--target <rust-target-triple>]');
      process.exit(0);
    } else {
      console.error(`[create-dmg] 未知参数: ${arg}`);
      process.exit(1);
    }
  }
  return options;
}

if (process.platform !== 'darwin') {
  log(`当前平台 ${process.platform} 非 macOS，跳过 DMG 打包`);
  process.exit(0);
}

const options = parseArgs(process.argv.slice(2));
const tauriConfPath = path.join(desktopDir, 'src-tauri', 'tauri.conf.json');
const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
const packageJson = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const productName = tauriConf.productName || 'BookDock';
const version = tauriConf.version || packageJson.version;

const profile = options.debug ? 'debug' : 'release';
const targetDir = options.target
  ? path.join(desktopDir, 'src-tauri', 'target', options.target)
  : path.join(desktopDir, 'src-tauri', 'target');
const bundleDir = path.join(targetDir, profile, 'bundle');
const appPath = path.join(bundleDir, 'macos', `${productName}.app`);

if (!fs.existsSync(appPath)) {
  console.error(`[create-dmg] 未找到应用包: ${appPath}`);
  console.error('[create-dmg] 请先执行 tauri build 生成 .app');
  process.exit(1);
}

const arch = options.target ? options.target.split('-')[0] : process.arch;
const outDir = path.join(bundleDir, 'dmg');
fs.mkdirSync(outDir, { recursive: true });
const outDmg = path.join(outDir, `${productName}_${version}_${arch}.dmg`);
fs.rmSync(outDmg, { force: true });

const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookdock-dmg-'));
try {
  log(`准备内容: ${appPath}`);
  fs.cpSync(appPath, path.join(stageDir, `${productName}.app`), {
    recursive: true,
    verbatimSymlinks: true,
  });
  fs.symlinkSync('/Applications', path.join(stageDir, 'Applications'));

  const run = (cmd, args) => spawnSync(cmd, args, { stdio: 'inherit' }).status === 0;

  let created = false;
  // macOS 26+ 推荐使用 diskutil image create from（hdiutil create 已标记弃用）
  const hasDiskutilCreate =
    spawnSync('diskutil', ['image', 'create', 'from', '-h'], { stdio: 'ignore' }).status === 0;

  if (hasDiskutilCreate) {
    log('使用 diskutil image create from 生成 DMG...');
    created = run('diskutil', [
      'image',
      'create',
      'from',
      '--format',
      'UDZO',
      '--volumeName',
      productName,
      stageDir,
      outDmg,
    ]);
  }

  if (!created) {
    fs.rmSync(outDmg, { force: true });
    log('回退使用 hdiutil create 生成 DMG...');
    created = run('hdiutil', [
      'create',
      '-volname',
      productName,
      '-srcfolder',
      stageDir,
      '-ov',
      '-format',
      'UDZO',
      outDmg,
    ]);
  }

  if (!created || !fs.existsSync(outDmg)) {
    console.error('[create-dmg] 生成 DMG 失败');
    process.exit(1);
  }
  log(`DMG 已生成: ${outDmg}`);
} finally {
  fs.rmSync(stageDir, { recursive: true, force: true });
}
