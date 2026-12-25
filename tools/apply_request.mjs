#!/usr/bin/env node
/**
 * 星幕应用商店 · 读取发布请求（由 GitHub Actions 在云端执行）
 *
 * 读取 .github/release-request.json：
 *   {
 *     "apkUrl": "https://.../xingmu-tv-store-1.1.0.apk",   // 必填：可公网下载的 APK 地址
 *     "versionCode": 2,                                     // 必填
 *     "versionName": "1.1.0",                               // 必填
 *     "changelog": ["更新内容1", "更新内容2"],               // 可选
 *     "force": false,                                       // 可选：强制更新
 *     "minSupportedVersionCode": 1,                         // 可选
 *     "sha256": "…",                                        // 可选：校验下载到的 APK
 *     "size": 1482000,                                      // 可选：校验体积
 *     "allowSameVersion": false                             // 可选：重发同一版本
 *   }
 *
 * 下载并校验 APK 后，调用 tools/publish_release.mjs --no-push 写入 apk/ latest.json history.json。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reqFile = path.join(REPO_ROOT, '.github', 'release-request.json');

function fail(msg) { console.error('✗ ' + msg); process.exit(1); }
function ok(msg) { console.log('✓ ' + msg); }

if (!fs.existsSync(reqFile)) fail('缺少 .github/release-request.json');
let req;
try { req = JSON.parse(fs.readFileSync(reqFile, 'utf8')); }
catch (e) { fail('release-request.json 不是合法 JSON：' + e.message); }

for (const k of ['apkUrl', 'versionCode', 'versionName']) {
  if (req[k] === undefined || req[k] === null || req[k] === '') fail(`release-request.json 缺少字段 ${k}`);
}
if (!Number.isInteger(Number(req.versionCode))) fail('versionCode 必须是整数');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingmu-apk-'));
const tmpApk = path.join(tmpDir, `xingmu-tv-store-${req.versionName}.apk`);

console.log(`下载 APK：${req.apkUrl}`);
const res = await fetch(req.apkUrl, { redirect: 'follow', signal: AbortSignal.timeout(180000) });
if (!res.ok) fail(`下载失败：HTTP ${res.status}`);
const buf = Buffer.from(await res.arrayBuffer());
fs.writeFileSync(tmpApk, buf);
ok(`已下载 ${(buf.length / 1048576).toFixed(2)} MB（${buf.length} 字节）`);

if (buf.length < 2 || buf[0] !== 0x50 || buf[1] !== 0x4b) fail('下载到的文件不是 APK（缺少 PK 文件头）');
const sha = crypto.createHash('sha256').update(buf).digest('hex');
if (req.sha256 && sha !== String(req.sha256).toLowerCase()) fail(`SHA-256 不匹配：期望 ${req.sha256}，实际 ${sha}`);
if (req.size && buf.length !== Number(req.size)) fail(`体积不匹配：期望 ${req.size}，实际 ${buf.length}`);
ok(`校验通过：SHA-256 ${sha}`);

const args = [
  path.join(REPO_ROOT, 'tools', 'publish_release.mjs'),
  '--apk', tmpApk,
  '--version-code', String(req.versionCode),
  '--version-name', String(req.versionName),
  '--no-push',
];
const changelog = Array.isArray(req.changelog) ? req.changelog : (req.changelog ? [req.changelog] : []);
for (const line of changelog) if (String(line).trim()) args.push('--changelog', String(line).trim());
if (req.force === true) args.push('--force');
if (req.minSupportedVersionCode !== undefined) args.push('--min-version-code', String(req.minSupportedVersionCode));
if (req.allowSameVersion === true) args.push('--allow-same-version');

const r = spawnSync(process.execPath, args, { cwd: REPO_ROOT, stdio: 'inherit' });
if (r.status !== 0) fail('publish_release.mjs 执行失败');
ok('发布请求已应用到仓库文件');