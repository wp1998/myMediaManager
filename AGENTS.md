# myMediaManager 工作规范

## 项目概况
- 本地仓库：`F:\Project\myMediaManager`（Git 仓库，`main` 分支，远程 `origin` = `https://github.com/wp1998/myMediaManager`，私有仓库）。
- 线上：`http://192.168.1.37/mediamanager/`；站点目录 `\\192.168.1.37\web\mediamanager`。
- 数据目录（站点外，必须保留）：`\\192.168.1.37\home\mediamanager-data`（`/volume1/homes/wp1998/mediamanager-data`）。
- 设计文档：`docs/myMediaManager-design.md`；长期记忆：`C:\Users\wp199\.local\share\opencode\files\memory\projects\myMediaManager\`。
- 技术栈：React 19 + TS + Vite 6（`src/`）；PHP API（`public/api/`，只做查询/鉴权/启停）；Node 26 单文件引擎（`engine/`，经 PHP proc_open 调用）；SQLite 数据库。

## 功能更新流程
1. 改动源码/文档；遵循既有安全约束：扫描strictly只读、写操作仅显式触发、覆盖前备份、写审计、不测试写真实媒体。
2. `npm run build`（含 `tsc --noEmit` 与 Vite 构建）。
3. `node scripts/deploy.mjs` 部署到 NAS 站点与数据目录（保留远端 `settings.php` 与数据）。
4. `npm run verify`（必须 **37 项通过 / 0 失败**）。
5. 用 OpenCode 右侧内置浏览器（`browser` 工具，不要用 `browse` 操作真实浏览器）检查 `http://192.168.1.37/mediamanager/`（控制台 0 报错；必要时加 `?v=<时间戳>` 破坏缓存；只读验证，不写真实媒体）。
6. 同步更新 `docs/myMediaManager-design.md` 与记忆文件。
7. **自动 Git 提交（强制）**：每次功能更新/修复完成并验证通过后，自动将本次改动提交到本地 Git 仓库：
   - 提交前执行 `git status --short` 确认改动范围；
   - 只提交源码、配置、文档、脚本等应跟踪文件；`.gitignore` 已排除 `node_modules/`、`dist/`、`data/`、`scripts/.cache/`、`*.log`，**绝不提交** `settings.php`、API Key、数据库 `app.db`、备份、图片缓存、上传临时文件或任何真实媒体文件；
   - `git add -A && git commit -m "<type>: <中文摘要>"`（如 `feat: ...`、`fix: ...`、`docs: ...`）；一次功能一个提交；
   - 提交后执行 `git log -1 --oneline` 确认，并在交付汇总中注明提交哈希；
   - 不使用强制推送；如需回退或修改远程设置先征得用户确认。

## 交付格式
- 中文汇总：修改内容 + 验证结果（含 `npm run verify` 结果与 Git 提交哈希）。
