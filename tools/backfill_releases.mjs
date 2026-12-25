#!/usr/bin/env node
/** 为 history.json 里的所有历史版本补建 GitHub Release（幂等，已存在的跳过）。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureRelease, readGithubToken } from './github_releases.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const token = readGithubToken();
if (!token) { console.error('缺少 GitHub 凭据（GITHUB_TOKEN 或 ~/.config/xingmu/github.token）'); process.exit(1); }
const history = JSON.parse(fs.readFileSync(path.join(ROOT, 'history.json'), 'utf8'));
const versions = [...history.versions].sort((a, b) => a.versionCode - b.versionCode);
let failed = 0;
for (const rel of versions) {
  const apkAbs = path.join(ROOT, rel.apkPath);
  if (!fs.existsSync(apkAbs)) { console.error(`✗ v${rel.versionName} 缺少 APK：${rel.apkPath}`); failed++; continue; }
  try {
    const r = await ensureRelease(token, rel, apkAbs);
    console.log(`✓ v${rel.versionName}（vc${rel.versionCode}）${r.action} → ${r.url}`);
  } catch (e) {
    console.error(`✗ v${rel.versionName}：${e.message}`);
    failed++;
  }
}
process.exit(failed ? 1 : 0);
