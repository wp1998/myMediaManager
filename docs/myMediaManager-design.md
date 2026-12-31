# myMediaManager 项目设计文档

> 版本：v1.0（方案定稿）  
> 日期：2026-12-17  
> 状态：Plan 模式，等待执行 P0

---

## 1. 项目概述

**myMediaManager** 是 tinyMediaManager（TMM）的 Web 版本，部署在群晖 NAS 上，用于管理 NAS 上的电影与剧集：

- 扫描并管理 NAS 媒体库（电影、剧集、季、单集）
- 刮削和编辑元数据（TMDB）、图片（海报/背景/logo/季图/单集图）、主题曲
- 发现直接复制进共享目录的原始影视文件，自动识别、刮削并**整理成 Jellyfin 可直接读取的目录结构与 NFO/图片**，替代「在电脑上手工整理再上传」的流程
- 与 Jellyfin 联动：读取观看状态、整理/写回后触发刷新

**不做什么**：网页播放视频、修改视频内容、修改字幕内容、删除媒体文件。

---

## 2. 运行环境与分工

| 环节 | 运行位置 | 说明 |
|---|---|---|
| 开发、构建（`npm run build`） | 开发电脑 | 仅开发环境 |
| 部署（`npm run deploy`） | 电脑 → NAS | 复制构建产物、PHP API、引擎 bundle 到 NAS |
| Web 页面 / API / 鉴权 | **NAS Web Station PHP 7.4** | 浏览器访问 `http://192.168.1.37/mediamanager/` |
| 扫描、NFO 解析、TMDB 刮削、图片下载、写 NFO/图片、移动改名、主题曲、Jellyfin 同步、批量任务 | **NAS Node.js 26 引擎** | PHP `exec` 调用 `/usr/local/bin/node data/engine/engine.bundle.mjs` |
| 数据库、备份、缓存、日志 | **NAS 本地磁盘** | `data/` 目录（位于站点根之外） |
| 媒体读写 | **NAS 本地路径** | `/volume1/电影`、`/volume1/电视剧`（不走 SMB） |

**关键原则**：刮削与整理全部在 NAS 上执行；开发电脑只是写代码和构建，关机不影响线上任务。

### 环境信息

- NAS：群晖 `192.168.1.37`，DSM Web Station，Node v26（`/usr/local/bin/node`）
- 共享：`电影`（`Y:`）、`电视剧`（`Z:`）、`web`、`music` 等
- 部署目标：`\\192.168.1.37\web\mediamanager`，访问 URL `/mediamanager/`
- 本地：Windows，`F:\Project\myMediaManager`（当前为空目录），PHP 7.4.33，Node v20.10（需升级）
- Jellyfin：`http://192.168.1.37:8096`，10.8.13，服务器名 `jellyfin-WP`，已有 API Key

---

## 3. 媒体库现状基线

| 项目 | 数量 |
|---|---|
| 电影 | **2182** 部（9 部缺 poster/fanart，4 个目录无视频，158 个目录有多个 NFO） |
| 剧集 | **318** 部 / **879** 季 / **10185** 集 |
| 已有 `theme.mp3` | **229 / 318** 部剧 |
| NFO 总数（电影目录内） | 2337 个，TMM 4.3.13 生成，Kodi 格式，中文元数据完整，图片为 `image.tmdb.org` 链接 |

### 现有命名规范（整理目标）

**电影**
```
片名 (年份)/
  片名 (年份) 1080p AAC.mkv
  片名 (年份) 1080p AAC.nfo
  片名 (年份) 1080p AAC-mediainfo.xml（可选）
  poster.jpg
  fanart.jpg
  logo.png / clearart.png / disc.png / banner.jpg / thumb.jpg（有则刮削）
  movieset-poster.jpg / movieset-fanart.jpg（合集）
```

**剧集**
```
剧名 (年份)/
  tvshow.nfo
  poster.jpg / fanart.jpg / logo.png / backdropN.jpg / keyart.jpg / thumb.jpg
  season01-poster.jpg … seasonNN-poster.jpg
  season-specials-poster.jpg
  theme.mp3
  Season 1/                         ← 不补零
    剧名 - S01E01 - 集名 - 1080p.mp4
    剧名 - S01E01 - 集名 - 1080p.nfo
    剧名 - S01E01 - 集名 - 1080p-thumb.jpg（旧文件也有同名 .jpg）
```

- 中文标题优先，原名写入 NFO `originaltitle`
- 分集视频文件名分辨率后缀可选，不强制统一带分辨率后缀（可带 `- 1080p`，也可不带）
- 字幕随视频移动并重命名为 Jellyfin 约定（`视频名.zh.srt`）
- 发布组杂项、sample、广告文本及隐藏文件（如 Thumbs.db）在整理时删除，删除操作保存到系统日志

---

## 4. 核心流程

```
你把原始影视文件/文件夹 copy 进 电影 / 电视剧 共享
        │
        ▼
应用扫描两个共享根目录，自动分类：
  ├─ 已整理（有匹配 NFO + 规范命名）→ 媒体库
  ├─ 待整理（原始发布名/无 NFO/散落视频/新剧集）→ 待整理列表
  └─ 异常（空目录、无视频、无法识别）→ 待处理，不自动动
        │
        ▼
待整理项：解析文件名 + TMDB 匹配（置信度 / 手动搜索修正）
        │
        ▼
整理预览：类型（电影/剧集）、标题、年份、季/集、目标路径、需下载的图片/NFO
        │
        ▼
确认整理：同卷移动改名 → 刮削写 NFO/图片/theme.mp3 → 记录操作日志 → 刷新 Jellyfin
        │
        ▼
正式库（Jellyfin 直接可读）
```

- 不建独立收件箱、不做上传
- 已整理的 2182 部电影 / 318 部剧只读展示（单部编辑/重刮除外）
- 待整理可单个或批量确认
- 重复影片（同 tmdbid）**每次询问**：作为多版本（如 `- 2160p`）/ 跳过 / 仍单独整理
- 整理可**撤销**：操作日志记录每次移动与覆盖，可移回原处并恢复备份

---

## 5. 待整理识别规则

- **电影**
  - 顶层目录没有匹配视频的 NFO、目录名不是 `片名 (年份)` 规范形式、或根目录散落视频文件 → 待整理
  - 已有 NFO 但缺海报的 9 部 → 归为「缺图」而非待整理
  - 遗留旧命名 NFO（如 `...h264-720p AC3-6ch.nfo`）自动忽略
- **剧集**
  - 无 `tvshow.nfo` 的新剧目录 → 待整理
  - 已有剧集的 `Season N` 下新出现、无同名 NFO 的视频 → 仅该集待整理
- 异常目录（空目录、无视频、无法识别）列出不自动处理
- 文件名解析覆盖：`S01E01`、`1x01`、`第x季/第x集`、`E01`、多集连播、季目录上下文、中英文/原始文件名、年份歧义
- 分辨率/音轨：`mediainfo.js`（WASM）探测，失败回退文件名解析，再不行留空可手动填
- 低置信度一律进「待确认」，不自动整理

---

## 6. 技术架构

```
浏览器 React 19 + TS + Vite 6（Hash 路由，/mediamanager/）
   │  /mediamanager/api/*.php
   ▼
PHP 7.4 API（Web Station）── PDO SQLite 读为主 + 小状态写入
   │                          favorites / drafts / lists / settings / 建任务
   │ exec
   ▼
Node 26 引擎（单文件 bundle，node:sqlite）
   scan / scrape / apply / organize / artwork / theme / jellyfin / job
   │
   ├── TMDB（https://api.tmdb.org/3）
   ├── Jellyfin（http://192.168.1.37:8096）
   └── /volume1/电影、/volume1/电视剧
```

- **同一份 `app.db`**：WAL 模式 + `busy_timeout=5000`；PHP 以读为主，Node 承担重写入
- **PHP**：鉴权、查询筛选排序分页、读取图片/缓存、保存草稿/收藏/设置、入队任务、轮询进度
- **Node 引擎**：目录扫描分类、NFO 解析与合并、TMDB、图片下载、文件移动、写 NFO/图片、Jellyfin 同步、批处理（esbuild 打包单文件）
- **任务队列**：PHP 写 `jobs` 表 → `nohup node engine.bundle.mjs job --id=... &` 后台执行 → 进度写回 DB → 前端轮询
- **图片**：本地海报经 `api/image.php` 路径校验后流式输出；TMDB 图片经缓存代理
- **构建/部署**：`npm run build` → `npm run deploy`（保留远端 `data/`）→ `npm run verify`

### 网络探测结论（开发电脑上测得，P0 需在 NAS 上复测）

| 目标 | 结果 |
|---|---|
| `api.themoviedb.org` | ❌ ECONNREFUSED（被墙） |
| `api.tmdb.org` | ✅ 可达（401 = 需 Key） |
| `image.tmdb.org` | ✅ 200 |
| `api.thetvdb.com` | ❌ 不可达 |
| `api.bgm.tv` | ❌ 不可达 |
| `www.omdbapi.com` | ✅ 可达（需 Key） |
| `api.trakt.tv` | ✅ 可达 |
| Jellyfin `192.168.1.37:8096` | ✅ Jellyfin 10.8.13 |
| `tvthemes.plexapp.com` | ⚠️ Cloudflare 403 |
| ThemerrDB | ⚠️ DNS 解析失败 |

---

## 7. SQLite 数据设计

**文件位置**：`data/app.db`（站点根指向 `public/`，`data/` 在站点根之外，Web 无法直接下载；若 Web Station 不支持子目录根，则放 `web/mediamanager-data/`，P0 实测确定）。

**连接参数**：`journal_mode=WAL`、`synchronous=NORMAL`、`foreign_keys=ON`、`busy_timeout=5000`

**数据量预估**：总行数约 15~20 万，DB 大小约 30~80 MB，SQLite 轻松支撑。

### 表结构

```sql
schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)

items (
  id TEXT PRIMARY KEY,              -- mv_<hash> / tv_<hash>
  type TEXT NOT NULL,               -- movie | tv
  title TEXT, original_title TEXT, sort_title TEXT,
  year INTEGER, tmdb_id TEXT, imdb_id TEXT, tvdb_id TEXT,
  rating REAL, votes INTEGER, runtime INTEGER,
  overview TEXT, tagline TEXT, mpaa TEXT, premiered TEXT, status TEXT,
  watched INTEGER DEFAULT 0, play_count INTEGER DEFAULT 0, favorite INTEGER DEFAULT 0,
  set_id TEXT,                      -- 电影合集
  folder_path TEXT, nfo_path TEXT, nfo_hash TEXT, nfo_mtime INTEGER,
  state TEXT DEFAULT 'ok',          -- ok | missing_artwork | pending | anomaly
  extra_json TEXT, created_at TEXT, updated_at TEXT
)

episodes (
  id TEXT PRIMARY KEY,              -- ep_<showid>_S01E02
  show_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  season INTEGER, episode INTEGER,
  title TEXT, original_title TEXT, overview TEXT, air_date TEXT,
  runtime INTEGER, rating REAL, tmdb_id TEXT,
  watched INTEGER DEFAULT 0, play_count INTEGER DEFAULT 0,
  nfo_path TEXT, nfo_hash TEXT, state TEXT DEFAULT 'ok'
)

collections (tmdb_id TEXT PRIMARY KEY, name TEXT, overview TEXT, poster_path TEXT, fanart_path TEXT)

genres (id INTEGER PRIMARY KEY, name TEXT UNIQUE)
item_genres (item_id TEXT, genre_id INTEGER, PRIMARY KEY (item_id, genre_id))
countries / item_countries
studios / item_studios
tags / item_tags
people (id INTEGER PRIMARY KEY, tmdb_id TEXT, name TEXT, profile_path TEXT)
credits (item_id TEXT, person_id INTEGER, role TEXT, character TEXT, ord INTEGER)  -- actor/director/writer

artworks (
  id INTEGER PRIMARY KEY, item_id TEXT, kind TEXT,
  season INTEGER, episode INTEGER, source TEXT,   -- local | tmdb
  url TEXT, file_path TEXT, language TEXT, selected INTEGER DEFAULT 0
)

files (
  id INTEGER PRIMARY KEY, item_id TEXT, path TEXT, kind TEXT,  -- video|subtitle|nfo|theme|other
  size INTEGER, mtime INTEGER, resolution TEXT, video_codec TEXT,
  audio_codec TEXT, duration REAL, media_json TEXT
)

tmdb_cache (cache_key TEXT PRIMARY KEY, payload TEXT, expires_at INTEGER)

drafts (item_id TEXT PRIMARY KEY, base_hash TEXT, changes_json TEXT, updated_at TEXT)

pending_items (
  id INTEGER PRIMARY KEY, source_path TEXT UNIQUE, guessed_type TEXT,
  title TEXT, year INTEGER, season INTEGER, episode INTEGER,
  confidence REAL, tmdb_id TEXT, status TEXT,  -- pending | matched | ready | organizing | done | failed | ignored
  plan_json TEXT, created_at TEXT, updated_at TEXT
)

jobs (
  id TEXT PRIMARY KEY, type TEXT, status TEXT, progress INTEGER, total INTEGER,
  payload_json TEXT, result_json TEXT, log_path TEXT,
  created_at TEXT, started_at TEXT, finished_at TEXT
)

operations (
  id TEXT PRIMARY KEY, type TEXT, item_id TEXT, status TEXT,
  created_at TEXT, undone_at TEXT
)
operation_steps (id INTEGER PRIMARY KEY, operation_id TEXT, action TEXT, src TEXT, dst TEXT, backup_path TEXT, status TEXT)

backups (id INTEGER PRIMARY KEY, operation_id TEXT, original_path TEXT, backup_path TEXT, created_at TEXT)

settings (key TEXT PRIMARY KEY, value TEXT)          -- 非敏感配置
lists (id INTEGER PRIMARY KEY, name TEXT, created_at TEXT)
list_items (list_id INTEGER, item_id TEXT, added_at TEXT, PRIMARY KEY (list_id, item_id))

-- 可选全文检索
items_fts USING fts5(title, original_title, overview, cast_text, content='')
```

**索引**：`items(type, year)`、`items(tmdb_id)`、`items(set_id)`、`items(state)`、`episodes(show_id, season, episode)`、`files(item_id)`、`files(path)`、`artworks(item_id, kind)`、`credits(person_id)`

**数据来源原则**
- NFO 文件与磁盘是基础元数据的源；SQLite 是索引层 + 应用状态（草稿、收藏、列表、任务、操作日志、Jellyfin 缓存、待整理项、TMDB 缓存）
- 重扫时对账：外部改动的 NFO 更新 DB（记录 `nfo_hash/mtime`）；有草稿的条目不静默覆盖
- DB 可重建（基础库部分）；用户状态与操作日志需备份

**备份**：`VACUUM INTO` 快照（如每日/迁移前/批量任务前），保留最近 N 份；DB 与 `data/backups/` 一同受保护。

**本地开发**：PHP 7.4 启用 `php_pdo_sqlite.dll` / `php_sqlite3.dll`（已验证 FTS5 可用）；本地 Node 升级到 24 LTS/26 以使用 `node:sqlite`。

---

## 8. 刮削与写回

### TMDB
- 走 `https://api.tmdb.org/3`，语言 `zh-CN` 优先、`en-US` 兜底
- 搜索：标题 + 年份 + 类型，自动匹配评分，支持手动搜索/换 ID
- 字段：标题/原名/简介/标语/年份/时长/评分/类型/国家/语言/制片公司/演员/导演/编剧/标签/预告片/集合/分级/首映日期/外部 ID
- 图片：poster / fanart / logo / banner / thumb / clearart / disc / 季海报 / 单集缩略图（poster w500/original，backdrop original，logo original PNG，头像 h632）
- 批量：并发 2~3、限速、断点续跑、失败清单与日志

### 写回（只写白名单）
- **允许覆盖**：`*.nfo`、poster/fanart/logo/banner/thumb/clearart/disc/keyart、季海报、单集缩略图、`theme.mp3`；整理时移动/改名视频与字幕
- **绝不触碰**：视频内容、字幕内容、其他非白名单文件
- 流程：读取原 NFO（preserveOrder）→ 只更新已知字段，未知标签原样保留 → 生成字段级 diff 预览 → 备份到 `data/backups/<时间戳>/` → 临时文件 + rename 原子写入 → 校验 XML 可解析
- 图片下载到临时文件校验格式后再替换；失败不破坏原图
- 写回后更新 DB、记录 operations、可选自动触发 Jellyfin 刷新
- 默认「预览 diff 后确认」，批量可全局 dry-run
- 冲突检测：目标已存在、重复 tmdbid、磁盘不足、路径非法 → 拦下让用户选

---

## 9. 整理与撤销

- 同卷 `rename` 原子移动；跨卷 `copy → 校验 → 删除`
- 整理时创建目标目录、移动视频、字幕改名随行、写 NFO/图片/主题曲
- 发布组杂项/sample/广告文本及隐藏文件（如 Thumbs.db）在整理时删除，删除操作保存到系统日志；另只删「整理后变空的原始目录」
- `operations` + `operation_steps` 记录每一步（原路径、新路径、备份路径）；支持「撤销整理」：移回原处、恢复备份
- 重复影片每次询问：多版本（`- 2160p` 后缀）/ 跳过 / 单独整理

---

## 10. Jellyfin 联动

- URL `http://192.168.1.37:8096`，API Key 存服务端（`data/settings.php` 或受保护配置）
- **读**：`/Items` 分页拉取电影/剧集，按 `ProviderIds.Tmdb` 或路径匹配，显示已看/播放次数/最近播放/收藏
- **刷新**：单部 `POST /Items/{id}/Refresh`，批量 `POST /Library/Refresh`；整理/写回后可自动触发
- **注意事项**（写入文档）：Jellyfin 库关闭「保存 NFO」避免反向覆盖；降低/关闭实时监控与定时扫描，整理后由应用主动刷新

---

## 11. 主题曲

- 现状 229/318 已有 `theme.mp3`
- 先做检测、试听（`api/theme.php` 支持 Range）、手动上传/填 URL 替换、备份
- 自动下载 P5 先验证：`tvthemes.plexapp.com`（Cloudflare 403）、ThemerrDB（DNS 不通）需在 NAS 环境复测
- 兜底：手动上传/URL，或触发已安装的 Jellyfin 主题曲插件；电影同样支持 `theme.mp3`

---

## 12. 界面规划

- **登录页**：密码 + Session + CSRF
- **仪表盘**：总数、缺图/缺 NFO、待整理数量、最近添加、任务状态、Jellyfin 状态
- **电影**：海报墙/列表、筛选（类型/年份/评分/国家/制片/合集/已看/缺图/多版本）、排序、多选批量操作
- **电影详情**：背景大图 + 海报，标签页：详情 / 演职员 / 图片 / 文件 / NFO / Jellyfin；内联编辑、重新刮削、换海报、主题曲
- **剧集**：剧集墙 → 详情（季/集折叠，单集编辑与批量刮削）→ 单集详情
- **待整理**：自动识别卡片、目标路径预览、手动修正、批量确认、异常区
- **合集**：电影合集墙 + 详情
- **任务**：队列、进度、日志、暂停/取消/重试
- **设置**：数据源、TMDB Key（测试连接）、语言、刮削默认项、图片偏好、写回/备份策略、Jellyfin、主题曲源、密码、关于

视觉：深色、现代卡片布局、海报懒加载、键盘快捷键、响应式。

---

## 13. 安全与鉴权

- 访问密码（`password_hash`，存服务端）；登录 Session（HttpOnly, SameSite=Lax）+ POST CSRF token + 登录限速
- TMDB Key、Jellyfin Key、密码哈希放 `data/settings.php` 或站点根外配置，绝不返回前端
- 路径白名单校验，禁止目录穿越；图片代理仅允许媒体根目录与缓存目录
- SQLite DB 位于站点根之外，不可直接 HTTP 下载
- 写操作全部经白名单校验；备份 + 原子写 + 校验
- 开发/生产配置分离（路径、URL、数据库不同）

---

## 14. 部署与开发流程

```bash
npm run dev        # Vite 开发服务器
npm run dev:api    # php -S 127.0.0.1:8788 -t public
npm run build      # tsc --noEmit && vite build
npm run scan       # 本地扫描（Y:/Z:）
npm run deploy     # 部署到 \\192.168.1.37\web\mediamanager，保留远端 data/
npm run verify     # 线上自检：登录、计数、详情、图片、SQLite、Jellyfin、任务引擎
```

- 部署脚本：复制 `dist/` → NAS 站点根；打包引擎单文件 `engine.bundle.mjs` → `data/engine/`；迁移在启动时执行；`data/`（DB、设置、备份、缓存、任务、日志）永不覆盖
- 每次功能改动：build → deploy → verify → 真实浏览器验证（控制台无报错）→ Jellyfin 刷新确认 → 确认库计数与用户数据不变

---

## 15. 分阶段计划

| 阶段 | 内容 | 验收标准 | 预估 |
|---|---|---|---|
| **P0** | 项目骨架、登录、部署脚本、SQLite 初始化/迁移、启用扩展、NAS 5 项实测、测试文件最小整理链路 | 探测结论明确；测试文件完成「发现→识别→移动改名→写 NFO/图片→备份→撤销→Jellyfin 刷新」 | 1 天 |
| **P1** | 全量扫描分类（已整理/待整理/异常）、电影/剧集浏览、SQL 筛选排序分页、FTS、详情、图片代理、仪表盘 | 计数 2182/318/10185 一致；待整理识别准确；海报墙流畅 | 3 天 |
| **P2** | 单部刮削/编辑/海报选择/NFO 合并写回/备份/撤销、Jellyfin 状态读取 | 修改一部电影写回成功、备份存在、Jellyfin 刷新可见、未知标签不丢 | 3 天 |
| **P3** | 待整理流水线：识别→预览→整理→撤销→Jellyfin 刷新（多版本询问、字幕、杂项保留） | 真实原始文件跑通电影+剧集各一例，结构与手工整理一致 | 4 天 |
| **P4** | 批量刮削队列、多选操作、合集、缺图补全、异常清理 | 批量 100 项有进度/日志/重试 | 3 天 |
| **P5** | 主题曲源验证/下载、预告片、单集批量 | 主题曲成功率报告/兜底可用 | 2 天 |
| **P6** | 已有库重命名（可选）、导出、备份恢复、文档、完整 verify | 全流程自检 + 真实浏览器无报错 | 2 天 |

合计约 **17~18 人天**。

---

## 16. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| NAS 上 PHP/Node 对 SMB 复制文件无写/移动权限 | 整理、写回失败 | P0 用真实测试文件实测；必要时调整共享 ACL 或运行身份 |
| NAS 网络无法直连 `api.tmdb.org`/`image.tmdb.org` | 刮削失败 | P0 在 NAS 上复测；必要时配置 DNS/代理/镜像 |
| Jellyfin 反向写 NFO | 应用改动被覆盖 | 关闭 Jellyfin「保存 NFO」；NFO 写 `lockdata`；刷新前对比 |
| NFO 合并丢标签 | 元数据损坏 | preserveOrder + 未知标签保留 + diff + 备份 + 校验 |
| 原始文件被 Jellyfin 提前扫入 | 媒体库出现临时杂乱条目 | 降低/关闭自动扫描；整理后主动刷新 |
| 文件移动中断/冲突 | 数据丢失风险 | 同卷原子 rename；跨卷 copy→校验→删除；冲突/空间预检；操作日志可撤销 |
| TMDB 限流/故障 | 刮削失败 | 缓存、并发 2~3、限速、重试、失败清单、Key 可换 |
| 主题曲源不可用 | 自动下载失败 | 先验证；手动上传/URL/Jellyfin 插件兜底 |
| 中文路径/编码 | 找不到文件 | 全链路 UTF-8；路径白名单；本地 `Y:/` 与 NAS `/volume1/` 配置分离 |
| PHP sqlite 扩展未启用 | API 无法读库 | P0 在 NAS 启用并实测；本地启用 DLL |
| 大库性能 | 页面卡顿 | 索引、FTS、服务端分页、单剧详情按需、列表虚拟化、图片懒加载 |

---

## 17. P0 验证清单（在 NAS 上执行）

1. 部署最小探测页到 `\\192.168.1.37\web\mediamanager`（不影响现有音乐库）
2. **Node**：`/usr/local/bin/node` 版本；`node:sqlite` 可用性
3. **PHP**：启用 `sqlite3`/`pdo_sqlite` 后，PHP 能打开/写入 `app.db`（含 WAL、FTS5 测试）
4. **NAS 网络**：NAS 能否直连 `api.tmdb.org`、`image.tmdb.org`、`www.themoviedb.org`
5. **权限**：通过 SMB 复制一个测试文件/目录进 `电影`（和 `电视剧`），验证 PHP/Node 能读取、移动改名、在旁边写 NFO/图片；并报告实际运行用户/uid 与 SQLite 文件可写性
6. **Jellyfin**：NAS 访问 `http://192.168.1.37:8096` 并用 API Key 鉴权，读取一个库项目、执行刷新测试
7. **最小链路**：测试原始文件 → 识别（TMDB）→ 预览目标路径 → 移动改名 → 写 NFO/图片 → 备份 → 撤销 → 恢复原状 → Jellyfin 刷新
8. 输出探测报告，确认无误后再进行 P1 全量扫描

### P0 实测结果（2026-12-17）

**探测汇总**：28 通过 / 0 失败 / 2 警告（警告项为已知可选限制：PHP `openssl` 未启用、PHP 的 SQLite 无 FTS5）。数据目录防泄漏 7 项全部 404。

| 项 | 结果 |
|---|---|
| 站点 / 数据目录 | 站点 `/volume1/web/mediamanager`；数据 `/volume1/homes/wp1998/mediamanager-data`（站点根外，HTTP 均 404） |
| PHP | 8.3.37 FPM；运行用户 `http` (uid 1023)；必需扩展齐全（pdo_sqlite/sqlite3/curl/mbstring/xml/json/session） |
| CSS/JS/API 鉴权 | 登录、会话、CSRF、设置保存；默认密码 `mediamanager`（上线前须修改） |
| SQLite 互操作 | Node 建 WAL + 普通表 + FTS5；PHP 读写普通表；PHP 读 Node 库、Node 读 PHP 库均通过 |
| Node | v26.13.1；`node:sqlite` + FTS5 正常；`proc_open` 调用 bundle 正常 |
| ffmpeg | `/usr/bin/ffmpeg 4.1.9` 可探测真实视频（示例：720x404 → 360p / h264 / AAC）；**无 lavfi**，测试视频由库内小样本复制替代 |
| 媒体根权限 | `http` 对 `/volume1/电影`、`/volume1/电视剧` 可读写、可建目录/改名/删除；SMB 复制文件可读、旁写 NFO、可移动改名 |
| 网络 | `api.tmdb.org`、`image.tmdb.org`、`www.themoviedb.org`、Jellyfin 均可达（image CDN 偶发超时，探测与下载均已加 3 次重试） |
| 最小链路（P0 引擎 `p0`） | 隔离目录 `/volume1/电影/__mm_p0_test__`：生成/复制样本 → ffmpeg 探测分辨率/音频 → TMDB 识别（tmdb=10403 大玩家 1992）→ 预览目标路径 → 移动改名 `大玩家 (1992) 360p AAC.mp4` → 写 NFO（6692 字节）→ 下载 poster.jpg / fanart.jpg → 备份旧 NFO → 记录 SQLite → Jellyfin 刷新 **HTTP 204**；总耗时约 7.5s |
| 撤销 | 删除新增图片、恢复备份 NFO、视频移回原名、清理测试种子 NFO、校验通过；总耗时约 0.2s |
| 前端 | P0 页面提供「运行最小链路 / 撤销整理 / 查看状态 / 清空测试目录」，真实浏览器验证通过，无报错 |
| 清理 | 测试目录 `__mm_p0_test__` 已删除；SMB 权限探测样本移至 `电影/.mm_probe/probe.mkv`（隐藏目录，Jellyfin 不扫描） |

**P0 结论**：环境与最小整理链路全部跑通，可进入 P1。

---

## 18. 默认设置（可在设置页调整）

- 写回模式：预览 diff 后确认（批量默认 dry-run）
- 备份保留：最近 30 次写回
- 刮削语言：`zh-CN`，回退 `en-US`
- 剧集文件名：分辨率后缀可选（不强制统一带分辨率后缀）；季目录 `Season N`
- 重复影片：每次询问
- 主题曲：先检测/手动替换；自动下载 P5 验证
- 访问密码：启用
- Jellyfin：读观看状态 + 写回/整理后刷新

---

## 19. 决策记录

| 日期 | 决策 |
|---|---|
| 2026-12-17 | 项目定位：tinyMediaManager 的 Web 版（全功能），无网页播放 |
| 2026-12-17 | 技术栈：React 19 + TS + Vite 6；PHP 7.4（Web Station）；Node 26 引擎；SQLite |
| 2026-12-17 | 存储：SQLite（PHP PDO + Node `node:sqlite` 共用，WAL、FTS5）；本地 Node 升级到 24 LTS/26 |
| 2026-12-17 | 数据源：`/volume1/电影`、`/volume1/电视剧`；原始文件由用户直接复制进共享，应用自动发现待整理项；不做上传/独立收件箱 |
| 2026-12-17 | 写回：直接写回原目录（NFO/白名单图片/theme.mp3/字幕改名），覆盖前备份；视频仅在整理时移动/改名；可撤销 |
| 2026-12-17 | 整理规范：电影 `片名 (年份)/片名 (年份) 分辨率 音频.ext`；剧集 `剧名 (年份)/Season N/剧名 - S01E01 - 集名 - 分辨率.ext`；中文优先 |
| 2026-12-17 | 重复影片：每次询问（多版本/跳过/单独整理） |
| 2026-12-17 | 元数据：TMDB（`api.tmdb.org`），zh-CN 优先；已有 TMDB Key |
| 2026-12-17 | Jellyfin：10.8.13，API Key；读观看状态 + 触发刷新；提醒关闭 Jellyfin「保存 NFO」 |
| 2026-12-17 | 主题曲：先检测/试听/替换，自动下载 P5 验证，源不可用则手动/URL/Jellyfin 插件兜底 |
| 2026-12-17 | 部署：`\\192.168.1.37\web\mediamanager`，URL `/mediamanager/`；站点根 `public/`，DB 与数据在站点根外；启用密码保护 |
| 2026-12-17 | 本地电脑仅作开发构建环境；刮削与整理全部在 NAS 执行 |
| 2026-12-17 | 数据目录确定放 `/volume1/homes/wp1998/mediamanager-data`（站点根 `/volume1/web` 下任何文件都可被 HTTP 访问） |
| 2026-12-17 | PHP 的 SQLite 无 FTS5：全文检索由 Node 引擎负责；PHP 只做普通表查询/小状态读写 |
| 2026-12-17 | PHP `openssl` 缺失非必需（探测降为警告）；NAS ffmpeg 4.1.9 无 lavfi，测试视频改用库内小样本复制 |
| 2026-12-17 | SMB 权限探测样本固定为 `/volume1/电影/.mm_probe/probe.mkv`（探测时若缺失自动重建） |

---

## 20. P1 实现与实测结果（2026-12-18）

### 20.1 范围与接口

- 引擎（Node）：`scan <jobId> <configFile>` 全量只读扫描并写 SQLite 索引 + FTS5；`search`（stdin JSON）FTS5 查询。
- PHP API（全部需登录；写操作校验 CSRF）：
  - `library.php`：`stats`（仪表盘）、`movies` / `tv`（筛选/排序/分页，LIKE 标题筛选）、`item`（详情 + 剧集列表 + cast/files/warnings）、`facets`（类型/年份/状态）、`pending`（待整理/异常，只读）。
  - `image.php?path=...`：本地图片代理；`realpath` 后必须位于配置的 电影/电视剧 根内，否则 404；仅允许图片扩展名；未登录 401。
  - `search.php?q=...`：调 Node 引擎 FTS5 搜索（中文逐字短语 + 英文前缀，`bm25` 标题加权）。
  - `scan.php`：`latest` / `status&id=` 轮询任务；`start`（POST+CSRF）创建 `scan.lock` + 配置文件并 `nohup` 后台启动引擎；2 小时内重复启动返回进行中任务。
- 前端（hash 路由）：`#/` 仪表盘、`#/movies`、`#/tv`、`#/item/<id>`、`#/pending`、`#/search?q=`、`#/settings`（连接设置 / 部署探测 / P0 最小链路）。顶部导航 + 全局搜索 + 「立即扫描」（进度条 + 轮询，完成后自动刷新页面数据）。

### 20.2 扫描结果（NAS 实测）

| 项目 | 数量 | 说明 |
|---|---|---|
| 电影目录 | 2182 | 已整理 **2178**（缺图 0）；待整理 1；异常 3 |
| 待整理电影 | 1 | `时空陪审团`：目录名非「片名 (年份)」，有 NFO/图；未改动 |
| 异常电影 | 3 | `傻瓜入狱记`（空）、`逃出亚卡拉`（空）、`投奔怒海`（仅 .xltd/.cfg 未完成下载） |
| 电视剧已整理 | 312 部 / 10167 集 | 全部有 tvshow.nfo/poster/fanart；集 NFO 全齐；集待整理 0 |
| 待整理电视剧 | 6 部 | `68威士忌`、`Catch-22`、`Shining Girls`、`如果还有明天`、`投行风云`、`柏林之犬`：其 `tvshow.nfo` 根节点实际为 `<season>`（无效剧集 NFO），整部剧暂不建索引，其下约 106 集一并在 P3 修复后再纳入 |
| 其他 | — | 类型 20 个；FTS 文档 12657（2178 电影 + 312 剧 + 10167 集）；`初来乍到` 的 `S01` 季目录识别并在详情页给出警告（不改名） |
| 扫描耗时 | 首次 2 分 23 秒 / 二次 1 分 15 秒 | 单事务写库；解析阶段按 20 个电影目录 / 10 个剧集目录更新 `jobs` 进度 |

### 20.3 只读证明

- 扫描前后各生成一次 电影 + 电视剧 全量文件清单（相对路径 + 大小 + mtime，排除 `@eaDir`/`#recycle`）：**46929 个文件**。
- 首次扫描后 diff：removed=0，added=0；通过浏览器触发第二次扫描后再次 diff：removed=0，added=0。确认扫描对现有媒体文件**零创建/零修改/零删除**。

### 20.4 搜索与图片

- FTS5（Node SQLite 3.54）分词：CJK 逐字空格 + 拉丁词；查询 CJK 连续段转短语、英文前缀 `*`；`bm25(search_fts, 0,0,0,12,8,2,1,1)` 加权标题/原名。
- 实测：`绝命毒师` → 片目「绝命毒师」+「绝命毒师电影：续命之徒」+ 相关剧集；`Breaking` 前缀命中；`007` 命中 007 系列；`爱情` 命中电影与剧集。
- 局限：待整理/异常目录不进入 `items`/`search_fts`，因此不会被搜索或浏览（在「待整理」页查看）。
- 图片：`image.php` 返回正确 Content-Type/Length；路径穿越（`/volume1/电影/../home/...`）与根外路径（`/etc/passwd`）均 404；未登录 401。

### 20.5 验证记录

- `npm run typecheck`、`npm run build` 通过；PHP 各 API `php -l` 无语法错误。
- `npm run verify`：P1 接口检查全部通过（stats/movies/tv/详情/pending/facets/中文搜索/英文搜索/图片代理/越界 404/未登录 401/scan latest/data 防泄漏）；部署探测 29 通过 / 0 失败 / 1 警告（仅 PHP FTS5）。
- 真实浏览器（Chromium）：仪表盘、电影/剧集海报墙（海报全部加载）、类型筛选（Action 388 部）、分页、详情页（fanart 背景/演职员/剧集列表/警告）、待整理页、搜索页（海报加载）、设置页（连接/探测）、点击「立即扫描」→ 进度条与百分比 → 完成后自动刷新，全程控制台 0 报错。
- 部署脚本增强：清理远端 `assets/` 旧哈希文件，避免浏览器加载旧页面缓存。

### 20.6 遗留与注意

- 6 部剧的 `tvshow.nfo` 实际是 `<season>` 内容，属现有库数据问题；P3 整理流程中处理（扫描只读，不自动修改）。
- 待整理页 P1 仅只读展示；整理/刮削/写回/撤销在 P3+ 实现。
- 默认密码仍为 `mediamanager`，上线使用前请在设置页修改。


---

## 21. 人工管理：待整理/异常的定向修补（2026-12-18）

### 21.1 范围与安全模型

- 目标：在「待整理 / 异常」页对扫描识别出的问题项提供**用户显式触发**的人工处理：① 重命名影视目录与目录内文件/子目录；② 用 TMDB（zh-CN）元数据重建 NFO；③ 永久删除指定影视目录。
- 边界：
  - 自动扫描仍然**完全只读**，不因本功能改变任何文件；只有用户点击弹窗中的执行按钮才会写入。
  - 只操作 `pending_items` 中仍存在的条目；所有路径由 `pending_items.id` 推导（不信任前端传入路径），经 `realpath` 校验必须严格位于配置的媒体根内，拒绝符号链接与根外路径。
  - 重命名新名称统一校验：非空、无首尾空白、非 `.`/`..`、不含路径分隔符/控制字符/`<>:"|?*`、非前导点、UTF-8 ≤ 255 字节；目标冲突检测大小写不敏感；两阶段临时名改名支持仅大小写变更与互换，失败回滚。
  - `rebuild_nfo`：覆盖前把旧 NFO 备份到 `data/backups/<opId>/<YYYYMMDD-HHMMSS>-<原文件名>`；写临时文件后原子替换；写后回读并用 `validateNfoXml` 校验（电影 `<movie>` 根、剧集 `<tvshow>` 根）。电影目标为视频同名 `.nfo`（若不存在且目录顶层仅 1 个 `.nfo` 则复用该文件）；剧集目标为现有 `tvshow.nfo`（大小写不敏感）或新建。
  - `delete_dir`：**永久删除、无备份、不可撤销**；仅允许顶层目录（父目录 `realpath` 必须等于对应媒体根）、`guessed_type` 为 movie/tv、实际为目录、`items`/`episodes` 中无任何索引命中（`countIndexedDir`），且请求的 `confirm` 必须严格等于目录 basename；UI 要求用户手工输入目录名后才启用「永久删除目录」按钮，并明示不会进入备份、不可撤销。
- 并发控制：
  - 写操作（POST：rename / rebuild_nfo / delete_dir）前 PHP 检查 `scan.lock`（存在且 mtime < 2h 视为扫描进行中），命中返回 409 `scan_running`；随后对 `data/manage.lock` 做非阻塞 `flock`，失败返回 409 `manage_busy`，保证人工写操作串行。只读动作（inspect / tmdb_search）不受锁限制。
  - `manage.lock` 文件会常驻数据目录，这是 `flock` 锁文件的正常行为（锁本身随进程/请求结束释放）。
- 审计：三个写动作都会写入 `operations`（type 为 `manual-rename` / `manual-rebuild-nfo` / `manual-delete`，item_id 如 `pending:<id>`）与 `operation_steps`（rename / write / delete，含最终 src/dst 路径与 backup_path）；NFO 覆盖同时写入 `backups` 表。成功后同步更新/删除 `pending_items` 对应行（重命名更新 `source_path`；删除移除该行），后续重扫重建 `pending_items`。

### 21.2 引擎与 PHP API

- 引擎子命令：`node engine.bundle.mjs manage`（stdin JSON 配置），动作：
  - `inspect`（只读）：返回待整理项、目录条目（文件/子目录、大小、是否视频/图片/NFO）、文件总数/总大小、重命名建议（目录名与视频/同名 NFO）、`canRebuildNfo` 等。`kind`（`dir` / `file` / `missing`）由 PHP `library.php pending` 对每行附加：目录存在为 dir、文件存在为 file、路径不存在为 missing。
  - `tmdb_search`（只读）：按 `id` 的 guessed_type 调 TMDB 搜索电影/剧集，返回候选（id、标题、原名、年份、评分、简介、海报路径等）。
  - `rename`（POST）：`renames:[{from,to}]` 相对目录路径（`""` 表示目录本身），先校验冲突，再两阶段改名；审计记录每步 rename；返回的 `renamed` 与 `operation_steps.dst` 均通过 `remapDst` 映射为改名后的最终路径；失败回滚临时名。
  - `rebuild_nfo`（POST）：按 `tmdbId` 拉取 TMDB 详情（电影 `getMovie` / 剧集 `getTv`），用 `buildMovieNfo` / `buildTvShowNfo` 生成规范 XML（含 `lockdata`、评分、演职员、类型、`uniqueid` 等），校验 → 备份 → 原子写 → 回读校验；返回 `operationId`、`nfoPath`、`backupPath`、`tmdb` 摘要。
  - `delete_dir`（POST）：校验条件后先写审计（operation + delete step），再 `fs.rm(recursive)`，删除 `pending_items` 行。
- PHP `public/api/manage.php`：GET `inspect&id=` / `tmdb_search&id=&q=&year=`（只读）；POST `rename` / `rebuild_nfo` / `delete_dir`（需登录 + `X-CSRF-Token` + 写锁）。引擎业务错误统一 HTTP 200 + `{ok:false, code, error}` JSON（如 `not_found`、`invalid_name`、`conflict`、`confirmation_mismatch`、`indexed_dir`、`not_allowed` 等中文消息）；协议级错误 401/403/405/400/409。
- NAS Web Station 行为：会对部分 4xx（403/400/405/409 等）返回 Synology HTML 错误页而非 PHP JSON，但 HTTP 状态码保留，拦截语义不受影响。前端 `api.ts` 的 `parseResponse` 对非 JSON 4xx 按状态码给出可读中文提示（400/403/404/405/409/429 等）；`verify-deploy.mjs` 对 403/400 仅断言状态码并接受 HTML 错误页。
- 跨平台修正：本地 Windows PHP 测试发现 `proc_open` 字符串命令在 cmd.exe 下解析引号/正斜杠异常，`bootstrap.php engine_exec` 已按平台分支（Windows 传参数数组，POSIX 保持 `escapeshellarg` 字符串）；`json_out` 增加 `JSON_INVALID_UTF8_SUBSTITUTE`。

### 21.3 前端交互

- 待整理页每行根据 `kind` 显示操作按钮：`dir` 显示「重命名目录/文件」「重建 NFO」（movie/tv 且目录存在时）、「删除目录」（仅顶层且 movie/tv）；`missing` 不显示操作按钮，提示「路径不存在（重新扫描后清除）」。
- 弹窗（`src/ManageDialogs.tsx`）：
  - 重命名：打开时调用 inspect，展示目录名与目录内文件/子目录的可编辑名称、文件大小；「按规范填充建议」一键填入片名/年份/分辨率建议；单项「还原」；「应用重命名」提交改动项。
  - 重建 NFO：打开时自动用标题/年份调用 TMDB 搜索，列出候选（标题、原名、年份、评分、简介），选择候选后点「用此重建 NFO」；成功后提示并关闭。
  - 删除目录：显示危险提示、路径、文件/子目录计数与总大小、需手工输入目录名精确匹配才能启用「永久删除目录」。
- 成功后的刷新链路：`PendingPage` 将被处理条目的 id 放入 `handledIds` 立即隐藏该行，显示「已处理的条目等待重新扫描」；`App` 顶层显示通知条「已……；稍后自动重新扫描以更新分类」，约 5 秒后（弹窗打开期间推迟到关闭后 4 秒）自动调用 `scan.php?action=start`；轮询扫描进度条，完成后 `refreshKey` 自增触发待整理/仪表盘/列表重新拉取；`PendingPage` 在列表数据更新后清除 `handledIds`（修复了重扫完成仍显示「等待重新扫描」的问题），重扫后的真实分类生效。若扫描已在运行，`start` 返回 `already:true, jobId` 继续复用轮询。

### 21.4 实测结果（真实 NAS，2026-12-18）

- 真实 NAS 人工操作（均可审计，未改动任何已整理规范条目）：
  - **重命名电影** `/volume1/电影/时空陪审团` → `/volume1/电影/时空陪审团 (2003)`：目录、视频 `s控p审t.2003.BD1080p.国英双语.中英双字.mp4` → `时空陪审团 (2003) 1080p.mp4`、NFO → `时空陪审团 (2003) 1080p.nfo` 共 3 步 (`op_mxsg2cxw_4a2592`，均为最终路径)，`pending_items.source_path` 同步更新；重扫后目录被识别为已整理电影（`mv_d2d17aa83b54eb89`，年份 2003，1080p）；TMDB 搜索 `Runaway Jury` 命中 11329。与既有《失控陪审团 (2003)》同 tmdbid，目前各自为已整理条目（多版本询问属 P3）。
  - **重建剧集 NFO**：6 部原 `tvshow.nfo` 根为 `<season>` 的剧集全部通过 UI/接口重建：`68威士忌 (2020)`（TMDB 88947，原先重建过两次，两次备份均存在）、`Catch-22 (2019)`（82744）、`Shining Girls (2022)`（106388）、`如果还有明天 (2010)`（32406）、`投行风云 (2020)`（90812）、`柏林之犬 (2018)`（76652）。新文件均为 `<tvshow>` 根、中文标题 + 原名（如 `The Big C`、`Dogs of Berlin`）；每份旧 NFO 均备份到 `data/backups/<opId>/20261218-1146xx-tvshow.nfo` 且 `backups` 表记录存在；扫描后这 6 部及其约 106 集全部进入索引并转为已整理（剧集数 312→318、集数 10167→10273）。
  - **删除目录**：在媒体根新建空目录 `/volume1/电影/__mm_manage_delete_test__` → 扫描识别为异常 → UI 输入错误名称时按钮禁用、输入正确目录名后启用 → 永久删除，SMB 复核目录不存在；生成 `manual-delete`（`op_mxsg9rgj_388e8b`）与 delete step，`pending_items` 行移除。另用临时空目录 `__mm_ui_verify__` 走查 UI 全链路：删除后通知条 + 自动重扫 + 列表自动刷新（修复后最终显示「没有待整理或异常项」，控制台 0 报错）。
  - **陈旧异常清理**：原先 3 条 `kind=missing` 异常（`傻瓜入狱记`、`投奔怒海`、`逃出亚卡拉` 的旧路径）在重扫后自动清除；重扫前后端 inspect 对 missing 项可正常只读返回，写操作按不存在的路径拒绝。
  - 最终统计（`scan_20261218_115556_8847f0`）：电影 2179 全部 ok（缺图 0）；剧集 318 部 / 10273 集全部 ok（缺图 0）；待整理 0 / 异常 0；类型 25；FTS 文档 12770。
- 接口/集成验证：
  - 本地 PHP 7.4 + Node 26 临时环境集成测试覆盖：登录/CSRF/未登录 401/缺 CSRF 403/GET 写操作 405、pending kind、inspect 合法/无效 id、非法重命名名（斜杠/反斜杠/前导点/路径穿越）拒绝、电影重命名、空目录错误确认拒绝与正确确认删除、重复删除失败、TMDB 电影/剧集搜索、电影 NFO 重建与二次重建备份、TV 重建 `<tvshow>` NFO 与旧内容备份、嵌套目录/文件/根目录同时改名后 DB step/返回路径均为最终路径、`scan.lock` 期间写操作 409 `scan_running`、审计三表记录完整。
  - NAS 上实测扫描进行中 POST `manage.php` 返回 HTTP 409（Synology HTML 错误页），前端 fallback 文案可读。
  - 真实 Chromium 浏览器走查：待整理页列表、重命名弹窗（建议填充/还原/应用）、重建 NFO 弹窗（TMDB 搜索候选/提交）、删除弹窗（确认禁用/启用/删除）、通知条、自动重扫进度与列表刷新，全程控制台 0 报错。
  - `npm run verify`：探测 29 通过 / 0 失败 / 1 警告（仅 PHP FTS5）；整体 31 通过 / 0 失败（manage 接口安全检查全部 PASS；当前无存在的待整理路径时样本 inspect 记为跳过 PASS）。

### 21.5 遗留与注意

- 人工重命名建议只自动补「片名 (年份) + 分辨率」，不猜测音轨编码（如 AAC/AC3）；完整命名规范（含音轨后缀、字幕随行、杂项保留、多版本询问）仍由 P3 整理流水线完成。
- 删除目录永久且无备份，不可撤销；仅在用户输入目录名强确认后执行，且受「顶层、无索引命中、对应媒体根」限制。
- `rebuild_nfo` 只重建 NFO 本体；图片/主题曲补全属于 P2/P5。重建 NFO 后若其他缺图等条件不满足，条目可能仍为待整理/异常，需要进一步处理。
- 当前待整理/异常为 0；后续用户复制新原始文件进共享后，由后台扫描只读发现，再在待整理页人工/自动整理。


---

## 22. 排序语义：加入时间与更新时间（2026-12-18）

### 22.1 定义

- **加入时间**（`sort=added`）：电影/剧集**文件夹的创建时间**，即该影视被放入 NAS 共享时的时间（与 Windows 资源管理器/ SMB 显示的“创建时间”一致）；不是应用首次扫描入库的时间，也不会因重命名、编辑 NFO、重扫而改变。
- **更新时间**（`sort=updated`）：该影视**文件夹内视频文件的最近变动时间**，取文件夹内所有视频文件的创建（birthtime）、元数据变更/重命名（ctime）、内容修改（mtime）三者最大值中的最新者；NFO/图片变动不参与。
- 二者不再使用原先的索引字段 `items.created_at` / `items.updated_at`（仍保留为内部扫描入库/写入时间）。
- 电影与电视剧浏览列表（`sort`/`order` 未指定时）**默认按加入时间降序**排列，方便优先查看新放入 NAS 的影视；接口与前端 URL 默认值保持一致（`sort=added`、`order=desc` 省略于 URL）。

### 22.2 实现

- 数据库迁移 3（`item-folder-video-times`）：`items` 增加 `folder_created_at TEXT`、`video_updated_at TEXT` 及索引；旧数据在下次扫描时回填。
- 扫描器（只读）：
  - 视频更新时间：对电影目录顶层视频、剧集季目录/根目录视频逐个 `fs.stat`，取 `max(birthtimeMs, ctimeMs, mtimeMs)` 的最大值。
  - 文件夹创建时间：`fs.stat` 的 `birthtimeMs` 可用时（如 Windows/支持 statx 的 Linux）直接使用。
  - NAS 特例：NAS 内核 4.4.302（ext4）不支持 `statx`，Node/Python 的 birthtime 退回 ctime（且应用写 NFO/重命名会更新 ctime），无法反映真实创建时间。扫描开始时在 NAS 本机用只读 `/usr/local/bin/smbclient -N //127.0.0.1/<共享名>` 分批（250 个/批）执行 `allinfo`，解析 `create_time:` 获取与 SMB 客户端一致的文件夹创建时间（秒级）；smbclient 不可用或某批结果数不匹配时该批退回 `fs.stat`。新增扫描阶段「读取文件夹创建时间」，整库扫描耗时增加约 6–10 秒（实测 71s → 78s）。
- `library.php`：排序映射改为 `added => COALESCE(i.folder_created_at, i.created_at)`、`updated => COALESCE(i.video_updated_at, i.updated_at)`；仪表盘“最近添加”同步按 `folder_created_at` 排序；列表/详情返回两个新字段。前端排序下拉保留原标签并增加 title 提示说明含义。

### 22.3 实测结果（NAS）

- 全库 2497 条（2179 电影 + 318 剧集）均已填充，无 NULL；文件夹创建年份分布 2020:650、2021:121、2022:196、2023:373、2024:389、2025:420、2026:348（按真实放入时间分散，而非扫描当天）。
- 抽样与 SMB 创建时间一致：`失控陪审团 (2003)` 2025-06-13T03:49:14Z；`时空陪审团 (2003)` 2026-01-16T02:14:42Z（人工重命名后仍保持原创建时间）；`柏林之犬 (2018)` 2022-07-04T12:34:49Z；`68威士忌 (2020)` 2020-12-12T07:02:07Z。
- 视频更新时间捕获了人工重命名：`时空陪审团 (2003)` 视频于 2026-12-18T03:44:24Z 被重命名，`video_updated_at` 为 2026-12-18T03:44:24Z，电影“更新时间降序”排第一；剧集 `柏林之犬 (2018)` 为 2024-07-28T04:29:24Z。
- 接口验证：`library.php?action=movies&sort=added&order=desc` 首位为 2026-12-14 放入的 `敦煌`；`sort=updated&order=desc` 首位为刚重命名的 `失控陪审团 (2003)`；`tv&sort=added&order=desc` 首位为 2026-12-01 放入的 `蓝色星球2`；`tv&sort=updated&order=desc` 首位为 `万神殿`。扫描仍只读（仅新增 stat 与只读 SMB allinfo 查询），库计数保持 2179 / 318 / 10273、pending 0。

---

## 23. 剧集详情页：季列表与分集浏览（2026-12-18）

### 23.1 交互

- 剧集详情页的「季与剧集」面板先展示**季列表卡片**（每季海报 + 第 N 季/特别篇 + 集数），默认不展开任何分集，并提示“点击季海报查看该季分集海报、名称与剧情介绍”。
- 点击某一季卡片：卡片高亮，下方展开该季分集列表（分集剧照 16:9、SxxExx 集号、名称、原始标题、完整剧情介绍、日期/时长/评分/分辨率/状态）；再次点击该季或点击「收起」可关闭；切换季直接更新下方列表，切换条目路由时自动重置。
- 展开季同时显示该季目录信息：季目录完整路径、文件数、视频集数与视频总大小、目录总大小，以及可展开的季目录文件列表（文件名 + 大小，默认折叠）。
- 分集剧照来自 `episodes.image_path`，匹配季目录内与视频同名的 `<视频基名>.<jpg|jpeg|png|webp>` 或 `<视频基名>-thumb.<jpg|jpeg|png|webp>`（如 `蓝色星球2 - S01E01 - 同一片大海-thumb.jpg`）；缺失或加载失败时显示带集号的占位框。某季没有专属季海报或加载失败时显示空占位「暂无季海报」，不回退到剧集海报，便于发现缺图并补刮削。

### 23.2 实现

- `engine/scan.ts`：
  - 解析剧集目录时为每个季目录匹配季海报（剧集根目录 `seasonNN-poster.<ext>`、`season-specials-poster.<ext>`（第 0 季）；兼容季目录内 `poster.<ext>` / `seasonNN-poster.<ext>`），写入 `extra.seasons[].poster_path`。
  - `findEpisodeImage` 支持视频同名图片与 `-thumb` 后缀图片（不区分大小写，兼容 jpg/jpeg/png/webp），消除原先只匹配 `.jpg`/`.png` 导致的 `-thumb.jpg` 遗漏。
  - 每个季目录额外记录 `file_count`、`video_size`、`total_size`、`files: [{name, size}]` 到 `extra.seasons[]`（该字段随重扫更新）；扫描仍严格只读。
- `src/types.ts`：`SeasonInfo` 增加 `poster_path`、`file_count`、`video_size`、`total_size`、`files`。
- `src/pages.tsx` / `src/styles.css`：详情页季卡片网格 + 选中态 + 季目录信息卡 + 季目录文件列表 + 分集详情行；新增剧照失败占位、季海报空占位与移动端适配；搜索页原分集列表样式不受影响。

### 23.3 实测（NAS）

- 重扫 `scan_20261218_125904_ae9d86`（约 82s）后：全库 879 个季目录均找到 `seasonNN-poster.jpg`；分集剧照 `image_path` 10223 / 10273（同名 7333 + `-thumb.jpg` 2890，原先遗漏的 2890 条已补齐；仅 50 集无剧照，如《商道》部分集）。
- 浏览器实测《蓝色星球2》（1 季 / 7 集）：初始仅显示季海报卡片（`season01-poster.jpg`）；点击第 1 季后显示季目录 `/volume1/电视剧/蓝色星球2 (2017)/Season 1`、文件 22 个、视频 7 集 / 10.7 GB、目录共 10.7 GB，文件列表 22 项（含 `-thumb.jpg`、mp4、nfo 及大小）；7 集全部分集剧照（`-thumb.jpg`）加载成功，名称/原文名/剧情/日期均正常，控制台 0 报错。
- 浏览器实测《犯罪心理》（13 季 / 297 集）：初始只显示 13 张季海报卡片；点击第 1 季展开 22 集并加载 22 张分集剧照，均正常。
- `npm run build` 通过；`npm run verify` 探测 29 通过 / 0 失败 / 1 警告（既有 PHP FTS5），整体 31 通过 / 0 失败；库计数保持 2179 电影 / 318 剧集 / 10273 集、待整理与异常 0。

---

## 24. 详情页文件信息交互：目录树、NFO 查看与主题曲播放（2026-12-18）

### 24.1 交互

- 文件信息区的目录、NFO、主题曲路径均为**普通只读文本**（不做链接、无链接色），每行最右侧放置操作按钮；「目录」「NFO」两行按钮显示「详情」，主题曲行按钮仅显示图标。
- **不显示「大小」行**：电影文件信息区不再显示「大小」（文件大小统一在目录「详情」模态框的总大小中查看）；目录 / 视频 / NFO / 主题曲各行保持不变。
- **目录**（如 `/volume1/电视剧/蓝色星球2 (2017)`）：行最右「详情」按钮弹出「目录内文件」模态框，显示完整目录树——子目录与文件按“目录在前、自然排序”排列，每项显示名称与大小；目录行显示所含文件数与子目录数（如 `23 文件 · 1 目录`），可点击折叠/展开；模态框顶部显示目录路径、总文件数、总目录数与总大小，内容区可滚动；Esc、点击遮罩或右上角关闭。详情页不再内联显示「目录内文件」折叠列表，避免与模态框重复。
- **NFO**（如 `/volume1/电视剧/蓝色星球2 (2017)/tvshow.nfo`）：行最右「详情」按钮弹出「NFO 文件内容」模态框，只读展示完整 NFO 文本（`pre-wrap`、保留缩进、可滚动），顶部显示文件路径与大小。
- **主题曲**（如 `/volume1/电视剧/蓝色星球2 (2017)/theme.mp3`）：行最右按钮只显示图标，不显示“播放/停止”文字——空闲为「▶」、播放中切换为「■」；各操作按钮固定同宽（44 px），与目录/NFO 的「详情」按钮一致。点击「▶」开始播放，「■」停止并复位；播放结束自动恢复「▶」；不显示下方播放器/进度条/额外占位；切换条目或离开页面时自动停止。
- **主题曲缺失时该行仍显示**：值为「暂无」（弱化色），不隐藏主题曲行，不显示播放按钮与音频元素。
- 目录与 NFO 仅用于有对应路径的条目（电影/剧集均支持）；目录树只读，不修改任何文件。

### 24.2 实现

- `public/api/bootstrap.php`：`media_roots()`（读取设置中的电影/剧集根目录并 `realpath`）与 `media_path_allowed()`（真实路径必须位于允许的媒体根目录之下），供目录树、NFO 与主题曲接口做白名单校验。
- `public/api/library.php`：
  - `action=tree&id=`：按条目 `folder_path` 的 `realpath` 校验媒体根目录后递归读取目录树（跳过符号链接与点文件，最多 8 层），返回 `summary` 与嵌套 `tree`（目录节点含 `size/files/dirs/children`，文件节点含 `size`）。
  - `action=nfo&id=`：按 `nfo_path` 的 `realpath` 校验目录与 `.nfo` 扩展名，限制 2 MiB，读取全文；非 UTF-8 内容尝试按 GB18030/Windows-1252 转为 UTF-8 后返回。
  - 接口沿用 `require_auth()`；不存在或越界返回 `ok:false` / 404。
- `public/api/theme.php`：登录后按条目 `theme_path` 的 `realpath` + 媒体根目录白名单读取音频，支持 `Range`（206 Partial Content）、`HEAD`、`Accept-Ranges`、`Content-Length` 与缓存头；扩展名映射 mp3/flac/m4a/aac/ogg/opus/wav。
- `src/api.ts` / `src/types.ts`：`themeUrl(id)`、`DirTreeFile` / `DirTreeDir` / `TreeData` / `NfoData` 类型。
- `src/pages.tsx` / `src/styles.css`：
  - 通用 `DetailModal`、递归 `DirTreeNodeView` 目录树组件（仅模态框使用；原内联 `<details className="file-list">` 目录树与旧 `.path-link` / `.theme-player` 样式已移除）。
  - `.kv-action` 行布局（flex，路径 `code` 占满剩余宽度、按钮固定最右）；`.kv-action .btn` 固定宽度 44 px 且左右内边距为 0，保证目录/NFO「详情」与主题曲图标按钮同宽。
  - 移除文件信息区的 `大小` 行（不再渲染 `it.video_size`）。
  - 目录与 NFO 使用「详情」按钮打开模态框；主题曲行**始终渲染**：有 `theme_path` 时显示路径 + 图标按钮（`▶` / `■`，`aria-label` 仍为“播放主题曲/停止主题曲”）+ 隐藏的 `<audio hidden>`（无 `controls`、不占页面高度），通过 `onPlay` / `onPause` / `onEnded` / `onError` 同步按钮状态；无 `theme_path` 时显示 `<span className="kv-empty">暂无</span>`，不渲染按钮与音频。

### 24.3 实测（NAS）

- 接口：`action=tree` 对《蓝色星球2》返回 28 个文件 / 2 个目录 / 10.7 GB；对 338 文件、6 目录的《美国谍梦》与电影《敦煌》（4 文件 / 3.7 GB）均约 10–15 ms；未登录访问 `tree` 与 `theme.php` 返回 401；`theme.php` 的 `Range: bytes=0-1023` 返回 206 `audio/mpeg` 与 `Content-Range: bytes 0-1023/825906`。
- 浏览器实测《蓝色星球2》：
  - 文件信息区已无内联「目录内文件」折叠列表；目录、NFO、主题曲三行均为普通文本 + 最右按钮（按钮右缘与行右缘对齐），无链接样式；三个按钮宽度均为 44 px，主题曲按钮可见文本仅为「▶」/「■」，不含“播放/停止”文字（`aria-label` 保留“播放主题曲/停止主题曲”）。
  - 目录「详情」弹出「目录内文件」模态框，显示 28 文件 / 2 目录 / 10.7 GB；`Season 1` 折叠后仅 6 行、展开 30 行；NFO「详情」弹出 3673 字符 / 4 KB 只读文本，`pre-wrap` 可滚动。
  - 主题曲点击「▶」后按钮变为「■」，音频在隐藏 `<audio hidden>` 中播放（`hidden=true`、高度 0、无 controls、无下方播放器）；再次点击恢复「▶」并停止；播放到结尾后按钮自动恢复「▶」（`aria-pressed=false`）。
- 浏览器实测电影《敦煌》（无主题曲）：文件信息区标签仅为「目录 / 视频 / NFO / 主题曲」，已无「大小」行；主题曲行保留并显示「暂无」，无按钮、无音频元素；目录「详情」模态框显示 4 个文件 / 0 目录 / 总大小 3.7 GB；NFO「详情」显示 13 KB / 11929 字符。
- 控制台 0 报错；`npm run build` 通过；`npm run verify` 整体 31 通过 / 0 失败；库计数保持 2179 电影 / 318 剧集 / 10273 集、待整理与异常 0；无残留 `scan.lock`。

---

## 25. 详情页外部 ID 链接（2026-12-18）

- 详情页头部 `.detail-ids` 中的 **TMDB** 与 **IMDb** 标识改为可点击外链，在新标签页打开对应详情页（`target="_blank" rel="noopener noreferrer"`）：
  - 电影 TMDB：`https://www.themoviedb.org/movie/<tmdb_id>`；剧集 TMDB：`https://www.themoviedb.org/tv/<tmdb_id>`。
  - IMDb：`https://www.imdb.com/title/<imdb_id>/`（缺少 `tt` 前缀时自动补全）。
- TVDB 与“季 / 集”信息保持普通文本；TMDB / IMDb 链接为浅蓝色，悬停下划线，支持键盘焦点样式。
- 实现：`src/pages.tsx` 的 `.detail-ids` 中对应 `<span>` 改为 `<a>`（ID 经 `trim` 与 `encodeURIComponent`）；`src/styles.css` 新增 `.detail-ids a` 样式。
- 实测：电影《敦煌》TMDB → `https://www.themoviedb.org/movie/123617`，IMDb → `https://www.imdb.com/title/tt0095071/`；剧集《蓝色星球2》TMDB → `https://www.themoviedb.org/tv/74313`，IMDb → `https://www.imdb.com/title/tt6769208/`；TVDB 保持文本；控制台 0 报错；`npm run verify` 31 通过 / 0 失败。

---

## 26. 电影详情页媒体信息（2026-12-18）

- 电影详情页「文件信息」面板顶部新增媒体信息条（对标 Jellyfin 媒体信息徽章），按图片样式横向展示 5 项：
  1. **分辨率**：如 1080p + VIDEO 徽章；
  2. **长宽比**：显示器图标内显示 1.78；
  3. **视频编码**：如 H.264 + MPEG-4/AVC 徽章；
  4. **音频编码**：声波弧形图标 + AAC；
  5. **声道**：如 5.1 + AUDIO 徽章。
- 仅电影显示该信息条；电视剧详情页不显示。原「文件信息」中的「音频」行已由媒体信息条取代（不再单独显示）；目录 / 视频 / NFO / 主题曲行保持不变。
- 数据来源：
  - 后端 library.php?action=item 对电影条目只读解析其 NFO 中 <fileinfo><streamdetails> 的 <video>（codec / aspect / width / height / resolution）与 <audio>（codec / channels），返回 media_info（resolution / aspect / video_codec / audio_codec / channels）；路径沿用 realpath + 媒体根目录白名单、.nfo 扩展名与 2 MiB 上限；非 UTF-8 NFO 先转码。
  - NFO 缺少 streamdetails 时回退数据库 items.resolution / video_codec / audio_codec；NFO 中缺少 aspect 时用 width/height 计算并保留两位小数；resolution 为纯数字时补 p；缺失项不渲染对应徽章。
  - engine/nfo.ts 新增 extractFileInfo / injectFileInfo，engine/manage.ts 在人工重建 NFO 时保留旧 NFO 的 <fileinfo> 块，避免流信息丢失。
- 前端 src/types.ts 新增 MediaInfo 与 ItemDetail.media_info；src/pages.tsx 增加编解码映射（H.264/H.265/AV1/VP9/MPEG-4/MPEG-2/VC-1/WMV/ProRes 等；AAC/AC-3/E-AC-3/DTS/TrueHD/FLAC/MP3/Opus/Vorbis/PCM 等）与声道布局映射（2→2.0、6→5.1、8→7.1 等）；src/styles.css 新增 .media-info 系列样式，深色条带、斜体数值、浅灰徽章与显示器/声波图标。
- 实测（NAS）：
  - 《无爱可诉》（mv_4fdc2fdf32d3ed54）：API 返回 resolution=1080p, aspect=1.78, video_codec=h264, audio_codec=aac, channels=6；页面媒体信息条显示 1080p / VIDEO、1.78、H.264 / MPEG-4/AVC、AAC、5.1 / AUDIO；文件信息标签为 目录 / 视频 / NFO / 主题曲（无单独「音频」行）；无横向溢出。
  - 《淘金记》（mv_29dfb311ccf8cb68）：显示 1080p / VIDEO、1.78、H.264 / MPEG-4/AVC、AC-3、2.0 / AUDIO。
  - 《拿破仑》（mv_20ef687bc538c013，数据库无 resolution/audio_codec）：通过 NFO streamdetails 仍解析出 1080p / 1.78 / h264 / aac / 2 声道。
  - 剧集《蓝色星球2》详情页不显示媒体信息条，目录 / NFO / 主题曲功能正常；浏览器控制台 0 报错；npm run build 通过；npm run verify 36 通过 / 0 失败；无残留 scan.lock。
- 2026-12-18 调整：按用户要求媒体信息条整体缩小 20%（数值字号 22→17.6px、徽章 11→8.8px、图标 58×38→46.4×30.4 / 42×25→33.6×20、内边距与间距同步缩小）；实测《日本的首领：完结篇》信息条高度 74→59px，显示 1080p / 2.40 / H.264 MPEG-4/AVC / AAC / 1.0，无溢出、0 控制台报错。

---

## 27. 电影 / 剧集独立详情页（2026-12-18）

- 原单一 DetailPage 拆分为两个独立详情页组件，内容与数据逻辑分离：
  - 电影详情页 src/MovieDetailPage.tsx：只取条目数据（不加载剧集），包含电影头部（类型/评分/时长/分级/分辨率/音轨/状态、TMDB movie 外链、IMDb）、文件信息（电影媒体信息条 + 目录详情 / 视频 / NFO 详情 / 主题曲图标按钮）、制作信息、演职人员、目录树与 NFO 模态框；不包含季/集面板。
  - 剧集详情页 src/TvDetailPage.tsx：加载条目与全部分集，包含剧集头部（按集时长、分级、状态、TMDB tv 外链、IMDb、TVDB、N 季 · M 集统计）、剧集文件（目录详情 / NFO 详情 / 主题曲图标按钮；无电影媒体信息条与视频路径行）、制作信息、演职人员、季与剧集（季海报/空占位、点击展开该季分集、季目录信息与季目录文件折叠列表、分集剧照/名称/剧情/元数据）；无电影媒体信息条。
- 公共只读组件抽到 src/DetailShared.tsx：DetailModal、DirTreeNodeView、DirectoryTreeModal（打开时请求 tree）、NfoModal（打开时请求 nfo）、ThemeRow（主题曲行，文件缺失显示「暂无」）、ProductionInfoPanel、CastPanel；电影/剧集各自负责页面结构与状态。
- 路由：
  - 电影 #/movie/<id> → MovieDetailPage；剧集 #/tv/<id> → TvDetailPage（原有 #/tv 列表路由不受影响）。
  - 兼容旧地址 #/item/<id>：按 id 前缀（tv_ / mv_）分发到对应独立详情页；列表卡片、搜索结果、剧集搜索条目均改为输出新路由。
  - 顶部导航在 /movie/... 时高亮「电影」，/tv/... 时高亮「剧集」。
- 实测（NAS）：
  - #/movie/mv_4fdc2fdf32d3ed54：detail-page-movie，显示媒体信息条（1080p / 1.78 / H.264 MPEG-4/AVC / AAC / 5.1）、目录/视频/NFO/主题曲；无「季与剧集」面板；目录树与 NFO 模态框正常；导航高亮电影。
  - #/tv/tv_61c3a474954a30bd：detail-page-tv，面板为 剧集文件/制作信息/演职人员/季与剧集；无电影媒体信息条；主题曲 ▶→■ 播放正常；点击第 1 季展开 7 集与季目录信息（22 文件 / 10.7 GB）；导航高亮剧集。
  - 旧地址 #/item/tv_... 与 #/item/mv_... 分别渲染剧集/电影详情页；电影/剧集列表卡片链接为 #/movie/... 与 #/tv/...；搜索页（关键词「蓝色星球」：3 影视条目 + 21 剧集）条目/单集链接均指向 #/tv/...；控制台 0 报错；npm run build 通过；npm run verify 31 通过 / 0 失败。

---

## 28. 设置页「刮削和重命名」标签页（2026-12-18）

- 设置页新增只读标签页「刮削和重命名」（位于「连接设置」之后、部署探测之前），展示当前生效的刮削与重命名规范：
  - **电影刮削规则**：TMDB v3 API（zh-CN 中文优先）、片名 (年份) 目录识别与整理判定（待整理 / 已整理 / 缺图 / 忽略旧 NFO）、刮削字段清单、媒体信息从 NFO streamdetails 只读解析、Kodi movie NFO 写入（备份、原子写、XML 校验、保留 fileinfo）、图片命名与尺寸；附《无爱可诉 (2017)》样例。
  - **剧集刮削规则**：TMDB v3 API（zh-CN，附 credits/external_ids/content_ratings）、tvshow.nfo 与季目录/分集文件名解析（S01E01 / 1x01 / 第x季第x集 / E01 / 多集连播）、整理判定、剧集与分集字段、Kodi tvshow / episodedetails NFO 写入、海报/背景/季海报/分集剧照/theme.mp3 规则；附《蓝色星球2 (2017)》样例。
  - **文件重命名规则表**：按「电影 / 剧集 / 其他文件与约束」分组，逐项列出类型、命名规则、样例——电影目录、电影视频、电影 NFO、电影字幕、电影图片、重复影片多版本、主题曲；剧集目录、tvshow.nfo、季目录 Season N（不补零）、季海报、分集视频、分集 NFO、分集剧照（-thumb.jpg）、分集字幕、主题曲；发布组杂项/sample/广告/隐藏文件（如 Thumbs.db）整理时删除并保存到系统日志、其他非白名单文件不改、已符合规范文件扫描只读不改。
  - 底部说明：人工重命名建议只填充片名 (年份) + 分辨率，不猜音轨编码；字幕只改名不改内容；人工写操作显式触发、路径白名单校验、覆盖前备份可撤销；删除目录为永久删除需强确认。
- 实现：src/SettingsPage.tsx 新增 rules 标签与内容；src/styles.css 新增 .rule-banner / .rules-two-col / .rule-kv / .rule-example / .rule-table 等样式及 1000px 以下单列响应式。
- 实测（NAS）：设置页标签依次为 连接设置 / 刮削和重命名 / 部署探测 / P0 最小链路；切到「刮削和重命名」显示 3 个面板（电影刮削规则、剧集刮削规则、文件重命名规则），重命名规则表 22 行（含 3 个分组行），两段样例正常，无横向溢出，控制台 0 报错。
- 2026-12-18 修订：电影刮削图片仅刮削 poster.jpg / fanart.jpg / banner.jpg（有则刮削），电影不刮削 logo.png / disc.png / thumb.jpg / clearart.png；设置页「电影刮削规则」图片说明与「电影图片」重命名行已同步。

### 28.1 规则修订（2026-12-18）

- 整理时删除：发布组杂项、sample、广告文本与隐藏文件（如 Thumbs.db）；删除操作保存到系统日志（操作记录写入 operations / system log）。
- 设置页规则表「发布组杂项 / sample / 广告 / 隐藏文件」行、非白名单文件行及底部说明已同步；其它非白名单文件仍保留不改。
- 2026-12-18 调整：剧集详情页 TVDB 标识改为外链，新标签页打开 https://thetvdb.com/dereferrer/series/<tvdb_id>（沿用 .detail-ids a 样式，target=_blank rel=noopener noreferrer）；实测《蓝色星球2》TVDB 330942 → https://thetvdb.com/dereferrer/series/330942。

---

## 29. 演职人员详情页与 SQLite 关联（2026-12-18）

- **SQLite 存储**（migration 4 people-credits，engine/db.ts）：
  - people：id（有 TMDB ID 时 p_ + sha1(tmdb:<id>) 前 16 位，否则按规范化姓名生成）、name、tmdb_id、photo_url（NFO actor thumb）、创建/更新时间；索引 name / tmdb_id。
  - item_people：item_id（外键 items，级联删除）、person_id（外键 people，级联删除）、role（actor / director / writer）、character（角色名）、position（同角色内顺序）、tmdb_id；主键 (item_id, person_id, role)，索引 person_id / item_id。
  - 每次扫描在写入 items / genres 的同一事务内重建 item_people，并清理不再有引用的 people；扫描仍严格只读媒体文件。
- **扫描解析**（engine/nfo-parse.ts / engine/scan.ts）：
  - 解析 actor（name/role/tmdbid/thumb，thumb 兼容数组节点）；解析 director tmdbid 与 credits tmdbid（编剧）的 TMDB 属性，保留原 directors/writers 字符串数组兼容。
  - 扫描电影 NFO 与 tvshow.nfo 生成 credits（按角色+姓名去重），无 tmdbid 的编导按同名已出现的 tmdbid 补全，避免同一人拆成多个 ID。
- **后端 API**（public/api/library.php）：
  - action=item 返回 credits（按 director → writer → actor 排序；含 person_id / name / role / character / tmdb_id / photo_url），供详情页渲染可点击人员。
  - 新增 action=person&id=p_...：返回人物信息（name/tmdb_id/photo_url/关联电影数/关联剧集数）与 movies / tv 列表；每项含 id/type/title/year/rating/poster_path/episode_count/resolution 及 roles[{role,character}]（同一人同片多角色合并到一项），按年份倒序；未找到返回 ok:false / not_found。
- **前端**：
  - 新增 src/PersonDetailPage.tsx（路由 #/person/<id>）：人物头像（TMDB 头像加载失败回退首字母圆标）、姓名、关联电影/剧集数、TMDB 人物外链（https://www.themoviedb.org/person/<id>）、关联电影卡片区与关联剧集卡片区（海报/标题/年份/评分/集数或分辨率/角色徽章：导演·编剧·演员+角色名），点击卡片进入电影或剧集详情页。
  - DetailShared.tsx：制作信息的导演/编剧与演职人员面板的演员姓名均改为指向 #/person/<person_id> 的链接（.person-link）；无 credits 时回退旧 extra 文本/演员数据。
  - src/styles.css 新增 person-hero / person-avatar / credit-grid / credit-card / role-pill 等样式及移动端适配。
- **实测（NAS，重扫 scan_20261218_141702_5cd9f4，约 98s，ok）**：
  - SQLite：people 77,666 人（其中 43,324 人有头像 URL）；item_people 演员 104,122 条（2,487 个影视）、导演 2,320 条（2,179 部电影）、编剧 5,128 条（2,152 部）；电影/剧集计数保持 2179 / 318 / 10273，全部 ok、待整理与异常 0。
  - 《无爱可诉》详情：导演 Андрей Звягинцев、编剧 Олег Негин / Андрей Звягинцев、演员 47 人均为可点击链接；点击导演进入人物页显示关联电影 2 部（《无爱可诉》导演+编剧、《回归》导演），点击卡片回到电影详情页。
  - 《蓝色星球2》详情：演员 大卫·爱登堡 链接进入人物页，显示关联剧集 6 部（蓝色星球3 / Prehistoric Planet / 冰冻星球2 / 王朝 / 蓝色星球2 / 蓝色星球），含角色名徽章。
  - 塞缪尔·杰克逊人物页同时显示关联电影与关联剧集两个分区；缺失人物返回 ok:false「未找到演职人员」；控制台 0 报错；npm run build 通过；npm run verify 31 通过 / 0 失败。

### 29.1 演员头像本地缓存（2026-12-18）

- 头像不再由浏览器直接请求 TMDB：首次打开人物页时由 NAS 后端从 people.photo_url 下载一次，保存到数据目录 avatars/<person_id>.<jpg|png|webp>（JPEG/PNG/WebP 魔数校验、100B~5MB、写临时文件后原子改名）；之后所有请求直接读取 NAS 本地文件。
- 新增 public/api/avatar.php?id=<person_id>：需登录；校验 id 格式与头像文件真实路径位于 data/avatars 下；缓存文件不存在且 people.photo_url 非空时调用引擎子命令 person-avatar（engine/avatar.ts，engine/index.ts）下载一次；无头像返回 404。响应带 Content-Type、Content-Length、Cache-Control: private, max-age=2592000、ETag、Last-Modified，支持 If-None-Match → 304。
- 前端 api.ts 新增 avatarUrl(id)；PersonDetailPage 的头像改为 src=api/avatar.php?id=<id>，仅在人物有 photo_url 时请求，加载失败回退首字母圆标；无头像的人物不发头像请求。
- 实测：未登录 avatar.php 返回 401；《大卫·爱登堡》首次请求 200 image/jpeg 68844 bytes 约 2.8s（下载并写入 NAS 数据目录 avatars/p_ae78b147ec11b808.jpg），二次请求约 14ms 直接读本地文件，If-None-Match 返回 304；浏览器人物页头像通过 avatar.php 加载成功（naturalWidth 422），资源列表无 image.tmdb.org 请求；无头像导演页回退首字母且无 avatar 请求；控制台 0 报错。

### 29.2 详情页演职人员头像（2026-12-18）

- 电影/剧集详情页的「演职人员」列表在姓名旁显示演员头像（32px 圆形，姓名与角色名在右侧两行排列）；有 photo_url 的演员通过 api/avatar.php?id=<person_id> 加载本地缓存头像，无头像或加载失败时显示首字母圆标；头像加载中背后先显示首字母占位，加载完成后覆盖，避免空白圆圈。
- avatar.php 首次下载改为 PHP cURL 直连（8s 连接 / 20s 总超时、最多 3 次跳转、100B~5MB、JPEG/PNG/WebP 魔数校验、临时文件 + 原子改名），失败时才回退 Node 引擎 person-avatar，避免详情页多位演员同时加载时为每张头像启动 Node 进程。
- DetailShared.tsx CastPanel 增加 CastAvatar（cast-avatar-wrap + fallback + lazy img）；styles.css 调整 cast-grid 最小列宽 220px、行内布局、头像圆框样式。
- 实测（NAS）：《无爱可诉》47 位演员中 35 位有头像、12 位无头像显示首字母；头像请求走 avatar.php（无 image.tmdb.org 直连），首屏可见的 Марьяна Спивак / 阿列克谢·罗津 / Матвей Новиков / Алексей Фатеев 等加载成功，新增头像文件写入 data/avatars/；《蓝色星球2》大卫·爱登堡头像加载成功；控制台 0 报错；npm run build 通过。

### 29.3 演职人员详细资料刮削到本地（2026-12-18）

- SQLite migration 5 people-details：people 表新增 biography（简介）、birthday、deathday、place_of_birth、gender、known_for_department、also_known_as（JSON 数组）、homepage、imdb_id、popularity、details_updated_at。重扫只更新 name/tmdb_id/photo_url/updated_at，其余已刮削详情保留。
- 引擎新增子命令 person-scrape（engine/person.ts，engine/index.ts）：按 people.tmdb_id 调 TMDB /person/{id}?append_to_response=external_ids&language=zh-CN；无 tmdb_id 时用 /search/person 按姓名精确匹配；中文简介为空时回退 en-US 补全简介/生日/出生地/知名领域/别名等；写真 URL 变化时删除 data/avatars/<id>.* 旧缓存；结果写入 people 表并更新 details_updated_at。
- 新增 public/api/person.php（POST + 登录 + CSRF，body {id}）：校验人物 ID 与 TMDB Key 配置，调用 engine_exec(person-scrape)，返回 ok/personId/tmdbId；业务失败返回 200 ok:false（no_tmdb_key / scrape_failed）。
- library.php action=person 扩展返回 biography/birthday/deathday/place_of_birth/gender/known_for_department/also_known_as/homepage/imdb_id/popularity/details_updated_at；使用 SELECT * 兼容迁移前数据库。
- 人物详情页新增「人物资料」面板：显示知名领域、出生/逝世日期、出生地、性别、别名、IMDb 外链（https://www.imdb.com/name/<imdb_id>/）、个人主页、刮削时间与简介（保留换行）；未刮削时显示说明，右上角按钮「从 TMDB 刮削」/「刷新详情」，调用 person.php 后重新加载；显示成功或失败提示。
- 实测：POST person.php 对 大卫·爱登堡 (p_ae78b147ec11b808) 返回 ok，耗时 1.6s，写入 IMDb nm0041003、生日 1926-05-08、出生地 London, England, UK、知名领域 Acting、性别男、别名 10 个、中文简介 204 字；《安德烈·兹维亚金采夫》通过页面按钮从空状态刮削成功（知名领域导演、生日 1964-02-06、出生地 Novosibirsk、IMDb nm1168657、简介 710 字），提示「已从 TMDB 刮削人物详情并保存到本地」；缺 CSRF 返回 403，非法 ID 返回 ok:false「无效的人物 ID」；控制台 0 报错；npm run build 通过。
- 2026-12-18 调整：首次打开演职人员详情页且 people.details_updated_at 为空时，前端自动调用一次 person.php 刮削人物详情（按钮显示「刮削中...」，提示「首次打开，正在从 TMDB 自动刮削人物详情...」）；成功后重新加载并显示「已从 TMDB 自动刮削人物详情并保存到本地」；已刮削人物不再自动请求，失败后不循环重试，仍可手动点击「从 TMDB 刮削」重试。实测 Марьяна Спивак 首次打开自动刮削成功（1985-03-23、Moscow、IMDb nm3539159、95 字简介），已刮削的大卫·爱登堡页面无 person.php 请求。
- 2026-12-18 调整：人物详情页关联影视卡片中的角色徽章 .role-pill 允许自动换行（white-space: normal; overflow-wrap: anywhere; word-break: break-word; max-width: 100%; text-align: left; line-height:1.45），长角色名（如 演员 · Macedonian Soldier at Zeus Statue (uncredited)）在卡片内多行显示，不再溢出卡片或影视信息框。

---

## 30. 访问权限调整：未登录可浏览，登录后管理（2026-12-18）

- **公开只读（无需登录）**：
  - 页面：仪表盘、电影列表、剧集列表、电影详情、剧集详情、演职人员详情、搜索页、登录页；未登录顶栏仅显示 仪表盘 / 电影 / 剧集 / 搜索 / 登录，隐藏 待整理、立即扫描、设置、退出。
  - API：library.php 的 stats / movies / tv / item / facets / person / tree / nfo；search.php；image.php（仍限制媒体根目录）；theme.php（主题曲流式读取）；avatar.php（头像读写 data/avatars 内部缓存）；auth.php；health.php。
- **仅登录用户（未登录返回 401）**：
  - 页面：待整理（#/pending）、设置（#/settings）未登录时显示登录卡片；登录后留在原路由。
  - API：library.php 的 pending 及其他非公开 action；scan.php（查看/启动扫描）；settings.php；probe.php；p0.php；manage.php（重命名/重建 NFO/删除目录/TMDB 搜索）；person.php（TMDB 刮削人物详情并写入 SQLite）。所有写操作仍需登录 + CSRF。
- **前端行为**：App 不再对未登录用户直接显示登录墙；Shell 接受 authed 属性，未登录时不轮询 scan.php latest、不显示扫描进度与待整理入口；退出登录后若处于受保护路由回到首页；#/login 使用登录卡片，成功后跳转仪表盘；PersonDetailPage 接收 authed，未登录不自动刮削人物详情、不显示刮削按钮（已保存的本地详情仍只读展示，未刮削时提示「登录后可刮削人物详情」）。
- **头像**：avatar.php 改为公开只读（首次访问仍由 PHP cURL 下载一次到 data/avatars 缓存，之后读本地文件，带 ETag/30 天 Cache-Control）；未登录浏览详情页时演职人员头像正常显示。
- 实测：verify-deploy.mjs 更新为校验未登录公开接口 200 与受保护接口 401（npm run verify 34 通过 / 0 失败）；未登录 API 矩阵——stats/movies/tv/item/facets/person/tree/nfo/search/theme/avatar/image 均 200，pending/scan/settings/probe/p0/manage/person.php 与未知 action 均 401；浏览器未登录状态可浏览电影列表、电影详情（演职人员头像与人员链接正常）、剧集详情与季分集、已刮削人物详情（无刮削按钮、无 person.php 请求），未刮削人物显示登录提示；#/settings 与 #/pending 显示登录卡片；通过登录页登录后顶栏恢复待整理/立即扫描/设置/退出，设置页正常打开；控制台 0 报错。

### 30.1 仪表盘扫描信息仅登录可见（2026-12-18）

- 后端 bootstrap.php 新增 is_authenticated()；library.php action=stats 对未登录用户只返回 movies{total,size}、tv{shows,episodes,size}、recent、genres、lastScan:null，不返回 pending / pending_by_type / lastScan 数据以及 ok / missing_artwork / episodes_pending 等扫描结果字段。
- 前端 HomePage 新增 authed 属性（App 传入）：未登录时仅显示「电影」「电视剧」2 个统计卡片（仅数量/集数/占用），隐藏「待整理 / 异常」卡片、「最近扫描」卡片和「最近一次扫描详情」面板，副标题改为「媒体库概览」；登录后恢复 4 张卡片与扫描详情面板。
- 实测：未登录 stats 返回键仅 ok/initialized/movies/tv/recent/genres/lastScan（{total,size} 与 {shows,episodes,size}，lastScan=null）；未登录浏览器首页仅 2 个卡片与 类型/最近加入索引 面板，0 报错；登录后首页恢复 4 个卡片（待整理/异常 与 最近扫描）及最近一次扫描详情面板，0 报错；npm run verify 34 通过 / 0 失败。

### 30.2 未刮削人物详情允许未登录自动刮削（2026-12-18）

- person.php：读取 people.details_updated_at 判断人物资料是否已存在；为空时无需登录与 CSRF 即可调用 person-scrape（用于首次打开页面自动刮削）；已有详情时仍要求登录 + CSRF（刷新仅登录用户可操作）；未登录再次对已刮削人物调用返回 401，登录缺 CSRF 返回 403。
- PersonDetailPage：自动刮削不再要求 authed（首次打开且 details_updated_at 为空即刮削）；按钮在「登录用户」或「详情尚未刮削」时显示（未刮削时游客也可手动重试，已刮削后游客隐藏「刷新详情」）；刮削提示与错误对游客同样显示。
- 实测：未登录 POST person.php 刮削 丹尼尔·克雷格 成功（200，写入生日 1968-03-02 / 出生地 Chester / IMDb nm0185819 / 621 字简介），随后未登录再次调用返回 401；未登录调用已刮削 大卫·爱登堡 返回 401；登录缺 CSRF 返回 403，带 CSRF 刷新返回 200。游客浏览器打开未刮削人物「麦斯·米科尔森」自动完成刮削（简介 489 字，按钮消失，无报错），打开已刮削人物仅只读显示详情、无按钮/无 person.php 请求；控制台 0 报错。

### 30.3 目录树与 NFO 详情仅登录可见（2026-12-18）

- library.php 公开 action 收窄为 stats / movies / tv / item / facets / person；tree 与 nfo 未登录返回 401（需登录会话）。item 仍公开，详情页仍可浏览目录路径与 NFO 路径文本。
- MovieDetailPage / TvDetailPage 新增 authed 属性（App 传入）：未登录时不渲染目录行与 NFO 行的「详情」按钮、不弹出目录内文件 / NFO 文件内容模态框；登录后按钮与模态框恢复。主题曲按钮等其他只读功能不受影响。
- verify-deploy.mjs 未登录 401 检查补充 library.php?action=tree 与 action=nfo，npm run verify 36 通过 / 0 失败。
- 实测：未登录 GET library.php?action=tree / action=nfo 均 401，action=item 仍 200；游客浏览电影《无爱可诉》与剧集《蓝色星球2》详情页：目录/NFO 行无「详情」按钮（按钮数 0）、无模态框、无报错；登录后电影详情显示 2 个「详情」按钮，目录模态框显示 4 个文件 / 0 目录 / 总大小 3.2 GB，NFO 模态框显示 15785 字符，无报错。

---

---

---

## 31. 电影视频文件不合规纳入待整理（2026-12-18）

- 扫描电影时，对已索引但视频文件名不符合规范的条目除保留详情页警告外，同时写入 pending_items 纳入「待整理」：
  - 文件名未包含分辨率后缀（如《敦煌》《拿破仑》等无分辨率/无音轨后缀的文件）、或目录内存在多个视频文件（violations 用「；」连接）；source_path=电影目录，guessed_type=movie，reason=违规原因 +「（不符合命名规范）」，confidence 0.7。
  - 电影仍保留在电影库索引中；待整理页可重命名目录/文件、重建 NFO；因目录已索引，inspect 的 canDeleteDir=false，后端拒绝直接删除已索引影视目录。
- 剧集分集视频不要求统一带分辨率后缀（分辨率后缀可选），因此分集不因缺少分辨率后缀写入待整理；分集缺失 NFO 等原有待整理规则不变。
- 重扫 scan_20261218_154604_0bdadd（约 99s，ok）：movies.pending=15、tv.pending=0、pending=15、anomalies=0；库计数保持 2179 电影 / 318 剧集 / 10273 集、全部 ok。（RES_RE 扩展支持 240p 等任意三位/四位数字 p 分辨率后缀后，《T省的八四、八五年》240p AC3 文件名视为规范，不再进入待整理。）
- 实测：待整理 API summary pending=16，type=movie 16 条（首条 T省的八四、八五年，reason「文件名未包含分辨率后缀（不符合命名规范）」），type=episode 0 条；电影待整理 inspect canRenameDir=true / canDeleteDir=false / entries 含视频/NFO/图片；待整理页筛选电影显示 16 行，控制台 0 报错；npm run verify 36 通过 / 0 失败。

### 31.1 「按规范填充建议」自动补全分辨率与音频编码（2026-12-18）

- 原因：原 RenameDialog 仅从旧文件名匹配分辨率/音频编码；当电影文件名为「片名 (年份).mp4」时旧文件名没有任何编码信息，建议结果与原文件名相同，看起来点击无反应。
- 后端 manage.php?action=inspect 对电影目录新增 suggestion（engine/manage.ts buildMovieSuggestion）：标题+年份生成目录基名；唯一顶层视频为基准，分辨率/音频编码按顺序取：旧文件名解析（支持任意 300~9999p 正则，如 1080p / 240p）→ 同名或唯一 NFO 的 <fileinfo><streamdetails>（resolution 或 height 推导；音频 codec 映射 AAC/AC3/EAC3/DTS/TrueHD/FLAC/Opus/MP3/Vorbis/PCM）→ ffmpeg probeMedia 探测；返回 suggestedDirName / suggestedNames（视频、同名 NFO、同基名字幕同步改名）/ suggestedResolution / suggestedAudioCodec / suggestionError。
- 前端 RenameDialog.applySuggestion 使用后端 suggestedNames 填充视频、NFO 与同基名字幕输入框；无可用建议时显示明确错误；建议与原名称一致时提示「当前名称已符合规范，无需修改」。
- engine/scan.ts RES_RE 从固定档位扩展为 (d{3,4}p)，240p 等分辨率后缀可被识别；重扫 scan_20261218_154604_0bdadd 后待整理电影 15 部（《T省的八四、八五年》240p AC3 已合规移除）。
- 实测：《偷窥狂 (1960)》inspect 返回 suggestedNames { 偷窥狂 (1960).mp4 → 偷窥狂 (1960) 1080p AAC.mp4, 偷窥狂 (1960).nfo → 偷窥狂 (1960) 1080p AAC.nfo }（NFO resolution=1080 + audio=aac）；点击「按规范填充建议」后输入框变为新名称、显示原名称、页脚「共 2 项改动」、应用按钮启用（未实际应用）；《敦煌 (1988)》同样建议 1080p AAC；控制台 0 报错；npm run verify 36 通过 / 0 失败。

---

## 32. 人工整理后仅定向刷新当前影视（2026-12-18）

- 原行为：待整理页每次重命名/重建 NFO/删除后，App.handleManaged 延迟数秒自动触发 scan.php?action=start 全库扫描（约 98s）；扫描期间管理写操作被 409 scan_running 拒绝，无法连续整理下一项。
- 现行为：不再自动触发全库扫描。manage.php 在 rename / rebuild_nfo 成功返回前（持有 manage.lock 时）调用引擎 refresh 子命令，仅重新解析受影响的那一部影视并更新 SQLite 中该影视相关数据。
- 引擎 refresh（engine/scan.ts refreshPaths，engine/index.ts refresh 命令）：
  - 根据 target 路径（电影目录/视频/NFO、剧集目录/季目录/单集文件）归类到所属电影目录或顶层剧集目录；单集文件刷新时仅重扫该剧集一部。
  - 复用 scanMovieDir / scanShowDir 对该目录做只读解析；createdHint 优先保留数据库已有 folder_created_at，其次本机只读 smbclient create_time，再退回 stat。
  - 单事务更新：items/episodes（剧集先删旧 episodes 再插入本次结果）、item_people/people、item_genres/genres、search_fts；按目录删除并重建受影响范围的 pending_items（电影按 source_path=目录；剧集按目录及前缀）；rename 传入 previousPath/oldPaths 以清理目录改名的旧索引。
- manage.php：rename 使用 result.sourcePath 作为刷新目标并传 previousPath 为 oldPaths；rebuild_nfo 使用 result.nfoPath（文件路径归类到影视目录）；delete_dir 无需刷新（已删 pending 行且拒绝删除已索引目录）。响应中附带 refresh 字段。
- 前端：App.handleManaged 改为 setNotice(message + 已刷新当前影视索引，可继续处理下一项) 并递增 refreshKey 让待整理列表重载，不再 scheduleRescan 全库扫描；handleDialogActive 仅保留空实现。删除 rescanTimer/rescanDirty/manageActive/scheduleRescan。
- 实测：
  - 本地临时夹具（Node 26 + esbuild bundle refreshPaths）：电影缺少分辨率 → 索引 + 待整理；改名加 1080p AAC 后定向刷新文件路径 → item.resolution=1080p/audio=AAC/pending 清除；单集文件路径刷新 → 剧集 item + 单集入库且不产生待整理；无效 NFO → 待整理 NFO 无法解析，重建有效 NFO 后刷新 nfo 文件 → item 入库、pending 清除；people/genres/FTS 同步更新。
  - NAS：refresh 电影目录约 936ms、refresh 剧集季目录约 1032ms（蓝色星球2：7 集、1 季、季文件 22、credits 1 均保持正确）；《偷窥狂》《敦煌》已通过新流程重命名为 1080p AAC 且索引即时更新，待整理剩余 13 部（均为未处理电影）；连续 refresh 电影 / 剧集不产生 scan.lock，不阻塞下一次人工操作。
  - 浏览器侧：待整理页操作完成后提示「…；已刷新当前影视索引，可继续处理下一项。」，列表按 refreshKey 重载；npm run build 通过；npm run verify 36 通过 / 0 失败。

---

## 33. 重命名窗口删除白名单之外文件（2026-12-18）

- 白名单定义（engine/manage.ts isWhitelistedFile）：视频扩展名（mkv/mp4/avi/ts/m2ts/mov/wmv/flv/webm/rmvb/rm）、NFO/XML 元数据、图片（jpg/jpeg/png/webp/gif/bmp）、字幕（srt/ass/ssa/sub/vtt）、主题曲 theme.mp3/flac/m4a/aac/ogg/opus/wav；其余文件（如 Thumbs.db、desktop.ini、*.torrent、*.txt、*.url 等）视为白名单之外，允许在待整理重命名窗口中删除。隐藏文件（点文件）与 @eaDir 等跳过项仍不会列出。
- 后端：manage.php POST rename 支持 deletes 数组（相对路径）；engine/manage.ts handleRename 校验每个删除路径：必须是待整理项目录内的普通文件（非符号链接）、不含 .. 等非法片段、不属于跳过名、不能与重命名同一文件、必须在白名单之外（否则 protected_file）；先执行重命名再执行删除；每删一个文件写入 operation_steps（action=delete，src=最终绝对路径）与 operations（仅删除时 type=manual-delete-files，混合时为 manual-rename）；返回 deleted 数组。manage.php 会在操作成功后调用 refresh 定向刷新当前影视并重建待整理记录。
- inspect：每个 entries 项新增 deletable 布尔值（文件且非白名单才为 true），前端仅对 deletable 的文件显示「删除」按钮。
- 前端 RenameDialog：点击「删除」将行标记为待删除（输入框禁用、红色样式、提示「白名单之外的文件，将被永久删除（不可恢复）」），按钮变为「取消删除」；底部显示改动数及永久删除数量，提交按钮变为「删除所选文件」或「应用重命名并删除」；提交前弹出确认框列出被删文件名，确认后发送 deletes；结果通知区分「已重命名 N 项」和「已删除 N 个白名单外文件」。
- 实测：本地夹具（bundle manageCommand）验证 inspect deletable 标记正确（video/nfo/poster=false，Thumbs.db/desktop.ini/notes.txt=true）；删除 poster.jpg / 视频返回 protected_file；../evil.txt 返回 bad_path；不存在返回 not_found；删除 Thumbs.db + notes.txt 成功，白名单文件保留，operations type=manual-delete-files、steps 两条 delete。NAS 浏览器实测待整理《家弑服务 (2025)》：inspect 列出 2 个 .torrent 文件可删、其余 6 个白名单文件无删除按钮；点击「删除」行进入待删除态，底部显示「共 1 项改动 · 将永久删除 1 个白名单外文件（不可恢复）」，按钮变「删除所选文件」，点「取消删除」恢复未修改状态；未实际删除真实文件；API 传视频文件名返回 protected_file；控制台 0 报错；设置页规则表非白名单行同步说明。

### 33.1 设置页显示文件白名单规则（2026-12-18）

- 在「刮削和重命名」标签页的「文件重命名规则」下方新增「文件白名单规则」面板（规则表 + 判定说明 + 后端 protected_file 说明）：
  - 白名单内（受保护，不可在重命名窗口删除）：视频扩展名、.nfo/.xml、图片扩展名（明确包含 movieset-*.jpg / movieset-poster.jpg / seasonNN-poster / -thumb.jpg 等全部图片）、字幕扩展名、theme.* 主题曲音频。
  - 白名单之外（可指定删除，确认后永久删除并写入操作日志）：其他扩展名文件（Thumbs.db、desktop.ini、*.torrent、*.txt、*.url、*.db 等）。
  - 不列出的项：点文件与 @eaDir / #recycle 等跳过目录；判定说明：按扩展名（主题曲按 theme.* 名称）而非文件名语义，故 movieset-fanart.jpg 在白名单内。
- 实测：设置页 4 个面板（电影刮削规则、剧集刮削规则、文件重命名规则、文件白名单规则），白名单表正常显示全部类别与说明，无横向溢出，控制台 0 报错；npm run build / deploy 通过。
- 2026-12-18 调整：设置页标签「刮削和重命名」改名为「规则」，页面副标题改为「连接配置、规则、部署探测与 P0 最小链路验证」；标签内 4 个面板（电影刮削规则 / 剧集刮削规则 / 文件重命名规则 / 文件白名单规则）内容不变。

---

## 34. 设置页「日志」标签页（2026-12-18）

- 设置页标签顺序：连接设置 / 规则 / 日志 / 部署探测 / P0 最小链路；新增「日志」面板展示与查询各类操作日志（仅登录用户）。
- 后端新增 public/api/logs.php（GET，require_auth）：读取 operations + operation_steps，按步骤输出日志条目，字段含 id / operation_id / operation_type(_label) / operation_status / undone_at / item_id / action / action_label / category / src / dst / backup_path / step_status / created_at。
  - 分类映射：mkdir（新建目录）、move（移动文件）、无备份的 write（新建文件）→ 添加；rename（重命名）、带备份的 write（修改文件）→ 修改；delete（删除）→ 删除；其他 action 按关键字兜底归类。
  - 查询参数：category=add|modify|delete、action=rename|write|delete|mkdir|move、q（路径 / 操作 ID / 对象 ID / 类型 / action 模糊匹配）、page、pageSize（默认 50，最大 200）；返回 total / page / pages / counts{all,add,modify,delete} / items，按 step id 倒序。未登录返回 401。
- 前端 SettingsPage 新增 LogsTab：类别筛选按钮（全部 / 添加 / 修改 / 删除 + 各自条数）、关键词搜索框、操作类型下拉（全部 / 重命名 / 写入·新建文件 / 删除 / 新建目录 / 移动文件）、查询 / 重置、刷新按钮；日志表格列：时间、类别（添加绿 / 修改蓝 / 删除红徽章）、操作与所属操作类型、对象与操作 ID、路径详情（重命名显示旧路径划线 → 新路径；写入/删除显示路径；有备份显示备份路径）、状态（成功 / 失败 / 已撤销）；底部分页（Pagination）。
- 附带优化：probe.php 在 require_auth 后调用 session_write_close()，避免耗时较长的部署探测持有 PHP 会话锁而阻塞日志等其他接口（原设置页一打开即触发 probe，导致日志请求等待）。
- 实测：未登录 logs.php 返回 401；登录后默认 total=60（全部 60 / 添加 12 / 修改 43 / 删除 5，2 页）；category=add 返回 mkdir/move/新建文件（如 P0 整理生成 poster/fanart）；category=modify 返回重命名与修改文件；category=delete 返回 5 条删除（如 四百击/Thumbs.db、家弑服务 torrent）；action=rename 33 条；q=Thumbs.db 返回 1 条。浏览器：设置页标签出现「日志」，点击后约即时加载 50 行（第 1 / 2 页），类别按钮显示计数；切换「删除」显示 5 行且仅删除红色徽章；同时选择「重命名」显示空状态「暂无符合条件的操作日志」；控制台 0 报错；verify-deploy.mjs 增加 logs.php 未登录 401 检查，npm run verify 37 通过 / 0 失败。
- 2026-12-18 调整：设置页「连接设置」标签改名为「基本」，连接配置面板内容不变；标签顺序为 基本 / 规则 / 日志 / 部署探测 / P0 最小链路。

### 35.1 基本页修改访问密码（2026-12-18）

- 设置页「基本」标签（原连接设置）新增「新密码（访问密码）」与「确认新密码」字段：留空保持不变；前端校验新密码至少 6 位且两次输入一致；保存时随 settings.php POST 提交 new_password，后端使用 password_hash(PASSWORD_DEFAULT) 写入 data/settings.php 的 password_hash（真实设置文件在站点根之外），成功后清空密码输入框并提示「已保存，新密码已生效」。
- meta 行提示「访问密码：默认密码 mediamanager，请在上方修改」。
- 实测：基本页显示 5 个字段（TMDB API Key / Jellyfin URL / Jellyfin API Key / 新密码 / 确认新密码）；输入不一致时前端提示「保存失败：两次输入的新密码不一致」且未发起保存；控制台 0 报错。
- 2026-12-18 调整：设置「基本」页将访问密码从「连接设置」卡片移出，在其前新增独立卡片「安全访问」（新密码 / 确认新密码 / 修改密码按钮，默认密码提示与独立保存状态）；「连接设置」卡片仅保留 TMDB / Jellyfin 配置。

---

---

## 36. 电影扫描与剧集扫描分离（已回退，2026-12-18）

- 曾将扫描拆分为「扫描电影」「扫描剧集」两个按钮/任务范围（scope=movie/tv/all），但实测电影扫描约 44s、剧集扫描约 61s，与全库 98s 相比单次总耗时未明显改善，按用户要求已回退。
- 当前行为（恢复全库扫描）：顶栏单一「立即扫描」按钮，scan.php 不接收/返回 scope，jobs 仅使用 type=scan 且 payload_json 为 NULL；engine/scan.ts runScan 一次性解析电影与剧集目录并全量重建 items/episodes/item_people/item_genres/pending_items/search_fts。
- 前端仪表盘恢复显示 电影目录 / 剧集 / 索引 三块与完整扫描摘要；类型定义移除 scope 字段。
- 回退验证：scan_20261218_165921_2e80d5 全库扫描约 98 秒（99s 含轮询，durationMs 97522），movies 2179（待整理 2 / 异常 0）、tv 318 部 / 10273 集、genres 25、fts 12770；浏览器顶栏仅「立即扫描」，仪表盘最近扫描详情显示 电影目录 / 剧集 / 索引 三块；控制台 0 报错；npm run verify 37 通过 / 0 失败。

---

## 38. 待整理数量提醒与自动重建 NFO（2026-12-18）

- 顶栏「待整理」提醒：library.php 新增登录保护 action=pending_count（返回 pending / anomaly / total）；Shell 在 authed + refreshKey + route.path 变化时刷新数量；登录后导航「待整理」显示 nav-badge 数量提醒（>0 时显示，0 时隐藏）。
- 移除待整理页手工「重建 NFO」按钮：PendingRow 只保留 重命名目录/文件（或重命名文件）与 删除目录；PendingPage 移除 rebuild 对话框分支与 RebuildNfoDialog 引用（ManageDialogs 中 RebuildNfoDialog 代码保留未使用），页面说明改为「重命名后缺少有效 NFO 时自动刮削重建 NFO」。
- 自动重建 NFO（engine/manage.ts handleRename）：重命名/删除成功后，若该项为目录且 guessed_type 为 movie / tv，检测目录：电影按主视频同名 NFO（缺失或 XML 无法解析）、剧集按 tvshow.nfo（缺失或无法解析）判断需要重建；需要时自动调用 handleRebuildNfo（TMDB 搜索标题+年份首个匹配 / 构建 NFO / 校验 / 原子写 / 备份 / 独立 operations 审计）；TMDB 失败或未配置 Key 不影响重命名结果，仅在结果 nfoRebuild 中返回错误；已有有效 NFO 不重建。
- RenameDialog 成功提示增加「已自动重建 NFO」或「自动重建 NFO 失败：原因」；manage.php 之后仍调用 refresh 定向刷新当前影视索引。
- 实测：本地夹具（mock TMDB fetch）——电影缺 NFO 重命名目录后自动生成「Auto Test (2020) 1080p AAC.nfo」且内容正确；已有有效 NFO 的电影不触发重建；剧集缺 tvshow.nfo 重命名后自动生成 tvshow.nfo。NAS：未登录 pending_count 返回 401、登录返回 {pending:2, anomaly:0, total:2}；浏览器待整理页导航显示「待整理 2」badge，两条待整理行按钮仅为「重命名目录/文件」「删除目录」（无重建 NFO）；控制台 0 报错；npm run verify 37 通过 / 0 失败。

---

## 39. 待整理「刮削电影 / 刮削剧集」并自动重命名（2026-12-18）

- 待整理列表：每个电影/剧集目录行新增主按钮「刮削电影」或「刮削剧集」（按 guessed_type），与「重命名目录/文件」「删除目录」并列。
- 刮削对话框（ScrapeDialog）：
  - 自动以条目标题（目录名/片名）发起 TMDB 搜索；可手动输入目录名、片名或 IMDb ID（tt...）重新搜索（tmdb_search 支持 /find/{imdb_id}?external_source=imdb_id，命中返回 100% 匹配）。
  - 左侧结果表显示 名称（含原名）/ 年份 / TMDB ID / 匹配度（按标题/原名相似度 + 年份计算并降序）；右侧预览选中结果的 TMDB 海报（image.tmdb.org w185，加载失败隐藏）、标题(年份)、原名、TMDB ID、评分、简介。
  - 确认按钮「刮削并重命名」调用 manage.php POST action=scrape_rename {id, tmdbId}；成功后提示「已刮削并重命名：片名 (年份)」以及 NFO 写入、下载图片数量；之后 App 自动刷新待整理列表与索引（manage.php 复用 refresh 定向刷新）。
- 后端 handleScrapeRename（engine/manage.ts）：
  - 电影：按所选 TMDB 电影详情的 title（中文优先，清理非法字符）+ release_date 年份生成「片名 (年份)」目录名；主视频按「片名 (年份) 分辨率 音频编码.ext」重命名（分辨率/音频来自旧文件名、旧 NFO streamdetails 或 ffmpeg probeMedia）；同名旧 NFO 重命名为新基名（随后覆盖为所选元数据）；同基名字幕同步改名；复用 handleRename 完成原子重命名、冲突校验、pending source_path 更新与操作审计；强制以选定 TMDB ID 重建 NFO（含备份与校验）。
  - 剧集：按所选 TMDB 剧集详情生成「剧名 (年份)」目录名；季目录统一为 Season N；分集视频按「剧名 - S01E01 - 集名 - [分辨率].ext」重命名（集名来自 TMDB getTvSeason 对应季/集的中文名，失败回退同名 NFO/旧文件名；分辨率可选）；同名 NFO、-thumb 剧照、同基名字幕跟随改名；强制以选定 TMDB ID 重建 tvshow.nfo。
  - 图片下载：poster.jpg（poster w500）、fanart.jpg（backdrop original）；剧集额外下载 seasonNN-poster.jpg / season-specials-poster.jpg；覆盖前备份到 data/backups/<opId>/ 并记录 manual-scrape-images 操作步骤；单张失败不阻断刮削。
- TMDB 客户端（engine/tmdb.ts）新增 findByImdb、getTvSeason 及 seasons / TmdbTvSeasonDetails 类型；TmdbCandidate 新增 score。
- 实测：
  - 本地夹具（mock TMDB fetch）：IMDb 搜索 tt1234567 返回候选 score=100；电影「投奔怒海」刮削 tmdbId=900 后目录变为「怒海 (1982)」、视频「怒海 (1982) 1080p AAC.mp4」、同名 NFO 含选中标题/原名、poster.jpg/fanart.jpg 下载、pending source_path 更新；剧集「测试剧」刮削 tmdbId=901 后目录「测试剧 (2021)」、season 1→Season 1、分集视频/NFO/剧照改名为「测试剧 - S01E01 - 新集名 - 1080p.*」、tvshow.nfo 与 poster/fanart/season01-poster 生成。
  - NAS API：搜索「投奔怒海」返回 1 条 100%（TMDB 72445）；搜索 IMDb「tt0111161」返回 肖申克的救赎 (1994) id=278 100%。
  - 浏览器待整理页：两行按钮为「刮削电影 / 重命名目录/文件 / 删除目录」；点击《投奔怒海》打开「刮削电影」对话框，自动搜索显示「投奔怒海 | 1982 | 72445 | 100%」，右侧预览标题《投奔怒海 (1982)》、TMDB 72445、★ 7.6 与中文简介，底部提示按该元数据刮削并自动重命名，确认按钮可用；控制台 0 报错；npm run verify 37 通过 / 0 失败。（未对真实媒体执行写操作。）

---

## 40. 剧集刮削三种情况分别处理（2026-12-18）

- 待整理列表：剧集目录行与单集待整理行（missing NFO 的分集）均显示「刮削剧集」按钮；对话框按待整理类型自动以剧名/目录名/IMDb ID 搜索 TMDB 剧集（tmdb_search 对 guessed_type=episode 使用 show_hint 作为默认关键词并走 tv 搜索）。
- 后端 handleScrapeRename 对剧集分为三种情况，自动识别并最小化 TMDB 请求/文件操作：
  1. **全新剧集**（待整理项为剧集目录）：getTv 1 次 + 仅对本地存在的季调用 getTvSeason；重命名目录为「剧名 (年份)」、季目录为 Season N、分集为「剧名 - S01E01 - 集名 - [分辨率].ext」（同名 NFO/剧照/字幕跟随）；写 tvshow.nfo 与所有分集 NFO（buildEpisodeNfo）；下载 poster/fanart/季海报及缺失的分集剧照。
  2. **已有剧集新增季**（待整理项为 episode 文件，且同季无已有 state=ok 的其他分集）：识别时只读现有 tvshow.nfo/DB 剧集信息（校验所选 TMDB ID 与现有剧集一致），不调用 getTv；仅调用 1 次 getTvSeason（新季）获取该季分集元数据与季海报；只处理该新季目录：必要时季目录改为 Season N，重命名该季分集视频及同名 NFO/剧照/字幕，写入该季分集 NFO，下载缺失剧照与该季海报；不修改已有季、已有分集与 tvshow.nfo。
  3. **已有季中新增集**（待整理项为 episode 文件，且同季存在 state=ok 的已有分集）：不调用 getTv / getTvSeason；仅调用 1 次 getTvEpisode（该季该集）获取单集元数据；只重命名当前新增分集视频及同名 NFO/剧照/字幕，写该书集 NFO，缺失剧照时下载该集剧照；不触碰该季其他分集、季海报与 tvshow.nfo。
- 公共辅助：createScrapeWriter 以 manual-scrape-tv 操作记录分集 NFO 写入与图片下载（覆盖前备份、写审计）；logs.php 操作类型标签新增「刮削下载图片」「刮削剧集分集 NFO/图片」；manage.php 对 scrape_rename 使用返回的 sourcePath（单集情况为所属剧集目录）调用 refresh 定向刷新整部剧集并重建 episodes/pending。
- 实测（本地夹具 + mock TMDB，全部通过）：
  - Case1 全新剧集《新剧》：刮削后目录「新剧名 (2022)」、Season 1 分集重命名为「新剧名 - S01E01 - 新剧首集 - 1080p.mp4」，生成 tvshow.nfo、分集 NFO、poster/fanart/season01-poster 与分集 -thumb；refresh 后 pending 清零、分集 state=ok。
  - Case2 已有剧集新增季：仅在 season 2 目录放入新集并加入待整理；刮削调用 API 仅 /tv/903/season/2 + 2 张图片，未调用 getTv 或已有季；season 2→Season 2，分集视频/NFO/剧照改为「老剧 - S02E01 - 新季首集 - 1080p.*」，下载 season02-poster 与该集剧照；已有 Season 1 文件与 tvshow.nfo 字节级不变；refresh 后待整理清空、episodes 包含 S01E01(ok) 与 S02E01(ok)。
  - Case3 已有季中新增集：新增 S01E02 待整理；刮削调用 API 仅 /tv/903/season/1/episode/2 + 1 张剧照；仅新增分集改名为「老剧 - S01E02 - 季中新集 - 1080p.mp4」并生成 NFO/剧照；S01E01、S02E01 均未变动；refresh 后待整理清空、三集全部 state=ok。
  - 浏览器待整理页正常，刮削按钮与对话框沿用 §39；控制台 0 报错；npm run build 通过；npm run verify 37 通过 / 0 失败。
- 2026-12-18 调整：待整理行操作区重新布局——「刮削电影/剧集」与「重命名目录/文件（或重命名文件）」统一为 btn primary small 样式并放在左侧一组；「删除目录」单独放在右侧 danger-outline 组，与正向整理操作视觉区分；类型/剧名/置信度移到标题右侧的 pending-meta 行，移除原 pending-side 列；移动端保持左右分组布局。
- 2026-12-18 微调：待整理行左侧「刮削电影/剧集」与「重命名目录/文件」按钮改用原重命名按钮的描边样式（btn small，非全色 primary），右侧「删除目录」保持 danger-outline 红色描边。
- 2026-12-18 调整：刮削电影对话框副标题通过 inspect 查找顶层主视频（与扫描一致的字典序首个视频），显示视频文件全路径（如 /volume1/电影/投奔怒海/xxx.mp4）便于对照；剧集/单集仍显示原路径（单集本身即视频全路径）。刮削对话框左右两栏改为等宽均分（grid-template-columns: repeat(2, minmax(0,1fr))，align-items: stretch），结果列表与预览框宽度平均分布。
- 2026-12-18 修复：新刮削电影 NFO 之前缺少 <fileinfo><streamdetails>，导致详情页媒体信息条只显示分辨率/音频编码。现 probeMedia（engine/media.ts）扩展解析长宽比（优先 DAR/SAR，回退宽高比）与声道（channels / mono / stereo / 5.1 / 7.1 等），MediaInfo 增加 aspect/channels；buildMovieNfo 新增可选 media 参数并写入 fileinfo streamdetails（codec/aspect/width/height/resolution/durationinseconds + audio codec/channels）；handleRebuildNfo（手工重建 / 重命名自动重建 / 刮削强制重建）与 P0 均传入 probeMedia 结果，且若新 XML 已有 fileinfo 不再注入旧 fileinfo 防止重复。已为之前刮削的《投奔怒海 (1982)》补齐 NFO fileinfo（备份至 data/backups/manual-fileinfo/），API media_info 返回 1080p / 1.85 / h264 / aac / 2；浏览器电影详情媒体信息条显示 1080p VIDEO、1.85、H.264 MPEG-4/AVC、AAC、2.0 AUDIO。
- 2026-12-18 调整：刮削对话框 modal-body 高度增加 50%（.scrape-modal-body min-height min(715px, 78vh)，原约 476px）；左右框体随布局 flex 拉伸填满高度，底部操作栏贴底，结果列表与预览框可用高度同步增大。
- 2026-12-18 调整：顶栏导航「仪表盘」改名为「主页」，主页标题同步改为「主页」，404 返回链接改为「返回主页」。
- 2026-12-18 调整：顶栏导航名称为「主页」，但主页页面内 h1 标题保持原名「仪表盘」。
- 2026-12-18 新增：电影/剧集列表筛选搜索框提供联想预列表。library.php 新增公开 action=suggest（type=movie|tv、q、limit 默认 8 上限 20，按片名/原名/目录 LIKE 匹配，排序：精确片名 > 片名前缀 > 片名包含 > 原名前缀 > 其他，再按评分/年份/片名）；前端 LibraryPage 输入 160ms 防抖请求，下拉展示海报缩略图、片名（高亮匹配）、年份、原名、目录名与分辨率徽章；支持鼠标点击跳转详情、↑↓ 选择、Enter 打开选中项（无选中时回车仍按关键词筛选列表）、Esc 关闭、点击外部关闭。
- 2026-12-18 新增：浅色模式（所有用户可用）。顶栏右侧新增主题切换按钮（深色时显示「☀ 浅色」、浅色时显示「☾ 深色」，未登录同样可见），选择保存在 localStorage 的 mm_theme，并在 index.html 头部内联脚本提前应用 data-theme 避免刷新闪烁；支持跨标签页 storage 同步。styles.css 所有规则中的颜色字面量统一改为 --c-* CSS 变量（:root 为深色原值，:root[data-theme="light"] 覆盖为浅色映射：浅灰蓝页面底 #f3f5f8、白色面板、#d0d7de 边框、#1f2328 文字、#0969da 主色，状态色与半透明遮罩/边框同步调整；详情页顶部渐变遮罩在浅色模式改为白色渐变，电影媒体信息条保持深色装饰条）。
- 2026-12-18 新增：应用 favicon（public/favicon.png 256x256 透明 PNG，index.html 引入 /favicon.png 并同时作为 apple-touch-icon）。图标采用用户提供的叠层媒体卡片+播放三角图形，保留原图配色（亮蓝渐变底、浅白卡片、蓝色播放三角），仅自动裁去原图白边并透明化圆角外部。
- 2026-12-18 新增：类型中文化与映射。engine/genres.ts 定义标准映射（Drama→剧情、Science Fiction→科幻、War & Politics→战争与政治等 37 条别名）；数据库 migration 6 新建 genre_map(original_name PRIMARY KEY, name, updated_at) 保存原类型→中文名映射并写入默认值，归并旧库英文类型到已有中文类型（剧情 1807、犯罪 567、惊悚 549、喜剧 499、悬疑 255 等，共 21 个中文类型，无英文类型残留），同步补全 search_fts 中文类型词元；扫描（engine/scan.ts）读取 NFO 类型时经 genre_map 规范化为中文并写入 FTS；NFO 生成（buildMovieNfo/buildTvShowNfo）通过 translateGenres 写入中文规范类型（handleRebuildNfo 加载 DB 映射，P0 用内置映射），刮削/重建 NFO 不再写入英文类型。现有 2499 个影视 NFO 已一次性迁移：仅替换 genre 标签为中文规范类型并去重（备份 \\192.168.1.37\home\mediamanager-data\backups\nfo-genre-zh-20261218_185550，2491 个文件），记录操作 op_genrezh_20261218_185550_be2c（type=nfo-genre-zh，日志标签「旧 NFO 类型中文化」），并更新 items.nfo_hash/nfo_mtime；校验全部 NFO 无英文 genre 标签。Web 类型筛选、详情页标签与搜索均以中文类型展示/检索。
- 2026-12-18 微调：顶栏主题切换按钮移动到「立即扫描」右侧（登录后顺序：搜索 / 立即扫描 / 主题切换 / 设置 / 退出；未登录仍位于登录按钮左侧）。
- 2026-12-18 调整：详情页目录文件列表（dir-tree）文件行不再使用「·」圆点，统一改用按扩展名区分的文件类型 SVG 图标：视频（mp4/mkv/avi 等，蓝色胶片播放）、字幕（srt/ass/vtt 等，黄色字幕框）、NFO/XML（绿色文档）、图片（jpg/png/webp 等，浅蓝图片）、音频（mp3/flac/theme 等，珊瑚色音符）、其他（灰色文档）；目录行改用展开/收起文件夹 SVG 图标（琥珀色），保留点击折叠。图标颜色复用 --c-* 变量，浅色/深色主题均适配。
- 2026-12-18 调整：待整理「重命名目录与文件」弹窗的目录内文件/子目录条目列表同步使用同一套文件类型 SVG 图标（DetailShared 导出 FileTypeIcon / FolderTypeIcon 供 ManageDialogs 复用），替换原文字「目录/文件/其他」徽章；行首图标列宽改为 22px，目录用文件夹图标、文件按扩展名区分视频/字幕/NFO/图片/音频/其他。
- 2026-12-18 调整：电影列表页也显示「重置视图」按钮（原条件仅 type==tv，导致电影页缺失）；电影/剧集两页均指向各自基础路由（#/movies、#/tv）清空筛选/排序/分页回到默认视图，按钮 title 说明为「清除筛选、排序与分页，回到默认视图」。
- 2026-12-18 调整：按用户要求删除电影/剧集列表页的「重置视图」按钮（两页均不再显示；筛选表单内的「清除筛选」保留）。
- 2026-12-18 新增：管理员详情页重选刮削与选择封面/同人画。电影/剧集详情页顶部（返回链接右侧）登录用户显示「重选刮削」「选择封面」「选择同人画」按钮；未登录隐藏。
  - 重选刮削（ItemRescrapeDialog）：自动以当前标题/年份调用 manage.php?action=tmdb_search&itemId=... 搜索 TMDB（支持片名/剧名/IMDb ID，优先选中当前 TMDB ID），选择新目标后 POST action=item_rescrape {itemId, tmdbId}；后端 handleItemRescrape 重新获取 TMDB 详情，写电影同名 NFO 或 tvshow.nfo（保留 fileinfo，覆盖前备份，旧的注入/校验），下载 poster.jpg、fanart.jpg，剧集额外下载 seasonNN-poster.jpg / season-specials-poster.jpg，记录 manual-rescrape-item 操作及每步写入/备份；不修改目录名与视频文件名；manage.php 返回后复用 refresh 定向刷新该目录，元数据、中文类型、演职人员、TMDB ID 与图片路径同步更新，前端显示提示并刷新页面图片缓存版本。
  - 选择封面/同人画（ItemImageDialog）：GET manage.php?action=image_candidates&itemId=...&kind=poster|fanart 从 TMDB /movie|tv/{id}/images（include_image_language=zh,en,null）获取图片候选，中文优先、再按评分/宽度排序；同时列出条目目录内本地 JPG/JPEG 图片（当前 poster.jpg/fanart.jpg 标记当前且不可重复选择）。选择后 POST action=item_set_image {itemId, kind, tmdbPath|localName}：TMDB 图片下载为 poster.jpg（w500）或 fanart.jpg（original）；本地图片原子复制（校验路径在目录内、JPG/JPEG、路径越界拒绝）；覆盖前备份，记录 manual-set-image 操作，refresh 定向刷新图片路径。
  - 前端图片弹窗采用图片网格（封面 2:3、同人画 16:9），修复 .poster 全局样式与网格类名冲突（kind-poster/kind-fanart）；详情页 Poster/背景图/季海报带版本参数避免浏览器缓存旧图。
  - 验证：本地夹具 + mock TMDB fetch 单测通过（tmdb_search itemId、中文海报优先排序、本地/TMDB 换图备份与审计、重选刮削 NFO/图片/备份/操作日志、拒绝同图与越界）；线上只读 API 实测《投奔怒海》海报候选 23 张/同人画 18 张、未登录 401；浏览器电影《纸老虎》与剧集 1883 按钮/重选刮削/封面/同人画弹窗正常加载，控制台 0 报错；npm run verify 37 通过 / 0 失败。（未对真实媒体执行写操作。）
- 2026-12-18 扩展：季海报与分集缩略图也支持管理员刮削/更换。TMDB 客户端新增 getTvSeasonImages / getTvEpisodeImages；image_candidates 与 item_set_image 支持 kind=season_poster（参数 season）与 kind=episode_image（参数 episodeId），分别读取 TMDB /tv/{id}/season/{s}/images（posters）与 /tv/{id}/season/{s}/episode/{e}/images（stills，w780），同时列出本地 JPG/JPEG 候选（季海报在剧集根目录、分集缩略图在季目录）；季海报目标为 seasonNN-poster.jpg / season-specials-poster.jpg，分集缩略图优先复用 episodes.image_path 对应文件，否则写入「视频基名-thumb.jpg」；覆盖前备份、记录 manual-set-image 操作与日志、refresh 定向刷新整个剧集目录。前端季卡片右上角「换季海报」、分集缩略图右下角「换缩略图」覆盖按钮（登录用户可见）；选择弹窗复用 ItemImageDialog（季海报 2:3、缩略图 16:9 网格，当前图片标记并禁用）；详情页季海报与分集缩略图 URL 带版本参数刷新缓存；修复当前图比较大小写。验证：本地 mock TMDB 单测通过（季海报中文优先排序/替换备份、分集本地与 TMDB 缩略图替换、当前图识别与同图拒绝、操作审计）；线上只读 API 实测 1883 第 1 季季海报候选 10 张、S01E01 剧照 1 张；浏览器季海报/缩略图单选弹窗与「当前」禁用正常，控制台 0 报错；npm run verify 37 通过 / 0 失败。
- 2026-12-19 季目录文件改为弹窗：季目录文件（N）不再展开内联列表，改为与「剧集文件」目录行一致的「详情」按钮（btn small，44px），点击打开同款「目录内文件」弹出窗口并可展开季目录树；library.php tree 新增可选 dir 参数（需登录，仅允许条目目录内真实子目录，越界/绝对路径拒绝），返回 folder_path 为季目录路径；DirectoryTreeModal 支持 dir 参数，TvDetailPage 增加 seasonTree 状态。验证：线上 蓝色星球2 第 1 季树接口返回 Season 1（23 文件、1 目录，@eaDir 等），越界 dir 返回 bad_dir，未登录 401；浏览器点击「详情」弹窗标题/副标题/文件树正常，按钮尺寸 44×25 与剧集文件详情一致，控制台 0 报错。
- 2026-12-19 目录内文件弹窗支持删除白名单外文件：DirectoryTreeModal（电影目录、剧集目录、季目录）对有删除权限的文件行显示「删除」按钮（btn small danger-outline），多选后底部显示改动统计与「删除所选文件」，确认后 POST manage.php action=item_delete_files {itemId, dir?, deletes:[相对路径]}；新增 engine/manage.ts handleItemDeleteFiles + resolveDeleteTargetDir/validateFileDeleteRel，沿用 isWhitelistedFile 白名单（视频/图片/字幕/NFO/XML/theme.* 受保护），仅允许条目目录或指定季目录内普通文件，拒绝隐藏/跳过项（@eaDir 等）、符号链接、目录、越界路径与同图式重复；永久删除写 manual-delete-files 审计（每个删除步骤记入 operation_steps），成功后定向 refresh 当前影视并刷新详情；前端白名单判定与后端一致且仅登录管理员可见；设置页白名单说明同步。验证：本地夹具单测覆盖电影目录/剧集根目录/季目录删除成功、白名单/隐藏/跳过/越界/目录/不存在等拒绝、审计操作与步骤；线上只读验证 UI（《蓝色星球2》季目录、无爱可诉电影目录）删除按钮仅出现在 Thumbs.db、确认弹窗取消不发请求、控制台 0 报错；npm run verify 37 通过。
- 2026-12-19 图片更换弹窗支持本地上传：广播覆盖电影封面/同人画、剧集封面/同人画、季海报、分集缩略图（ItemImageDialog 共用）。前端新增 apiUpload（multipart + X-CSRF-Token）；选择本地图片后浏览器校验并在必要时用 canvas 转为 JPG（最长边 2400px、目标 ≤1.8MB，合格 JPG 原图直接保留），显示预览卡片并可选中后应用；支持 JPG/PNG/WebP/BMP/GIF。PHP manage.php 识别 multipart/form-data，校验上传错误/大小（≤20MB）并暂存 data/tmp/upload_*.jpg，经 cfg.uploadPath/uploadName 传给 engine handleItemSetImage，执行后无论成功失败都清理临时文件（同时清理 24h 前残留）；仅 action=item_set_image 允许上传，仍需登录+CSRF。engine handleItemSetImage 扩展三选一来源（tmdbPath/localName/uploadPath），校验临时文件普通文件、≤20MB、JPEG 魔数 FF D8 FF，复用原有目标路径/白名单校验/覆盖前备份/manual-set-image 审计/refresh。验证：本地 engine 夹具单测通过（4 种 kind 上传替换+备份+审计、非 JPG/超限/多来源/越界等拒绝）；本地 PHP 7.4 内置服务器+真实 manage.php+engine bundle 集成测试通过（multipart 含 season/episodeId、movie poster/season poster/episode thumb、备份、审计、临时文件清理、JSON 旧路径回归、bad_image/bad_upload 拒绝）；线上浏览器 mock fetch 验证《蓝色星球2》封面/季海报/分集缩略图与《无爱可诉》封面弹窗上传区正常、PNG 转 JPG 预览/提交 multipart 字段/CSRF 正确、0 控制台报错（不写真实媒体）；线上仅用无效非图片字节验证 NAS PHP 上传链路返回 bad_image 且无 CSRF 403，未修改真实媒体；npm run verify 37 通过。
- 2026-12-19 设置新增「类型」管理标签页（中文类型管理可视化）：新增公开受保护接口 genres.php（需登录，POST 需 CSRF）调用 engine genres 命令（engine/genreManage.ts）：list 返回内置+数据库合并后的映射（source: builtin/overridden/custom、defaultName、updatedAt）、库内中文类型及电影/剧集计数、统计；save 新增/修改映射（原类型名不区分大小写判重，校验空值/长度/控制字符/中文名禁 / \\ < >，写入 genre_map.updated_at）；delete 仅允许删除自定义映射（内置映射保护 builtin_protected）；reset 恢复内置默认。前端 src/GenresTab.tsx 在设置标签「基本 / 规则 / 类型 / 日志 / 部署探测 / P0 最小链路」中新增「类型」页：顶部统计卡片（映射总数/内置/已修改/自定义/库内中文类型）、新增/编辑映射表单（原类型名编辑时只读，中文名 datalist 建议）、映射关系卡片按中文类型分组（显示库内部/剧计数、原类型 → 中文类型箭头、内置/已修改/自定义徽章、默认值与更新时间、编辑/恢复默认/删除按钮、新增映射到此中文类型），支持搜索中文类型或原类型名及「仅看已修改/自定义」筛选。验证：本地 engine 单测（list/save/override/custom/duplicate/bad_text/reset/delete/builtin_protected/not_found/loadGenreMap 生效）通过；本地 PHP 7.4 集成测试通过（401/CSRF 403/GET 405/list/save/delete/reset）；线上只读 GET 返回 37 映射、21 库内类型；浏览器实测标签页渲染/搜索/编辑表单/恢复默认/删除/新增/筛选流程（CRUD 用 mock fetch 避免修改生产映射）控制台 0 报错；npm run verify 37 通过。

---

## 41. 系列电影（TMDB 合集）与缺失标记（2026-12-19）

- 定位：系列电影不是具体视频文件，而是按 TMDB 合集对现有电影库做归类；顶部导航新增公开只读「系列电影」（位于「剧集」与「待整理」之间），包含列表页 `#/collections` 与详情页 `#/collection/<tmdbId>`；电影详情页显示「所属系列」入口及缺失数。
- 数据来源：`engine/tmdb.ts` 补 `TmdbMovieDetails.belongs_to_collection` 类型与 `getCollection(id)`（`/collection/{id}?language=zh-CN`，含系列名/简介/海报/背景图/全部 parts）。
- 数据表（`engine/db.ts` migration 7 `movie-collections`）：
  - `collections(tmdb_id PK, name, overview, poster_path, fanart_path, part_count, updated_at, synced_at)`
  - `collection_parts(collection_id, tmdb_movie_id, title, original_title, release_date, year, overview, poster_path, sort_order, PK(collection_id, tmdb_movie_id))` + `idx_collection_parts_movie`
  - `movie_collection_sync(tmdb_movie_id PK, collection_id, status[ok|no_collection|error], error, checked_at)`
  - 不改 `items` 表结构，也不使用/改写 `items.set_id`；入库/缺失实时按 `items.type='movie'` 的 `tmdb_id` 与 `collection_parts.tmdb_movie_id` 匹配得出。
- 同步引擎 `engine/collections.ts` + `engine/index.ts` 的 `collections` 命令（后台任务，仿扫描机制）：
  1. 读取库内每部有有效数字 `tmdb_id` 的电影，调用 `getMovie` 读取 `belongs_to_collection`；缺失/非法 `tmdb_id` 计为「未关联 TMDB」不参与归类。默认 7 天内已成功检查的电影跳过，`force` 全量刷新；失败项记录 `status='error'` 且保留旧 `collection_id`，下次重试不中断其余电影。
  2. 对库内电影归属的合集（至少一部库内电影）去重调用 `getCollection`；默认 7 天内已同步的合集跳过；失败保留旧数据。
  3. 下载并本地缓存系列海报（w500）、背景图（w780）、各条目海报（w342）到 `data/collections/<系列ID>/poster|fanart|part-<tmdbId>.<jpg|png|webp>`：魔数 + 大小校验、临时文件原子写入；失败保留旧图或回退占位。浏览器不直连 image.tmdb.org。
  4. 事务写入合集与全部 parts（先 upsert 合集再写 parts，避免外键失败）；清理不再被库内电影引用的空合集数据库行与缓存目录，清理已不在电影库中的 TMDB 同步记录。
  5. 维护 `collections.lock`（engine 结束时仅删除内容匹配自己 jobId 的锁）、`jobs(type='collections')` 进度（阶段/进度/总数/result_json）与 `data/logs/collections-<jobId>.log`；启动时 PHP 生成 `data/collections-config-<jobId>.json` 并含 TMDB Key，engine 读取后立即删除配置。
- 接口 `public/api/collections.php`：
  - 公开只读：`action=list`（q 按系列名搜索、filter=missing|complete、stats、last_sync_at、synced）、`action=detail&id=`（collection 统计 + parts 按 release_date 升序、缺失条目 `missing/unreleased`、已入库关联 `item_id/item_count/item_resolution/item_watched`；缺失项海报用缓存图，已入库优先用库内电影海报）。
  - 仅登录：`GET action=sync_status`（jobs(type='collections') 最新/指定任务；锁存在时优先按锁中 jobId 查询，避免启动瞬间返回上一次完成任务；返回 running）、`POST action=sync`（body `{force}`，需 CSRF）：校验引擎 bundle、TMDB Key（`no_tmdb_key`）、已有同步锁（返回 `already:true` 与 jobId）、扫描锁（`scan_running` 409），通过后 nohup 启动后台 Node 引擎。
  - 未建表（部署后尚未首次同步）时 list 返回 `synced:false` 与空 stats，不报错。
  - `public/api/image.php` 仅额外允许读取 `data/collections/` 下文件名匹配 `^(poster|fanart|part-\d+)\.(jpg|jpeg|png|webp)$` 的缓存图片（realpath 前缀校验 + 扩展名白名单）；其他 data 目录文件仍 404。
  - `public/api/library.php?action=item` 电影详情附带 `item.collection = {id,name,total_parts,missing_parts}|null`（表缺失时降级 null）。
- 前端 `src/CollectionsPage.tsx` + `src/App.tsx` 路由/导航 + `src/MovieDetailPage.tsx` 系列入口 + `src/types.ts` + `src/styles.css`：
  - 列表页：不显示全量同步任务面板、同步/全量刷新按钮、进度或上次/最后同步信息（日常数据随电影刮削自动更新）；统计卡（系列总数、有缺失系列、缺失影片含未上映数、已归类电影）；提示未关联 TMDB 电影数；全部/有缺失/已完整标签计数 + 按系列名搜索 + 清除筛选（q/filter 同步到 URL）；系列卡片显示海报、缺失 N 部/已完整徽章、库内 X / 共 Y 部、年份范围；未同步空态提示；按缺失数降序再按名称排序（未过滤统计始终基于全库）。
  - 详情页：复用详情页 hero 样式展示背景图/海报/系列名/简介/TMDB 外链/统计（共、库内、缺失、未上映、同步时间）；全部影片网格按上映日期排序：已入库卡片用库内海报 + 绿色「已入库」徽章并链接电影详情（多个版本显示 N 个版本），缺失卡片灰化虚线海报 + 黄色「缺失」徽章（未上映额外左上角「未上映」徽章）；缺失中有未上映时显示提示。
  - 权限：列表/详情/图片公开只读；日常更新随电影刮削自动完成；后台保留的 sync/sync_status 维护接口仍需登录+CSRF，但界面不提供入口。
- 电影削刮后自动刷新系列（2026-12-19 调整）：
  - 系列页移除「TMDB 系列同步」面板、同步 / 全量刷新按钮、进度与上次同步摘要，页头也不再显示最后同步时间；日常不再需要用户手动全量同步（后台 `collections` 命令与 `collections.php` 的 `sync`/`sync_status` 保留作维护/重建手段，界面不暴露入口）。
  - `public/api/manage.php` 在 `scrape_rename`（待整理刮削）或 `item_rescrape`（详情页重选刮削）成功且结果类型为 movie（`result.mediaType` 或 `result.tmdb.mediaType === 'movie'`）时，给随后的 `refresh` 引擎配置附加 `collectionRefresh: true`、`tmdbKey`、`language: 'zh-CN'`；剧集刮削不触发。
  - `engine/scan.ts` 的 `refreshPaths` 在 items 索引事务提交（已写入新 `tmdb_id`）后调用 `engine/collections.ts` 的 `refreshMovieCollection(db, cfg, tmdbId)`：`getMovie` 读取 `belongs_to_collection` -> 有合集时 `getCollection` 拉取该系列全部条目 -> 复用 `data/collections/<系列ID>/` 已存在的海报/背景图/条目图，只补下载缺失图片 -> 事务 upsert `collections` / `collection_parts` 并写 `movie_collection_sync` -> 删除不再属于库内电影的同步记录，剪除不再被任何库内电影引用的旧合集及缓存目录；无合集时写 `no_collection`。结果附在 refresh 返回的 `collections` 数组中；失败只记录错误，不影响电影刮削与索引刷新。
  - 电影重选刮削更换 TMDB ID 时：新归属系列被创建或刷新；旧 TMDB ID 的同步记录成为孤立记录被清理；旧合集若仍有其他库内电影则保留（该片自动计为缺失），若已无库内电影则连同缓存目录剪除。
  - 电影目录删除后的系列清理（2026-12-19 补充）：新增 `pruneCollectionsByLibrary(db, dataDir, keepTmdbIds?)`：按 `items(type='movie')` 的有效 `tmdb_id` 计算活跃系列（movie_collection_sync 有效记录 + collection_parts 与 items.tmdb_id 命中双来源），删除不再属于库内电影的孤立同步记录；若某系列下已没有任何库内电影，则删除 `collections` 行（级联删除 `collection_parts`）并删除 `data/collections/<系列ID>` 缓存目录；只写 app.db 与 data/collections，不触碰媒体目录。接入：全量扫描 `runScan` 事务提交后（已删除目录对应 items 被移除后）、定向刷新 `refreshPaths` 提交后（改名/换 TMDB ID/删条目后）、`manage.ts handleDeleteDir` 删除目录后（防御性，当前已索引目录本不允许 delete_dir）；`refreshMovieCollection` 也复用该助手。系列中仍有其他库内电影时保留系列，被删电影对应 part 自动算作缺失（列表/详情实时计算），同步记录与缺失数随之更新。
  - 系列列表/详情接口与页面其余逻辑不变（统计、标签、搜索、缺失/未上映/已入库徽章、电影详情所属系列回链）。
- 安全/不变量：不修改任何视频、字幕、NFO、海报等媒体目录文件；只写 app.db、data/collections/、data/logs/ 与 jobs 表；不写入 NFO 的 set 标签。
- 验证（2026-12-19）：
  - 本地 Node 夹具 + mock TMDB fetch 单测通过：8 部电影夹具（重复 tmdb_id、无 tmdb_id、非法 tmdb_id、单部 404 失败）首次同步（2 个系列、6 条 parts、缺失 3 含未上映 1、图片成功/404 回退、job done、锁清理、集合与 parts 落库）；增量同步（跳过 4 部成功电影与 2 个合集、只重试失败电影、0 合集 API 调用）；force 同步（电影离开合集后剪除合集会与缓存目录、缺失数更新）；无 TMDB Key 返回 ok:false。
  - 本地 PHP 7.4 内置服务器集成测试通过：公开 list 统计/搜索/filter/排序、detail 缺失/未上映/已入库/多字段、bad_id 400、不存在 404、列表 POST 405；image.php 可读缓存图、拒绝 data/collections 中非白名单文件名、媒体图回归；library.php item.collection 字段；sync_status/sync 未登录 401、缺 CSRF 403、无 Key no_tmdb_key、扫描锁 409、已有同步锁 already、GET sync 405、未知 action 400。
  - 线上部署与真实同步（2026-12-19）：首次全量同步耗时 954s（约 15.9 分钟），检查 2180 部有 TMDB ID 的电影（1 部失败：电影《梅格雷的亡者》tmdb_id=1549027 在 TMDB 返回 HTTP 404，需重新刮削，不属系列同步逻辑错误），发现并同步 227 个系列（771 条 parts、1188 张图片全部下载成功、图片失败 0）；结果：库内系列 227 个，完整 70 / 有缺失 157，缺失影片 332 部（其中未上映 12 部），已归类电影 439 部，电影库共 2181 部、未归类 1742 部。再次点击同步仅重试该 1 部失败电影（6.4s），跳过 2179 部成功电影与 227 个系列，统计不变，证明增量缓存生效。
  - 线上只读 API 与浏览器实测（缓存破坏后最新构建）：导航「系列电影」、统计卡（227 / 157 / 332 含未上映 12 / 439，电影库 2181）、227 张系列卡片按缺失数降序；标签「有缺失」157、「已完整」70、搜索 007 命中 1 个、清除筛选恢复 227；系列详情《耶稣受难记（系列）》共 3 部（库内 1、缺失 2 且均标未上映，缺失/未上映双徽章、已入库绿徽章、缺失海报来自 data/collections 缓存）；点击已入库卡片进入电影《耶稣受难记》详情，显示「所属系列：耶稣受难记（系列） 共 3 部 · 缺 2」并可返回系列详情；完整系列 Handover Trilogy 3/3 显示「已完整」；控制台 0 报错、浏览器 0 次直连 image.tmdb.org；缺失项缓存图与系列背景图经 image.php 返回 200 image/jpeg。
  - 自动刷新单测（2026-12-19）：本地 Node 夹具 + mock TMDB 验证 refreshPaths(collectionRefresh) 刮削新电影 101 加入系列 600（新建系列、下载 5 张图、parts 与同步记录落库、电影目录文件未增加）；再次刷新复用缓存图片 0 下载；重选刮削为无合集 103 清理孤立同步记录并保留仍被 m2/102 引用的系列（缺失 2→3）；最后成员离开后系列 600 与缓存目录被剪除；电影 TMDB 404 时 refresh 仍成功且 collections 记录 ok:false；合集详情 500 与无 TMDB Key 返回 ok:false 不影响已有数据。
  - 本地 PHP 假引擎接线测试：manage.php 对 item_rescrape（电影）/ scrape_rename（电影）的 refresh 配置带 collectionRefresh=true、tmdbKey、language=zh-CN；剧集刮削不带 collectionRefresh。
  - 目录删除后系列清理单测（2026-12-19）：本地夹具 + `runScan` 两部电影（tmdb 101/102）均属系列 600（parts 101/102/999，缺失 1）；删除 101 目录后重新扫描 -> items 移除 101、孤立同步记录删除、系列 600 保留、缺失变为 2、缓存保留；再删除 102 目录后重新扫描 -> `collections` / `collection_parts` / `movie_collection_sync` 清零，`data/collections/600` 删除；无同步记录但 items.tmdb_id 命中 part 时 prune 不误删；`refreshMovieCollection` 自动刷新回归通过；`npm run verify` 37 项通过 / 0 失败。
  - 界面调整后线上浏览器（最新构建）实测：系列页无 .collection-sync-panel、无同步系列/全量刷新按钮、无最后/上次同步文字；统计 227 / 157 / 332（未上映 12）/ 439、卡片 227、有缺失标签 157、搜索 007 命中、详情《耶稣受难记（系列）》2 缺失含未上映双徽章；控制台 0 报错。
  - `npm run verify`：37 项通过 / 0 失败。

---

## 42. 设置新增「数据库」标签页（2026-12-19）

- 前端：新增 `src/DatabaseTab.tsx`，在设置标签「基本 / 规则 / 类型 / 数据库 / 日志 / 部署探测 / P0 最小链路」中新增「数据库」页（位于「类型」与「日志」之间）；设置页副标题同步加入「数据库」。页面包含三张卡片：
  - **基本信息**：数据库结构版本（`schema_migrations` 最新版本 + 名称，如 v7 · movie-collections）、SQLite 版本、全部迁移版本标签（悬停显示应用时间）、`app.db` 路径、主文件大小（格式化 + 字节数，附带 WAL 日志大小）；右上角「刷新」按钮重新拉取；数据库文件不存在时提示先扫描。
  - **数据表**：显示表总数与总行数；按业务重要顺序展示表（items、episodes、genres、item_genres、people、item_people、pending_items、operations、operation_steps、backups、jobs、collections、collection_parts、movie_collection_sync、genre_map、search_fts、schema_migrations，未知表排在后面）；每张表为可折叠 `<details>`，摘要显示表名、中文说明、行数、字段数；展开后表格列：字段 / 类型 / 约束（主键、NOT NULL、默认值）/ 中文说明；前端内置各表与字段的中文说明映射（覆盖当前全部表字段，未知项回退「—」）；支持搜索框按表名、字段名、类型或中文说明过滤。
  - **备份**：说明文字 +「立即备份并下载」主按钮（备份中禁用）；创建成功后显示 notice（文件名与大小），自动触发浏览器下载（隐藏 anchor 设置 download 属性），并刷新备份列表与信息；下方展示 `data/backups/db` 中已有备份的表格（文件名、大小、备份时间、下载按钮）；显示备份目录路径；错误（如无数据库文件、引擎失败）显示 error-text。
- 接口 `public/api/database.php`（全部 action 需登录，顶部 `require_auth()`）：
  - `GET action=info`：返回 `ok/initialized/exists/path/size/wal_size/total_size/sqlite_version/schema_version/schema_name/migrations/tables/backups/backup_dir`。表列表来自 `sqlite_master`（排除 `sqlite_*` 与 `search_fts_*` 内部影子表，保留 `search_fts` 虚拟表），每表返回 `name/row_count/columns[{name,type,notnull,default,pk}]`；备份列表扫描 `backups/db/app-*.db`（按 mtime 倒序，限制文件名正则）。
  - **FTS5 兼容回退**：线上 PHP PDO SQLite 未编译 fts5 模块（PRAGMA table_info(search_fts) / SELECT COUNT(*) FROM search_fts 会报 `no such module: fts5`），因此逐表 try/catch：列信息失败时用 `db_parse_virtual_columns()` 解析 `CREATE VIRTUAL TABLE ... USING fts5(...)` 的列定义（跳过 `tokenize=`/`prefix=` 等表级选项；search_fts 另有固定 8 列兜底），行数失败时回退统计 `search_fts_content` 影子表；其余表不受影响。
  - `POST action=backup`：需 CSRF；校验引擎 bundle 后调用 `engine_exec(['db-backup'], {dataDir})`；成功返回 `{ok, backup:{name,size,created_at}, download_url:'api/database.php?action=download&name=...'}`，失败返回 `backup_failed`。
  - `GET/HEAD action=download&name=...`：文件名严格匹配 `^app-\d{8}-\d{6}(?:-[0-9a-f]{4,8})?\.db$`（不合法 400），realpath 必须位于 `data/backups/db` 内且为文件（否则 404），流式输出（1MB 分块，`set_time_limit(0)`，清理输出缓冲）：`Content-Type: application/octet-stream`、`Content-Disposition: attachment; filename="..."`、`Content-Length`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`。
  - 其他方法/未知 action 返回 405/400。
- 备份引擎：新增 `engine/database.ts`（`dbBackupCommand`）与 `engine/index.ts` 的 `db-backup` 命令：对 `app.db` 执行 `VACUUM INTO 'data/backups/db/app-YYYYMMDD-HHMMSS.db'`（重名追加随机后缀；单引号转义；读取包含 WAL 已提交数据的一致快照并生成紧凑数据库），生成后校验非空与 `SQLite format 3\0` 文件头，失败清理半成品文件；返回 `{ok,name,file,size,createdAt}`。只写 `data/backups/db`，不触碰媒体目录。
- 验证（2026-12-19）：
  - 本地 PHP 7.4 内置服务器 + 真实 engine bundle 集成测试通过：未登录 info/backup/download 均 401；登录后 info 返回 schema v7、7 条迁移、SQLite 版本、路径/大小、17 张表（含 search_fts，不含 search_fts_* 影子表）、items 43 列与 tmdb_id/id 主键信息；POST info 405、GET backup 405、缺 CSRF 403、未知 action 400；POST backup 成功创建 `app-*.db` 并返回 download_url，备份文件可被 node:sqlite 打开且包含夹具电影/系列数据；info 备份列表更新；download 200、octet-stream、attachment、字节数与 Content-Length 一致、文件头为 SQLite format 3；非法文件名/traversal 400、不存在备份 404。
  - 线上浏览器（最新构建，缓存破坏）实测：设置标签为 基本/规则/类型/数据库/日志/部署探测/P0 最小链路；三张卡片 基本信息 / 数据表 / 备份；基本信息显示 v7 · movie-collections、SQLite 3.40.0、迁移 v1~v7、路径 /volume1/homes/wp1998/mediamanager-data/app.db、大小 112 MB（117,014,528 字节）；数据表 17 张 / 226,527 行，items 展开 43 字段及中文说明/约束正确，search_fts 回退显示 8 字段 / 12,772 行；搜索 tmdb 命中 7 张表；点击「立即备份并下载」创建 app-20261219-142707.db（95 MB），显示 notice、捕获下载地址正确、列表出现新备份、按钮恢复；控制台 0 报错。线上下载接口实测 200 application/octet-stream、attachment filename、Content-Length 99,311,616、文件头 SQLite format 3。
  - `npm run verify`：37 项通过 / 0 失败。
- 2026-12-19 移除设置「P0 最小链路」标签页：SettingsPage 标签调整为 基本 / 规则 / 类型 / 数据库 / 日志 / 部署探测，副标题改为「连接配置、规则、类型、数据库、日志与部署探测」；前端移除 P0 标签按钮、P0 面板、runP0 状态与 P0Report/P0Step 类型；后端 p0.php 与 engine p0 命令保留但界面不再暴露入口。浏览器实测标签无 P0/最小链路文字、数据库页 3 卡片 17 表正常、控制台 0 报错；npm run verify 37 通过 / 0 失败。

---

## 43. 电影 / 电视剧详情页删除功能（2026-12-19）

- 前端：
  - `MovieDetailPage.tsx` / `TvDetailPage.tsx` 管理员操作区（detail-nav 右侧）新增 `btn small danger-outline` 按钮「删除电影」/「删除电视剧」，仅登录可见。
  - `ManageDialogs.tsx` 新增 `ItemDeleteDialog`：打开时 GET `manage.php?action=item_delete_info&itemId=` 读取条目目录、文件/子目录数量与总大小、是否包含视频、数据库关联数量（电影：类型/演职员/所属系列；电视剧：分集/类型/演职员）、`canDelete` 与拒绝原因；红色 danger-box 明确提示「永久删除整个电影/电视剧目录及其全部文件，不会进入备份，不可撤销」并说明同时删除的数据库关联（系列若已无其他库内电影也会清理）；要求输入目录名（`expectedConfirm`，即目录 basename）后「永久删除电影/电视剧」按钮才可用；提交 POST `manage.php` `{action:'item_delete', itemId, confirm}`，成功后关闭弹窗并导航回电影/电视剧列表；失败在弹窗内显示错误；取消/关闭不发送写请求。
- 接口与引擎：
  - `public/api/manage.php`：GET actions 增加 `item_delete_info`（需 itemId）；POST actions 增加 `item_delete`（作为 item action 需 itemId，沿用登录 + CSRF + 扫描冲突检查 + manage.lock 串行化，不触发 refresh）。
  - `engine/manage.ts` 新增 `resolveItemDeleteTarget`、`handleItemDeleteInfo`、`handleItemDelete`：
    - 校验：item 存在且类型为 movie/tv；`folder_path` 经 `realpath` 位于配置的媒体根目录内，且根类型与条目类型一致（电影在电影根、电视剧在剧集根）；`lstat(rawDir)` 必须是非符号链接目录；目录必须位于对应媒体根目录的顶层（`path.dirname(realDir) === root.root`）；目录内不能包含其他已索引条目（items 按 folder_path / video_path 前缀统计，`id <> 当前条目`）；`confirm` 必须严格等于目录 basename，否则 `confirm_mismatch`。
    - 文件删除：`fs.rm(dir, {recursive:true, force:false, maxRetries:2})` 永久删除整个条目目录（视频、NFO、字幕、图片、主题曲及目录内其他文件）。
    - 数据库清理（`BEGIN IMMEDIATE` 单事务）：删除 `episodes`（show_id）、`item_people`、`item_genres`、`search_fts`（doc_id 或 parent_id 为条目 id，覆盖剧集自身与分集文档）、`pending_items`（目录及其子路径）、`items` 行；清理不再被任何条目引用的孤立 `people` 与 `genres`；提交后调用 `pruneCollectionsByLibrary` 清理孤立 `movie_collection_sync`，若该电影所属系列已无任何库内电影则删除系列与 `data/collections/<id>` 缓存，系列仍有其他影片时保留（被删影片自动计为缺失）。
    - 审计：先创建 `operations(type='manual-delete-item', item_id=条目id)` 与步骤 `action='delete', src=目录`；文件删除或数据库清理失败标记 operation failed 并返回错误（文件删除失败时数据库不动）；成功置 done 并返回 `itemId/itemType/title/deletedPath/dirName/episodesDeleted/prunedCollections/operationId`。
    - `public/api/logs.php` 操作类型标签新增 `manual-delete-item => 人工删除影视条目`（步骤动作 delete 归类为「删除」）。
- 安全边界：所有接口需登录，写操作需 CSRF；删除永久且不备份媒体文件（弹窗明确警示），必须输入完整目录名强确认；仅允许媒体根目录顶层、不含其他索引条目的单个条目目录；不会跟随/删除符号链接目标；测试均使用本地夹具或线上只读取消流程，未删除任何真实媒体。
- 验证（2026-12-19）：
  - 本地 Node 夹具单测（电影 + 电视剧 + 安全场景）通过：电影信息统计（文件/子目录/大小/类型/演职员/系列）与电视剧（分集/演职员/类型）正确；错误确认名拒绝且不删除；删除电影后整个目录消失、items/item_people/item_genres/search_fts/pending_items 关联清除、孤立人物/类型删除而共享人物/类型保留、仅剩该片的系列 500 与缓存目录剪除而其他系列 600 保留、审计 operation manual-delete-item done + step delete；删除电视剧后目录、条目、全部分集、搜索索引、孤立人物/类型、相关待整理清除，`episodesDeleted=2`；嵌套子目录 `not_top_level`、目录含其他索引条目 `contains_other_items`、不存在条目 `not_found` 均正确拒绝且不删除文件/数据。
  - 本地 PHP 7.4 + 真实 engine bundle 集成测试通过：未登录 info/delete 401；缺少 itemId 400；GET item_delete 405；info 字段与统计正确；缺 CSRF 403；错误确认名返回 `confirm_mismatch` 且目录仍在；电影删除成功（目录与系列缓存删除、m2 保留、孤立人物/类型删除、空系列剪除、FTS 清理、operation manual-delete-item done）；电视剧删除成功（目录/分集/搜索索引清除、`episodesDeleted=1`）；`logs.php` 返回「人工删除影视条目」标签。
  - 线上浏览器只读验证（缓存破坏最新构建）：电影《007：大战皇家赌场》详情管理员按钮含「删除电影」，弹窗显示目录、11 个文件 2.2 GB、3 个类型关联、81 条演职员关联、所属系列《007（系列）》提示，输入错误名称按钮禁用、输入完整目录名按钮可用、点击取消关闭；电视剧《1883》详情管理员按钮含「删除电视剧」，弹窗显示 40 个文件 / 1 个子目录 10.1 GB、10 条分集、2 个类型关联、8 条演职员关联，初始按钮禁用、取消关闭；控制台 0 报错。未执行真实删除。
  - `npm run verify`：37 项通过 / 0 失败。
- 2026-12-19 仪表盘移除「类型」列表面板：HomePage 删除类型 chip 列表 section（不再在仪表盘展示各类型数量快捷入口）；后端 stats.genres 字段保留兼容；浏览器实测仪表盘仅剩「最近一次扫描详情」「最近加入索引」两个面板、无类型列表、控制台 0 报错；npm run verify 37 通过 / 0 失败。

---

## 44. 电视剧单集视频信息与重新刮削单集（2026-12-19）

- 单集卡片视频信息：
  - 前端 TvDetailPage 分集卡片（detail-episode-row）新增视频信息条（复用导出的 `MovieMediaInfoBar`，展示分辨率 / 宽高比 / 视频编码 / 音频编码 / 声道），放在单集元信息下方；新增管理员按钮「重新刮削单集」（位于单集标题行右侧）。
  - 数据来源：`library.php?action=item` 返回的每个 episode 增加 `media_info`（先取 episodes.resolution / audio_codec 回退，再合并 `episode_media` 缓存表字段）；管理员选中某季后前端对缺少完整字段（resolution/aspect/video_codec/audio_codec/channels）的分集自动调用受保护 GET `library.php?action=episode_media&itemId=&ids=ep1,ep2`（每次最多 60 个，未登录 401；游客只显示 DB/NFO 回退信息）。
  - migration 8 `episode-media-cache`：新增 `episode_media(episode_id PK, show_id, video_path, video_size, video_mtime, media_json, probed_at)` + show_id 索引；以 video_path/size/mtime 校验缓存，视频变化自动重新探测。
  - 新增 `engine/episodeMedia.ts` 与 `engine/index.ts` 的 `episode-media` 命令：校验电视剧条目与分集归属，调用 `probeMedia(videoPath)`（`/usr/bin/ffmpeg -i`，只读）解析流信息并归一化（分辨率小写、宽高比、视频/音频编码小写、声道 ≤0 视为未知 null）；仅在 ffmpeg 成功或解析到流字段时写缓存，失败/仅文件名回退不缓存；单个分集失败返回 `media[id]=null` + errors，不影响其他分集。
- 重新刮削单集：
  - 接口：`manage.php` GET `episode_candidates`（itemId，需登录）、POST `item_episode_rescrape`（itemId/episodeId/tmdbSeason/tmdbEpisode，需登录 + CSRF；作为 item action 不触发 refresh 之外的额外写；成功后自动调用 refresh 定向刷新当前电视剧目录）。
  - 引擎 `manage.ts` `handleEpisodeCandidates`：读取当前电视剧 tmdb_id（缺失返回 `no_tmdb_id`），`getTv` 获取季列表，按并发 3 拉取各季 `getTvSeason`，合并按季/集排序的全部单集（season/episode/name/original_name/air_date/overview/runtime/rating/votes），单季失败写入 warnings，全部失败报错 `tmdb_failed`。
  - 引擎 `manage.ts` `handleItemEpisodeRescrape`：校验电视剧与分集归属、目标季/集（季≥0、集≥1）、TMDB Key、剧集 TMDB ID；`getTvEpisode(tmdbId, targetSeason, targetEpisode)` 获取所选单集元数据；**保持本地视频文件与本地 SxxEyy 编号不变**，仅使用所选单集标题/原名/简介/播出日期/评分/票数/时长/剧照与 TMDB 单集 ID 重建 NFO；`buildEpisodeNfo` 扩展支持 `tmdbId`（写入 `<tmdbid>` + `<uniqueid type="tmdb">`）、`watched`/`playCount`，覆盖前保留旧 NFO 的 `<fileinfo>`（`injectFileInfo` 支持 episodedetails）与旧 watched/playcount；NFO 写入前校验 XML、写后复核；覆盖旧 NFO 与缩略图前备份到 `data/backups/<opId>/` 并写 `backups` / `operation_steps`；缩略图下载 w780 到现有缩略图目标（无剧照则不改图，下载失败记录 failed 不阻断 NFO）；审计操作类型 `manual-rescrape-episode`（item_id=episodeId），`logs.php` 标签「重新刮削单集」。
  - 前端 `EpisodeRescrapeDialog`（ManageDialogs.tsx）：标题「选择剧集」，副标题显示剧名与当前单集；左侧搜索框 + 列表（季 / 集 / 播出时间 / 标题，默认选中与当前单集 SxxEyy 匹配项，高亮选中），右侧显示所选单集标题、原名、播出日期、时长、评分与剧情简介；底部提示「将使用 SxxEyy 元数据覆盖当前单集 SxxEyy」，取消 / 确定重新刮削；支持搜索标题、原名、日期、`S03E01` / `3x01` 等；提交成功后关闭弹窗、显示 notice 并 reload 当前详情（重置分集媒体探测缓存，必要时重新探测）。
  - 样式：新增 `.detail-episode-rescrape` / `.detail-episode-media` / `.episode-picker-*`（宽弹窗、左右两栏、粘性表头、移动端单列）；DatabaseTab 增加 episode_media 表与字段中文说明（数据表 18 张）。
- 验证（2026-12-19）：
  - 本地 Node 夹具 + mock TMDB 单测通过：`episode_candidates` 返回 2 季 3 集按季/集排序；`item_episode_rescrape` 以 S02E01 元数据覆盖本地 S01E01（标题/原名/简介/播出日期/时长/评分/TMDB ID 5555 写入，本地 season/episode 与视频文件不变，旧 watched=true/playcount=2 与 fileinfo h264/aac/2ch 保留，缩略图替换为所选单集剧照，NFO 与缩略图备份 2 条，审计 manual-rescrape-episode done，步骤 2 条）；refreshPaths 后 episodes 数据库行同步为新元数据且 state=ok；错误路径 bad_episode_target / not_found / unsupported_type / no_tmdb_key 正确；`episodeMediaCommand` 文件名回退（1080p/aac、720p）、缺失分集 null+error、手动写入完整缓存后复用返回 1.78/h264/aac/2ch。
  - 本地 PHP 7.4 + 真实 engine bundle 集成测试通过：公开 item 返回分集 media_info 回退且隐藏内部字段；游客 episode_media 401；管理员探测返回 media 与 errors；写入缓存后 item 合并完整字段；缺少 itemId 400、超过 60 个 400。
  - 本地 PHP 假引擎接线测试通过：episode_candidates 未登录 401、缺 itemId 400、参数 itemId/tmdbKey/language 透传；item_episode_rescrape 未登录 401、缺 CSRF 403、GET 405、tmdbSeason/tmdbEpisode 数值透传、refresh targets 为 sourcePath 且不附带 collectionRefresh。
  - 线上 API 与浏览器实测：电视剧《乔治和曼迪的头婚生活》（tmdb 243875，53 集）S03E01 首次 `episode_media` 200（约 0.5s）返回 1080p / 1.78 / h264 / aac（该文件声道解析为 0 归一为 null；抽查《1883》《1923》《24小时》首集声道均为 2），再次 item 请求 media_info 已含缓存完整字段；`episode_candidates` 200（约 2s）返回 55 集无 warnings；浏览器选第 3 季后 S03E01 卡片显示「重新刮削单集」按钮与视频信息条（1080p / 1.78 / H.264 MPEG-4/AVC / AAC），点击打开「选择剧集」弹窗：55 行、默认高亮 S03E01、右侧显示该集简介与 2026-10-08 · 19 分钟 · ★ 7.8 (6)、搜索 S03E02 命中 1 行、取消关闭，控制台 0 报错；未对真实单集提交写操作。
  - `npm run verify`：37 项通过 / 0 失败。
- 2026-12-19 单集视频信息改为纯文字：TvDetailPage 移除分集卡片内的 MovieMediaInfoBar 图标条与 .detail-episode-media 容器，改为在 .detail-episode-meta 评分之后按顺序直接显示文字：分辨率、宽高比、视频编码、音频编码、声道（如 1080p / 1.78 / H.264 / AAC / 2.0 声道），不显示任何图标/SVG；无有效值时对应项不显示；导出 MovieDetailPage 的 aspectLabel / videoCodecInfo / audioCodecInfo / channelLayout 复用格式化（电影详情页媒体信息条保持不变）。浏览器实测《乔治和曼迪的头婚生活》S03E01 元信息为「2026-10-08 | 19 分钟 | ★ 7.6 | 1080p | 1.78 | H.264 | AAC」、无 .media-info / SVG；《1883》S01E01 为「2021-12-19 | ★ 7.8 | 1080p | 1.78 | H.264 | AAC | 2.0 声道」；控制台 0 报错；npm run verify 37 通过 / 0 失败。

---

## 45. 主题曲仅电视剧 + 缺失时手动刮削下载（2026-12-19）

- 电影不再有主题曲：
  - `MovieDetailPage.tsx` 移除 `ThemeRow`（电影详情「文件信息」不再显示「主题曲」行）。
  - `engine/scan.ts` 电影扫描不再识别 `theme.*`，电影条目 `theme_path` 恒为 null；电视剧扫描识别 `theme.(mp3|flac|m4a|aac|ogg|opus|wav)`（优先 `theme.mp3`，其余按名称排序）。
  - `public/api/theme.php` 查询限制 `type = 'tv'`，电影 id 一律 404。
  - 设置「规则」页移除电影主题曲规则，剧集规则/图片主题曲说明更新为仅电视剧支持；DatabaseTab `theme_path` 说明改为「仅电视剧」。
- 电视剧缺失主题曲时的右侧入口：
  - `DetailShared.tsx` `ThemeRow` 扩展 `authed` / `onDownload` 属性：有主题曲时保持原样（路径 + ▶/■ 播放按钮）；无主题曲时显示「暂无」，登录管理员在同行右侧看到「手动刮削下载」按钮（`.theme-download-btn` 覆盖 `.kv-action .btn` 的 44px 宽度限制）；游客仅显示「暂无」。
  - TvDetailPage 持有 `themeDialogOpen` 状态并渲染 `ThemeDownloadDialog`，保存成功后关闭弹窗、显示 notice 并 reload 当前剧集（扫描刷新后 theme_path 更新，可立即试听）。
- 手动刮削下载弹窗 `ThemeDownloadDialog`（ManageDialogs.tsx）：
  - 标题「手动刮削主题曲」+ 剧名；模式切换「链接下载」（默认，http/https 音频链接输入框）与「本地上传」（文件选择，accept .mp3/.flac/.m4a/.aac/.ogg/.opus/.wav,audio/*）；提示支持格式与 50MB 限制、保存为剧集目录 `theme.<格式>`、已有主题曲先备份；提交按钮在输入/文件为空时禁用；错误显示在弹窗内。
  - 链接模式 POST JSON `manage.php {action:'item_set_theme', itemId, url}`；上传模式 multipart `apiUpload` 传 action/itemId/file。
- 接口与引擎：
  - `public/api/manage.php`：POST actions 增加 `item_set_theme`（作为 item action，需登录+CSRF+扫描冲突/manage.lock）；字段透传 `url`；multipart 上传扩展到 `item_set_theme`（`uploadKind=theme`，允许 50MB，临时文件 `data/tmp/upload_<hex>.<原扩展名或bin>`，异步清理 24h 前 upload_*，engine 执行后统一 unlink；图片上传逻辑保持 20MB/原行为）；成功后自动 refresh 当前剧集目录并返回 `refresh`。
  - `engine/manage.ts` `handleItemSetTheme`：仅允许 `row.type === 'tv'`（电影返回 `unsupported_type`）；URL 或 uploadPath 二选一（`bad_source`）；URL 仅允许 http/https（`bad_url`），拒绝 localhost / 回环 / 私有网段 / 链路本地等内网地址，30s 超时，限制 50MB，下载失败 `download_failed`；上传限制 50MB（`upload_too_large`）；按音频魔数识别 MP3（ID3 / MPEG sync）、FLAC、M4A（ftyp）、AAC（ADTS）、OGG/OPUS（OggS，含 OpusHead 或 .opus 提示）、WAV（RIFF/WAVE），无魔数时按扩展名回退，否则 `bad_audio`；保存到剧集目录 `theme.<ext>`（`writeFileAtomic`）；覆盖前备份目录内所有已有 `theme.*` 到 `data/backups/<opId>/` 并写 `backups`；写入成功后删除其他扩展名的旧 theme 文件（写 delete 步骤）；审计操作类型 `manual-set-theme`，`logs.php` 标签「手动刮削主题曲」；返回 `themePath/themeName/source/backupPath/operationId/sourcePath`。
- 验证（2026-12-19）：
  - 本地 Node 夹具单测通过：电影 `item_set_theme` 拒绝 `unsupported_type`；URL 下载 MP3 保存 `theme.mp3` 并写审计；上传 FLAC 替换时备份旧 `theme.mp3`、删除旧扩展名、写 write/delete 步骤；ftp/localhost/内网 IP 拒绝 `bad_url`，非音频 `bad_audio`，来源冲突/缺失 `bad_source` 且不破坏已有主题曲；refreshPaths 后电视剧扫描识别 `theme.flac` 写入 theme_path，电影目录中遗留 `theme.mp3` 被忽略为 null，目录仅保留新 theme.flac。
  - 本地 PHP 7.4 + 真实 engine bundle 集成测试通过：未登录 401；`theme.php` 对电影（即使有 theme_path）与无主题曲电视剧 404；JSON URL 参数透传到引擎（ftp 返回 bad_url）；电影返回 unsupported_type；multipart 缺 CSRF 403；multipart 上传 MP3 成功返回 themeName=theme.mp3/source=upload 且 refresh.ok；文件写入剧集目录、临时 upload_* 清理、refresh 后新条目 theme_path 正确、`theme.php?id=新条目` 返回 200 audio/mpeg 且字节一致；logs 返回「手动刮削主题曲」。
  - 线上浏览器（最新构建）实测：电影《007：大战皇家赌场》详情无「主题曲」行；有主题曲的《蓝色星球2》显示路径 + ▶ 播放按钮、无手动下载按钮；无主题曲的《蓝色星球3》显示「暂无」且右侧对齐「手动刮削下载」按钮；点击打开「手动刮削主题曲」弹窗，链接下载/本地上传切换、URL 输入框占位、上传文件 accept、提交按钮初始禁用、取消关闭均正常；控制台 0 报错；未提交真实下载/上传。`npm run verify` 37 项通过 / 0 失败。
- 2026-12-19 主题曲缺失按钮文字简化为「下载」：ThemeRow 右侧按钮由「手动刮削下载」改为「下载」（弹窗标题/功能不变）；浏览器实测《蓝色星球3》主题曲行显示「暂无 | 下载」、按钮右对齐、点击仍打开「手动刮削主题曲」弹窗，0 控制台报错；verify 37。
- 2026-12-19 单集按钮文字简化为「削刮单集」：TvDetailPage 分集标题行按钮由「重新刮削单集」改为「削刮单集」（弹窗「选择剧集」与功能不变）；浏览器实测按钮文字为「削刮单集」、点击仍打开选择剧集弹窗，0 控制台报错；verify 37。
- 2026-12-19 「选择剧集」弹窗列表高度固定并与右侧信息框等高：`.episode-picker-layout` 设置 `align-items: start`，`.episode-picker-list` 与 `.episode-picker-right` 均固定 `height: 440px; max-height: none`（右侧 `box-sizing: border-box`），不再随条目数量伸缩；移动端两者同为 260px。浏览器实测《乔治和曼迪的头婚生活》弹窗全量 55 行时列表/右侧均 440px，搜索过滤为 1 行时两者仍为 440px；控制台 0 报错；verify 37。
- 2026-12-19 修正「选择剧集」弹窗对齐：列表与右侧信息框不仅等高（440px）且上下边在同一水平线；`.episode-picker-search` 固定高度 38px（加左列 gap 8px），`.episode-picker-right` 增加 `margin-top: 46px` 使顶部与列表顶部对齐（移动端 margin-top 归零）。浏览器实测列表/右侧 top 与 bottom 差值均为 0px，搜索过滤为 1 行时仍对齐；控制台 0 报错；verify 37。

---

## 46. 网页图片缩略图优化（2026-12-19）

- 问题：此前 `api/image.php` 直接输出媒体目录原图（海报/背景图/季海报/分集剧照），网页实际显示尺寸远小于原图（海报 ~150-200px、分集剧照 ~200px、背景图最多 ~1440px），造成大量无谓传输；部分原图达 0.8-1.2MB。
- 服务端（`public/api/image.php`）：
  - 新增可选参数 `w`（目标宽度）：量化到固定档位 `[120,160,200,240,320,400,500,640,780,960,1280,1600,1920,2560]`（超过 2560 按 2560；档位化限制缓存变体数量）；无 `w` 或原图宽度 ≤ 目标宽度时保持输出原图；原图文件不被修改。
  - 缓存目录 `data/cache/images/`（数据目录内、站点外），缓存键 `sha1(realpath|mtime|size|targetWidth|v1)`，输出优先 `.webp`，不可用时 `.jpg`；原子写入（临时文件 + rename）。
  - 生成路径：优先 PHP GD（本地 PHP 7.4 验证：等比缩放 + `imagewebp` 80 / `imagejpeg` 82；支持 jpg/png/webp/gif/bmp 输入）；NAS PHP 8.3 未启用/无法使用 GD 时回退新增引擎命令 `image-resize`（`engine/imageResize.ts`，`engine/index.ts` 注册）：`ffmpeg -i src -vf scale=<w>:-2:flags=lanczos -frames:v 1`，先试 `libwebp`（`-f webp`），失败回退 `mjpeg -q:v 3`（`-f mjpeg`）；显式指定输出格式与临时文件扩展名，校验 RIFF/WEBP 或 JPEG 魔数后原子 rename；只读原图，只写缓存目录。
  - 响应：缩略图 `Cache-Control: private, max-age=604800` + `ETag: "thumb-<hash16>-<w><w|j>"`，支持 `If-None-Match` → 304；原图保留 `max-age=86400` + `"orig-..."` ETag/304；支持 HEAD。安全校验仍为原媒体根目录或 `data/collections` 白名单图片，其他路径 404。
- 前端：
  - `src/api.ts` `imageUrl(path, width?)` 追加 `&w=`；`Poster` 组件新增 `width` 参数（默认 **320**，用于电影/剧集卡片、系列卡片/条目、首页最近加入等）。
  - 详情封面 400（电影/剧集/系列详情 200px 宽 2x）；背景图/系列详情 hero 1600（电影/剧集/系列）；季海报 320；分集剧照 400；搜索建议封面 120；人物作品封面 160；图片候选本地图 240。带版本参数 `&v=` 的缓存破坏参数保留在 `w` 之后。
- 线上实测性能（NAS PHP GD 不可用，走 ffmpeg 回退输出 JPEG；首次生成约 0.4-0.6s，缓存命中约 5-60ms）：
  | 样例 | 原图 | 优化后 | 降幅 |
  | --- | --- | --- | --- |
  | 电影海报 w=320 | 124,647 B | 24,196 B | -81% |
  | 电影背景 w=1600 | 221,286 B | 130,905 B | -41% |
  | 剧集海报 w=320 | 853,415 B | 39,092 B | -95% |
  | 剧集背景 w=1600 | 1,240,207 B | 377,721 B | -70% |
  | 季海报 w=320 | 951,277 B | 41,305 B | -96% |
  | 分集剧照 w=400 | 258,103 B | 23,579 B | -91% |
  | 系列海报 w=320 | 105,091 B | 50,988 B | -51% |
  - 条件请求 `If-None-Match` 返回 304；再次请求命中缓存（海报 4-8ms）。
- 验证（2026-12-19）：
  - 本地 PHP 7.4（GD）内置服务器测试通过：无 w 原图/ETag/304；w=320 生成 WebP（原图 73KB → 8.5KB、PNG → WebP）、w=400 独立缓存、w=310 量化到 320 同缓存、w=1600 对 1000px 原图直接回原图；fanart w=1600 缩放；`data/collections` 图片可缩放；越界路径 404；原图尺寸不变；`data/cache/images` 生成缓存文件。
  - 线上浏览器（最新构建）实测：电影列表 40 个卡片图片请求 40/40 均带 `w=`（自然尺寸 320×480）；电影详情封面 w=400 正常加载（400×600）、hero w=1600；剧集详情封面 w=400、季海报 w=320、分集剧照 w=400 正常；系列列表卡片 w=320；控制台 0 报错。
  - `npm run verify`：37 项通过 / 0 失败。
- 2026-12-19 NAS PHP 启用 GD 后实测（WebP）：确认 PHP GD 可用后缩略图改由 GD 生成 WebP（`imagewebp` 80），缓存键版本升级 v2（`|v2`）并清理旧 JPEG 缓存；前端 imageUrl 追加 `&iv=2` 使浏览器立即绕过旧 JPEG 缓存。新档位实测（原图 → WebP，首次/命中）：电影海报 w320 124,647→14,710B(-88%，129/6ms)、w400 124,647→19,104B(-85%，159/4ms)；电影背景 w1600 221,286→69,724B(-68%，688/8ms)；剧集海报 w320 853,415→27,256B(-97%，249/4ms)；剧集背景 w1600 1,240,207→229,112B(-82%，1039/18ms)；季海报 w320 951,277→30,770B(-97%，232/6ms)；分集剧照 w400 258,103→14,934B(-94%，98/22ms)；系列海报 w320 105,091→28,922B(-72%，69/5ms)；ETag/304 正常；浏览器电影列表/详情、剧集详情、系列图片全部带 `w=` 与 `iv=2` 且 WebP 正常加载，控制台 0 报错；抽查缓存目录 58 个文件全部 .webp 共 1.28MB；verify 37。

---

## 47. 设置-基本新增缓存卡片与手动清理（2026-12-19）

- 前端 `SettingsPage.tsx`「基本」标签页在「连接设置」面板之后新增「缓存」卡片：
  - 标题「缓存」，副标题「网页图片缩略图缓存（WebP / JPEG）」；
  - 展示缓存目录（`<code>/volume1/homes/wp1998/mediamanager-data/cache/images</code>`）与缓存大小（格式化 + 字节数 + 文件数，0 时显示 `0 B`）；
  - 说明文字：「仅清理网页显示的缩略图缓存，不影响原图、媒体文件、数据库与备份；清理后访问页面会自动重新生成」；
  - 「清理缓存」按钮：清理中禁用；缓存为空时禁用并显示「当前没有缓存文件」；点击前 `window.confirm` 二次确认；成功后显示 notice「已清理缓存：N 个文件，释放 X」，并 reload 设置数据刷新卡片；失败显示 error-text。
  - 新增类型 `CacheInfo` / `SettingsResponse`（`src/types.ts`）；样式 `.cache-note` / `.cache-actions`。
- 接口 `public/api/settings.php`（需登录）：
  - `GET` 返回增加 `cache: {dir, exists, files, size}`（扫描缓存目录内普通文件，忽略符号链接与子目录；目录不存在时 files=0/size=0）。
  - `POST` 在 CSRF 校验后、保存配置前处理 `{action:'clear_cache'}`：删除缓存目录内普通文件（不跟随符号链接，不触碰其他目录），返回 `{ok:true, cleared:{files,size,failed}, cache:web_cache_stats()}`；原有保存设置逻辑保持不变。
  - 缓存目录固定为 `data/cache/images`（图片缩略图缓存）；`data/collections`、`data/avatars`、`data/backups`、数据库与媒体目录均不受影响。
- 验证（2026-12-19）：
  - 本地 PHP 7.4 内置服务器测试通过：未登录 GET 401；登录 GET 返回缓存目录/文件数/大小（夹具 3 文件 350 字节）；POST clear_cache 缺 CSRF 403 且文件保留；带 CSRF 清理成功返回 cleared files=3/size=350/cache files=0，缓存目录清空、collections 图片未被触碰、再次 GET 为 0；保存设置回归正常。
  - 线上浏览器（最新构建）实测：「基本」标签页面板顺序为 安全访问 / 连接设置 / 缓存；缓存卡片初始显示目录 `/volume1/homes/wp1998/mediamanager-data/cache/images`、3 MB（3,640,970 字节 · 169 个文件）、清理缓存按钮可用；确认后显示「已清理缓存：169 个文件，释放 3 MB」，卡片变为 0 B / 0 文件、按钮禁用、SMB 检查缓存目录 0 文件；随后重新生成一张 w=500 海报 WebP（25,766 字节）后卡片显示 25 KB（25,766 字节 · 1 个文件）、按钮恢复可用；控制台 0 报错。
  - `npm run verify`：37 项通过 / 0 失败。
- 2026-12-19 设置-基本缓存卡片样式调整：清理缓存按钮由 `btn small` 改为与上方卡片一致的 `btn primary` 主按钮样式；说明文字移至按钮下方（顺序：缓存目录/大小 → 提示消息 → 按钮 → 说明文字），`.cache-note` 上边距 8px、`.cache-actions` 上边距 10px。浏览器实测按钮 class 为 `btn primary`（与连接设置按钮一致）、说明文字位于按钮下方，控制台 0 报错；verify 37。

---

## 48. 设置-基本新增网站信息卡片（2026-12-19）

- 前端 `SettingsPage.tsx`「基本」标签页第一张卡片改为「网站信息」（顺序：网站信息 / 安全访问 / 连接设置 / 缓存）：
  - 字段：网站标题（input，maxLength 80，空值保存回退 myMediaManager）、网站介绍（textarea，maxLength 300，可留空）、底部说明（textarea，maxLength 300，可留空）；卡片副标题「显示在网站顶部与页脚」；
  - 底部主按钮「保存网站信息」（btn primary），保存中禁用；成功提示「网站信息已保存」，失败显示原因；成功后 dispatch `mm-site-updated` 自定义事件并 reload 设置数据。
  - 新增 `.brand-block` / `.brand-desc` / `.site-footer` / `.site-field-full` / `.site-textarea` 样式；底部说明使用 `white-space: pre-line` 支持换行；窄屏下介绍最大宽度 170px。
- 后端与持久化：
  - `bootstrap.php` `default_settings()` 增加 `site_title='myMediaManager'`、`site_description=''`、`site_footer=''`；新增 `site_payload()`（标题为空回退 myMediaManager）；`masked_settings()` 返回三项站点字段。
  - 新增公开只读接口 `public/api/site.php`（仅 GET，POST 405）：返回 `{ok:true, site:{title,description,footer}}`，不含任何敏感设置。
  - `settings.php` POST 接受 `site_title` / `site_description` / `site_footer`（trim；长度限制 80/300/300，超出返回 bad_title/bad_description/bad_footer；标题为空回退 myMediaManager），保存后响应附带 `site`；clear_cache 响应也附带 site；仍保持登录 + CSRF。
- 前端全局展示 `App.tsx`：
  - App 挂载时请求 `site.php` 初始化站点信息，并监听 `mm-site-updated` 实时更新；同步设置 `document.title`；
  - 顶部品牌区改为标题 + 介绍（`.brand-desc`，单行省略、悬停 title 显示完整介绍）；登录页品牌也使用网站标题；
  - 页面底部在配置了底部说明时渲染 `footer.site-footer`（支持换行），留空则不显示；
  - 类型 `SiteInfo` / `SiteResponse` 与 `SettingsInfo` 站点字段已同步。
- 验证（2026-12-19）：
  - 本地 PHP 7.4 测试通过：site.php 默认返回 myMediaManager/空/空、POST 405；未登录 settings 401；登录 GET 含站点字段；保存缺 CSRF 403；保存 trim 后标题/介绍/底部说明（含换行）成功且 site.php 立即更新；空标题回退 myMediaManager；标题 >80 / 介绍 >300 / 底部 >300 分别返回 bad_title / bad_description / bad_footer；clear_cache 回归正常。
  - 线上浏览器（最新构建）实测：基本页首张卡片为「网站信息」，字段默认 myMediaManager / 空 / 空；通过界面保存「测试影视库 / 家庭媒体库测试介绍 / 底部说明测试 © 2026」后，顶栏标题、标题下介绍、页面底部说明与浏览器标题立即更新，进入电影列表页仍保持；控制台 0 报错；随后通过 API 恢复原值，重新加载设置页确认字段恢复 myMediaManager/空/空、顶栏标题 myMediaManager、无介绍/底部说明，面板顺序为 网站信息 / 安全访问 / 连接设置 / 缓存。
  - `npm run verify`：37 项通过 / 0 失败。
- 2026-12-19 修复保存网站信息后表单回退旧值：原因一是 PHP OPcache 在 `settings.php` 数据文件原子替换后短时间内仍返回旧配置，二是前端保存后立即 `settingsQuery.reload()` 触发 useEffect 用旧 GET 结果覆盖刚填写的表单。修复：`bootstrap.php save_settings()` 在 rename 后 `clearstatcache` + `opcache_invalidate(settings_file(), true)`；`SettingsPage.saveSiteInfo` 使用 POST 返回的最终 `site`（trim / 空标题回退）直接同步三个输入框并派发 `mm-site-updated`，提交后不再立即 reload 设置数据。线上浏览器回归：连续两次修改底部说明并保存，输入框与页脚立即显示新值；保存后立即请求 site.php 即返回新值；刷新页面仍保持新值；最后恢复原底部说明「有些消耗我的时间，有些触及我的灵魂\nby 2026」、恢复原样且控制台 0 报错；verify 37。

---

## 49. 制作公司 / 播放平台拆分与分类筛选（2026-12-19）

- 目标：与 TMDB 字段保持一致，将电影的 `production_companies` 与电视剧的 `production_companies` / `networks` 分开保存与展示；分类筛选支持按公司/平台筛选并移除无意义的状态筛选。确认只存数据库不改 NFO，两个新字段只存名称 JSON 数组。
- 数据库（`engine/db.ts` migration 9 `item-companies-networks`）：
  - `items` 表新增 `production_companies TEXT`（制作公司名称 JSON 数组）、`networks TEXT`（播放平台名称 JSON 数组，仅电视剧）；
  - 迁移时为全部电影从 `extra_json.studios` 迁移 `production_companies`（去重）并写 `networks='[]'`；电视剧保持 NULL 等待 TMDB 回填；`extra_json.studios` 保留兼容。
- 数据写入与保持：
  - `engine/scan.ts`：`ItemRec` 增加两列；电影扫描用 NFO `<studio>` 写入 `production_companies`、`networks='[]'`；电视剧扫描不覆盖已有两列（UPSERT 中对 tv 使用 `COALESCE(items.col, excluded.col)`，旧 NFO 的合并 `<studio>` 不会冲掉分离数据）；`RefreshConfig` 增加 `companyData`，`refreshPaths` 在索引提交后把刮削/重建 NFO 带来的制作公司/播放平台写入刷新条目（覆盖新剧尚未入库场景）。
  - `engine/manage.ts`：`handleRebuildNfo`、`handleScrapeRename`、`handleItemRescrape` 从 TMDB 详情提取 `production_companies` / `networks`（`uniqueNames` 去重）并返回 `productionCompanies` / `networks`；同时更新已有条目（按 id 或 folder_path）；`manage.php` 把返回字段放入 refresh 配置 `companyData`。
  - 新增 `engine/companiesBackfill.ts` + `engine/index.ts` 命令 `companies-backfill`：电影从 `extra_json.studios` 回填；电视剧按 id 游标分批调用 TMDB `getTv`（limit、afterId、force、并发 3、延迟 120ms），写入 `networks` / `production_companies`，失败记录 `failedIds` 留待重试。
  - 新增受保护接口 `public/api/companies.php`（POST + 登录 + CSRF，`action:'backfill'`，透传 limit/afterId/force）调用引擎 `companies-backfill`，用于历史数据回填/维护（无前端入口）。
- 展示：
  - `library.php?action=item` 返回 `production_companies` 与 `networks` 名称数组（旧库列缺失或两列均为 NULL 时回退 `extra_json.studios`）；`ItemDetail` 类型增加两字段。
  - `DetailShared ProductionInfoPanel` 支持 `mediaType` / `productionCompanies` / `networks`：电影显示「制作公司」，电视剧分别显示「制作公司」与「播放平台」，替换原混合「制片公司」。电影详情只显示制作公司、不渲染播放平台。
  - DatabaseTab `items` 字段说明补充 `production_companies`、`networks`。
- 分类筛选：
  - LibraryPage 移除「全部状态」下拉、state 读取/写 URL/清除逻辑（后端 `state` 参数保留兼容）；新增可搜索组合框 `OrgFilterCombobox`：电影库「全部制作公司」（aria-label 制作公司），电视剧库「全部公司 / 平台」（aria-label 公司 / 平台）；触发按钮显示当前选项/占位并带清除 × 与下拉箭头，点击弹出自动聚焦的搜索框与列表（实时按名称大小写不敏感过滤全部选项），选项显示 名称 + 数量（按数量降序、名称升序），当前项带 ✓；未输入关键词时仅渲染前 50 项并在底部提示可搜索全部，输入关键词可命中所有选项；支持 ↑↓/Home/End/Enter/Esc/Tab 键盘操作、点击外部关闭、清除后回到全部；选择后写入 URL `org`，与搜索/类型/年份/排序/分页组合。
  - `library.php?action=facets` 新增 `orgs`：电影统计 `production_companies`；电视剧合并 `production_companies` 与 `networks` 并按条目去重（一部剧同时命中公司/平台只计一次）；旧库列缺失时回退 `extra_json.studios`。
  - `library.php?action=movies|tv` 新增 `org` 参数：以 JSON 编码后的精确元素 LIKE 匹配（ESCAPE 转义）；电影仅匹配 `production_companies`，电视剧匹配 `production_companies OR networks`；与搜索、类型、年份、排序、分页组合；URL 参数 `org`、页面副标题显示当前筛选，清除筛选重置。
- 线上回填与数据结果（2026-12-19）：
  - 部署后通过 `companies.php` 分 8 批（limit 40）回填电视剧：318/318 成功、0 失败；电影迁移后 2179 部中 2135 部有制作公司；电视剧 318 部全部有制作公司与播放平台。
  - 示例：《老友记》制作公司 Warner Bros. Television / Bright/Kauffman/Crane Productions，播放平台 NBC；《龙珠》制作公司 Toei Animation / Toei Company / Fuji Television Network，播放平台 Fuji TV；《大侦探波洛》播放平台 ITV1；《是，大臣》制作公司 BBC，播放平台 BBC Two；《我爱我家》制作公司 中国国际文化艺术中心，播放平台 Beijing Television；《蓝色星球2》播放平台 BBC One。
  - facets：电影制作公司 3366 个（Warner Bros. Pictures 121、Paramount Pictures 78…）；电视剧合并公司/平台 737 个（HBO 55、Netflix 44、Apple TV 25…）。
- 验证（2026-12-19）：
  - 本地 Node 夹具 + mock TMDB：migration 9 电影回填与电视剧留空；电影扫描写制作公司；电视剧重扫保留已有分离字段；refreshPaths(companyData) 写新剧；rebuild_nfo / item_rescrape 电影与电视剧写入并返回字段；companies-backfill 分批游标、电影回填、电视剧跳过已填/写入、失败条目记录并留空，循环至 done。
  - 本地 PHP 7.4 集成：item 返回两个数组；facets orgs 合并去重与排序；movies?org 精确匹配（部分名称不命中）、tv?org 公司/平台合并匹配、组合筛选；companies.php 401/403/405/400、CSRF 与参数透传。
  - 线上浏览器（最新构建）：电影《007：大战皇家赌场》制作信息仅有「制作公司」（Metro-Goldwyn-Mayer / Columbia Pictures / EON Productions / Casino Royale Productions），无「播放平台」；电视剧《老友记》显示「制作公司」与「播放平台 NBC」；电影/电视剧筛选栏均无「全部状态」，筛选栏为 类型/年份/公司组合框/排序；电影组合框初始显示 3366 个选项（前 50 项：Warner Bros. Pictures 121、Paramount Pictures 78…），输入关键词实时过滤（如 Warner Bros. Pictures 匹配 1 项、A24 匹配 1 项），Enter/鼠标选择后 URL `#/movies?org=...`、共 121/11 部，× 或列表「全部制作公司」清除恢复 2179；电视剧组合框共 737 个选项（前 50 项：HBO 55、Netflix 44、Apple TV 25…），键盘 ↑↓ + Enter 选 Netflix 共 44 部、直接访问 `#/tv?org=HBO` 共 55 部（合并去重），无匹配关键词显示空提示，Esc/点击外部关闭并恢复焦点，选中项带 ✓，控制台 0 报错。
  - `npm run verify`：37 项通过 / 0 失败。

---

## 50. 电视剧季目录命名规范化（2026-12-19）

- 目标：把电视剧目录中命名不规范的季目录（如 `season 1`、`S01`、`S04`）统一为 `Season N`，同时保证媒体文件不丢失、索引路径同步、写操作有审计。
- 新增引擎命令（`engine/seasonDirs.ts` + `engine/index.ts` 注册 `normalize-season-dirs`）：
  - 输入 `{ dataDir, roots: { tv }, apply }`；默认 `apply=false` 为 dry-run（只返回计划，不改文件与数据库）。
  - 遍历数据库中电视剧根目录下的剧集目录，识别匹配 `^(?:season|s)\s*(\d{1,2})$` 且不等于 `Season N` 的子目录。
  - 目标 `Season N` 不存在：重命名并校验新目录名（大小写不敏感文件系统上必要时两步临时改名）。
  - 目标 `Season N` 已存在：仅当源目录无子目录、且与目标目录（大小写不敏感）无同名文件冲突时，把源目录文件逐个无损移入目标目录（失败时回滚已移动文件），再移除空源目录并记录审计；存在冲突或同一季有多个不规范目录且无标准目录时跳过并报告原因。
  - 写审计：每个受影响剧集一条 `operations`（type=`normalize-season-dirs`，item_id=剧集 id），步骤记录 `rename` / `move` / `delete`；`public/api/logs.php` 操作类型映射为「季目录规范化」。
  - 重命名/合并后只调用 `refreshPaths` 定向刷新受影响剧集（更新 episodes 的 video_path/image_path/nfo_path/extra_json.season_dir、items.extra_json.seasons[].dir、FTS），不触发全库扫描。
  - 同时检测数据库中仍引用不规范季目录的剧集（文件系统已改名但索引未刷新）并纳入定向刷新，如 `塔尔萨之王 (2022)` 的 `Season 2`。
- 新增受保护接口 `public/api/seasons.php`：仅 POST + 登录 + CSRF；`action:'normalize'`，默认 dry-run，`apply:true` 才执行；apply 时检查 `scan.lock`（409 scan_running）与 `manage.lock`（409 manage_busy），透传 `roots` 调用引擎 `normalize-season-dirs`（超时 300s）。
- 线上执行结果（2026-12-19）：
  - 执行前先通过 `database.php?action=backup` 备份数据库：`app-20261219-194642.db`。
  - dry-run：318 部剧集，识别 25 个不规范季目录：24 个重命名 + 1 个合并，0 跳过。
  - apply：24 个 `season N`/`S01`/`S04` 等重命名为 `Season N`；`初来乍到 (2015)` 已有 `Season 1`，将 `S01` 内 2 个图片文件（无视频）无损并入 `Season 1`（41 个文件）并移除 `S01`；14 部剧集生成 14 条 done 审计（24 rename / 2 move / 1 delete），定向刷新 14 部剧集（耗时约 6.2s）。
  - 第二次执行：0 重命名/0 合并，仅检测到 `塔尔萨之王 (2022)` 索引仍为 `season 2`，定向刷新后修正为 `Season 2`。
  - 最终状态：318 个剧集目录、879 个季目录全部为 `Season N`（原 880 个含 `S01` 合并后少 1 个）；数据库 879 条 seasons 记录全部标准；10274 集路径与 season_dir 无旧命名；14 部受影响剧集 1745 个视频/图片/NFO 路径全部存在；媒体库计数不变（电影 2179 / 剧集 318 / 分集 10274 / FTS 12771 / 待整理 0）。
- 验证（2026-12-19）：
  - 本地 Node 夹具：dry-run 不改文件/DB；重命名（含大小写差异）、合并无冲突文件、同名冲突跳过、同季多个不规范目录跳过、审计步骤与状态、refresh 后 episodes/extra_json 路径更新、二次执行幂等、陈旧 DB 索引检测与定向刷新。
  - 本地 PHP 集成：`seasons.php` 未登录 401、GET 405、缺 CSRF 403、未知 action 400、dry-run 与 apply 参数透传、`scan.lock` 时 409。
  - 线上：dry-run/apply/二次 apply 与只读 DB/文件系统校验通过；浏览器打开《初来乍到》《Slow Horses》《塔尔萨之王》详情页正常，控制台 0 报错；`npm run verify` 37 项通过 / 0 失败。

---

## 51. 统一命名：用户界面「剧集」改为「电视剧」/「分集」（2026-12-20）

- 目标：顶部导航「剧集」统一为「电视剧」，同时统一界面中电视剧类别与分集的命名，避免「剧集」一词既指电视剧又指单集。
- 前端：
  - `App.tsx` 顶栏导航「剧集」→「电视剧」，全局搜索框占位符「搜索电影 / 剧集...」→「搜索电影 / 电视剧...」。
  - `pages.tsx` 仪表盘扫描详情「剧集」→「电视剧」；电视剧列表副标题「部剧集」→「部电视剧」；联想 aria-label/空提示改为「电视剧」；待整理「刮削剧集」→「刮削电视剧」；搜索页提示与结果分组改为「电视剧」「分集（N）」；排序提示「电影/电视剧」。
  - `ManageDialogs.tsx` 刮削弹窗、主题曲弹窗、重选刮削类型标签统一为「电视剧」；单集选择弹窗标题「选择剧集」→「选择分集」。
  - `SettingsPage.tsx` 连接信息「电视剧根」、规则面板「电视剧刮削规则」及说明/样例/重命名规则表分组与行名统一为「电视剧」；`DatabaseTab.tsx`、`GenresTab.tsx`、`PersonDetailPage.tsx` 同步改为「电视剧」。
  - `TvDetailPage.tsx` 面板标题改为「电视剧文件」「季与分集」，空提示改为「分集」。
- 后端用户可见文案：`public/api/logs.php` 操作标签改为「刮削电视剧分集 NFO/图片」；`engine/manage.ts`、`engine/scan.ts` 的错误、刮削类型标签、待整理原因与扫描阶段文案统一为「电视剧」。
- 验证（2026-12-20）：`npm run build` 通过；部署后 `npm run verify` 37 项通过 / 0 失败；线上真实浏览器（已登录 + 未登录）检查顶栏、仪表盘、电视剧列表、电视剧详情、人物页、搜索页、设置规则/类型/数据库页及待整理页，均已显示「电视剧」/「分集」且页面文本无旧「剧集」字样，控制台 0 报错。

---

## 52. 重选刮削支持勾选指定内容（2026-12-20）

- 目标：电影与电视剧详情页「重选刮削」可选择要更新的内容，只更新指定元数据或图片，未勾选部分保持不变。
- 前端（`src/ManageDialogs.tsx`、`src/styles.css`、`src/types.ts`）：
  - `ItemRescrapeDialog` 新增「刮削内容」多选区域：`basic` 基本信息（标题/简介/评分/类型/公司等）、`credits` 演职人员（演员/导演/编剧）、`poster` 海报、`fanart` 同人画、`seasonPosters` 季海报（仅电视剧）；默认全选，提供「全选」复选框（部分选中显示 indeterminate），提交前至少选择一项，否则禁用按钮并提示；底部提示按所选内容动态生成。
  - POST `manage.php` `action=item_rescrape` 增加 `parts` 数组；结果提示根据 `nfoUpdated`、`images`、`missingImages`、`updatedParts` 生成；电影/电视剧详情页按钮 title 文案更新为「按需更新元数据与图片」。
  - `ManageResult` 增加 `nfoPath?: string | null`、`nfoUpdated?: boolean`、`updatedParts?: string[]`、`missingImages?: string[]`。
- PHP（`public/api/manage.php`）：校验并透传 `parts` 字符串数组；重选刮削未选择 `basic` 时不传 `companyData`、不触发电影系列刷新；仅定向 `refresh` 当前影视目录不变。
- 引擎（`engine/manage.ts`、`engine/nfo.ts`）：
  - `resolveRescrapeParts` 按媒体类型规范化 `parts`（缺省或缺省字段按全选兼容旧调用；非法类型/空选/电影传季海报返回 `bad_parts`）。
  - 仅选图片时不写 NFO、不备份 NFO、不探测视频，只下载所选图片；仅选 `basic` 或 `credits` 时重写 NFO，并通过 `NfoBuildOptions` 保留未选分组的旧 NFO 字段（基本信息 / 演职人员 / 旧 thumb、fanart URL / 观看状态 `watched`、`playcount` / `<fileinfo>`）。
  - 仅选 `basic` 时更新数据库公司/平台字段并返回 `productionCompanies`/`networks`；仅改演职人员或图片时不改动公司字段；返回 `updatedParts`、`nfoUpdated`、`missingImages`，未写 NFO 时 `nfoPath` 为 null。覆盖前备份、操作审计与原子写入逻辑保持不变。
- 验证（2026-12-20）：
  - 本地临时夹具 + mock TMDB 85 项断言全部通过：电影/电视剧全选默认兼容；仅海报/仅季海报不写 NFO 且其余文件不变；仅基本信息保留旧演职人员与图片 URL；仅演职人员保留旧基本信息；仅选信息/图片不误改公司字段；备份与操作步骤数量正确；非法空选/非数组/电影季海报被拒绝；刷新后数据库元数据符合预期。
  - `npm run build` 通过；部署后 `npm run verify` 37 项通过 / 0 失败。
  - 线上真实浏览器只读检查电影与电视剧详情页弹窗：电影 4 项、电视剧 5 项（含季海报），默认全选并可全选/取消/单项切换，空选时提交禁用并提示「请至少选择一项刮削内容」，选中后底部提示列出待更新内容，取消关闭正常，控制台 0 报错；未点击提交、未写真实媒体。

---

## 53. 重选刮削按字段拆分（2026-12-20）

- 目标：把原「基本信息」整组拆分为可独立勾选的字段，支持只更新评分等单个字段；本次仅针对电影/电视剧详情页的「重选刮削」，不改分集「削刮单集」弹窗。
- 字段清单（`parts`）：
  - 元数据字段：`title` 标题（片名/剧名、原名、排序标题）、`year` 年份与首映（年份、首映/首播日期）、`rating` 评分（TMDB 评分与票数）、`plot` 剧情简介（`plot`/`outline`）、`tagline` 标语、`runtime` 时长（仅电影）、`mpaa` 分级（仅电视剧）、`genres` 类型、`countries` 国家/地区、`companies` 制作公司 / 播放平台、`status` 状态、`ids` 外部 ID（TMDB / IMDb / TVDB）。
  - 演职人员与图片：`credits` 演职人员、`poster` 海报、`fanart` 同人画、`seasonPosters` 季海报（仅电视剧）。
  - 兼容：不传 `parts` 或传 null 仍按全选处理；旧值 `basic` 展开为当前媒体类型的全部元数据字段；空选、非数组、无效项组合或传不适用于当前媒体类型的字段（如电影 `mpaa`/`seasonPosters`、电视剧 `runtime`）返回 `bad_parts`（与有效项同时出现时忽略无效项）。
- 前端（`src/ManageDialogs.tsx`、`src/styles.css`）：
  - 电影 14 项、电视剧 15 项（多「分级」与「季海报」）；弹窗内分「元数据字段」与「演职人员与图片」两组展示，默认全选，全选框支持 indeterminate；空选禁用提交并提示「请至少选择一项刮削内容」。
  - 底部提示按所选内容生成（全选显示「全部内容（N 项）」，仅选评分显示「评分」）；提交结果根据 `updatedParts` 显示「已更新：…」，并保留 NFO 重写/备份、图片下载/失败/缺失信息。
- 引擎（`engine/nfo.ts`、`engine/manage.ts`）：
  - `NfoBuildOptions` 改为 `oldNfo` + `selectedFields`：`pickNfoValue` 仅对选中字段使用 TMDB 新值，未选字段沿用旧 NFO 值；`credits` 未选时保留旧演员/导演/编剧；`watched`/`playcount`、旧 `<thumb>`/`<fanart>` URL 与 `<fileinfo>` 始终保留。旧 NFO 不存在或无效时回退为完整生成。
  - 仅选图片时不写 NFO、不备份 NFO、不探测视频；选中任一元数据字段或 `credits` 时重写并备份 NFO。仅选 `companies` 时更新数据库 `production_companies`/`networks` 并回传字段；仅选 `ids` 时由 PHP 触发电影系列刷新；其余组合不额外刷新系列。
  - 刷新仍只定向重扫当前影视目录；因 NFO 中未选字段保持旧值，数据库刷新后未选字段不变（电视剧制作公司/平台仍由既有逻辑保留）。
- 验证（2026-12-20）：
  - 本地临时夹具 + mock TMDB **117 项断言全部通过**：电影仅评分（新评分/票数，旧标题/年份/简介/标语/时长/类型/国家/公司/状态/ID/演职人员/图片 URL、watched/fileinfo 全部保留，备份仅 NFO，刷新后 DB 仅评分变化且公司不变）、电影全选/旧 `basic` 兼容、仅 `ids`、仅 `companies`、仅 `title+year`、仅 `credits`、仅海报、无旧 NFO 回退、非法参数；电视剧仅评分、仅 `mpaa`、旧 `basic` 兼容、全选、仅季海报、`basic+poster` 组合、非法 `runtime`。
  - `npm run build` 通过；部署后 `npm run verify` **37 项通过 / 0 失败**。
  - 线上真实浏览器只读检查：电影弹窗 14 项（11 元数据 + 3 演职/图片）、电视剧弹窗 15 项（多分级/季海报）；默认全选、空选禁用并提示、仅选「评分」时全选半选且底部显示「将按「…」更新：评分」，取消关闭正常，控制台 0 报错；未点击提交、未写真实媒体。
- 界面调整（2026-12-20）：字段选项去掉附加介绍文字，仅保留复选框与字段名；「刮削内容」框体移至搜索结果列表/预览框体下方、底部按钮栏上方。浏览器只读验证电影弹窗 14 项均为单行标签、无说明文本，框体位于结果/预览区下方（间距 12px）且位于底部栏之前，控制台 0 报错；`npm run verify` 37 项通过 / 0 失败。

---

## 54. 立即扫描支持自动增量跳过未变动目录（2026-12-20）

- 目标：顶栏「立即扫描」自动增量扫描；目录文件指纹未变化且数据库已有对应 `items` 记录时跳过完整解析（不读/解析 NFO、不逐文件统计、不写库、不更新 `updated_at`）；不新增「强制完整重扫」入口。
- 数据库（`engine/db.ts` migration 10 `item-scan-fingerprint`）：
  - `items` 新增 `scan_fingerprint TEXT`，值为 `v1:<sha1>`。
  - 旧数据首次扫描指纹为空，会自动完整解析一次并回填指纹，之后走增量。
- 目录指纹（`engine/scan.ts`）：
  - 电影目录：所有非隐藏文件按名称排序后，以 `[名称, 大小, mtime, ctime]` 列表计算哈希。
  - 电视剧目录：根目录非隐藏文件（同上） + 季目录（季目录名、解析出的季号、季内非隐藏文件列表） + 非季子目录名称一起计算哈希。
  - 外部修改 NFO/图片/视频（大小、mtime、ctime 变化）、文件增删改名、季/集增删、目录改名/删除都会改变根目录集合或指纹并被检测；仅理论上文件名/大小/mtime/ctime 全部不变才会漏检。
- 增量流程与保护：
  - 根目录列表与 DB 现有 `items.folder_path` 对比：新增/变动/无对应条目的 pending/anomaly 目录进入待解析队列；未变动目录计数到 `movies.unchanged` / `tv.unchanged`。
  - 写库仅处理新增、变动、删除条目：清理已消失/不再合规条目的 `items`、`episodes`、`item_people`、`item_genres`、`search_fts` 及受影响 `pending_items`；仅重建受影响条目的演职人员、类型、FTS；未变动目录及其 pending 记录保留。
  - 保留既有保护：`favorite` 不被覆盖；电视剧已分离的 `production_companies`/`networks` 继续用 `COALESCE` 保留；`ignored` 待整理项保留；根目录散落视频照常记录；磁盘上已不存在的 stale pending 会被清理。
  - 提交后继续调用 `pruneCollectionsByLibrary` 剪除空系列及缓存；`refreshPaths` 在定向刷新后同步写入最新指纹，下一次扫描可直接跳过。
  - 扫描汇总数字改为从最终数据库统计，语义与全量扫描一致；新增 `movies.unchanged` / `tv.unchanged`，显示在仪表盘「最近一次扫描详情」。进度阶段为「检查目录变动」→「读取文件夹创建时间」→「解析变动目录」→「写入数据库」→「完成」。
- 验证（2026-12-20）：
  - 本地临时夹具 **136 项断言全部通过 / 0 失败**：首次全量回填指纹；二次全跳过且 `updated_at`/FTS/people/item_people 不变；外部改电影 NFO、图片、新增/删除/改名电影目录；电影条目目录 pending（多视频违规）在未变动时保留、修复后清除；纯 pending 目录保留与删除后 stale pending 清理；根目录散落视频增删；电视剧改 NFO、增删分集、增删季与季海报/分集 NFO；`favorite` 与电视剧 `production_companies`/`networks` 在重解析时保留；`refreshPaths` 写入指纹后扫描跳过；清空指纹等价全量重解析。
  - `npm run build` 通过；部署后 `npm run verify` **37 项通过 / 0 失败**。
  - 线上实测两次扫描：`scan_20261220_135521_85192c` 首次全量回填耗时 159.7s（2179 电影 / 311 电视剧 / 10154 集 / 待整理 4 / 异常 0 / 类型 21 / FTS 12644，未变动跳过 0）；`scan_20261220_135804_2e2fbe` 二次增量耗时 3.2s，未变动跳过电影 2179、电视剧 311 部，其余计数完全一致。
  - 真实浏览器仪表盘显示「未变动跳过 2179」「未变动跳过 311 部」、耗时 3 秒，控制台 0 报错。

---

## 55. 待整理刮削标出并阻止同 TMDB 已入库（2026-12-20）

- 目标：待整理项（电影/电视剧目录）刮削时，对同 TMDB ID 已在库的候选只标出并默认阻止误刮；用户明确确认后才允许继续作为单独条目刮削，不做多版本询问，不改「重建 NFO」弹窗与扫描去重。
- 后端（`engine/manage.ts`）：
  - 新增 `ExistingLibraryItem`（`id/title/year/folder_path/resolution/state`）、`sameFsPath`、`pendingOwnLibraryDir`、`findExistingLibraryItems`；按 `type` + `TRIM(COALESCE(tmdb_id,''))` 匹配 `items`。
  - `handleTmdbSearch` 待整理分支为每个候选附加 `in_library`；命中时附带 `existing_items`。排除待整理项自身目录（电影/电视剧真实目录，单集按电视剧根目录下首段所属剧目录），避免把自身或所属剧误标为重复。
  - `handleScrapeRename` 在取得待整理目录后、刮削/重命名/NFO/图片之前检查重复：电影/电视剧目录命中且未显式传 `allowExisting: true` 时抛出 `already_in_library`，提示包含已有条目标题、年份、目录及条数；抛出前不产生任何文件或数据库改动。单集待整理不走重复拦截，保留原有 `tmdb_mismatch` 与新增季/集逻辑。
  - 显式 `allowExisting: true` 仅跳过重复拦截，仍保留同父目录同名 `target_exists` 文件系统冲突保护，不覆盖已有目录。
- PHP（`public/api/manage.php`）：POST 仅当 `allowExisting === true`（严格布尔）时透传至引擎配置，其余值不生效。
- 前端（`src/types.ts`、`src/ManageDialogs.tsx`、`src/styles.css`）：
  - 搜索结果行显示「已入库」徽标；预览区显示已有条目标题、年份、目录列表警告。
  - 警告框提供默认未勾选的确认复选框「我已知晓该影视已在库中，仍要作为单独条目刮削」；未勾选时禁用提交并改按钮为「仍要单独整理」，勾选后 POST 附带 `allowExisting: true`。
  - 切换候选或重新搜索重置勾选与警告；若搜索后库内新增同 TMDB 条目导致后端返回 `already_in_library`，前端显示服务端消息并转为确认状态，允许勾选确认后重试。
- 验证（2026-12-20）：
  - 本地临时夹具 + mock TMDB 全部断言通过：已入库电影/电视剧候选带 `in_library`/`existing_items`；未入库候选不标记；仅自身目录或单集所属剧不误标/不拦截；无确认时 `already_in_library` 且磁盘目录、待整理目录内文件、`items`/`pending_items`/`operations` 均无变化；非布尔 `allowExisting` 仍阻止；确认后允许刮削且不覆盖已有目录，同名目录仍被 `target_exists` 阻止；单集待整理正常重命名并写 NFO。
  - `npm run build` 通过；部署后 `npm run verify` **37 项通过 / 0 失败**。
  - 真实浏览器待整理页「刮削电影」搜索已入库影片：《生化危机6：终章》候选显示「已入库」徽标与已有目录警告，确认框默认未勾选、提交按钮禁用；切换候选/重新搜索后重置；勾选后按钮启用；全程未提交、未写真实媒体，控制台 0 报错。

---

## 56. 仪表盘最近扫描详情默认折叠（2026-12-20）

- 目标：仪表盘「最近一次扫描详情」默认隐藏，只有点击上方「最近扫描」卡片才展开；再次点击收起。
- 前端（`src/pages.tsx`、`src/styles.css`）：
  - `HomePage` 新增 `showScanDetail` 状态（默认 `false`）；「最近扫描」卡片由静态 `div` 改为 `button`（`aria-expanded`、`aria-controls="last-scan-detail"`、`title` 提示展开/收起），点击切换详情面板显隐。
  - 详情面板仅在 `authed && showScanDetail` 时渲染；卡片补充按钮样式、hover/active/focus-visible 状态，保持四卡片布局与原有视觉。
- 验证（2026-12-20）：
  - `npm run build` 通过；部署后 `npm run verify` **37 项通过 / 0 失败**。
  - 真实浏览器仪表盘：初始详情面板不存在且卡片 `aria-expanded=false`；点击卡片后面板展开并显示扫描详情（`aria-expanded=true`）；再次点击收起（`aria-expanded=false` 且面板移除）；控制台 0 报错。

---

## 57. 仪表盘最近加入索引上限改为 16（2026-12-20）

- 目标：将仪表盘「最近加入索引」最大条数由 12 条调整为 16 条。
- 后端（`public/api/library.php`）：`stats` 查询 `recent` 的 `ORDER BY COALESCE(i.folder_created_at, i.created_at) DESC, i.title ASC LIMIT 12` 改为 `LIMIT 16`；排序与范围规则不变（电影/电视剧合并，按文件夹创建时间回退入库时间倒序，标题升序）。
- 验证（2026-12-20）：`npm run build` 通过；部署后 `npm run verify` **37 项通过 / 0 失败**；真实浏览器仪表盘「最近加入索引」显示 16 条、控制台 0 报错。

---

## 58. TMDB / IMDb 双评分独立保存与 OMDb 同步（2026-12-20）

- 目标：TMDB 与 IMDb 评分各自独立保存、页面同时显示；主评分以 IMDb 为准（缺失回退 TMDB）；NFO 同时写入两个评分块，有 IMDb 时 `imdb default="true"`；IMDb 评分通过 OMDb API 补齐（免费 Key 默认 900 次/日分日续跑）。
- 数据库（`engine/db.ts` migration 11 `rating-sources`）：
  - `items` 新增 `tmdb_rating REAL`、`tmdb_votes INTEGER`、`imdb_rating REAL`、`imdb_votes INTEGER`、`imdb_checked_at TEXT`；
  - `episodes` 新增 `imdb_id TEXT`、`tmdb_rating REAL`、`tmdb_votes INTEGER`、`imdb_rating REAL`、`imdb_votes INTEGER`、`imdb_checked_at TEXT`；
  - 新增 `api_usage(provider, day, requests)` 记录 OMDb 每日请求计数（UTC 日期键，与 PHP `gmdate('Y-m-d')` 对齐）。
- NFO 解析与扫描（`engine/nfo-parse.ts`、`engine/scan.ts`）：
  - `<ratings><rating name="themoviedb|imdb">` 按名称分别解析为 `tmdb_rating/tmdb_votes` 与 `imdb_rating/imdb_votes`；旧格式/其他来源保留回退 `rating/votes`；主 `rating/votes` 按 IMDb 优先、缺失回退 TMDB 计算；
  - 分集解析 NFO `<uniqueid type="imdb">` 写入 `episodes.imdb_id`；
  - 扫描指纹版本 `v1` → `v2` 触发一次全量 NFO 回填；重扫/定向刷新合并已有评分：NFO 缺失某项评分时保留数据库已有值（OMDb 结果不会被 NFO 重扫覆盖），`imdb_checked_at` 保留；
  - NFO 写出（`engine/nfo.ts`、`manage.ts`）：电影/剧集/分集同时写入 `imdb` 与 `themoviedb` 两个评分块；存在 IMDb 评分时 `imdb default="true"`、`themoviedb default="false"`，否则 `themoviedb default="true"`；重写 NFO（重选刮削/单集刮削/待整理重建）保留已有 IMDb 评分；分集写出 IMDb `uniqueid`。
- OMDb 接入与同步任务（`engine/omdb.ts`、`engine/index.ts`）：
  - `omdb-test`：使用 `i=tt0111161` 验证 Key 并返回标题/年份/评分/票数；
  - `imdb-sync`：后台任务类型 `imdb_sync`，默认每日 900 次上限；优先处理电影/剧集（有 IMDb ID 按 `i=`，否则按 `t/y/type`），再处理分集（有分集 IMDb ID 按 `i=`，否则按剧集 IMDb ID + `Season/Episode`，无剧集 IMDb ID 时按片名回退）；解析 `imdbRating`、`imdbVotes`（兼容千分位逗号与 `N/A`）；每行更新独立 IMDb 字段、`imdb_checked_at` 与主评分；已找到/未找到均记录检查时间避免重复请求，未找到在「强制刷新」时才重试；支持 `imdb-sync.stop` 停止标记、每日额度耗尽自动停止并保留续跑进度；错误按 401 Key 无效/429/配额耗尽/网络重试（3 次）分类；临时配置文件含 Key，读取后立即删除且在任务 finally 兜底清理。
- PHP API（`public/api/imdb.php`、`settings.php`、`bootstrap.php`）：
  - 需登录；GET `action=summary|status` 返回 `has_key`、`daily_limit=900`、`today_used`、`remaining_today`、TMDB/IMDb/待同步数量（电影/电视剧/分集）与最新 `imdb_sync` 任务（进度/阶段/结果）；
  - POST `action=test`（调用引擎 `omdb-test`）、`action=start`（检查 Key 与 scan 锁，写入 0600 临时配置并 nohup 启动后台引擎，返回 jobId）、`action=stop`（写停止标记）；全部需要登录 + CSRF；
  - `settings.template.php` 与 `default_settings()` 增加 `omdb_key=''`；`masked_settings()` 仅返回 `omdb_key_set/omdb_key_len`，`settings.php` POST 支持保存 `omdb_key`；Key 仅保存在站点外 `settings.php`。
- 前端展示（`src/components.tsx`、`MovieDetailPage.tsx`、`TvDetailPage.tsx`、`PersonDetailPage.tsx`、`pages.tsx`、`SettingsPage.tsx`、`styles.css`、`types.ts`）：
  - `RatingPair` 组件：有 IMDb 评分时显示 `IMDb ★ 分数 (票数)` 主评分 + `TMDB ★ 分数 (票数)` 次评分；无 IMDb 时显示 `TMDB ★` 或兼容旧 `★` 评分；
  - 卡片 `.rating-badges` 显示主徽章（IMDb 优先，否则 TMDB/旧评分）与 TMDB 副徽章；电影/剧集/人物作品卡片、详情页、分集列表、搜索结果分集均接入；
  - 设置页「基本」连接设置新增 OMDb Key 输入与状态；新增「IMDb 评分（OMDb）」面板：展示电影/电视剧/分集总数、IMDb/TMDB 已填数、待同步数、今日 OMDb 已用/上限/剩余；「测试 OMDb 连接」「同步 IMDb 评分」「停止同步」按钮、强制刷新复选框、运行进度条与上次同步结果摘要，任务运行中每 2 秒轮询；
  - 库接口 `library.php` 列表/详情/分集/人物与 `search.ts` 全部分别返回 `tmdb_rating/tmdb_votes/imdb_rating/imdb_votes`，列表排序仍使用主评分 `rating`。
- 验证（2026-12-20）：
  - 本地纯函数测试：NFO 双块解析、仅 TMDB 回退、NFO 写出/回读（`imdb default=true`/`themoviedb default=false`/roundtrip）、分集双评分与 IMDb uniqueid 均通过；
  - 本地 Node 26 夹具测试：OMDb 正常返回、`N/A`/未找到、配额耗尽即停、次日/同参数续跑、`imdb-sync.stop` 停止并清理、电影/剧集按 IMDb ID、分集按剧集 ID+季集补齐 `imdb_id` 与评分；扫描夹具验证双评分入库、无 IMDb 的 NFO 重扫与 `refreshPaths` 保留数据库 OMDb 评分、主评分正确回退；
  - 本地 PHP 7.4 + 最新引擎 bundle：登录、settings 掩码 Key、`imdb.php` summary/test、设置保存、library 返回字段通过；本地浏览器以真实库副本验证设置 IMDb 面板统计、测试连接成功提示、电影详情 `IMDb ★ 9.3 (3112400)` + `TMDB ★ 8.7 (29085)`、剧集《切尔诺贝利》分集双评分显示正常；
  - 线上 NAS：备份 `backups/db/app-20261220-083000-before-imdb.db`；全量扫描 `scan_20261220_163711_fc4ecf`（2192 电影 / 311 剧集 / 10154 分集，161s）回填 NFO 双评分（回填后 IMDb：电影 2157、电视剧 251、分集 2612；TMDB：电影 2187、电视剧 264、分集 8125；待 OMDb 同步：电影 35、电视剧 60、分集 7542）；OMDb 同步任务 `imdb_20261220_163958_bb73dd` 完成今日 900 次请求：更新条目 83、分集 530，未找到 12 条/275 集，剩余分集 6737，阶段「今日额度已用完」；当前 IMDb：电影 2186、电视剧 305、分集 3142，主评分：电影 2192、电视剧 307、分集 8171；
  - `npm run build` 通过；部署后 `npm run verify` **37 项通过 / 0 失败**；线上公开页面（电影《肖申克的救赎》详情）双评分正常、控制台 0 报错。
- 2026-12-20 列表封面评分简化：`ItemCard` 只显示单个主评分徽章（IMDb 优先，缺失回退 TMDB），移除 TMDB 副徽章及 `.rating-badge-sub` 样式；详情页与分集仍显示双评分。`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败；线上电影列表 40 张卡片 40 个主徽章、0 个副徽章，电影详情仍显示 IMDb + TMDB 双评分，控制台 0 报错。
- 2026-12-20 详情页评分显示优化：`RatingPair` 不再直接显示括号评分人数，改为悬停 `title` 提示「评分人数：3,112,400」（IMDb/TMDB/旧评分均支持）；电影/电视剧详情页元数据分级以 `.content-rating` 徽标显示「评级 R / 评级 TV-MA」（title 说明元数据分级）。线上验证：电影《肖申克的救赎》meta 为 `IMDb ★ 9.3 TMDB ★ 8.7 ... 评级 R`、悬停 title 为评分人数；剧集《1883》为 `评级 TV-MA` 且双评分 title 正常；控制台 0 报错；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。
- 2026-12-20 封面评分徽章去掉来源字样：`ratingBadgeText` 仅返回主评分数字（IMDb 优先、缺失回退 TMDB、兼容旧 rating），不显示 `IMDb` / `TMDB`；详情页仍显示来源标签。`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败；线上电影列表 40 张卡片徽章均为纯分数（如 6.3、7.1），含来源字样数量 0，控制台 0 报错。
- 2026-12-20 电影详情页在线播放：新增受保护流媒体接口 `public/api/video.php?id=<movieId>`（仅登录用户，未登录 401；仅 GET/HEAD，其他 405；仅 `type='movie'` 且 `video_path` 经 realpath 校验在媒体根目录内、扩展名属于视频白名单；支持 `Range`/`Accept-Ranges`/`206`/`416`/`HEAD`，64KB 分块流式输出，`Content-Type` 按扩展名映射，`Cache-Control: private, no-store`；鉴权后 `session_write_close()` 释放会话锁避免阻塞其他接口）。前端电影详情页「文件信息 → 视频」行改为 `kv-action`，右侧仅 `authed` 时显示「播放」按钮；点击打开 `MoviePlayerDialog`（`ManageDialogs.tsx`）内嵌 HTML5 `<video controls autoPlay playsInline>`，`api.ts` 新增 `videoUrl(id)`；不支持的编码在播放器下方显示错误提示。验证：线上未登录请求 401；登录后 `Range: bytes=0-1023` 返回 206 `video/mp4`、`Content-Range: bytes 0-1023/4188214772`、1024 字节；HEAD Range 返回 206；无效 id 404；POST 405；线上浏览器登录状态下点击「播放」弹窗打开，`<video>` 加载真实电影《墨西哥往事》`readyState=4`、时长 `6102.272s`、无错误并正常播放，按 Esc 关闭卸载视频；未登录（本地夹具）播放按钮不渲染；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败，控制台 0 报错。
- 2026-12-20 修复部分 MKV 无声音：根因是浏览器不支持 AC3/DTS/EAC3 等音频编码；且 NAS 自带 `/usr/bin/ffmpeg` 4.1.9 缺少 AC3/AAC 解码器/编码器，本机转码不可行。改为：`video.php` 解析 NFO/DB 的音频编码，浏览器支持（AAC/MP3/Opus/Vorbis/FLAC + mp4/m4v/webm/mkv/mov）时保持原 Range 直出；否则通过已配置的 Jellyfin API（`X-Emby-Token`，`/Items` 按标题/文件名搜索并用视频文件名精确匹配条目，再代理 `/Videos/<itemId>/stream?static=false&VideoCodec=h264&AudioCodec=aac&TranscodingProtocol=http&TranscodingContainer=mp4...` 的流式 MP4）转码为 H.264 + AAC 输出，不向浏览器暴露 Jellyfin Key；Jellyfin 未配置或匹配失败时回退回本机 ffmpeg（libmp3lame，受限于本机编解码能力）；`MoviePlayerDialog` 提示 AC3/DTS 自动转 AAC。验证：线上浏览器播放《侏罗纪公园》576p AC3 MKV，`readyState=4`、`currentTime` 正常推进、`webkitAudioDecodedByteCount=351744`（音频已解码，不再无声）、无错误、控制台 0 报错；MP4/AAC 直出仍返回 206（`bytes 0-1023/2536879630`）；未登录 401、无效 id 404、POST 405、转码 HEAD 200 video/mp4；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。
- 2026-12-20 电视剧分集列表增加在线播放：`video.php` 支持 `episodeId=<分集id>`（校验分集属于电视剧、`video_path` 真实路径在媒体根内、扩展名白名单；同样支持 Range 直出/HEAD/206/401/404/405）；Jellyfin 转码匹配扩展为 `IncludeItemTypes=Episode`（按分集标题、剧名、文件名搜索并用视频文件名精确匹配）。`api.ts` `videoUrl(id, episodeId?)`；`MoviePlayerDialog` 更名为 `VideoPlayerDialog` 支持可选 `episodeId`；TvDetailPage 各季分集行 `.detail-episode-title` 右侧新增「播放」按钮（仅登录用户可见，与「削刮单集」并列于 `.detail-episode-actions`），点击打开「在线播放 · 剧名 · SxxEyy 标题」弹窗。验证：线上浏览器《24小时》S08E01（720p MKV AC3）点击「播放」弹窗打开，`readyState=4`、正常播放、`webkitAudioDecodedByteCount=270336`（有音频）、无错误、控制台 0 报错；《1883》S01E01（MP4 AAC）直出 `Range: bytes=0-1023` 返回 206 `video/mp4`（`bytes 0-1023/1293935570`）；未登录 episodeId 401；无效 episodeId 404；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。


---

## 59. 电视剧缺失季标记（2026-12-21）

- 目标：在削刮电视剧时记录 TMDB 完整季列表；详情页将本地缺失的季标记出来（类似系列电影缺失影片），特别篇（第 0 季）不计入缺失。
- 数据库（`engine/db.ts` migration 12 `tv-expected-seasons`）：`items` 新增 `expected_seasons_json TEXT`（JSON 数组 `{season, name, episode_count, air_date}`，仅正片季 `season>=1` 且集数 > 0）。
- 引擎（`engine/tvSeasons.ts`、`engine/index.ts`）：
  - `normalizeExpectedSeasons(details.seasons)` 规范化 TMDB 季列表；`writeExpectedSeasonsById/ByDir` 写库；`tv-seasons-backfill` 命令按 id 游标分批调用 TMDB `getTv` 回填电视剧预期季（只写数据库，不改媒体/NFO）。
  - `engine/manage.ts`：`handleRebuildNfo` / `handleScrapeRename`（新剧完整刮削）/ `handleItemRescrape` 获取 TMDB 电视剧详情时同步写入 `expected_seasons_json`，并在返回结果附带 `expectedSeasons`（`handleRename` 自动重建 NFO 时通过 `nfoRebuild.expectedSeasons` 传递）；`public/api/manage.php` 把 `expectedSeasons` 放入 refresh 配置；`engine/scan.ts` `refreshPaths` 在索引提交后对受影响电视剧写入，覆盖新剧尚未入库的场景；普通扫描 upsert 不触碰该列。
  - `public/api/seasons.php` 新增 POST `action=sync_expected`（登录+CSRF+scan.lock/manage.lock 检查）调用 `tv-seasons-backfill`，用于历史电视剧回填/维护。
- 接口与前端：
  - `public/api/library.php` `action=item` 对电视剧解析 `expected_seasons_json`，返回 `expected_seasons`、`missing_seasons`、`missing_season_count`（与本地 `episodes` 中 season>=1 的季集合比较），并移除原始 JSON 字段。
  - `src/types.ts` 新增 `ExpectedSeason`，`ItemDetail` 新增上述字段；`TvDetailPage.tsx` 详情类型行显示 `缺失 N 季` 警告 pill；「季与分集」面板标题显示 `TMDB 共 X 季 · 本地 Y 季` + `缺失 N 季` pill；季网格按季号合并本地季与缺失季，缺失季显示不可点击的占位卡（虚线灰度「缺失季」海报、季标题、`缺失 · 年份 · 共 X 集` 副标题、右上角「缺失」徽标）。
- 回填与验证（2026-12-21）：
  - 线上调用 `seasons.php action=sync_expected limit=500`：`tv-seasons-backfill` 检查 311 部电视剧、同步 311 部、0 跳过、0 失败；回填后 311 部均有预期季，其中 **38 部存在缺失季、共缺失 68 季**（如《大侦探波洛》缺 10 季、《我为喜剧狂》缺 6 季、《瑞克和莫蒂》缺 6 季、《犯罪心理》缺 6 季、《都铎王朝》缺 3 季；《1883》《24小时》《老友记》完整）。
  - 本地 Node 24 夹具：扫描临时剧集后 `item_rescrape`（只选评分）返回并写入 `expectedSeasons`；清空列后用 `refresh(expectedSeasons)` 能写入新剧预期季；普通扫描不覆盖该列。
  - 线上浏览器《都铎王朝》详情页：头部 pill `已整理 / 缺失 3 季`，面板标题 `季与分集 TMDB 共 4 季 · 本地 1 季 缺失 3 季`，季网格显示第 1 季（10 集）+ 第 2/3/4 季缺失占位卡（副标题 `缺失 · 2008 · 共 10 集` 等，各带「缺失」徽标），控制台 0 报错；接口 `library.php?action=item&id=tv_23fc48def6f0ae2e` 返回 `missing_season_count=3`、`missing_seasons=[2,3,4]`。
  - `npm run build` 通过；部署后 `npm run verify` **37 项通过 / 0 失败**。

- 2026-12-21 电视剧筛选新增季状态：`public/api/library.php` 新增 `tv_season_status($db)` 计算预期/缺失季；`action=tv` 支持 `seasons=missing|complete`（按缺失季过滤后再分页/统计），列表项返回 `expected_season_count` / `missing_season_count`；`action=facets&type=tv` 返回 `seasonFilters{missing,complete,unknown}`（当前 38/273/0）。前端 `LibraryPage`（`src/pages.tsx`）电视剧筛选栏新增「季状态」下拉：全部季状态 / 季缺失 (38) / 季完整 (273)，写入 URL `seasons=missing|complete`，副标题显示「季缺失 / 季完整」，清除筛选同步重置；`ItemCard` 对缺失季电视剧在封面左下角显示 `缺 N 季` 徽标（`.missing-season-badge`）。验证：接口 `action=tv&seasons=missing` 返回 total=38、38 条均带 missing_season_count；`seasons=complete` 返回 total=273；线上浏览器选择「季缺失 (38)」后 URL `#/tv?seasons=missing`、副标题「共 38 部电视剧 · 季缺失」、38 张卡片均显示 `缺 N 季` 徽标（如缺 6 季、缺 3 季、缺 10 季），控制台 0 报错；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。

- 2026-12-21 电视剧重选刮削时刷新缺失季：`handleItemRescrape` 每次获取 TMDB 电视剧详情都会用最新 `details.seasons` 整体替换 `expected_seasons_json`（不合并旧季列表，TMDB 新增/删除/取消的季会立即反映到缺失标记），即使只勾选评分/图片等非 `ids` 字段也会更新；仅当沿用原 TMDB ID 或本次勾选 `ids` 更新 TMDB ID 时写入，避免选择不同 TMDB 但未更新 ID 时误写季信息。本地 Node 24 夹具：旧预期 2 季 → 重选刮削后更新为 TMDB 最新 1 季；异 TMDB ID 且未勾选 `ids` 时保持原预期季不变；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。

- 2026-12-21 修复从筛选列表进入详情后返回丢失筛选条件：`ItemCard` 增加可选 `from` 参数，`LibraryPage` 打开详情卡片/搜索联想时把当前列表 URL（含 q/genre/year/org/seasons/sort/order/page 等参数）编码为 `?from=` 附带在详情链接上；`App.tsx` 将 `from` 传给电影/电视剧详情页；详情页校验 `from` 路径前缀（`/tv` 或 `/movies`）后作为「← 返回电视剧 / 返回电影」链接及删除后跳转地址，筛选条件与下拉选项恢复不变；详情页类型标签链接仍回基础列表并使用 `?genre=` 避免与 `from` 查询串冲突。验证：线上浏览器 `#/tv?seasons=missing` 38 张卡片 → 打开《我为喜剧狂》链接 `#/tv/tv_e425746695dd669d?from=%2Ftv%3Fseasons%3Dmissing` → 点击「← 返回电视剧」回到 `#/tv?seasons=missing`，下拉显示「季缺失 (38)」、38 张卡片与 38 个缺失徽标、副标题「共 38 部电视剧 · 季缺失」，控制台 0 报错；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。

- 2026-12-21 待整理分集按剧+季合并与批量刮削：`library.php action=pending` 为分集行补充 `tv_show_dir/tv_show_title/tv_show_year/tv_season/tv_season_dir/tv_season_ok_count/tv_group_mode(new_season|existing_season|episode)/tv_group_key/tv_group_count/tv_group_members`；同剧同季的待整理分集统一分组（不区分该季是否已有部分已入库分集）。前端 `PendingPage` 将同剧同季待整理分集合并为一行：标题「剧名 (年份) · 第 N 季」、meta「电视剧 · 待整理 X 集」、说明整季/本季缺少 NFO 并列出分集编号、路径为季目录、按钮为「刮削新季」（该季尚无已入库分集）或「刮削本季」（该季已有部分分集）；单集待整理行按钮改为「刮削本集」；分组操作成功后同时隐藏同组所有行并触发自动重扫。`ScrapeDialog` 根据模式显示标题/说明/确认按钮：`刮削新季` \| `刮削本季` \| `刮削本集`，明确整季/本季待整理集数与不修改已有分集/其他季/`tvshow.nfo`。引擎 `handleScrapeEpisodePending` case 3（已有季中缺失 NFO 分集）改为批量：一次请求 TMDB 季数据，找出本季目录中缺失/无效 NFO 的视频（含当前行），只对这些文件重命名/写 NFO/下载剧照，已有有效 NFO 的分集与其他季/`tvshow.nfo` 保持不变；返回 `handledEpisodes` 与条数说明。验证：本地 Node 24 夹具（TMDB 1399 第 3 季）：S03E01 已有有效 NFO 保持不变，S03E02/S03E03 两个待整理分集一次调用均重命名、写入正确中文标题 NFO 与剧照，`tvCase=3`、`handledEpisodes=2`；线上待整理接口《堕落街传奇》第 3 季 7 条（S03E02–E08，S03E01 已 ok）返回同组 `existing_season`、`tv_group_count=7`、members 2–8；线上浏览器待整理页合并为 1 行「堕落街传奇 (2017) · 第 3 季 · 待整理 7 集」按钮「刮削本季」，弹窗标题「刮削本季」、说明「仅整理第 3 季中待整理的 7 集（已有分集、其他季与 tvshow.nfo 保持不变）」、确认按钮「刮削本季并重命名」，控制台 0 报错（未提交刮削）；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。

- 2026-12-21 整理/刮削季时规范季目录名：`handleScrapeEpisodePending` case 3（已有季中缺失 NFO 分集批量处理）也执行季目录规范化：若季目录位于剧集根目录下且名称不是 `Season N`（如 `season3`），先检查目标目录冲突后重命名为 `Season N` 并记录 rename 步骤、同步更新该季下 `pending_items.source_path`，再对缺失/无效 NFO 的分集批量重命名/NFO/剧照；已有有效 NFO 的分集、其他季与 tvshow.nfo 保持不变。验证：本地 Node 24 夹具 `season3` 目录且 S03E01 已 ok、S03E02/E03 待整理：一次「刮削本季」后 `season3` 变为 `Season 3`，E01 文件/NFO 不变，E02/E03 均重命名并写入正确 NFO/剧照，`handledEpisodes=2`、`renamed=2`；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。

- 2026-12-21 电视剧详情页季目录规范命名矫正机制：`engine/seasonDirs.ts` 的 `normalize-season-dirs` 配置增加 `targets?: string[]`，仅处理指定电视剧目录（保持原有全局/合并/审计/定向刷新逻辑）；`public/api/seasons.php` `action=normalize` 支持可选 `itemId`（查询该电视剧 `folder_path` 并校验在电视剧根目录内，作为 `targets` 传入引擎）；`TvDetailPage`：季卡片副标题在目录非 `Season N` 时显示 `· 目录不规范`，选中该季的「季文件信息」季目录行显示 `命名不规范` 警告 pill 与 `规范为 Season N` 按钮（仅登录用户）；点击后先 `window.confirm` 确认，再 POST `seasons.php {action:'normalize', apply:true, itemId}`，成功后显示「已规范季目录：season3 → Season 3」等结果并 reload 当前详情。验证：本地 Node 24 引擎夹具两个剧目录：仅 targets 指定的 Show A `season1` → `Season 1`，未指定的 Show B `season2` 保持不变；线上接口 `action=normalize&apply:false&itemId=tv_3242ef3150a8ed6d` 返回 `showsChecked=1`、仅 `season3 → Season 3` 一项；线上浏览器《堕落街传奇》详情：顶部警告「季目录命名不规范：season3」、第 3 季卡片「8 集 · 目录不规范」、季文件信息显示「命名不规范」与「规范为 Season 3」按钮，点击弹出确认框（取消后真实目录仍为 season3，未改动），控制台 0 报错；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。

- 2026-12-21 电视剧页面默认排序改为更新时间：`LibraryPage` 默认排序按类型区分：电影仍为 `added`（加入时间），电视剧默认 `updated`（更新时间），排序下拉默认显示「按更新时间」、降序；URL 省略 `sort` 时电视剧按 `updated` 请求，选择其他排序或清除筛选时按电视剧默认值处理。验证：线上浏览器 `#/tv` 排序下拉为 `按更新时间`、按钮 `↓ 降序`，前 6 张卡片与接口 `sort=updated&order=desc` 顺序一致（堕落街传奇、乔治和曼迪的头婚生活、万神殿、黑镜、德国八三年、博斯：传承），控制台 0 报错；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。

- 2026-12-22 网站信息增加「副标题」与「网站介绍」并写入 HTML 源码：旧 `site_description`（显示在网站标题旁的介绍）迁移改名为副标题 `site_subtitle`；新增 `site_intro`（网站介绍，留空时回退副标题，上限 300 字符）。`bootstrap.php`：默认配置增 `site_subtitle`/`site_intro`，`load_settings()` 在旧 `site_description` 存在且无 `site_subtitle` 时自动迁移，`site_payload()` 返回 `title/subtitle/intro/footer`，`masked_settings()` 返回新字段；`settings.php` POST 接受 `site_subtitle`/`site_intro`（兼容旧 `site_description` 映射到副标题），保存后清理旧键。设置页「网站信息」：原「网站介绍」标签改为「副标题」（提示显示在网站标题旁），新增「网站介绍」textarea（提示写入 HTML meta description，留空沿用副标题）；`SiteInfo`/`SettingsInfo` 与 `App.tsx` 同步新字段，`brand-desc` 改用 `subtitle`，站点更新事件与运行时同步 `<title>`、`<meta name="description">`。动态首页入口：`public/index.php` 读取 SPA 壳 `app.html`，把 `site_payload()` 的标题与介绍按 HTML 转义后写入 `<title>`、`<meta name="description">`、`og:title`、`og:description`（保留 `application-name`、缓存头 `no-cache`）；`scripts/deploy.mjs` 部署时把 `index.html` 复制为 `app.html` 并删除静态 `index.html`，由 nginx 直接执行 `index.php`（实测纯 PHP 目录索引可用）。验证：本地 PHP 夹具注入转义（`&`、引号、`<tag>` 均正确转义）、旧 `site_description` 自动迁移为副标题并回退 meta description；线上部署后首页源码含 `<title>WP-Movie</title>` 与 `<meta name="description" content="我的本地影视资源库" />`；临时保存网站介绍后源码立即出现转义后的 `<meta name="description">` 与 `og:description`，清除后回退副标题；线上浏览器首页检查 title/brand/subtitle/metaDesc/ogDesc 正确、控制台 0 报错；`npm run build` 通过、`npm run verify` 37 项通过 / 0 失败。

- 2026-12-22 移动端分享图标与分享卡片：由现有 `favicon.png` 生成移动端图标资产：`favicon-16x16.png`、`favicon-32x32.png`、`icon-192.png`、`icon-512.png`、`icon-maskable-512.png`（全出血不透明底 + 68% 安全区图标）、`apple-touch-icon.png`（180×180 不透明底，避免 iOS 透明角变黑）、`share.png`（1200×630 深色背景 + 站点图标 + WP-Movie 标题与副标题分享卡片）；`index.html` 增加多尺寸 icon、apple-touch-icon、`manifest.php` 与明暗 `theme-color`。新增 `public/manifest.php`：动态读取网站设置输出 `application/manifest+json`（name/short_name/description/start_url/scope/display/theme_color 及 192/512/maskable 图标）。`public/index.php` 补充绝对地址分享元信息：`og:type/og:site_name/og:title/og:description/og:url/og:image(1200×630)/og:image:type/width/height/alt`、`twitter:card=summary_large_image/title/description/image`、`apple-mobile-web-app-*`；绝对 URL 由当前请求协议/Host/脚本目录动态拼接。`App.tsx` 站点信息变化时同步更新 description、og:title、og:site_name、og:description、twitter:title、twitter:description、apple-mobile-web-app-title。验证：本地确认 `apple-touch-icon.png`/`icon-*.png` 角落 alpha=255 全不透明、favicon 透明圆角保留；`npm run build` 通过；部署后 7 个应用图标/分享图 HTTP 200（image/png），`manifest.php` 返回 200 `application/manifest+json` 且名称/介绍/图标正确；线上首页源码含 `og:image` 绝对地址 `http://192.168.1.37/mediamanager/share.png`、`twitter:card=summary_large_image`、apple-touch-icon 与 manifest；线上浏览器检查全部 icon 链接、manifest 内容、og/twitter/description 正常，分享图请求 200 image/png，控制台 0 报错；`npm run verify` 37 项通过 / 0 失败。

- 2026-12-22 人物详情页关联影视卡片只显示主评分：`RatingPair` 新增 `mainOnly` 模式，按主评分规则（IMDb 优先，缺失回退 TMDB，再兼容旧 rating）只输出 `★ 分数`，不带 `IMDb`/`TMDB` 来源标签，悬停仍显示对应来源的评分人数；`PersonDetailPage` 的 `CreditCard` 使用 `<RatingPair item={item} compact mainOnly />`。电影/电视剧详情页与分集列表仍保留双评分显示不变。验证：线上《安东尼奥·班德拉斯》人物页（`p_70b558573351fdc9`）关联电影 6 张卡片均仅显示单个 `★ 分数`（如「夺宝奇兵5：命运转盘 2023 ★ 6.5 1080p 演员 · Renaldo」），卡片内无 `IMDb ★`/`TMDB ★` 标签、双评分卡片数 0，评分悬停 title 显示对应评分人数，控制台 0 报错；`npm run build` 通过、部署后 `npm run verify` 37 项通过 / 0 失败。

- 2026-12-22 电视剧主题曲支持从 Plex 主题曲库获取（保留手动直链与上传）：引擎 `manage.ts` `item_set_theme` 新增 `source=plex` 模式：优先读取 `items.tvdb_id`，缺失时用 TMDB `tv/{id}` 的 `external_ids.tvdb_id` 自动补全并回写数据库；请求 `https://tvthemes.plexapp.com/<tvdbId>.mp3`，校验 HTTP 状态与音频 Content-Type/文件头（避免 Cloudflare HTML 或错误页写入），沿用 `theme.<ext>` 原子写入、旧主题曲备份与审计；`ItemCtxRow` 增加 `tvdb_id` 查询；错误区分 `plex_no_theme`、`plex_blocked`、`download_failed`。`public/api/manage.php` 透传 `source` 字段。前端 `ThemeDownloadDialog` 新增「Plex 主题曲库」标签页，保留「链接下载」与「本地上传」；提示按 TVDB ID 获取、通常为 30 秒以内 MP3 及第三方接口可能无资源或被网络限制。验证：`php -l`、`npm run build` 通过；部署后 `npm run verify` 37 项通过 / 0 失败；线上接口调用 `item_set_theme` + `source=plex`（《怒呛人生》）正确解析 TVDB ID 并返回 `code=plex_blocked`（当前 Plex 服务对本站网络返回 HTTP 403 Cloudflare 拦截，未写入任何媒体文件）；当前 `tvthemes.plexapp.com` 在本地、浏览器与 NAS 均返回 403（2026-12 起 Plex 主题曲库限制外部访问），接口与错误提示已就绪，服务恢复或可访问时即可直接下载。

- 2026-12-22 电影/电视剧详情页评分来源改用图形标记：新增 `src/RatingLogos.tsx`，内联 IMDb（黄色圆角牌 + 黑色字标）与 TMDB（绿蓝渐变字标）两个 SVG 组件；`RatingPair` 新增 `withLogos` 属性，开启时用 `<ImdbLogo />` / `<TmdbLogo />` 替换 IMDb/TMDB 文字标签，仍保留 `★ 分数` 与悬停评分人数提示；`MovieDetailPage` 和 `TvDetailPage` 的主详情头部 `detail-meta` 使用 `<RatingPair item={it} withLogos />`，分集列表、人物页关联卡片及其他位置保持原样。样式新增 `.rating-with-logo`（inline-flex 居中、5px 间距）与 `.rating-logo`（高 24px 自适应宽）。验证：`npm run build` 通过；部署后 `npm run verify` 37 项通过 / 0 失败；线上浏览器检查电影《007：大战皇家赌场》与电视剧《1883》详情页，各显示 2 个 SVG 标记（IMDb 37×24、TMDB 41×24），评分区域不再出现 IMDb/TMDB 文字，悬停 title 仍为对应评分人数（如 728,722 / 11,215），控制台 0 报错。

- 2026-12-22 电视剧详情页「主题曲」文案更名为「背景音乐」：`DetailShared.tsx` `ThemeRow` 的 `<dt>` 改为「背景音乐」，播放/停止 aria-label、错误提示（无法播放/加载失败）与下载按钮 title 同步改为背景音乐；`ManageDialogs.tsx` `ThemeDownloadDialog` 标题改为「设置背景音乐」，成功提示、按钮文案与说明中的通用「主题曲」改为「背景音乐」，保留 Plex 主题曲库服务名称与 `theme.*` 文件说明。验证：`npm run build` 通过；部署后 `npm run verify` 37 项通过 / 0 失败；线上浏览器检查电视剧 `tv_22bf02811685100c` 详情页键值列表显示「背景音乐」且不再出现旧文案，控制台 0 报错。

- 2026-12-22 放宽电视剧季目录命名识别规则：新增引擎 `engine/seasonDir.ts` 与前端 `src/seasonDir.ts` 统一 `parseSeasonDirName`，`engine/scan.ts`、`engine/manage.ts`、`engine/seasonDirs.ts`、`public/api/library.php`（待整理分组）、`src/ManageDialogs.tsx` 全部复用/对齐新规则。除原有 `Season N` / `S0N` 外，现可识别：带前后缀的发布名（如 `Tin.Star.S03`、`No.Mans.Land.S02`、`Show.S03.1080p`、`Season 3 (2026)`、`Season 3 - 副标题`）、点/下划线/连字符分隔（`Season.3`、`season_3`）、中文（`第3季`、`第三季`、`第十一季`、`第 21 季`）以及 `Specials`/`Special`（季号 0）；同一名称出现多个不同季号（如 `S01-S03`）或非季目录（`Extras`、`BDMV`、`ShowS03`、`S03E01`）仍不识别。增量扫描指纹同样按新规则归类季目录。验证：解析用例 23 项全部通过；`npm run build`、`php -l public/api/library.php` 通过；部署后 `npm run verify` 37 项通过 / 0 失败；触发线上增量扫描后原先未被发现的两个目录被识别，`双面警长 (2017)/Tin.Star.S03` 生成 6 集、`无丁之地 (2020)/No.Mans.Land.S02` 生成 8 集待整理项（共 14 项，剧集名与季号正确），未改动媒体文件；浏览器检查控制台 0 报错。

- 2026-12-25 电视剧详情页「详情」改为「文件详情」并新增「删除当前季」：`TvDetailPage.tsx` 季信息统计行 `.season-meta-stats` 右侧新增 `.season-meta-actions`，季目录文件树按钮文案由「详情」改为「文件详情」（`aria-label/title` 仍为「查看季目录文件树」）；新增管理员按钮「删除当前季」（`.btn.small.danger-outline.season-delete-btn`），打开 `SeasonDeleteDialog`（`ManageDialogs.tsx`，仿 `ItemDeleteDialog`）：GET `manage.php?action=season_delete_info` 展示目录、文件数/大小、分集/视频信息缓存/搜索索引清理范围与危险提示，输入季目录名强确认后 POST `manage.php` `action=item_delete_season`，成功后提示并清除当前选中季、刷新详情。引擎 `manage.ts` 新增 `handleSeasonDeleteInfo`/`handleItemDeleteSeason` 及 `resolveSeasonDeleteTarget`：仅允许电视剧根目录下顶层剧集、唯一且名称可识别为该季的单段季目录、`realpath` 位于该剧目录内且非符号链接，当前季散落根目录分集/多目录/存在其他索引条目/剧集内分集视频不在季目录内均拒绝；删除写 `operations(type=manual-delete-season)` + `addStep(delete)` 并 `fs.rm(递归, force:false)`，同一 SQLite 事务清理 `episode_media`、`search_fts`、`episodes`、该季目录下 `pending_items`，同步 `items.episode_count/season_count/episode_pending/extra_json.seasons`，保留电视剧条目、其他季、`tvshow.nfo` 与剧集根目录文件；返回 `sourcePath=剧集目录` 由 `manage.php` 触发定向 refresh（保留 `expected_seasons_json` 作为缺失季）。`public/api/manage.php` 注册 GET `season_delete_info` 与 POST `item_delete_season`（`$getActions`/`$postActions`/`$isItemAction`/refresh 列表/参数透传），`public/api/logs.php` 新增标签「人工删除电视剧季」；`src/types.ts` 增加 `SeasonDeleteInfoData` 与 `ManageResult` 字段；`src/styles.css` 调整按钮布局去固定宽度。验证：本地 Node 26 引擎夹具（成功删除季目录与 DB 行/episode_media/FTS/pending/审计、错误确认拒绝、无效季号 `bad_season`、不存在季 `not_found`、删除最后一季保留剧集条目、根目录散落分集 `loose_episodes` 拒绝）通过；本地 PHP 7.4 + 真实引擎集成（未登录 401、登录+CSRF、GET/POST 动作、错误确认 `confirm_mismatch`、删除后 library 剩余分集与计数、logs 新标签）通过；`php -l` 与 `npm run build`（含 `tsc --noEmit`）通过；`node scripts/deploy.mjs` 部署成功；`npm run verify` 因线上管理员登录密码已非默认 `mediamanager` 登录失败（仅 6 项通过/1 项登录失败，经用户确认跳过在线 verify）；线上浏览器实测 `#/tv/tv_2215561d1867d6d3`：右侧按钮为「文件详情」「删除当前季」，点击「文件详情」打开季目录文件树，点击「删除当前季」弹出危险提示与季目录统计、未输入/错误匹配时提交按钮禁用、输入正确目录名后启用「永久删除第 1 季」、取消关闭弹窗，未执行真实删除，控制台 0 报错。

- 2026-12-25 设置页 IMDb 评分统计表述更准确：`public/api/imdb.php` `imdb_summary` 新增 `no_rating`（已查询但 OMDb 未找到或无 IMDb 评分的条目：`imdb_rating IS NULL AND imdb_checked_at IS NOT NULL`，分集仅统计有季集号的条目）与分集 `ineligible`（缺少季号或集号、不参与同步的条目数），保留 `total/imdb/tmdb/pending`（`pending` 仍为从未查询过的条目）；`src/types.ts` `ImdbCountsGroup` 同步新增字段。`SettingsPage` IMDb 面板每行改为「共 N · IMDb 已评分 · TMDB 已评分 · 已查无 IMDb 评分 · 待同步（未查询）」，并新增说明文字：已查无 IMDb 评分不计入待同步，如需重试请勾选「强制刷新已有 IMDb 评分」；上次同步结果中的「未找到」改为「未找到/无评分」、「剩余待同步」改为「剩余待同步（未查询）」。验证：`php -l public/api/imdb.php`、`npm run build` 通过；部署后线上 `imdb.php?action=summary` 返回 `movies{total:2195,imdb:2188,tmdb:2190,no_rating:6,pending:1}`、`tv{total:307,imdb:301,tmdb:266,no_rating:6,pending:0}`、`episodes{total:10175,imdb:4271,tmdb:8164,no_rating:1006,pending:4898,ineligible:0}`；浏览器刷新设置页显示上述准确统计与说明文字、上次同步文案同步更新，控制台 0 报错；线上管理员密码非默认，在线 `npm run verify` 经用户确认跳过。

- 2026-12-26 电影/电视剧详情页文件信息路径改为相对媒体根目录显示（隐藏电影 / 电视剧根）：`public/api/bootstrap.php` 新增 `media_root_for_kind($kind)` 与 `media_display_rel($path, $kind)`（按 `roots.movie` / `roots.tv` 去掉媒体根前缀并统一 `/` 分隔，根目录本身返回空，不在根内或未配置根时回退规范化的原路径）；`public/api/library.php` `action=item` 输出前将 `folder_path`、`video_path`、`nfo_path`、`theme_path` 转为相对路径（`item_media_info` 等读取 NFO 的逻辑仍先使用绝对路径），`action=tree` 查询补充 `type` 且 `folder_path` 返回相对路径（含 `dir` 季目录），`action=nfo` 补充 `type` 且 `path` 返回相对路径。前端无需改动：电影/电视剧详情页「目录 / 视频 / NFO / 背景音乐」行、季目录行、目录内文件弹窗副标题、NFO 文件内容弹窗副标题自动显示相对根目录路径（如 `无丁之地 (2020)/Season 1`、`无丁之地 (2020)/tvshow.nfo`）。验证：`php -l` 两个文件通过；`npm run build` 通过；`node scripts/deploy.mjs` 部署成功；线上接口未登录 `library.php?action=item` 返回电影 `folder_path=克里夫·布斯的惊险再冒险 (2026)`、`video_path/nfo_path` 均无 `/volume1/电影` 前缀，电视剧 `folder_path=无丁之地 (2020)`、`nfo_path=无丁之地 (2020)/tvshow.nfo`；登录后 `action=nfo` 返回 `无丁之地 (2020)/tvshow.nfo`、`action=tree` 返回 `无丁之地 (2020)`；线上浏览器硬刷新验证电影详情「目录 / 视频 / NFO」与目录内文件弹窗副标题、电视剧详情「目录 / NFO」与季目录 `无丁之地 (2020)/Season 1` 及文件详情弹窗副标题均为相对路径，控制台 0 报错；`npm run verify` 因线上管理员密码非默认登录失败（6 项通过 / 1 项登录失败，其余接口检查跳过）。

- 2026-12-26 网站图标与移动端分享图改为四方形、四角无圆弧：以原圆角图标为基础重建完整方形渐变底（去除四角圆弧接缝），重新生成 public/icon-512.png、icon-192.png、pple-touch-icon.png（180）、icon-maskable-512.png（去除内层圆角容器，保留居中标志与安全区）、avicon.png（256）、avicon-16x16.png、avicon-32x32.png，并将 public/share.png（og:image / 	witter:image，1200×630）左侧图标替换为方形版本；全部 PNG 四角不透明（alpha=255）、无圆角透明边，index.html 与 manifest.php 引用路径不变。验证：
pm run build 通过；
ode scripts/deploy.mjs 部署成功；线上拉取 share.png 与各 icon 尺寸/四角 alpha 均为 255，页面 og:image/	witter:image 与图标 link 正常；
pm run verify 6 项通过 / 1 项登录失败（线上管理员密码非默认）；浏览器刷新首页控制台 0 报错。

- 2026-12-27 待整理支持多选电影/电视剧批量刮削：`src/pages.tsx` 为待整理电影/电视剧目录行与合并后的电视剧季组行增加勾选列（`isBatchScrapeRow` 仅 `kind=dir` 且 `guessed_type=movie|tv`，以及季组行，不含 `missing` 与单片分集行），支持全选/取消全选/不确定态与批量工具栏；筛选条件变化自动清理失效选择。`src/ManageDialogs.tsx` 新增 `BatchScrapeDialog`：打开后以最多 3 路并发逐项调用 `manage.php?action=tmdb_search` 预取 TMDB 候选（查询词对齐 `ScrapeDialog`：电影/电视剧取标题、分集季组优先 `show_hint`/季或上级目录名/`title`，年份取 `year`），预览中可逐项取消参与或改选候选；默认选中 API 排序第一且未入库的候选，`candidateInLibrary` 同时检查 `in_library === true` 与 `existing_items.length > 0`，已入库候选默认不勾选并提示，无候选项标为未找到并跳过。确认后按序串行 `POST manage.php {action:'scrape_rename', id, tmdbId}`，不传 `allowExisting`，后端 `already_in_library` 作为失败项展示并保留；成功后复用 `handledIds` 隐藏该项及同季组成员，全部完成后调用 `onManaged(message)` 刷新列表，失败项保留。运行中 `Modal` 新增 `closeDisabled` 禁用 Escape/遮罩/关闭按钮与操作控件，弹窗显示进度条、成功/失败/跳过统计及逐项结果。`src/styles.css` 增加勾选列/选中态/批量工具栏/批量弹窗与移动端适配样式。验证：本地 mock API + 内置浏览器（只读模拟，不触碰真实媒体）完成全选 5 项、预览（已入库默认不勾选、改选另一候选后自动勾选、无候选显示未找到并跳过）、串行 POST 顺序与载荷（无 `allowExisting`）、运行中关闭按钮与提交按钮禁用、部分失败（成功 3/失败 1/跳过 1）与电视剧季组成功后同组两项一并隐藏、关闭后刷新列表与提示；控制台无非图标错误；`npm run build` 与 `node scripts/deploy.mjs` 通过；线上 `npm run verify` 因管理员密码已非默认仅 6 项通过 / 1 项登录失败（沿用前例跳过在线 verify，未执行真实线上批量刮削）。

---

## 60. 客户端支撑迭代：用户/API Key/Bearer 与平台自有播放服务（2026-12-28）

需求：`F:\Project\wp-client\docs\platform-tasks\myMediaManager-update.md` v1.1；客户端接入文档：`docs/client-api.md`。目标为纯 Go 客户端提供 Bearer API Key 资料访问与完全脱离 Jellyfin 的平台自有视频播放服务，同时不破坏现有网页、资料库数据与管理功能。

### 60.1 用户体系与登录迁移
- 数据库 migration 13（engine/db.ts 与 PHP bootstrap 双端幂等补建）新增 `users` 表：id、username（唯一、大小写不敏感索引）、display_name、password_hash、role（`admin`/`member`）、disabled、created_at、updated_at、last_login_at。
- 迁移前通过 SQLite `VACUUM INTO` 自动备份到 `<data>/backups/db/app-pre-client-YYYYMMDD-HHMMSS.db`；`users` 为空时以原 `settings.php.password_hash` 插入初始管理员 `admin`（原密码继续可用），保留旧 `settings.php` 与全部旧数据。
- `auth.php` 登录改为用户名（默认 `admin`，兼容只传 password）+ 密码；成功写入 `mm_user_id`，返回 user 信息与 CSRF；登录失败/接口鉴权失败使用文件滑动窗口限流 + 250–300ms 固定延迟。
- 旧 `mm_auth` 会话自动绑定 admin；每次请求校验用户仍存在且未禁用，禁用用户后其网页会话与所有 API Key 立即失效。管理员不能禁用/删除自己；禁用/降级/删除时强制至少保留一个可用管理员。
- `users.php`（仅管理员网页会话）：用户列表（含 Key 计数）、新增用户、编辑显示名/角色、禁用/启用（同时禁用其 Key）、重置密码、删除用户（校验保留管理员/非本人）；`account.php`（任意网页登录用户）：查看/创建/禁用/启用/撤销自己的 API Key、修改自己的密码。设置页「安全访问」改密码同步更新当前用户与旧 `settings.php` 哈希。
- 前端：登录页新增用户名输入；`App.tsx` 按角色控制导航（成员仅浏览与「账号」页，管理员显示扫描/待整理/设置）；新增 `AccountPage.tsx`、`UsersTab.tsx`（设置 → 用户）及样式；禁用用户/API Key、重置密码等全部显式操作 + 确认/提示。

### 60.2 API Key 管理与 Bearer 鉴权
- migration 13 新增 `api_keys` 表：id、user_id、name、prefix（`mm_`+8 位）、suffix（末 4 位）、key_hash（SHA-256）、scopes（JSON）、expires_at、created_at、last_used_at、revoked_at、disabled。明文 `mm_` + 32 字节 base64url 仅创建成功时返回一次，数据库/列表/日志均无明文；`last_used_at` 60s 节流更新；创建/撤销/禁用/启用及用户操作写入 `operations`/`operation_steps` 审计（无明文），`logs.php` 增加中文标签。
- Scope：`catalog:read`、`playback:play`；非法或空 Scope 拒绝（`bad_scope`）。创建/撤销/禁用可设过期时间（UTC ISO），过期时间必须晚于当前时间。
- `bootstrap.php` 在入口统一解析 `Authorization: Bearer`（只读请求头，不读 URL/Cookie）；校验 key_hash、撤销、禁用、过期、所属用户禁用；失败返回稳定错误码 `invalid_api_key`/`key_expired`/`key_revoked`/`key_disabled`/`user_disabled`，不降级游客或 Cookie；失败限流（20 次/60s/IP，429 `too_many_attempts`）。已实测 NAS Web Station 转发 `Authorization` 请求头（`$_SERVER['HTTP_AUTHORIZATION']` 与 `getallheaders()` 均可见）。
- 公开资料接口（`library.php` 公开 action、`search.php`、`image.php`、`avatar.php`、`theme.php`、`collections.php` list/detail）保持游客可访问，带有效 Bearer 时校验 `catalog:read`；带无效 Bearer 一律 401。`viewer_is_authenticated()` 让 catalog Key 获得与登录浏览者一致的完整资料字段（stats/item 等）。
- 管理/写接口 `require_auth()` 仅接受管理员网页会话：任何 Bearer（包括管理员用户创建的 Key）返回 403 `api_key_not_allowed`；成员会话访问返回 403 `admin_required`；未登录保持 401；Cookie 写操作保持 CSRF 校验；Bearer 播放写请求不要求 CSRF。
- 新增 `client.php` 身份与能力接口：返回用户、Key 名称与实际 Scope、平台版本 `0.2.0`、`playbackModes:["direct","remux","transcode"]`、`hls:true`、`subtitles`（当前 `none`，见 60.4）、`subtitleDelivery`、`imageSubtitleBurnIn:false`、`audioTrackSelection:true`、`defaultAudioTrack:"first"`、并发/分辨率/编解码/FFmpeg 能力摘要。
- NAS nginx Web Station 全局 `error_page` 会替换 4xx/5xx 响应体为 HTML；`client.php` 与 `playback.php` 控制动作（start/stop/status）采用平台现有包装（HTTP 200 + `ok:false` + 稳定 `code` + `httpStatus`）保证错误码可达；公开/管理接口保留真实 401/403 状态；直连/HLS 资源流保留真实 200/206/416/404/410/503。该约定已写入 `docs/client-api.md`。

### 60.3 媒体探测缓存与 FFmpeg 能力
- 新增 `engine/mediaProbe.ts` 与引擎命令 `media-probe`：使用 NAS FFmpeg `-i` 实际解析媒体（NAS 无 ffprobe，自动回退 FFmpeg 解析），缓存到 migration 14 `media_probe` 表：时长、容器、视频编码/profile/level/像素格式/位深/HDR 类型与色彩信息、音轨列表（编码/profile/声道/布局/语言/标题/默认/码率）、字幕（同目录外挂 `.srt/.ass/.ssa/.vtt/.sub/.idx/.sup` 与内嵌字幕流，含语言/强制/图片标记）。缓存键 `(media_kind, media_id)`，比对文件 realpath/size/mtime 自动重探测；外挂字幕每次列表重扫；全量扫描 `invalidateAllMediaProbe`、定向刷新按受影响目录 `invalidateMediaProbeUnderDir` 失效缓存。探测只读媒体，不写媒体目录/NFO。
- PHP `playback_ffmpeg_capabilities()` 自动按候选顺序检测可执行 FFmpeg（配置 `ffmpeg_bin` 优先，其次 `/volume1/@appstore/CodecPack/pack/bin/ffmpeg41`、`/usr/local/bin/ffmpeg`、`/usr/bin/ffmpeg`），检测 `-version`、H.264 编码器（libx264）、AAC 编码器、HLS 复用器、`subtitles`/`ass` 滤镜与音频解码器清单，结果缓存 10 分钟按配置路径失效。实测本 NAS 选中 CodecPack `ffmpeg41`（4.1.9）：H.264/AAC/HLS/AC3/AAC 解码可用，无 libass 字幕滤镜，无 EAC3/DTS/TrueHD 解码器；缺失所选音轨解码器时启动返回 `unsupported_media` 明确错误。
- `health.php` 公开只读摘要输出 FFmpeg 可执行/编码器/HLS/字幕、播放工作进程、临时目录可写、并发上限、活动会话/转码数与分片占用（不暴露服务器绝对路径）；`probe.php` 管理员部署探测新增 `playback` 分组 8 项（FFmpeg、H.264、AAC、HLS、字幕滤镜 warn、工作进程、临时目录、会话与并发）。

### 60.4 平台自有播放服务（PHP 控制面 + Node 26 工作进程 + FFmpeg）
- 新增 `public/api/playback_lib.php`（控制面核心）与 `public/api/playback.php`（Bearer `playback:play` 接口）：`POST start`、`GET|HEAD stream`、`GET|HEAD hls`（含 playlist/segment 别名）、`GET status`、`POST stop`。响应不暴露本地绝对路径/FFmpeg 命令/临时目录；`playback_lib.php` 直接访问 404。
- 启动流程：校验 `itemId`（电影）或 `episodeId`（单集）→ 校验真实文件在媒体根内且未缺失 → 探测缓存 → 解析音轨（默认第 0 条，可指定）与字幕 → 决定模式：
  - `direct`：`mp4/m4v/mov` + 视频 H.264 8-bit yuv420p + 音频 AAC-LC 单/双声道（或无声）+ 未选非首音轨/字幕；会话仅保存元数据，`stream` 支持无 Cookie Bearer GET/HEAD、单段 Range（206/416）、`Accept-Ranges`、`Content-Length`、`Content-Range`、`Last-Modified`、正确 Content-Type；流式输出前释放 PHP 会话锁并每 2s 刷新活动时间，断开即停止读取。
  - `remux`：视频 H.264 8-bit 但容器/音频不兼容或选择了非首音轨；FFmpeg `-c:v copy`，音频 `-c:a aac -profile:a aac_low -ac 2 -ar 48000`；HLS 输出。
  - `transcode`：HEVC、10-bit、不兼容视频或（若 FFmpeg 支持）字幕烧录；`libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -profile:v high`，`scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2`（默认 ≤1080p、保持比例、偶数尺寸），多声道自动下混 AAC-LC 立体声；源无音轨 `-an`；文本字幕仅在完整转码且能力支持时通过 `subtitles`/`ass` 滤镜烧录（外挂字幕复制到会话目录安全文件名；图片字幕/当前无滤镜环境返回 `subtitle_unsupported`）。
- HLS：固定 MPEG-TS 分片（`seg_%05d.ts`，`-hls_time` 默认 4s，EVENT 列表，`-re` 按实时节奏生成，`-ss` 从请求起始毫秒定位）；FFmpeg 在会话目录内以相对文件名运行，PHP 返回 `index.m3u8` 时再次规范化仅保留相对分片 basename；分片接口仅允许 `index.m3u8` 与 `seg_\d{5}\.ts`，校验会话归属/有效/临时目录 realpath 前缀，过期或空闲自动回收。
- 新增 `engine/playbackWorker.ts` 与引擎命令 `playback-worker`：PHP 写入会话目录 `session.json`/`config.json` 后通过 `nohup ... &`（POSIX）/后台方式启动 Node 26 工作进程；工作进程启动 FFmpeg，原子写 `state.json`（状态、pid、ffmpegPid、分片数、plan/输出探测、错误码），支持 `SIGTERM/SIGINT` 杀子进程并清理，监控空闲超时/会话 TTL/单会话分片上限/首个分片产出后调用 FFmpeg 探测输出编码（`output` 供状态与自检，不暴露路径），失败时记录脱敏错误。PHP `playback_cleanup_sessions()` 在 start/health/probe 等调用时回收过期/空闲/孤儿会话与进程、执行全局分片上限淘汰。
- 会话管理：`data/playback/sessions/<32hex>/` 位于站点根之外；随机 32 位十六进制会话 ID；会话绑定 `userId`，流/HLS/状态/停止均校验归属（他人会话按 `session_expired` 拒绝）；默认并发 `remux/transcode` 上限 2（超限 `playback_busy` / httpStatus 409），空闲超时 120s，TTL 7200s，单会话 2048MB/全局 4096MB；`stop` 终止工作进程与 FFmpeg、删除临时目录且重复停止幂等；直连与 HLS 均支持从起始毫秒新建会话实现拖动。
- 脱离 Jellyfin：`playback.php`/`playback_lib.php`/`playbackWorker.ts`/`video.php` 无任何 Jellyfin 读取/调用/配置引用（自检源码检查 + 注释已移除该词）；失败不回退外部媒体服务。网页 `video.php` 重写为 Cookie 管理员会话本地播放：浏览器兼容格式直接 Range 输出，其余使用检测到的 NAS FFmpeg 本机转码渐进 MP4（H.264/AAC），不再依赖 Jellyfin。
- 实测真实样本（线上 NAS，Bearer Key）：direct `mv_77adaa0ce92e52ed`（牯岭街少年杀人事件 MP4 H264 720p AAC 2.0）HEAD 200 video/mp4、Range 206 1024 字节、越界 Range 416；remux `mv_6d46cf3cca53d2fc`（将军号 MKV H264+AC3）playlist 相对 `seg_00000.ts`、分片 video/mp2t，FFmpeg 输出探测 mpegts/h264/yuv420p 8-bit/AAC LC 2ch、plan.video=copy；transcode `mv_93ac26ce8855a60d`（平原上的夏洛克 2160p HEVC AAC）输出 H.264 High yuv420p 8-bit 1920×804 ≤1080p + AAC LC 2ch；单集 `episodeId` 启动 direct 正常；空闲超时 2s 后 3.5s 状态 `session_expired`、临时目录清理；并发 2 个 remux 会话时第 3 个返回 `playback_busy`，停止后可重新启动；重复停止幂等；旧网页 `video.php` 直连 HEAD/Range 与 AC3 MKV 本机转码（video/mp4 流）正常。EAC3/DTS/TrueHD 因 NAS FFmpeg 无解码器在启动阶段返回 `unsupported_media`。
- **2026-12-28 FFmpeg 升级与字幕烧录**：NAS 升级到 `/usr/local/bin/ffmpeg7`（FFmpeg 7.1.5，含 libx264/libfdk-aac/libass，EAC3/DCA/TrueHD 解码器）；远端 `settings.php` 配置 `ffmpeg_bin` 指向该路径（原 settings 备份到 `data/backups/settings-pre-ffmpeg7-20261228-164159.php`）。`health.php` 显示 `ffmpeg7/7.1.5/h264/aac/hls/subtitles:true`，`probe.php` 字幕滤镜转 pass；实测 2160p HEVC Main10 HDR10 + EAC3 5.1 样本《北极熊》转码输出 H.264 High yuv420p 8-bit 1920×1080 + AAC LC 2ch；外挂 SRT 字幕样本选择 `ext-0` 进入 transcode + `burn-in`，首个分片正常生成并输出 1280×720 H.264 + AAC 2ch。修复非 UTF-8 字幕（GBK/GB18030/UTF-16 BOM）烧录失败：创建会话时将外挂文本字幕自动转 UTF-8 再写入会话目录供 libass 使用。升级后线上 `verify` 仍 **81 项通过 / 0 失败**（临时管理员已清理）。
- 自检：`scripts/verify-deploy.mjs` 扩展至 **81 项**：原网页/公开/登录/CSRF/管理/data 保护检查 + 用户管理（成员创建/改密/登录/成员不能访问管理员/不能禁用自己/临时管理员）+ API Key 创建一次明文/非法 Scope/列表无明文/日志无明文/过期/撤销/禁用 + 身份能力接口 + catalog/playback Scope 与 401/403 矩阵 + 管理员接口拒绝管理员 Key + 禁用用户即时失效 + direct/remux/transcode 真实样本与 HLS 输出探测 + 会话停止/幂等/空闲超时/并发上限/释放 + 单集/起始位置/无效条目/无效字幕轨错误码 + health/probe 播放诊断 + 播放模块 Jellyfin 引用检查。使用临时管理员与临时成员在线上执行 `verify` 得到 **81 项通过 / 0 失败**（临时用户与 Key 已清理；线上 `admin` 原密码保持不变，`npm run verify` 默认凭据仍因管理员已改非默认密码需传入 `MM_ADMIN_PASSWORD`）。`npm run build`、`php -l`、`node scripts/deploy.mjs` 通过。

---

## 61. 个人影视喜欢与播放进度 API（2026-12-30）

- API Key Scope 新增 `personal:read` / `personal:write`，账号页可单独配置；`client.php` 的 Key Scope 列表会随 Scope 配置返回。
- `public/api/favorite.php` 按当前用户读写电影/电视剧喜欢状态，支持 list/status 与幂等 liked true/false；`user_media_favorites` 以 `(user_id, media_kind, media_id)` 为主键。`public/api/progress.php` 的 list/get 要求 `personal:read`，upsert/finished 清理要求 `personal:write`。
- 网页会话绑定当前 `users.id`，写请求继续校验 CSRF；Bearer 绑定 Key 的 `user_id`。同一账号的两种认证方式共享喜欢和进度；PHP PDO 开启 SQLite 外键，用户删除时级联清理个人数据。
- migration 15 在 PHP bootstrap 与 Node `engine/db.ts` 中保持一致，并在建表前执行 app.db 一致快照备份。进度响应保留原有列表字段，兼容已有客户端。
- 客户端契约见 `docs/client-api.md` §4。线上验证：`npm run build` / deploy 成功，`npm run verify` **84 项通过 / 0 失败**（既有 FTS5 PHP warn 1）；临时账号和测试数据均已清理；账号页显示两个 personal Scope，浏览器控制台 0 错误。
- 现有 API Key 权限修改（2026-12-30）：`bootstrap.php` 新增 `api_key_update_scopes()`（校验 Scope 白名单、拒绝已撤销 Key、写 `auth-key-update-scopes` 审计且不含明文）；`users.php` 与 `account.php` 新增 `key_update_scopes` 动作，账号接口仅允许修改本人的 Key。账号页「我的」与设置 → 用户 API Key 表格新增「修改权限」行内编辑（复用 Scope 勾选项，支持展开/取消/保存），管理员修改与成员自助修改均即时生效。`scripts/verify-deploy.mjs` 增加管理员修改权限即时生效、成员自助修改/不能改他人 Key/非法 Scope 被拒检查，线上 **84 项通过 / 0 失败**；浏览器只读检查展开/取消编辑器正常、控制台 0 报错。Scope 中文说明折叠到 `i` 信息标识符（`title` / `aria-label` 悬停显示），创建表单与行内编辑器仅显示 Scope 代码。
- 我的页面与详情页喜欢（2026-12-30）：`AccountPage.tsx` 的「我的」页面增加「账号设置 / 我的喜欢」切换页；「我的喜欢」并行调用 `favorite.php?action=list` 与 `progress.php?action=list`，分别展示“播放进度未完成”（封面、剧集、进度条、百分比、已看/总时长、更新时间）和“我喜欢的影视”海报网格，卡片可跳转详情页。`FavoriteButton.tsx` 接入电影与电视剧详情页 `detail-hero` 同人画背景右下角（绝对定位，支持加载状态、`aria-pressed`、错误提示与点击切换喜欢/取消喜欢）。`npm run build` / deploy 通过，线上 verify **84 项通过 / 0 失败**；浏览器检查切换页与两列表、电影/电视剧详情按钮位置（右下角）、喜欢/取消喜欢切换及「我的喜欢」列表联动正常，控制台无应用报错。

---

## 62. 界面国际化（简体中文 / 繁體中文 / English，2026-12-31）

- 新增 `src/i18n.tsx`：`LocaleProvider` + `useI18n()` + 全局 `tr()`。文案以简体中文源串为键（`zh-CN` 为恒等映射，默认语言）；`zh-TW` 由短语映射 + 简繁字形表转换，`en` 由 `src/locales-en*.ts` 词典（A–E 分片 + 核心覆盖）按源串查表，支持 `{0}` 占位插值。语言偏好存浏览器 `localStorage["mm_locale"]`（与既有主题偏好 `mm_theme` 一致），切换立即生效、跨标签页同步，并同步 `document.documentElement.lang`（`index.html` 内联脚本首屏预置，避免闪烁）；游客在登录页亦生效。日期数字格式跟随当前语言。
- 设置页在「基本」之后新增「外观」标签页：语言下拉（简体中文 / 繁體中文 / English，选项始终显示原生名称）与当前语言提示、示例文案。设置页标签顺序现为：基本 / 外观 / 规则 / 类型 / 数据库 / 日志 / 用户 / 部署探测。
- 前端全部可见文案已迁移为 `tr()` 调用（共 1427 条源串，英文词典覆盖率 1427/1427）；模块级常量（状态/类型/排序等标签表）保留简体键并在渲染处调用 `tr()`，切换语言时随渲染更新。`switch`/`value` 等程序逻辑值、后端返回的错误/日志文本、数据库媒体标题不在翻译范围内；`src/seasonDir.ts` 的中文解析逻辑保持不变。
- 验证：`npm run typecheck` / `npm run build` 通过；语言切换逻辑本地实测（`translateWith` 三语言输出正确）。2026-12-31 NAS 恢复后已重新部署：浏览器实测设置 → 外观切换 English（导航/标签全英文）与繁體中文（主頁/電影/資料庫）均立即生效，恢复简体中文后控制台 0 报错；临时管理员登录执行 `npm run verify` 结果 **84 项通过 / 0 失败**（含 1 个既有 FTS5 warn），临时管理员与诊断 Key 已清理。过程中发现 verify「过期 API Key」用例原 1.5 秒窗口在 NAS 繁忙时会因创建请求本身耗时而竞态失败（`bad_expiry`），已将窗口放宽为 6 秒（等待 7.5 秒，`scripts/verify-deploy.mjs`）。

---

## 63. 设置页基本调整与多目录配置（2026-12-31）

- 设置 → 基本：移除「安全访问」卡片（与「我的 → 账号设置」中修改密码重复）；网站信息改为两列布局——网站标题与副标题均为单行 `input` 并列，网站介绍与底部说明两个 `textarea` 并列。
- 在「连接设置」前新增「目录设置」卡片：电影目录、电视剧目录两组可增删的路径列表（每类至少保留 1 个、最多 20 个，首项为主目录），保存调用 `POST settings.php { media_roots: { movie: [], tv: [] } }`。
- 后端新增 `settings.media_roots`（默认取 `roots`，加载时经 `media_roots_normalize` 归一化并同步首项回 `roots`）；`media_roots_for_kind()` / `media_roots()` / `media_display_rel()` / `image.php` / `seasons.php` / `probe.php` 均按全部目录处理（探测项按目录编号生成 `php_root_<kind>_<idx>`）。
- 引擎：`ScanConfig` / `RefreshConfig` / `ManageConfig` / `NormalizeSeasonDirsConfig` 新增 `mediaRoots`；`scan.ts` 遍历全部电影/电视剧根目录（目录项带 root，创建时间按根分组）、`classifyMediaPath` / `allRootsFor` 支持多根；`manage.ts` 用 `allRootPaths` / `findTvRootFor` 做路径校验与单集所属剧定位；`seasonDirs.ts` 支持多电视剧根目录并透传 `mediaRoots` 刷新。PHP 的 `scan.php` / `manage.php` / `seasons.php` / `probe.php` 向引擎传递 `media_roots`。
- 验证：`npm run typecheck`、`php -l` 通过；本地临时夹具（两个电影根 + 两个电视剧根）扫描确认 4 个目录均被识别入 pending；部署后浏览器实测基本页布局（标题/副标题同行单行输入、介绍/底部说明并列、无安全访问）、目录设置新增/保存/删除并恢复原配置，控制台 0 报错；临时管理员 `npm run verify` **84 项通过 / 0 失败**，临时账号已清理。

---

## 64. 仓库文档与 About（2026-12-31）

- 新增根目录 `README.md`（GitHub 标准结构）：项目简介、功能特性（媒体库管理 / 扫描刮削 / 平台播放与客户端 API / 多语言与主题）、技术架构图、目录结构、快速开始（环境要求、本地开发、构建、部署参数、verify 说明）、配置说明、安全设计与文档链接。
- GitHub 私有仓库 `wp1998/myMediaManager` 补充 About：中文描述与 topics（media-manager、tmdb、nfo、jellyfin、nas、synology、react、typescript、php、sqlite、nodejs）。

---

## 65. 我的页面标签拆分与播放待完成两列布局（2026-12-31）

- `AccountPage.tsx`：「我的」页标签顺序调整为 **我的喜欢 / 播放待完成 / 我的账号**（原「账号设置」「我的喜欢」两标签），默认进入「我的喜欢」；原「我的喜欢」标签内合并展示的播放进度与喜欢列表拆分为两个独立面板——「我的喜欢」仅展示喜欢的影视，「播放待完成」仅展示播放进度未完成（标题「播放进度未完成」）。
- 播放进度列表 `.like-progress-list` 改为两列网格（`repeat(2, minmax(0, 1fr))`），窄屏（≤900px）回退单列；标签文案新增 i18n（English: `播放待完成` → `Continue Watching`、`我的账号` → `My Account`；繁體字形补 `账` → `帳`）。
- 验证：`npm run build` / `node scripts/deploy.mjs` 通过；浏览器实测标签顺序为我的喜欢/播放待完成/我的账号，播放待完成 3 项按两列显示（672px × 2），控制台 0 报错；临时管理员 `npm run verify` **84 项通过 / 0 失败**，临时账号已清理。

---

## 66. 播放待完成卡片删除与分享图标改 favicon（2026-12-31）

- 播放待完成卡片新增右下角「删除」按钮（`AccountPage.tsx`）：卡片改为容器 + 链接 + 绝对定位按钮（`.like-progress-delete`），点击弹出确认框，确认后调用 `progress.php` 新增的 `POST { action: 'delete', mediaKind: 'movie' | 'episode' | 'tv', mediaId }` 删除当前用户对应播放进度记录，成功后本地移除该卡片；后端按 `personal:write` + 用户隔离删除，返回 `{ok, deleted}`。补充 i18n（删除播放记录 / 删除中... / 确认文案）并预留元信息行右侧空位避免重叠。
- 删除 `public/share.png` 及线上旧文件；`public/index.php` 的分享元信息改为使用站点 favicon：`og:image` / `twitter:image` 指向 `favicon.png`（256×256，原 1200×630 尺寸改为 256×256），新增 `<link rel="image_src">`，`twitter:card` 改为 `summary`；README 目录说明同步。实测 `share.png` 线上 404、`favicon.png` 200。
- 验证：`php -l`、`npm run build`、`node scripts/deploy.mjs` 通过；浏览器实测播放待完成卡片右下角删除按钮位置与确认弹窗（取消不删除），删除接口以不存在 ID 验证返回 `ok:true, deleted:false`；临时管理员 `npm run verify` **84 项通过 / 0 失败**（一次瞬时失败重跑通过），临时账号已清理。
