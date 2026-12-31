# myMediaManager

> 部署在群晖 NAS 上的 Web 媒体库管理工具 —— 扫描整理、刮削元数据、生成 Jellyfin / Kodi 兼容的 NFO 与图片，并提供平台自有播放 API。

[![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-6-646cff?logo=vite&logoColor=white)](https://vite.dev/)
[![PHP](https://img.shields.io/badge/PHP-7.4%2B-777bb4?logo=php&logoColor=white)](https://www.php.net/)
[![Node.js](https://img.shields.io/badge/Node.js-26%2B-5fa04e?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003b57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)

## 简介

**myMediaManager** 是 [tinyMediaManager](https://www.tinymediamanager.org/) 的 Web 替代方案，针对群晖 NAS（DSM Web Station）设计：

- 扫描 NAS 上的电影 / 电视剧目录，自动识别「已整理 / 待整理 / 缺图 / 异常」
- 对接 TMDB 刮削元数据与海报、背景图、季海报、分集剧照、主题曲，对接 OMDb 获取 IMDb 评分
- 将原始发布文件整理为 Jellyfin / Kodi 可直接读取的目录结构与 NFO
- 所有人工写操作显式触发、覆盖前自动备份、写审计日志，支持撤销
- 提供平台自有的播放与客户端能力接口（Bearer API Key + Scope）

## 功能特性

### 媒体库管理
- **媒体库浏览**：电影 / 电视剧列表、筛选（类型、年份、季状态、制作公司 / 平台）、排序、分页、输入联想搜索
- **详情页**：电影、电视剧、季与分集、人物、系列电影独立详情页；演职员、制作信息、媒体信息、外部 ID 链接
- **全文搜索**：基于 SQLite FTS5，支持中文逐字与英文前缀
- **待整理 / 异常**：自动识别未整理目录与散落文件；支持单条或批量自动匹配 TMDB、刮削并重命名
- **人工管理**：重命名目录 / 文件、重建 NFO、更换海报 / 背景 / 同人画 / 季海报 / 分集剧照、选择主题曲、删除白名单外文件、删除整剧 / 整季 / 单集（强确认 + 备份 + 审计）
- **系列电影**：按 TMDB 合集聚合，自动维护系列海报与关联
- **我的**：喜欢 / 取消喜欢、播放进度、账号设置、个人 API Key 管理

### 扫描与刮削
- 扫描严格只读，按目录指纹增量检查，不修改已规范的媒体文件
- 电影目录规范 `片名 (年份)`、视频 `片名 (年份) 分辨率 音频编码.ext`、NFO 同名
- 电视剧支持 `Season N` 季目录、`S01E01` / `1x01` / `第x季 第x集` 等命名解析
- NFO 采用 Kodi 格式，只更新已知字段并保留未知标签；写入前备份、临时文件原子改名、XML 校验
- 图片统一经 `api/image.php` 路径校验与 WebP 缩略图缓存（`data/cache/images`）
- 支持多电影目录 / 多电视剧目录配置（设置 → 基本 → 目录设置）

### 平台播放与客户端 API
- 平台自有播放服务：`direct` 直连 Range、`remux` 封装转 AAC、`transcode` 转 H.264 ≤1080p + AAC（MPEG-TS HLS）
- 外挂字幕转 UTF-8 并支持转码时烧录（依赖 FFmpeg libass）
- 用户与角色（管理员 / 成员）、API Key（`catalog:read` / `playback:play` / `personal:read` / `personal:write` Scope、过期 / 禁用 / 撤销）
- 统一 Bearer 鉴权，失败不降级游客；详细契约见 [docs/client-api.md](docs/client-api.md)

### 界面
- 响应式深色 / 浅色主题
- 界面语言：简体中文（默认）/ 繁體中文 / English，可在 设置 → 外观 切换
- 设置页：基本、外观、规则、类型、数据库、日志、用户、部署探测

## 技术架构

```text
┌─────────────────────────────────────────────────────────────┐
│  浏览器：React 19 + TypeScript + Vite 6（Hash 路由）          │
└───────────────────────────┬─────────────────────────────────┘
                            │ /mediamanager/api/*.php
┌───────────────────────────▼─────────────────────────────────┐
│  NAS Web Station：PHP 7.4 API                                │
│  鉴权 / CSRF / 查询筛选分页 / 图片与缓存 / 设置 / 任务入队     │
└───────────────────────────┬─────────────────────────────────┘
                            │ proc_open / exec
┌───────────────────────────▼─────────────────────────────────┐
│  NAS Node.js 26 单文件引擎（esbuild bundle，node:sqlite）     │
│  扫描 / NFO 解析与写回 / TMDB / OMDb / 图片 / 整理 / 播放任务  │
└──────┬────────────────────┬────────────────────┬────────────┘
       │                    │                    │
   TMDB / OMDb         媒体根目录            FFmpeg（可选）
```

- **同一份 `data/app.db`**：SQLite WAL 模式，PHP 以查询与轻量状态写入为主，Node 引擎负责重任务写入
- **数据目录独立于站点根**：`settings.php`、`app.db`、`backups/`、`avatars/`、`sessions/`、`cache/`、引擎 bundle 均放在 Web 根目录之外，HTTP 直接访问返回 404

## 目录结构

```text
myMediaManager/
├── src/                    # 前端源码（React + TS）
│   ├── i18n.tsx            # 国际化（简中 / 繁中 / English）
│   ├── locales-en*.ts      # 英文词典
│   ├── pages.tsx           # 首页 / 媒体库 / 待整理 / 搜索
│   ├── *DetailPage.tsx     # 电影、电视剧、人物、系列详情页
│   ├── SettingsPage.tsx    # 设置（基本 / 外观 / 规则 / 类型 / 数据库 / 日志 / 用户 / 部署探测）
│   └── ManageDialogs.tsx   # 刮削、重命名、删除、选图、播放器等弹窗
├── public/
│   ├── api/                # PHP API（查询 / 鉴权 / 设置 / 启用引擎任务）
│   └── index.php、manifest.php、图标与分享图
├── engine/                 # Node.js 26 引擎（扫描 / 刮削 / 整理 / 播放 worker）
├── scripts/
│   ├── bundle-engine.mjs   # 引擎打包为单文件
│   ├── deploy.mjs          # 部署到 NAS Web Station 与数据目录
│   ├── verify-deploy.mjs   # 线上自检（84 项）
│   └── settings.template.php
├── docs/
│   ├── myMediaManager-design.md  # 详细设计文档（含迭代记录）
│   └── client-api.md             # 客户端 / Bearer API 契约
└── AGENTS.md               # 项目开发与维护规范
```

## 快速开始

### 环境要求

- **Node.js 26+**（引擎使用内置 `node:sqlite`）
- **PHP 7.4+**（需启用 `pdo_sqlite` / `sqlite3`；NAS 上为 Web Station PHP 7.4）
- **FFmpeg**（可选，仅播放服务的转码 / HLS / 字幕烧录需要；NAS 实测 7.1.5）
- **TMDB API Key**（刮削必需）与 **OMDb API Key**（IMDb 评分，可选）

### 本地开发

```bash
npm install
npm run dev        # 启动 Vite 开发服务器
```

本地 API 可使用 PHP 内置服务器（`dev:api` 脚本中的 PHP 路径按本机环境调整）：

```bash
npm run dev:api    # php -S 127.0.0.1:8788 -t public
```

### 构建

```bash
npm run build      # tsc --noEmit + vite build
```

### 部署到 NAS

默认目标为 `\\192.168.1.37\web\mediamanager`，数据目录为 `\\192.168.1.37\home\mediamanager-data`（NAS 路径 `/volume1/homes/wp1998/mediamanager-data`），可通过参数或环境变量覆盖：

```bash
npm run deploy -- --dry-run
npm run deploy -- --target "\\\\NAS\\web\\mediamanager" --data-dir "\\\\NAS\\home\\mediamanager-data" --data-abs /volume1/homes/user/mediamanager-data
```

部署脚本会：复制前端与 API、清理旧静态资源、生成 `api/data_dir.php` 与动态入口、打包并上传引擎 bundle、**保留远端 `settings.php` 与数据目录**。

### 线上验证

```bash
npm run verify
# 或指定账号 / 地址
VERIFY_BASE=http://host/mediamanager/ MM_ADMIN_USERNAME=admin MM_ADMIN_PASSWORD=*** npm run verify
```

当前线上自检项：**84 项通过 / 0 失败**（含 1 项既有 FTS5 warn，属环境提示）。

## 配置说明

- 配置文件为数据目录下的 `settings.php`（模板见 `scripts/settings.template.php`），**不纳入版本库**，由部署脚本在缺失时生成。
- 主要配置项：媒体根目录（支持多目录）、TMDB / OMDb / Jellyfin Key、Node / FFmpeg 路径、站点标题 / 副标题 / 介绍 / 页脚、播放并发与临时目录上限等。
- 设置界面：`设置 → 基本` 可配置网站信息、目录、连接、IMDb 评分同步与缓存清理；`设置 → 外观` 切换界面语言；`设置 → 用户` 管理账号与 API Key。

## 安全设计

- 扫描与索引严格只读，不修改媒体文件
- 所有写操作（重命名、刮削写回、删除、换图）需登录 + CSRF 或 Bearer 鉴权，且仅由用户显式触发
- 覆盖 NFO / 图片前自动备份，操作记录写入审计日志，支持部分撤销
- 文件白名单校验在前端后端双重执行；视频与字幕内容绝不修改
- 数据目录位于 Web 根目录之外，`settings.php`、`app.db`、备份、密钥不可通过 HTTP 下载
- API Key 仅保存 SHA-256 摘要，明文只在创建时显示一次；支持 Scope、过期、禁用与撤销

## 文档

- [设计文档](docs/myMediaManager-design.md) —— 架构、数据模型、接口、各迭代详细说明
- [客户端 API 契约](docs/client-api.md) —— Bearer 鉴权、Scope、播放、HLS 与错误码
- [开发规范](AGENTS.md) —— 改动流程、部署验证与 Git 约定

## License

本项目为个人自用项目，仓库保持私有，未声明开源许可证。
