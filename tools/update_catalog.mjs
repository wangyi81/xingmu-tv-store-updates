#!/usr/bin/env node
/**
 * 星幕应用商店 · 远程目录自动追新（零依赖，Node 18+）
 *
 * 读取更新仓库里的 catalog.json，逐个应用去「上游」查询最新版本：
 *   - GitHub Releases（app.repo 或 sourceUrl 为 github.com/OWNER/REPO，且当前是 /releases/ 资产地址）
 *   - GitHub 仓库目录 raw 文件（如 BV：/raw/refs/heads/main/<dir>/<file>）
 *   - 当贝市场页面（sourceUrl 为 dangbei.com/app/tv/...，从页面抓最新的 app.qingyingyong.net 直链）
 *   - 阿里云镜像目录（Kodi、VLC）
 * 发现新版本 → 更新版本号/下载地址/大小；旧版本自动沉淀到 app.history（商店快照 source=store）；
 * GitHub 项目同时抓官方历史 Release 写入 history（source=github，供客户端「历史版本」展示）。
 * 其他无法自动检测的（如 B 站 latest 直链）保持原样，只保留商店快照历史。
 *
 * 用法：node tools/update_catalog.mjs [--dry-run] [--only <id,id>]
 * 凭据：环境变量 GITHUB_TOKEN（Actions 自带）或 ~/.config/xingmu/github.token；没有也能跑，只是匿名限流。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG_FILE = path.join(ROOT, 'catalog.json');
const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const onlyIdx = args.indexOf('--only');
const ONLY = onlyIdx >= 0 ? new Set(String(args[onlyIdx + 1] || '').split(',').filter(Boolean)) : null;

function readToken() {
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) return process.env.GITHUB_TOKEN.trim();
  try { return fs.readFileSync(path.join(os.homedir(), '.config', 'xingmu', 'github.token'), 'utf8').trim(); } catch { return ''; }
}
const TOKEN = readToken();
const UA = 'xingmu-catalog-bot';
const TIMEOUT = 20000;

async function fetchText(url, headers = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': UA, ...headers },
        signal: AbortSignal.timeout(TIMEOUT),
        redirect: 'follow',
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } catch (e) {
      if (attempt === 1) throw e;
      await new Promise(r => setTimeout(r, 800));
    }
  }
}
async function fetchJson(url, auth = false) {
  const headers = { Accept: 'application/vnd.github+json' };
  if (auth && TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  return JSON.parse(await fetchText(url, headers));
}
async function headSize(url) {
  try {
    let r = await fetch(url, { method: 'GET', headers: { 'User-Agent': UA, Range: 'bytes=0-0' }, signal: AbortSignal.timeout(TIMEOUT), redirect: 'follow' });
    const cr = r.headers.get('content-range');
    if (cr && /\/(\d+)$/.test(cr)) { r.body?.cancel?.(); return Number(RegExp.$1); }
    const cl = r.headers.get('content-length');
    r.body?.cancel?.();
    return cl ? Number(cl) : 0;
  } catch { return 0; }
}

const HOST_DATE = new Date().toISOString().slice(0, 10);

function stripV(s) { return String(s || '').trim().replace(/^[vV]/, ''); }
function cleanVersion(tag, name) {
  let v = stripV(tag || name || '').replace(/^tv-?v?(?=\d)/i, '');
  // SmartTube：tag 32.99s / 名字 32.99 Stable → 32.99
  const m = /^(\d+(?:\.\d+)+)/.exec(v);
  if (m) return m[1];
  return v;
}
function rawUrl(repo, branch, p) {
  return `https://raw.githubusercontent.com/${repo}/${branch}/${p}`;
}

/* ---------- GitHub Releases ---------- */
function matchAsset(assets, variant, app) {
  const abi = variant.abi;
  let list = assets.filter(a => /\.apk$/i.test(a.name) && !/debug/i.test(a.name) && !/x86/i.test(a.name));
  if (app.id === 'aerial_tv') {
    const hit = list.filter(a => /^aerial-standard\.apk$/i.test(a.name));
    if (hit.length) return hit[0];
  }
  if (app.id === 'halo_tv') {
    const hit = list.filter(a => /standard\.apk$/i.test(a.name));
    if (hit.length) return hit[0];
  }
  if (app.id === 'tvbox_osc') {
    const hit = list.filter(a => /-java\.apk$/i.test(a.name));
    if (hit.length) return hit[0];
  }
  if (app.id === 'mytv_iptv') {
    const sdk = /sdk\d+/.exec(variant.url || '');
    if (sdk) list = list.filter(a => a.name.includes(sdk[0]));
    list = list.filter(a => /original|tv/i.test(a.name));
  }
  if (app.id === 'fongmi_tv') {
    const lb = list.filter(a => /^leanback/i.test(a.name));
    if (lb.length) list = lb;
  }
  if (app.id === 'mpv_android') {
    list = list.filter(a => /release/i.test(a.name) && !/allstorage/i.test(a.name));
  }
  if (app.id === 'moonlight') {
    const nr = list.filter(a => /nonroot|non-root/i.test(a.name));
    if (nr.length) list = nr;
  }
  if (app.id === 'justplayer') {
    const v = list.filter(a => !/legacy/i.test(a.name));
    if (v.length) list = v;
  }
  if (app.id === 'streamvault') {
    const v = list.filter(a => /streamvault-\d/i.test(a.name));
    if (v.length) list = v;
  }
  if (app.id === 'owntv') {
    const v = list.filter(a => /owntv-v\d/i.test(a.name));
    if (v.length) list = v;
  }
  if (app.id === 'vision_mpv') {
    const hit = list.filter(a => /androidtv/i.test(a.name));
    if (hit.length) return hit[0];
  }
  if (app.id === 'meetube_tv') {
    const hit = list.filter(a => /^MeeTubeTV\.apk$/i.test(a.name));
    if (hit.length) return hit[0];
  }
  if (app.id === 'openshelf') {
    const v = list.filter(a => /^OpenShelf-[0-9]/i.test(a.name)).sort((x, y) => verCmp((/^OpenShelf-([\d.]+)/i.exec(y.name) || [])[1] || '', (/^OpenShelf-([\d.]+)/i.exec(x.name) || [])[1] || ''));
    if (v.length) return v[0];
    const s = list.filter(a => /^OpenShelf\.apk$/i.test(a.name));
    if (s.length) return s[0];
  }
  if (app.id === 'dango_player') {
    const v = list.filter(a => /^DangoPlayer_/i.test(a.name));
    if (v.length) return v[0];
  }
  if (app.id === 'md3_music') {
    list = list.filter(a => /-tv-/i.test(a.name) && !/apple-music|standard/i.test(a.name));
  }
  if (app.id === 'simple_live') {
    const hit = list.filter(a => /android-tv-universal\.apk$/i.test(a.name));
    if (hit.length) return hit[0];
  }
  if (app.id === 'panda_tv') {
    const hit = list.filter(a => /^Panda-TV-[\d.]+\.apk$/i.test(a.name));
    if (hit.length) return hit[0];
  }
  if (app.id === 'opentv') {
    const hit = list.filter(a => /^opentv-v[\d.]+\.apk$/i.test(a.name)).sort((x, y) => verCmp((/^opentv-v([\d.]+)/i.exec(y.name) || [])[1] || '', (/^opentv-v([\d.]+)/i.exec(x.name) || [])[1] || ''));
    if (hit.length) return hit[0];
  }
  if (app.id === 'enji_music') {
    list = list.filter(a => !/wearos/i.test(a.name));
  }
  const has = (n, ...keys) => keys.some(k => n.toLowerCase().includes(k));
  if (abi === 'arm64-v8a') {
    const hit = list.filter(a => has(a.name, 'arm64-v8a', 'arm64_v8a', 'arm64') && !has(a.name, 'armeabi', 'v7'));
    if (hit.length) return hit[0];
  } else if (abi === 'armeabi-v7a') {
    const hit = list.filter(a => has(a.name, 'armeabi-v7a', 'armeabi_v7a', 'v7a', 'armeabi') && !has(a.name, 'arm64'));
    if (hit.length) return hit[0];
  } else if (abi === 'universal') {
    const hit = list.filter(a => has(a.name, 'universal', 'generic'));
    if (hit.length) return hit[0];
  }
  // 只有单个 apk 时直接用（TV Bro / Jellyfin / Projectivy 等）
  const noAbi = list.filter(a => !has(a.name, 'arm64', 'armeabi', 'v7a', 'x86'));
  if (noAbi.length === 1) return noAbi[0];
  if (list.length === 1) return list[0];
  return null;
}
async function checkGithubReleases(app, repo) {
  const rels = await fetchJson(`https://api.github.com/repos/${repo}/releases?per_page=12`, true);
  if (!Array.isArray(rels)) throw new Error('releases 返回异常');
  let usable = rels.filter(r => !r.draft && (app.id === 'justplayer' || !r.prerelease) && (app.id === 'dango_player' || app.id === 'meetube_tv' || /^v?\d/i.test(r.tag_name || '')) && Array.isArray(r.assets) && r.assets.some(a => /\.apk$/i.test(a.name)));
  if (!usable.length) throw new Error('没有可用 APK 资产');
  // 当前用 Stable 通道的（SmartTube），不要被名字带 Beta 的发布覆盖
  if (/stable/i.test(app.variants[0].url)) {
    const stable = usable.filter(r => !/beta/i.test(r.name || '') && r.assets.some(a => /stable/i.test(a.name)));
    if (stable.length) usable = stable;
  }
  const histEntries = [];
  let topEntry = null;
  // GitHub Release 列表默认新→旧；历史里保留旧版本（供「历史版本」面板），但升级只认 >= 当前版本的条目，永不降级
  for (const rel of usable.slice(0, 12)) {
    const vars = [];
    for (const v of app.variants) {
      const a = matchAsset(rel.assets, v, app);
      if (a) vars.push({ abi: v.abi, label: v.label || '', url: a.browser_download_url, size: a.size });
    }
    if (!vars.length) continue;
    let ver = cleanVersion(rel.tag_name, rel.name);
    if (app.id === 'dango_player') {
      const dm = /DangoPlayer\s+([\d.]+)/i.exec(rel.name || '');
      ver = dm ? dm[1] : cleanVersion(rel.name, '');
    }
    if (app.id === 'panda_tv') {
      for (const a of rel.assets || []) {
        const pm = /^Panda-TV-([\d.]+)\.apk$/i.exec(a.name || '');
        if (pm) { ver = pm[1]; break; }
      }
    }
    const entry = { version: ver, vc: app.vc || 0, date: (rel.published_at || '').slice(0, 10), source: 'github', tag: rel.tag_name, variants: vars };
    if (app.id === 'tvbox_osc') entry.version = String(entry.tag || entry.version).replace(/^v/i, '');
    histEntries.push(entry);
    if (!topEntry && verCmp(entry.version, app.version) >= 0) topEntry = entry;
  }
  if (!histEntries.length) throw new Error('Release 资产无法匹配当前变体');
  if (!topEntry) {
    // 上游没有比当前更新的稳定版：保持当前版本不变，但仍回填历史版本
    return { changed: false, version: app.version, variants: app.variants, githubHistory: histEntries };
  }
  const top = topEntry;
  const newVars = app.variants.map(v => {
    const f = top.variants.find(x => x.abi === v.abi);
    return f ? { ...v, url: f.url, size: f.size } : v;
  });
  const changed = top.version !== app.version && newVars.some((v, i) => v.url !== app.variants[i].url);
  return {
    changed,
    version: top.version,
    tag: top.tag,
    variants: newVars,
    githubHistory: histEntries,
  };
}

/* ---------- GitHub 仓库目录 raw 文件（BV） ---------- */
async function checkGithubRaw(app, repo) {
  const m = /\/(?:raw|blob)\/(?:refs\/heads\/)?([^/]+)\/(.+)$/.exec(app.variants[0].url);
  if (!m) throw new Error('无法解析 raw 地址');
  const branch = m[1];
  const relPath = decodeURIComponent(m[2]);
  const dir = path.posix.dirname(relPath);
  const base = path.posix.basename(relPath);
  const idm = /^([A-Za-z]+)_/.exec(base);
  const prefix = idm ? idm[1] + '_' : '';
  const list = await fetchJson(`https://api.github.com/repos/${repo}/contents/${encodeURIComponent(dir).replace(/%2F/g, '/')}?ref=${encodeURIComponent(branch)}`, true);
  if (!Array.isArray(list)) throw new Error('目录列表异常');
  const cands = list.filter(f => f.type === 'file' && new RegExp('^' + prefix + '\\d', 'i').test(f.name));
  if (!cands.length) throw new Error('目录内没有匹配安装包');
  const score = f => {
    const vm = /^[A-Za-z]+_(\d+)(?:_(\d+(?:\.\d+)*))?/.exec(f.name);
    return [Number(vm && vm[1]) || 0, vm && vm[2] ? vm[2] : ''];
  };
  cands.sort((a, b) => {
    const sa = score(a), sb = score(b);
    if (sa[0] !== sb[0]) return sb[0] - sa[0];
    return verCmp(sb[1], sa[1]);
  });
  const best = cands[0];
  const vm = /^[A-Za-z]+_(\d+)(?:_(\d+(?:\.\d+)*))?/.exec(best.name);
  const url = rawUrl(repo, branch, encodeURIComponent(dir) + '/' + encodeURIComponent(best.name));
  const newVc = vm ? Number(vm[1]) : app.vc;
  const newVer = vm && vm[2] ? vm[2] : app.version;
  const changed = newVc > Number(app.vc || 0) || verCmp(newVer, app.version) > 0;
  return {
    changed,
    version: newVer,
    vc: newVc,
    variants: [{ ...app.variants[0], url, size: best.size || app.variants[0].size }],
    githubHistory: [],
  };
}

/* ---------- 野草助手官方直链（302 到带版本号文件名） ---------- */
async function checkYecao(app) {
  const r = await fetch(app.variants[0].url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const finalUrl = r.url || '';
  const cl = Number(r.headers.get('content-length')) || 0;
  try { r.body?.cancel?.(); } catch {}
  const m = /_(\d+(?:\.\d+)+)_/.exec(finalUrl);
  if (!m) throw new Error('重定向地址里没有版本号：' + finalUrl);
  const ver = m[1];
  const changed = verCmp(ver, app.version) > 0;
  return { changed, version: changed ? ver : app.version, variants: app.variants.map(v => ({ ...v, size: cl || v.size })) };
}

/* ---------- 当贝市场页面 ---------- */
async function checkDangbei(app, pageUrl) {
  const html = await fetchText(pageUrl);
  const m = /https:\/\/app\.qingyingyong\.net\/down\/[^"'<> ]+\.apk/.exec(html);
  if (!m) throw new Error('页面里没找到安装包直链');
  const url = m[0];
  const changed = url !== app.variants[0].url;
  let ver = app.version;
  if (changed) {
    const base = decodeURIComponent(url.split('/').pop() || '').replace(/\.apk$/i, '');
    // hstv_8.0.0.12_dangbei / txsp16158_20.6.0.1011_dangbei / cctvxst_7.4.7.dangbei
    let mm = /_([0-9][^_]*?)(?:_dangbei|\.dangbei)?$/i.exec(base);
    if (mm) ver = mm[1].replace(/\.$/, '');
  }
  const size = changed ? (await headSize(url)) || app.variants[0].size : app.variants[0].size;
  return { changed, version: ver, variants: [{ ...app.variants[0], url, size }] };
}

/* ---------- 阿里云镜像 ---------- */
async function checkAliyun(app) {
  const url = app.variants[0].url;
  const dir = url.slice(0, url.lastIndexOf('/') + 1);
  if (app.id === 'kodi') {
    const html = await fetchText(dir);
    const items = [...html.matchAll(/href="(kodi-[^"\/]+-arm64-v8a\.apk)"/g)].map(m => m[1]);
    if (!items.length) throw new Error('镜像目录没有 Kodi 安装包');
    const parsed = items.map(n => { const m = /^kodi-([\d.]+)-([A-Za-z]+)-/ .exec(n); return { n, v: m ? m[1] : '0', code: m ? m[2] : '' }; });
    parsed.sort((a, b) => verCmp(b.v, a.v));
    const best = parsed[0];
    const newUrl = dir + best.n;
    const changed = newUrl !== url;
    return { changed, version: best.v + (best.code ? ' ' + best.code : ''), variants: [{ ...app.variants[0], url: newUrl, size: changed ? (await headSize(newUrl)) || app.variants[0].size : app.variants[0].size }] };
  }
  if (app.id === 'vlc') {
    const parent = 'https://mirrors.aliyun.com/videolan/vlc-android/';
    const html = await fetchText(parent);
    const vers = [...html.matchAll(/href="(\d+\.\d+\.\d+)\/"/g)].map(m => m[1]);
    if (!vers.length) throw new Error('镜像目录没有版本目录');
    vers.sort((a, b) => verCmp(b, a));
    const ver = vers[0];
    const newUrl = `${parent}${ver}/VLC-Android-${ver}-arm64-v8a.apk`;
    const changed = newUrl !== url;
    return { changed, version: ver, variants: [{ ...app.variants[0], url: newUrl, size: changed ? (await headSize(newUrl)) || app.variants[0].size : app.variants[0].size }] };
  }
  throw new Error('不支持的阿里云镜像应用');
}

/* ---------- 快手TV 自建更新仓库 latest.json ---------- */
async function checkKuaishou(app) {
  const repo = 'wangyi81/kuaishoutv-updates';
  const meta = await fetchJson(`https://raw.githubusercontent.com/${repo}/main/latest.json`);
  if (!meta || !meta.versionName) throw new Error('latest.json 异常');
  const vn = String(meta.versionName).replace(/^v/i, '');
  const vc = Number(meta.versionCode) || 0;
  const url = `https://raw.githubusercontent.com/${repo}/main/apk/kuaishoutv-${encodeURIComponent(vn)}.apk`;
  const size = Number(meta.size) || app.variants[0].size;
  const changed = vc > Number(app.vc || 0) || (vc === Number(app.vc || 0) && verCmp(vn, app.version) > 0);
  return { changed, version: changed ? vn : app.version, vc: changed ? vc : app.vc, variants: [{ ...app.variants[0], url, size }], githubHistory: [] };
}

function verCmp(a, b) {
  const pa = String(a || '').split(/[^\d]+/).filter(Boolean).map(Number);
  const pb = String(b || '').split(/[^\d]+/).filter(Boolean).map(Number);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

/* ---------- 历史版本合并 ---------- */
function mergeHistory(app, extraGithub) {
  const cur = app.variants.map(v => ({ abi: v.abi, label: v.label || '', url: v.url, size: v.size }));
  const snap = { version: app.version, vc: app.vc, date: HOST_DATE, source: 'store', variants: cur };
  const existing = Array.isArray(app.history) ? app.history.slice() : [];
  // 保底：当前版本至少在 store 历史里占一条
  const snapKey = h => `${h.source}|${h.version}|${(h.variants || []).map(v => v.abi).join(',')}`;
  const seen = new Set();
  const out = [];
  const push = h => {
    if (!h || !h.version || !Array.isArray(h.variants) || !h.variants.length) return;
    if (h.source === 'github' && !/^\d/.test(String(h.version).trim().replace(/^v/i, ''))) return;
    const k = snapKey(h);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(h);
  };
  if (Array.isArray(extraGithub)) {
    extraGithub.slice().sort((a, b) => verCmp(b.version, a.version)).forEach(push);
  }
  // 始终补一条「当前版本」的商店快照（若已有同版本 github 记录也保留 store 快照，用于回退与来源区分）
  if (!existing.some(h => h.source === 'store' && h.version === snap.version && h.variants[0] && h.variants[0].url === snap.variants[0].url)) {
    const oldStore = existing.filter(h => h.source === 'store').map(h => ({ ...h, source: 'store' }));
    // 旧 store 最上面那条是上一次的当前版本，原样保留
    oldStore.forEach(push);
  } else {
    existing.filter(h => h.source === 'store').forEach(push);
  }
  // 旧的 github 记录（如果这次没抓到）也保留
  existing.filter(h => h.source === 'github').forEach(push);
  // 当前快照放最前面（store 分组内最新）
  const storeCur = { ...snap };
  if (out.some(h => h.source === 'store' && h.version === storeCur.version && h.variants[0].url === storeCur.variants[0].url)) {
    // keep
  } else {
    out.unshift(storeCur);
  }
  // 裁剪：github 最多 10 条，store 最多 10 条
  const gh = out.filter(h => h.source === 'github').slice(0, 10);
  const st = out.filter(h => h.source === 'store').slice(0, 10);
  return [...gh, ...st];
}

async function main() {
  const catalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
  let changedCount = 0, failCount = 0;
  for (const app of catalog.apps) {
    if (ONLY && !ONLY.has(app.id)) continue;
    const src = app.sourceUrl || '';
    const gm = /^https:\/\/github\.com\/([^/]+)\/([^/#?]+)/.exec(src);
    const ghRepo = app.repo || (gm ? gm[1] + '/' + gm[2] : '');
    try {
      let r = null, mode = '';
      const relRepo = ((/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\//.exec(app.variants[0].url) || []).slice(1, 3)).join('/');
      if (app.id === 'kuaishou_tv') { mode = 'kuaishou'; r = await checkKuaishou(app); }
      else if (ghRepo && relRepo && relRepo === ghRepo) { mode = 'github-releases'; r = await checkGithubReleases(app, ghRepo); }
      else if (ghRepo && /\/raw\//.test(app.variants[0].url)) { mode = 'github-raw'; r = await checkGithubRaw(app, ghRepo); }
      else if (/^https:\/\/api\.yecao\.me\//.test(app.variants[0].url)) { mode = 'yecao'; r = await checkYecao(app); }
      else if (/^https:\/\/www\.dangbei\.com\/app\/tv\//.test(src)) { mode = 'dangbei'; r = await checkDangbei(app, src); }
      else if (/mirrors\.aliyun\.com/.test(app.variants[0].url)) { mode = 'aliyun'; r = await checkAliyun(app); }
      else { console.log(`· ${app.id}: 跳过（${/dl\.hdslb\.com/.test(app.variants[0].url) ? '官方 latest 通道，始终最新' : '无自动检测规则'}）`); app.history = mergeHistory(app, app.history && app.history.filter(h => h.source === 'github')); continue; }

      if (r.changed) {
        console.log(`↑ ${app.id}: ${app.version} → ${r.version}（${mode}）`);
        const prevSnap = { version: app.version, vc: app.vc, date: HOST_DATE, source: 'store', variants: app.variants.map(v => ({ abi: v.abi, label: v.label || '', url: v.url, size: v.size })) };
        app.history = Array.isArray(app.history) ? app.history : [];
        if (!app.history.some(h => h.source === 'store' && h.version === prevSnap.version && h.variants[0].url === prevSnap.variants[0].url)) {
          app.history.unshift(prevSnap);
        }
        app.variants = r.variants;
        app.version = r.version;
        if (r.vc) app.vc = r.vc;
        app.sizeMin = Math.min(...app.variants.map(v => v.size || 0).filter(Boolean));
        app.updatedAt = HOST_DATE;
        changedCount++;
      } else {
        console.log(`✓ ${app.id}: 已是最新 v${app.version}（${mode}）`);
      }
      const merged = mergeHistory(app, r.githubHistory || (app.history || []).filter(h => h.source === 'github'));
      app.history = merged;
    } catch (e) {
      failCount++;
      console.log(`✗ ${app.id}: 检查失败（保持原样）— ${e.message}`);
      app.history = mergeHistory(app, app.history && app.history.filter(h => h.source === 'github'));
    }
  }
  if (changedCount > 0 || args.includes('--force-write')) {
    catalog.generatedAt = new Date().toISOString().slice(0, 19) + '+08:00';
    if (!DRY) fs.writeFileSync(CATALOG_FILE, JSON.stringify(catalog, null, 1) + '\n');
    console.log(`\n已更新 ${changedCount} 款应用${DRY ? '（--dry-run，未写入）' : ''}，失败 ${failCount} 款`);
    process.exitCode = changedCount > 0 ? 0 : 0;
  } else {
    console.log(`\n没有应用需要更新（失败 ${failCount} 款）`);
  }
}
main().catch(e => { console.error('update_catalog 失败：', e); process.exit(1); });