#!/usr/bin/env node
/**
 * 快手TV 公网更新发布脚本（零依赖，Node 18+）
 *
 * 用法：
 *   node tools/publish_kuaishoutv.mjs \
 *     --apk /path/to/快手TV-v2.5.27.apk \
 *     --version-code 48 --version-name 2.5.27 \
 *     --changelog "修复直播画质档位同步" --changelog "接入公网更新服务器"
 *
 * 凭据：环境变量 GITHUB_TOKEN 或 ~/.config/xingmu/github.token
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = 'wangyi81';
const REPO = 'xingmu-tv-store-updates';
const BRANCH = 'main';
const APP_ID = 'com.kuaishoutv.tv';
const APP_NAME = '快手TV';
const RAW_BASE = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/`;

function fail(msg) { console.error('错误：' + msg); process.exit(1); }
function readToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  for (const p of [path.join(os.homedir(), '.config/xingmu/github.token')]) {
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').trim();
  }
  return '';
}
function parseArgs(argv) {
  const out = { changelog: [], force: false, dryRun: false, noPush: false, allowSame: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) fail(`参数 ${a} 缺少取值`); return argv[++i]; };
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
      case '-h': case '--help': console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]); process.exit(0); break;
      default: fail(`未知参数: ${a}`);
    }
  }
  if (!out.apk || !fs.existsSync(out.apk)) fail('--apk 不存在');
  if (!Number.isInteger(out.versionCode) || out.versionCode <= 0) fail('--version-code 必须是正整数');
  if (!out.versionName) fail('--version-name 必填');
  if (!out.changelog.length) out.changelog = ['修复已知问题，提升播放稳定性与使用体验。'];
  return out;
}
function verifyApk(args) {
  const aapt = process.env.AAPT || '/home/user/android-sdk/build-tools/34.0.0/aapt';
  if (!fs.existsSync(aapt)) return;
  const r = spawnSync(aapt, ['dump', 'badging', args.apk], { encoding: 'utf8' });
  if (r.status !== 0) fail('aapt 读取 APK 失败：' + (r.stderr || ''));
  const first = (r.stdout || '').split('\n')[0];
  const pkg = /name='([^']+)'/.exec(first)?.[1];
  const vc = Number(/versionCode='([^']+)'/.exec(first)?.[1]);
  const vn = /versionName='([^']+)'/.exec(first)?.[1];
  if (pkg !== APP_ID) fail(`APK 包名 ${pkg} 与 ${APP_ID} 不一致`);
  if (vc !== args.versionCode || vn !== args.versionName) {
    fail(`APK 实际版本 ${vc}/${vn} 与参数 ${args.versionCode}/${args.versionName} 不一致`);
  }
}
function sha256(file) {
  const md = crypto.createHash('sha256');
  md.update(fs.readFileSync(file));
  return md.digest('hex');
}
function git(args, cwd, env = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) fail(`git ${args[0]} 失败：${r.stderr || r.stdout}`);
  return (r.stdout || '').trim();
}

const args = parseArgs(process.argv.slice(2));
verifyApk(args);
const latestPath = path.join(ROOT, 'kuaishoutv/latest.json');
const historyPath = path.join(ROOT, 'kuaishoutv/history.json');
const oldLatest = fs.existsSync(latestPath) ? JSON.parse(fs.readFileSync(latestPath, 'utf8')) : null;
if (oldLatest && args.versionCode < oldLatest.versionCode) fail(`versionCode ${args.versionCode} 小于线上 ${oldLatest.versionCode}`);
if (oldLatest && args.versionCode === oldLatest.versionCode && !args.allowSame) fail(`versionCode ${args.versionCode} 已存在（需要重发请加 --allow-same-version）`);

const apkName = `kuaishoutv-${args.versionName}.apk`;
const apkRel = `kuaishoutv/apk/${apkName}`;
const apkOut = path.join(ROOT, apkRel);
const size = fs.statSync(args.apk).size;
const hash = sha256(args.apk);
const rawApk = RAW_BASE + apkRel;
const mirrors = [
  `https://cdn.jsdelivr.net/gh/${OWNER}/${REPO}@${BRANCH}/${apkRel}`,
  `https://fastly.jsdelivr.net/gh/${OWNER}/${REPO}@${BRANCH}/${apkRel}`,
  `https://gh-proxy.org/${rawApk}`,
  `https://gh-proxy.com/${rawApk}`,
  rawApk,
];
const manifest = {
  schema: 1,
  appId: APP_ID,
  appName: APP_NAME,
  versionCode: args.versionCode,
  versionName: args.versionName,
  size,
  sha256: hash,
  apkPath: apkRel,
  url: mirrors[0],
  mirrors,
  notes: args.changelog.join('\n'),
  force: args.force,
  minSupportedVersionCode: args.minVersionCode || 1,
  publishedAt: new Date().toISOString(),
};
const history = fs.existsSync(historyPath)
  ? JSON.parse(fs.readFileSync(historyPath, 'utf8'))
  : { schema: 1, appId: APP_ID, appName: APP_NAME, releases: [] };
if (!Array.isArray(history.releases)) history.releases = [];
history.releases = history.releases.filter(r => r.versionCode !== args.versionCode);
history.releases.unshift({
  versionCode: manifest.versionCode,
  versionName: manifest.versionName,
  size: manifest.size,
  sha256: manifest.sha256,
  apkPath: manifest.apkPath,
  notes: manifest.notes,
  force: manifest.force,
  publishedAt: manifest.publishedAt,
});

console.log(`准备发布 ${APP_NAME} v${args.versionName} (${args.versionCode})`);
console.log(`  APK: ${apkOut}`);
console.log(`  大小: ${(size / 1024 / 1024).toFixed(2)} MB`);
console.log(`  SHA-256: ${hash}`);
console.log(`  下载主线路: ${mirrors[0]}`);
if (args.dryRun) { console.log('dry-run：不写入文件、不推送'); process.exit(0); }

fs.mkdirSync(path.dirname(apkOut), { recursive: true });
fs.copyFileSync(args.apk, apkOut);
fs.writeFileSync(latestPath, JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(historyPath, JSON.stringify(history, null, 2) + '\n');

git(['add', '-A'], ROOT);
const diff = spawnSync('git', ['diff', '--cached', '--quiet'], { cwd: ROOT });
if (diff.status !== 0) {
  git(['-c', 'user.name=KuaishouTV Release', '-c', 'user.email=release@local', 'commit', '-m', `kuaishoutv: v${args.versionName} (${args.versionCode})`], ROOT);
}
if (args.noPush) { console.log('已写入本地仓库，未推送（--no-push）'); process.exit(0); }
const token = readToken();
if (!token) fail('缺少 GITHUB_TOKEN（~/.config/xingmu/github.token）');
const remote = `https://x-access-token:${token}@github.com/${OWNER}/${REPO}.git`;
git(['push', remote, `HEAD:${BRANCH}`], ROOT);
console.log('已推送公网更新清单：');
console.log(`  ${RAW_BASE}kuaishoutv/latest.json`);
console.log(`  ${mirrors[0]}`);
