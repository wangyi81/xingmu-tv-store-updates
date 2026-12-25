#!/usr/bin/env node
/**
 * 星幕应用商店 · 更新链路自检脚本（模拟旧版本客户端）
 *
 * 用法：
 *   node tools/check_update.mjs                  # 模拟 versionCode=1 的旧客户端
 *   node tools/check_update.mjs --version-code 2 # 模拟已是最新的客户端
 *   node tools/check_update.mjs --skip-download  # 只测 latest.json 各线路，不下载 APK
 *   node tools/check_update.mjs --json           # 输出 JSON（给脚本用）
 *
 * 做的事情：
 *   1. 并发尝试 latest.json 镜像线路，记录状态与耗时
 *   2. 用 versionCode 最高的合法清单判断「有没有更新 / 是否强制更新」（避免 CDN 旧缓存盖掉新版本）
 *   3. 依次尝试清单里的每条 APK 下载线路，下载后校验 PK 文件头、体积、SHA-256
 */

import crypto from 'node:crypto';

const OWNER = 'wangyi81';
const REPO = 'xingmu-tv-store-updates';
const BRANCH = 'main';
const APP_ID = 'com.xingmu.tvstore';

/** 与客户端内置的清单地址保持一致（客户端实现见 apk-build/assets/app.js） */
const MANIFEST_URLS = [
  `https://cdn.jsdelivr.net/gh/${OWNER}/${REPO}@${BRANCH}/latest.json`,
  `https://fastly.jsdelivr.net/gh/${OWNER}/${REPO}@${BRANCH}/latest.json`,
  `https://gh-proxy.org/https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/latest.json`,
  `https://gh-proxy.com/https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/latest.json`,
  `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/latest.json`,
  `https://ghproxy.net/https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/latest.json`,
  `https://${OWNER}.github.io/${REPO}/latest.json`,
];

const args = { versionCode: 1, skipDownload: false, json: false };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--version-code') args.versionCode = Number(argv[++i]);
  else if (argv[i] === '--skip-download') args.skipDownload = true;
  else if (argv[i] === '--json') args.json = true;
  else { console.error('未知参数: ' + argv[i]); process.exit(2); }
}

const log = (...a) => { if (!args.json) console.log(...a); };

async function fetchTimed(url, { timeout = 8000, as = 'json' } = {}) {
  const t0 = Date.now();
  try {
    const res = await fetch(url + (url.includes('?') ? '&' : '?') + '_=' + Date.now(), {
      signal: AbortSignal.timeout(timeout),
      headers: { 'Accept': as === 'json' ? 'application/json' : '*/*', 'Cache-Control': 'no-cache' },
    });
    const ms = Date.now() - t0;
    if (!res.ok) return { ok: false, status: res.status, ms, error: `HTTP ${res.status}` };
    if (as === 'json') {
      const text = await res.text();
      try { return { ok: true, status: res.status, ms, data: JSON.parse(text) }; }
      catch { return { ok: false, status: res.status, ms, error: '返回不是合法 JSON' }; }
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return { ok: true, status: res.status, ms, buf };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - t0, error: e.name === 'TimeoutError' ? '超时' : (e.cause?.code || e.message) };
  }
}

const report = { localVersionCode: args.versionCode, manifests: [], manifestUsed: null, latest: null, decision: null, downloads: [] };

log(`\n星幕应用商店 · 更新链路自检（模拟旧客户端 versionCode=${args.versionCode}）\n`);
log('[1/3] 并发拉取版本清单 latest.json（与 1.1.2+ 客户端一致：取 versionCode 最高的那份）');
const fetched = await Promise.all(MANIFEST_URLS.map(async (url) => ({ url, r: await fetchTimed(url, { timeout: 8000, as: 'json' }) })));
let manifest = null;
let manifestVc = -1;
for (const { url, r } of fetched) {
  const host = new URL(url).host;
  if (r.ok && r.data && r.data.appId === APP_ID && Number.isInteger(r.data.versionCode)) {
    report.manifests.push({ url, host, ok: true, status: r.status, ms: r.ms, versionCode: r.data.versionCode });
    log(`  ✓ ${host.padEnd(26)} ${r.status}  ${r.ms}ms  v${r.data.versionName} (${r.data.versionCode})`);
    if (r.data.versionCode > manifestVc) { manifest = r.data; manifestVc = r.data.versionCode; report.manifestUsed = url; }
  } else {
    const err = r.error || '内容不是星幕更新清单';
    report.manifests.push({ url, host, ok: false, status: r.status, ms: r.ms, error: err });
    log(`  ✗ ${host.padEnd(26)} ${String(r.status).padEnd(3)}  ${r.ms}ms  ${err}`);
  }
}

if (!manifest) {
  console.error('\n✗ 所有线路都拿不到 latest.json，请检查仓库是否已推送或网络是否可用');
  if (args.json) console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}

// 判定是否有更新
const latest = manifest;
const hasUpdate = latest.versionCode > args.versionCode;
const minSupported = Number.isInteger(latest.minSupportedVersionCode) ? latest.minSupportedVersionCode : 1;
const forced = hasUpdate && (latest.force === true || args.versionCode < minSupported);
report.latest = {
  versionCode: latest.versionCode, versionName: latest.versionName, size: latest.size,
  sha256: latest.sha256, publishedAt: latest.publishedAt, force: latest.force === true,
  minSupportedVersionCode: minSupported, changelog: latest.changelog || [], apkPath: latest.apkPath,
};
report.decision = { hasUpdate, forced };

log('\n[2/3] 版本判定');
log(`  线上最新   v${latest.versionName}（versionCode ${latest.versionCode}）· ${(latest.size / 1048576).toFixed(2)} MB · ${latest.publishedAt}`);
log(`  更新内容   ${(latest.changelog || []).join(' / ')}`);
log(`  本机版本   versionCode ${args.versionCode}`);
log(`  检测结果   ${hasUpdate ? `发现新版本 → 提示更新${forced ? '（强制更新）' : '（可稍后）'}` : '已是最新版本，不打扰'}`);

if (!hasUpdate || args.skipDownload) {
  log(args.skipDownload && hasUpdate ? '\n（--skip-download：跳过 APK 下载验证）\n' : '\n无需下载验证。\n');
  if (args.json) console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

log('\n[3/3] 依次测试 APK 下载线路（完整下载并校验 PK 头 / 体积 / SHA-256）');
let anyOk = false;
for (const m of latest.mirrors || []) {
  const url = m.base + latest.apkPath;
  const r = await fetchTimed(url, { timeout: 40000, as: 'buffer' });
  let ok = false, err = r.error || '';
  if (r.ok) {
    const buf = r.buf;
    const isPk = buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b;
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (!isPk) err = '不是 APK（缺 PK 头）';
    else if (buf.length !== latest.size) err = `体积不符（${buf.length} ≠ ${latest.size}）`;
    else if (latest.sha256 && sha !== latest.sha256) err = 'SHA-256 不匹配';
    else ok = true;
  }
  report.downloads.push({ id: m.id, name: m.name, url, ok, status: r.status, ms: r.ms, error: err || undefined });
  if (ok) {
    anyOk = true;
    log(`  ✓ ${m.name.padEnd(20)} ${r.status}  ${r.ms}ms  ${(r.buf.length / 1048576).toFixed(2)} MB  SHA-256 一致`);
  } else {
    log(`  ✗ ${m.name.padEnd(20)} ${String(r.status).padEnd(3)}  ${r.ms}ms  ${err}`);
  }
  if (ok) break; // 客户端同样只会在第一个成功线路上继续
}

if (args.json) console.log(JSON.stringify(report, null, 2));
else console.log(anyOk ? '\n结论：更新链路正常 ✅ 旧版本能拿到最新版并校验通过。\n' : '\n结论：能检测到更新，但没有任何下载线路可用 ✗\n');
process.exit(anyOk ? 0 : 1);