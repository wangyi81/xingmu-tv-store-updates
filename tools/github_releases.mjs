/**
 * 星幕应用商店 · GitHub Releases 同步（零依赖，Node 18+）
 *
 * 除了把文件放在 main 分支外，每个版本还在更新仓库的 GitHub Releases 页生成一条带 tag 的 Release，
 * 并把 APK 作为 Release 资产上传，方便别人直接从 Releases 页下载（客户端自更新仍读 latest.json，不依赖这里）。
 *
 * 规则：tag = v<versionName>；Release 名 = 「星幕应用商店 v<versionName>」；
 *      正文 = 版本信息 + 更新内容；资产名 = APK 文件名。重复执行是幂等的（已存在则跳过）。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const OWNER = 'wangyi81';
const REPO = 'xingmu-tv-store-updates';
const API = 'https://api.github.com';
const UPLOAD_API = 'https://uploads.github.com';

export function readGithubToken() {
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) return process.env.GITHUB_TOKEN.trim();
  const f = path.join(os.homedir(), '.config', 'xingmu', 'github.token');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; }
}

function headers(token, extra = {}) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'xingmu-release',
    ...extra,
  };
}

async function api(token, method, url, body, extraHeaders = {}) {
  const r = await fetch(url, {
    method,
    headers: headers(token, extraHeaders),
    body,
    signal: AbortSignal.timeout(60000),
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: r.status, data };
}

function changelogMarkdown(rel) {
  const lines = [];
  lines.push(`**版本** v${rel.versionName}（versionCode ${rel.versionCode}）　**发布时间** ${rel.publishedAt || ''}`);
  if (rel.size) lines.push(`**安装包** ${(rel.size / 1048576).toFixed(2)} MB（${rel.size} 字节）`);
  if (rel.sha256) lines.push(`**SHA-256** \`${rel.sha256}\``);
  if (rel.force) lines.push('> 此版本为强制更新，旧版本必须升级。');
  lines.push('');
  lines.push('### 更新内容');
  for (const item of (rel.changelog || [])) lines.push(`- ${item}`);
  lines.push('');
  lines.push('### 下载');
  lines.push(`- 直接下载本页 Assets 里的 APK（兼容 Android 5.0+ / 电视盒子）。`);
  lines.push(`- 已安装旧版本的电视端应用会在启动时自动提示升级到本版本。`);
  lines.push(`- 固定下载地址：\`https://raw.githubusercontent.com/${OWNER}/${REPO}/main/${rel.apkPath}\``);
  return lines.join('\n');
}

/**
 * 确保某个版本存在 GitHub Release 且 APK 资产已上传。
 * @param {string} token GitHub PAT（需该仓库 Contents 读写权限即可创建 Release）
 * @param {object} rel history.json 里的版本对象（versionCode/versionName/apkPath/changelog…）
 * @param {string} apkAbs APK 本地绝对路径
 * @returns {Promise<{tag:string, action:string, url:string}>}
 */
export async function ensureRelease(token, rel, apkAbs) {
  const tag = `v${rel.versionName}`;
  const title = `星幕应用商店 v${rel.versionName}`;
  const body = changelogMarkdown(rel);
  const assetName = path.basename(apkAbs);
  const assetBytes = fs.statSync(apkAbs).size;

  let release = null;
  let action = '';
  const found = await api(token, 'GET', `${API}/repos/${OWNER}/${REPO}/releases/tags/${encodeURIComponent(tag)}`);
  if (found.status === 200) {
    release = found.data;
    // 标题/正文与版本信息不一致时（例如手动改过）同步回来
    if (release.name !== title || release.body !== body) {
      const patched = await api(token, 'PATCH', `${API}/repos/${OWNER}/${REPO}/releases/${release.id}`,
        JSON.stringify({ name: title, body }), { 'Content-Type': 'application/json' });
      if (patched.status === 200) release = patched.data;
    }
  } else if (found.status === 404) {
    const created = await api(token, 'POST', `${API}/repos/${OWNER}/${REPO}/releases`, JSON.stringify({
      tag_name: tag,
      target_commitish: 'main',
      name: title,
      body,
      draft: false,
      prerelease: false,
    }), { 'Content-Type': 'application/json' });
    if (created.status !== 201 && created.status !== 422) {
      throw new Error(`创建 Release ${tag} 失败：HTTP ${created.status} ${JSON.stringify(created.data).slice(0, 300)}`);
    }
    if (created.status === 422) {
      // tag 已存在（例如之前手动打过），再取一次
      const again = await api(token, 'GET', `${API}/repos/${OWNER}/${REPO}/releases/tags/${encodeURIComponent(tag)}`);
      if (again.status !== 200) throw new Error(`Release ${tag} 已存在但无法读取：HTTP ${again.status}`);
      release = again.data;
      action = '跳过(已存在)';
    } else {
      release = created.data;
      action = '已创建 Release';
    }
  } else {
    throw new Error(`查询 Release ${tag} 失败：HTTP ${found.status} ${JSON.stringify(found.data).slice(0, 300)}`);
  }

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const existing = assets.find(a => a.name === assetName);
  let assetUploaded = false;
  if (existing) {
    if (Number(existing.size) === assetBytes) {
      assetUploaded = false;
    } else {
      await api(token, 'DELETE', `${API}/repos/${OWNER}/${REPO}/releases/assets/${existing.id}`);
    }
  }
  const stillMissing = !existing || Number(existing.size) !== assetBytes;
  if (stillMissing) {
    const uploadUrl = `${UPLOAD_API}/repos/${OWNER}/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(assetName)}`;
    const r = await fetch(uploadUrl, {
      method: 'POST',
      headers: headers(token, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': String(assetBytes) }),
      body: fs.readFileSync(apkAbs),
      signal: AbortSignal.timeout(120000),
    });
    if (r.status !== 201) {
      const t = await r.text();
      throw new Error(`上传 Release 资产 ${assetName} 失败：HTTP ${r.status} ${t.slice(0, 300)}`);
    }
    assetUploaded = true;
  }
  if (!action) action = assetUploaded ? '已存在 Release，补传 APK' : '已存在，跳过';
  return { tag, action, url: release.html_url || `https://github.com/${OWNER}/${REPO}/releases/tag/${tag}` };
}