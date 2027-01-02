#!/usr/bin/env node
/**
 * 星幕应用商店 · 版本发布脚本（零依赖，Node 18+）
 *
 * 作用：把新构建好的 APK 发布到公开更新仓库（GitHub），并刷新 latest.json / history.json，
 *       旧版本客户端下次启动或点「检查更新」时就会收到升级提示并下载这个新包。
 *
 * 用法：
 *   node tools/publish_release.mjs \
 *     --apk /path/to/xingmu-tv-store-1.1.0.apk \
 *     --version-code 2 --version-name 1.1.0 \
 *     --changelog "新增应用内检查更新" --changelog "修复若干问题"
 *
 * 选项：
 *   --apk <path>            要发布的 APK（必填）
 *   --version-code <n>      整数版本号，必须大于当前最新 versionCode（必填）
 *   --version-name <x.y.z>  展示版本号（必填，需与 APK 内一致）
 *   --changelog <text>      更新日志，可重复多次；支持用 \n 分行
 *   --force                 强制更新：旧版本必须升级，不能点「稍后」
 *   --min-version-code <n>  低于该 versionCode 的旧版本强制升级（默认 1）
 *   --allow-same-version    允许重发同一个 versionCode（仅用于修正上一次发布）
 *   --dry-run               只做校验并打印结果，不写文件、不提交
 *   --no-push               写入并提交到本地仓库，但不推送到 GitHub
 *   --no-release            只更新仓库文件，不创建 GitHub Release
 *
 * 凭据（推送时需要）：环境变量 GITHUB_TOKEN，或文件 ~/.config/xingmu/github.token
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureRelease } from './github_releases.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const OWNER = 'wangyi81';
const REPO = 'xingmu-tv-store-updates';
const BRANCH = 'main';
const APP_ID = 'com.xingmu.tvstore';
const APP_NAME = '星幕应用商店';

const RAW_BASE = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/`;

/** 下载线路：客户端与落地页共用；第一条为默认线路 */
const MIRRORS = [
  // 顺序 = 客户端下载 APK 的首选线路；1.3.3 起按 2027-01 实测速度重排，
  // 旧版客户端也会读取 latest.json 里的 mirrors 参与并发测速。
  { id: 'gh-dpik', name: '加速线路 gh.dpik', base: `https://gh.dpik.top/${RAW_BASE}` },
  { id: 'xsadwsd', name: '加速线路 xsadwsd', base: `https://xsadwsd.kdns.fr/${RAW_BASE}` },
  { id: 'wget-la', name: '加速线路 wget.la', base: `https://wget.la/${RAW_BASE}` },
  { id: 'gh-proxy-cc', name: '加速线路 gh-proxy.cc', base: `https://gh-proxy.cc/${RAW_BASE}` },
  { id: 'gh-proxy', name: '加速线路 gh-proxy.com', base: `https://gh-proxy.com/${RAW_BASE}` },
  { id: 'crashmc', name: '加速线路 cdn.crashmc', base: `https://cdn.crashmc.com/${RAW_BASE}` },
  { id: 'monkeyray', name: '加速线路 monkeyray', base: `https://ghproxy.monkeyray.net/${RAW_BASE}` },
  { id: 'gh-monlor', name: '加速线路 gh.monlor', base: `https://gh.monlor.com/${RAW_BASE}` },
  { id: 'edgeone', name: '加速线路 edgeone', base: `https://edgeone.gh-proxy.org/${RAW_BASE}` },
  { id: 'jsdelivr', name: 'jsDelivr CDN', base: `https://cdn.jsdelivr.net/gh/${OWNER}/${REPO}@${BRANCH}/` },
  { id: 'fastly-jsdelivr', name: 'Fastly jsDelivr', base: `https://fastly.jsdelivr.net/gh/${OWNER}/${REPO}@${BRANCH}/` },
  { id: 'raw-github', name: 'GitHub 直连', base: RAW_BASE },
];

// ---------- 参数解析 ----------
function parseArgs(argv) {
  const out = { changelog: [], force: false, dryRun: false, noPush: false, noRelease: false, allowSame: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`参数 ${a} 缺少取值`);
      return argv[++i];
    };
    switch (a) {
      case '--apk': out.apk = next(); break;
      case '--version-code': out.versionCode = Number(next()); break;
      case '--version-name': out.versionName = next(); break;
      case '--changelog': out.changelog.push(...next().split('\n').map(s => s.trim()).filter(Boolean)); break;
      case '--force': out.force = true; break;
      case '--min-version-code': out.minVersionCode = Number(next()); break;
      case '--allow-same-version': out.allowSame = true; break;
      case '--dry-run': out.dryRun = true; break;
      case '--no-push': out.noPush = true; break;
      case '--no-release': out.noRelease = true; break;
      case '-h': case '--help': printHelp(); process.exit(0); break;
      default: fail(`未知参数: ${a}（用 --help 查看用法）`);
    }
  }
  return out;
}

function printHelp() {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n/, ''));
}

function fail(msg) {
  console.error('✗ ' + msg);
  process.exit(1);
}

function ok(msg) { console.log('✓ ' + msg); }
function info(msg) { console.log('· ' + msg); }

// ---------- 工具函数 ----------
function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1 << 20);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  fs.closeSync(fd);
  return h.digest('hex');
}

function nowIsoCst() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, '+08:00');
}

function findAapt2() {
  const cands = [
    process.env.AAPT2,
    '/home/user/android-sdk/build-tools/34.0.0/aapt2',
    '/usr/bin/aapt2',
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  const r = spawnSync('which', ['aapt2'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  return null;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
}

function readToken() {
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) return process.env.GITHUB_TOKEN.trim();
  const f = path.join(os.homedir(), '.config', 'xingmu', 'github.token');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; }
}

// ---------- 主流程 ----------
const args = parseArgs(process.argv.slice(2));
if (!args.apk) fail('缺少 --apk');
if (!Number.isInteger(args.versionCode) || args.versionCode < 1) fail('缺少或非法的 --version-code（必须是正整数）');
if (!args.versionName || !/^\d+(\.\d+){1,3}$/.test(args.versionName)) fail('缺少或非法的 --version-name（形如 1.1.0）');
if (args.minVersionCode !== undefined && (!Number.isInteger(args.minVersionCode) || args.minVersionCode < 1)) fail('--min-version-code 必须是正整数');

const apkPath = path.resolve(args.apk);
if (!fs.existsSync(apkPath)) fail(`APK 不存在: ${apkPath}`);

const latestFile = path.join(REPO_ROOT, 'latest.json');
const historyFile = path.join(REPO_ROOT, 'history.json');
const prevLatest = readJson(latestFile, null);
const history = readJson(historyFile, { schema: 1, appId: APP_ID, appName: APP_NAME, updatedAt: '', versions: [] });
if (!Array.isArray(history.versions)) history.versions = [];

// 1) 校验 APK 与版本信息
const aapt2 = findAapt2();
if (aapt2) {
  const r = spawnSync(aapt2, ['dump', 'badging', apkPath], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) fail(`aapt2 解析 APK 失败: ${(r.stderr || '').trim()}`);
  const m = r.stdout.match(/^package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/m);
  if (!m) fail('无法从 APK 中读取 package 信息');
  const [, pkg, vc, vn] = m;
  if (pkg !== APP_ID) fail(`包名不一致：APK 是 ${pkg}，应为 ${APP_ID}`);
  if (Number(vc) !== args.versionCode) fail(`versionCode 不一致：APK 内是 ${vc}，参数是 ${args.versionCode}（先改 AndroidManifest.xml 再构建）`);
  if (vn !== args.versionName) fail(`versionName 不一致：APK 内是 ${vn}，参数是 ${args.versionName}`);
  ok(`APK 校验通过：${pkg} v${vn}（versionCode ${vc}）`);
} else {
  info('未找到 aapt2，跳过 APK 内部版本校验');
}

// 2) 版本号单调递增
if (prevLatest && !args.dryRun) {
  if (args.versionCode < prevLatest.versionCode) {
    fail(`versionCode ${args.versionCode} 小于线上最新的 ${prevLatest.versionCode}（v${prevLatest.versionName}），线上版本不能回退；用 --allow-same-version 也只能重发同一版本`);
  }
  if (args.versionCode === prevLatest.versionCode && !args.allowSame) {
    fail(`versionCode ${args.versionCode} 已发布过（v${prevLatest.versionName}）；如需重发同一版本请加 --allow-same-version`);
  }
}

const size = fs.statSync(apkPath).size;
const sha256 = sha256File(apkPath);
const publishedAt = nowIsoCst();
const minSupportedVersionCode = args.minVersionCode ?? 1;
const versionedName = `xingmu-tv-store-${args.versionName}.apk`;
const apkRel = `apk/${versionedName}`;
const latestApkRel = 'apk/xingmu-tv-store-latest.apk';

const rel = {
  versionCode: args.versionCode,
  versionName: args.versionName,
  publishedAt,
  size,
  sha256,
  apkPath: apkRel,
  force: args.force,
  minSupportedVersionCode,
  changelog: args.changelog.length ? args.changelog : [`v${args.versionName}`],
};

const latest = {
  schema: 1,
  appId: APP_ID,
  appName: APP_NAME,
  versionCode: rel.versionCode,
  versionName: rel.versionName,
  publishedAt: rel.publishedAt,
  size: rel.size,
  sha256: rel.sha256,
  apkPath: rel.apkPath,
  latestApkPath: latestApkRel,
  force: rel.force,
  minSupportedVersionCode: rel.minSupportedVersionCode,
  changelog: rel.changelog,
  mirrors: MIRRORS,
};

console.log('\n即将发布：');
console.log(`  应用      ${APP_NAME}（${APP_ID}）`);
console.log(`  版本      v${rel.versionName}（versionCode ${rel.versionCode}）${rel.force ? '  [强制更新]' : ''}`);
console.log(`  体积      ${(size / 1048576).toFixed(2)} MB（${size} 字节）`);
console.log(`  SHA-256   ${sha256}`);
console.log(`  发布时间  ${publishedAt}`);
console.log(`  更新内容  ${rel.changelog.join(' / ')}`);
console.log(`  线路      ${MIRRORS.map(m => m.name).join('、')}`);

if (args.dryRun) { info('--dry-run：未写入任何文件'); process.exit(0); }

// 3) 写入 APK 与 JSON
fs.mkdirSync(path.join(REPO_ROOT, 'apk'), { recursive: true });
const dst = path.join(REPO_ROOT, apkRel);
fs.copyFileSync(apkPath, dst);
fs.copyFileSync(apkPath, path.join(REPO_ROOT, latestApkRel));
ok(`已写入 ${apkRel} 与 ${latestApkRel}`);

writeJson(latestFile, latest);
history.schema = 1;
history.appId = APP_ID;
history.appName = APP_NAME;
history.updatedAt = publishedAt;
history.versions = [rel, ...history.versions.filter(v => v.versionCode !== rel.versionCode)]
  .sort((a, b) => b.versionCode - a.versionCode);
writeJson(historyFile, history);
ok('已更新 latest.json 与 history.json');

// 4) git 提交并推送
function git(argv, opts = {}) {
  const r = spawnSync('git', argv, { cwd: REPO_ROOT, encoding: 'utf8', ...opts });
  if (r.status !== 0) fail(`git ${argv[0]} 失败：${(r.stderr || r.stdout || '').trim()}`);
  return (r.stdout || '').trim();
}

git(['add', '-A']);
const staged = spawnSync('git', ['diff', '--cached', '--quiet'], { cwd: REPO_ROOT });
if (staged.status !== 0) {
  git(['-c', 'user.name=' + (process.env.GIT_AUTHOR_NAME || 'xingmu-release'),
       '-c', 'user.email=' + (process.env.GIT_AUTHOR_EMAIL || 'xingmu-release@users.noreply.github.com'),
       'commit', '-m', `release: v${rel.versionName} (versionCode ${rel.versionCode})`]);
  ok('已提交到本地仓库');
} else info('工作区无变化，无需提交');

if (args.noPush) { info('--no-push：未推送'); process.exit(0); }

const token = readToken();
if (!token) {
  console.error('\n✗ 缺少 GitHub 推送凭据：请设置环境变量 GITHUB_TOKEN，或把 token 写入 ~/.config/xingmu/github.token（权限 600）');
  process.exit(1);
}
git(['push', `https://x-access-token:${token}@github.com/${OWNER}/${REPO}.git`, `${BRANCH}:${BRANCH}`]);
ok('已推送到 GitHub');

// 4.5) 同步一条 GitHub Release（含 Asset APK），方便别人从 Releases 页直接下载；失败不影响客户端自更新
if (args.noRelease) {
  info('--no-release：跳过 GitHub Releases，仅更新仓库文件');
} else {
  try {
    const gr = await ensureRelease(token, rel, path.join(REPO_ROOT, apkRel));
    ok(`GitHub Releases：${gr.tag} ${gr.action} → ${gr.url}`);
  } catch (e) {
    info(`GitHub Releases 同步失败（不影响自更新）：${e.message}`);
  }
}

// 5) 清 jsDelivr 缓存（尽力而为）
for (const purgePath of ['latest.json', 'catalog.json', apkRel]) {
  try {
    const r = await fetch(`https://purge.jsdelivr.net/gh/${OWNER}/${REPO}@${BRANCH}/${purgePath}`, { signal: AbortSignal.timeout(8000) });
    info(`jsDelivr 缓存刷新（${purgePath}）：HTTP ${r.status}`);
  } catch { /* 忽略 */ }
}

// 6) 输出结果
const apkUrlMain = MIRRORS[0].base + apkRel;
console.log('\n发布完成 ✅');
console.log(`  版本信息  ${RAW_BASE}latest.json`);
console.log(`  落地页    https://${OWNER}.github.io/${REPO}/`);
console.log(`  下载地址  ${apkUrlMain}`);
console.log(`  直链      ${RAW_BASE}${apkRel}`);
console.log('\n旧版本（versionCode < ' + rel.versionCode + '）的客户端会在下次检查更新时收到此版本。');