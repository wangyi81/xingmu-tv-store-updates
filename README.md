# 星幕应用商店 · 更新仓库（xingmu-tv-store-updates）

这是「星幕应用商店（`com.xingmu.tvstore`）」的**公开更新服务器**：只放版本清单 `latest.json`、历史记录和签名 APK。
不运行后端进程、不收集任何数据——客户端和下载页直接读取这里的静态文件，效果和各大应用商店的「检查更新 → 下载安装」一致。

- 落地下载页（GitHub Pages）：<https://wangyi81.github.io/xingmu-tv-store-updates/>
- 仓库地址：<https://github.com/wangyi81/xingmu-tv-store-updates>

## 文件结构

| 文件 | 说明 |
|---|---|
| `latest.json` | **客户端读取的版本清单**：最新 versionCode / versionName、体积、SHA-256、下载路径、是否强制更新、更新日志、下载线路 |
| `history.json` | 全部已发布版本的记录（最新在前），落地页「历史版本」用 |
| `apk/xingmu-tv-store-<版本>.apk` | 每个版本的签名安装包（只增不改，方便回退） |
| `apk/xingmu-tv-store-latest.apk` | 始终等于最新版，固定链接兜底 |
| `index.html` | 下载落地页（手机 / 电脑 / 电视浏览器打开即可下载最新版） |
| `tools/publish_release.mjs` | **发布脚本**：校验 APK → 写入 APK 与 JSON → git 提交推送 → 同步 GitHub Release |
| `tools/github_releases.mjs` | GitHub Releases 同步模块：每个版本建一条带 tag 的 Release 并上传 APK 资产（幂等） |
| `tools/backfill_releases.mjs` | 为 `history.json` 里的历史版本批量补建 Release（已存在的跳过） |
| `tools/check_update.mjs` | **自检脚本**：模拟旧版本客户端，测所有线路能否拿到更新并完成下载校验 |
| `tools/apply_request.mjs` | 云端发布用：读取 `.github/release-request.json`，下载并校验 APK 后调用发布脚本 |
| `.github/workflows/sync-release.yml` | GitHub Actions：收到发布请求后自动把 APK 拉进仓库、提交、开启 Pages |
| `.github/release-request.json` | 最近一次发布请求（APK 地址 + 版本号 + 更新日志），改动它会触发云端发布 |

## 客户端协议（latest.json）

```json
{
  "schema": 1,
  "appId": "com.xingmu.tvstore",
  "appName": "星幕应用商店",
  "versionCode": 2,
  "versionName": "1.1.0",
  "publishedAt": "2026-12-25T20:00:00+08:00",
  "size": 1482000,
  "sha256": "…",
  "apkPath": "apk/xingmu-tv-store-1.1.0.apk",
  "latestApkPath": "apk/xingmu-tv-store-latest.apk",
  "force": false,
  "minSupportedVersionCode": 1,
  "changelog": ["新增应用内检查更新", "…"],
  "mirrors": [
    { "id": "gh-proxy", "name": "加速线路 gh-proxy", "base": "https://gh-proxy.com/https://raw.githubusercontent.com/wangyi81/xingmu-tv-store-updates/main/" },
    { "id": "ghproxy-net", "name": "加速线路 ghproxy.net", "base": "https://ghproxy.net/https://raw.githubusercontent.com/wangyi81/xingmu-tv-store-updates/main/" },
    { "id": "raw-github", "name": "GitHub 直连", "base": "https://raw.githubusercontent.com/wangyi81/xingmu-tv-store-updates/main/" },
    { "id": "jsdelivr", "name": "jsDelivr CDN", "base": "https://cdn.jsdelivr.net/gh/wangyi81/xingmu-tv-store-updates@main/" },
    { "id": "github-pages", "name": "GitHub Pages", "base": "https://wangyi81.github.io/xingmu-tv-store-updates/" }
  ]
}
```

**更新判定规则（客户端）**

1. 依次尝试内置的多条 `latest.json` 地址，拿到第一份合法清单（8 秒超时 / 条）。
2. `latest.versionCode > 本机 versionCode` → 有新版本，弹窗提示。
3. `force == true` 或 `本机 versionCode < minSupportedVersionCode` → **强制更新**，不提供「稍后」。
4. 下载地址 = `mirrors[i].base + apkPath`，逐条线路尝试；下载完成后校验 `PK` 文件头、字节数 `size`、`sha256`，再调起系统安装器。
5. 本机已是最新（`versionCode >= latest.versionCode`）→ 不打扰。

> 当前已发布的 **v1.0.0 没有内置检查逻辑**；从 **v1.1.0** 起才带「启动自动检查 + 设置里手动检查」。所以第一次需要手动装一次 v1.1.0，之后旧版本（1.0.0 及以上任何旧版）都会收到更新提示。

## 发布新版本

> 每次运行 `publish_release.mjs` 发布成功后，会自动在 [Releases](https://github.com/wangyi81/xingmu-tv-store-updates/releases) 页创建 `v<版本号>` 的 Release 并把 APK 作为资产上传，别人也可以直接从 Releases 下载；客户端自更新仍读取 `latest.json`，不依赖 Releases。Release 同步失败只提示、不影响发布与更新。手动补建历史 Release 可运行 `node tools/backfill_releases.mjs`。

在装有本仓库和 `xingmu-tv-store` 工程源码的机器上（Node 18+，有 `git`、`aapt2`）：

```bash
cd xingmu-tv-store-updates

# 1) 构建 APK：先改 apk-build/AndroidManifest.xml 里的 versionCode / versionName，再 ./build.sh
# 2) 发布
GITHUB_TOKEN=github_pat_xxx node tools/publish_release.mjs \
  --apk ../xingmu-tv-store/dist/xingmu-tv-store-1.1.0.apk \
  --version-code 2 \
  --version-name 1.1.0 \
  --changelog "新增应用内检查更新与更新弹窗" \
  --changelog "设置页新增「检查更新」"
```

脚本会：

1. 用 `aapt2` 校验 APK 的包名（`com.xingmu.tvstore`）、`versionCode`、`versionName` 与参数一致；
2. 拒绝发布 `versionCode` 不大于线上最新版本（防止线上版本回退；重发同一版本需加 `--allow-same-version`）；
3. 复制 APK 为 `apk/xingmu-tv-store-<versionName>.apk` 和 `apk/xingmu-tv-store-latest.apk`；
4. 重写 `latest.json`、更新 `history.json`；
5. `git commit` 并推送（使用环境变量 `GITHUB_TOKEN` 或 `~/.config/xingmu/github.token`）；
6. 尽力刷新 jsDelivr 缓存，并打印落地页与下载地址。

常用可选参数：`--force`（强制更新）、`--min-version-code N`（低于 N 的旧版强制升级）、`--dry-run`、`--no-push`。

### 云端发布（无需本地令牌）

更新仓库自带 GitHub Actions（`.github/workflows/sync-release.yml`）：把 APK 上传到任意可公网下载的地址（例如豆包对话附件 CDN），改 `.github/release-request.json` 并提交，云端就会自动完成发布：

```json
{
  "apkUrl": "https://…/xingmu-tv-store-1.1.0.apk",
  "versionCode": 2,
  "versionName": "1.1.0",
  "changelog": ["新增应用内检查更新与更新弹窗", "设置页新增「检查更新」"],
  "force": false,
  "sha256": "可选：下载后的校验值",
  "size": 0
}
```

云端流程：下载 APK → 校验 PK 头 / `sha256` / 大小 → 写入 `apk/`、`latest.json`、`history.json` → 提交推送 → 首次运行时自动开启 GitHub Pages。

### 推送凭据

需要一个对 **本仓库** 有 Content 读写权限的 GitHub Fine-grained PAT：

1. 打开 <https://github.com/settings/personal-access-tokens/new>，名称随意（如 `xingmu-release`），有效期建议 1 年以上；
2. Repository access → Only select repositories → 只选 `wangyi81/xingmu-tv-store-updates`；
3. Repository permissions：**Contents: Read and write**、**Pages: Read and write**（启用/更新 Pages 用，可选），其余保持 No access；
4. 生成后保存到本机：

```bash
mkdir -p ~/.config/xingmu
printf '%s' 'github_pat_xxx' > ~/.config/xingmu/github.token
chmod 600 ~/.config/xingmu/github.token
```

## 发布后自检

```bash
node tools/check_update.mjs --version-code 1   # 模拟 1.0.0 旧客户端：应判定「有更新」并完成下载与 SHA-256 校验
node tools/check_update.mjs --version-code 2   # 模拟最新客户端：应判定「已是最新版本」
```

输出会列出每条清单线路 / 下载线路的 HTTP 状态、耗时与失败原因，方便判断你所在网络下哪条线路最快。

## 线路说明

| id | 地址 | 说明 |
|---|---|---|
| `gh-proxy` | `https://gh-proxy.com/https://raw.githubusercontent.com/…` | 国内可直连的 GitHub 加速，作为默认线路 |
| `ghproxy-net` | `https://ghproxy.net/https://raw.githubusercontent.com/…` | 备用加速 |
| `raw-github` | `https://raw.githubusercontent.com/…` | GitHub 原始地址，海外 / 部分宽网可直连 |
| `jsdelivr` | `https://cdn.jsdelivr.net/gh/…@main/` | CDN，有缓存延迟（清缓存接口 `https://purge.jsdelivr.net/…`） |
| `github-pages` | `https://wangyi81.github.io/xingmu-tv-store-updates/` | 落地页同源，Pages 缓存约 10 分钟 |

客户端按 `mirrors` 顺序尝试，失败自动切下一条；如需增减线路，改 `tools/publish_release.mjs` 里的 `MIRRORS` 后重新发布或用 `--allow-same-version` 重发即可。

## 备注

- 仓库完全公开，任何人可读取；只放安装包和版本信息，不放服务器密钥或用户数据。
- APK 签名统一用 `xingmu-tv-store/apk-build/keystore/xingmu-release.keystore`，保证与 v1.0.0 同签名、可覆盖安装。
- GitHub 在国内部分宽带下可能不稳定，因此内置多条加速线路；若后续迁到自己的域名/服务器，只要保持 `latest.json` 协议不变，改客户端内置的清单地址即可。
## 远程应用目录 `catalog.json` 与每日自动追新（v1.2.0+）

- `catalog.json`：星幕应用商店客户端每次启动异步拉取的远程目录（schema 1），包含全部收录应用、版本、下载线路、分类、精选，以及每个应用的 `history` 历史版本（`source: "github"` 来自上游 GitHub Releases，`source: "store"` 为商店收录过的版本快照）。
- 客户端通过 jsDelivr / Fastly / gh-proxy / GitHub Raw / ghproxy.net 多线路并发拉取并缓存，拉取失败自动回退到 APK 内置目录；只有内容变化时才无感刷新界面。
- `tools/update_catalog.mjs`：逐个应用检查上游新版本（GitHub Releases、GitHub 仓库目录 raw 文件、当贝市场详情页、阿里云镜像目录）。发现新版本时更新版本号/下载地址/大小，并把旧版本沉淀进 `history`；GitHub 项目同时抓取官方历史 Release 写入 `history`（供客户端详情页「历史版本」弹窗展示）。
- `.github/workflows/update-catalog.yml`：每天北京时间 04:10 自动运行上述脚本，有变化就自动提交并推送 `catalog.json`；也支持在 Actions 页面手动 `workflow_dispatch`。
- 本地干跑：`GITHUB_TOKEN=... node tools/update_catalog.mjs --dry-run [--only kodi,vlc]`。
