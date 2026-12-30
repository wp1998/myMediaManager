# myMediaManager 客户端接入说明（Bearer API Key + 平台自有播放服务）

适用范围：纯 Go 统一客户端（无 WebView、无用户名/密码、无 Cookie）与 myMediaManager 平台 v0.2.0。  
播放链路完全由 myMediaManager 提供（PHP 控制面 + Node 26 播放工作进程 + NAS FFmpeg），**不读取、不调用、不要求配置 Jellyfin**；现有网页管理端继续使用 Cookie + CSRF。

## 1. 基础地址与鉴权

- 站点根：`http://192.168.1.37/mediamanager/`
- 接口目录：`api/`
- 认证请求头：`Authorization: Bearer mm_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`
  - 只从请求头读取，不接受 URL 参数或 Cookie 传递 API Key。
  - 返回的相对地址（如 `api/playback.php?...`）相对于站点根 `/mediamanager/` 解析。
- 登录迁移：原管理员密码自动迁移为初始管理员 `admin` 账号（原密码继续可用）；网页登录页支持用户名 + 密码。
- 管理员网页端（设置 → 用户）可新增/编辑/禁用用户、重置密码、管理任意用户 API Key（创建、修改 Scope、禁用/启用、撤销）；用户在「我的」页管理自己的 API Key（创建、修改 Scope、禁用/启用、撤销）与密码。已撤销的 Key 不能再修改 Scope。
- 明文 API Key 仅在创建成功时返回一次；服务端只保存 SHA-256 摘要、前缀 `mm_` + 8 位、末 4 位、Scope、过期时间、最近使用时间与撤销/禁用状态。

### Scope

| Scope | 能力 |
|---|---|
| `catalog:read` | 现有公开资料只读接口：`library.php`（stats/movies/tv/item/facets/person/suggest）、`search.php`、`image.php`、`avatar.php`、`theme.php`、`collections.php`（list/detail） |
| `playback:play` | 播放解析、播放会话、直连流、HLS 播放列表/分片、停止会话 |
| `personal:read` | 读取当前用户的影视喜欢状态/列表与播放进度 |
| `personal:write` | 设置或取消当前用户的影视喜欢，写入或清除播放进度 |

- 管理/写接口对任何 API Key 关闭（包括管理员账号创建的 Key）：`library.php` 非公开 action（pending/tree/nfo/episode_media/pending_count/playback_samples）、`manage.php`、`settings.php`、`scan.php`、`probe.php`、`p0.php`、`logs.php`、`database.php`、`seasons.php`、`companies.php`、`genres.php`、`collections.php`（sync/sync_status）、`person.php`、`users.php`、`account.php`、`video.php` 等。
- 公开资料接口保持游客可访问；**只要携带了 Authorization 请求头**，无效/过期/撤销/禁用 Key 一律拒绝，不降级为游客，也不回退到 Cookie 会话。
- Bearer 写请求免 CSRF；Cookie 网页会话写请求仍校验 `X-CSRF-Token`。
- `favorite.php` 与 `progress.php` 均按登录用户 ID 隔离数据；网页会话直接使用当前会话用户，Bearer 使用 API Key 所属用户。同一账号的网页会话与该账号 API Key 读写同一份数据。

### 稳定错误码

认证（逻辑状态 401）：
`missing_api_key`、`invalid_api_key`、`key_expired`、`key_revoked`、`key_disabled`、`user_disabled`、`too_many_attempts`、`api_key_not_allowed`

授权（逻辑状态 403）：
`insufficient_scope`、`admin_required`

播放：
`not_found`、`file_missing`、`unsupported_media`、`subtitle_unsupported`、`subtitle_file_missing`、`invalid_subtitle_track`、`invalid_audio_track`、`bad_position`、`playback_busy`、`transcoder_unavailable`、`transcoder_starting`、`transcoder_failed`、`temp_limit_exceeded`、`session_expired`、`invalid_mode`、`range_not_satisfiable`、`file_not_found`

### NAS Web Station 错误响应格式说明

群晖 Web Station 的 nginx 全局 `error_page` 会把 `4xx/5xx` 响应体替换为 HTML 错误页。为保证纯 Go 客户端始终能读到稳定错误码：

- **客户端控制类接口**（`client.php`、`playback.php` 的 `start`/`stop`/`status`）：返回 HTTP 200 平台包装 `{ "ok": false, "code": "...", "error": "...", "httpStatus": 401 }`，客户端以 `ok` 与 `code` 判断，`httpStatus` 仅作语义参考。
- **公开资料接口**（`library.php`/`search.php`/`image.php` 等）和管理接口：保留真实 HTTP 语义（无效 Bearer `401`、Scope 不足/管理员接口拒绝 Key `403`）；在 NAS 上错误体可能为 HTML，客户端只需按状态码处理，或改用 `client.php` 验证 Key 状态。
- **资源流接口**（`stream`/`hls`）：保留真实 HTTP 状态码（`200/206/416/404/410/503` 等），用于直连 Range 与 HLS 播放器行为。

## 2. 身份与能力接口

`GET api/client.php`（任意有效 Key，无需特定 Scope）

```http
GET /mediamanager/api/client.php HTTP/1.1
Authorization: Bearer mm_...
```

```json
{
  "ok": true,
  "user": { "id": 3, "username": "livingroom", "display_name": "客厅", "role": "member" },
  "key": {
    "id": 12, "name": "客厅 Go 客户端", "prefix": "mm_AbCdEfGh", "suffix": "9xYz",
    "scopes": ["catalog:read", "playback:play"], "expires_at": null,
    "last_used_at": "2026-12-28T06:00:00+00:00", "created_at": "2026-12-28T05:00:00+00:00"
  },
  "platform": { "id": "myMediaManager", "name": "myMediaManager", "version": "0.2.0", "apiBase": "api/" },
  "capabilities": {
    "playbackModes": ["direct", "remux", "transcode"],
    "hls": true,
    "hlsSegmentType": "mpegts",
    "subtitles": "burn-in",
    "subtitleDelivery": { "direct": "none", "remux": "none", "transcode": "burn-in" },
    "subtitleFormats": ["srt", "ass", "ssa", "vtt"],
    "imageSubtitleBurnIn": false,
    "audioTrackSelection": true,
    "defaultAudioTrack": "first",
    "maxConcurrentHls": 2,
    "maxHeight": 1080,
    "videoCodec": "h264", "videoBitDepth": 8, "pixelFormat": "yuv420p",
    "audioCodec": "aac", "audioProfile": "aac_low", "audioChannels": 2,
    "ffmpeg": { "available": true, "h264": true, "aac": true, "hls": true, "subtitles": true }
  }
}
```

`subtitles` 取值为 `none` / `burn-in` / `selectableTracks`。当前 NAS 已配置 `ffmpeg_bin = /usr/local/bin/ffmpeg7`（FFmpeg 7.1.5，含 libx264/libfdk-aac/libass，EAC3/DTS/TrueHD 解码可用），能力返回 `burn-in`：仅完整转码烧录外挂文本字幕（`.srt/.ass/.ssa/.vtt`），直连与转封装不承诺字幕；图片字幕或选择内嵌字幕返回 `subtitle_unsupported`。创建会话时外挂文本字幕会自动转码为 UTF-8（兼容 GBK/GB18030/UTF-16 BOM 字幕）。若使用不带 libass 的旧 FFmpeg，能力自动降为 `none`。

## 3. 资料接口（Bearer `catalog:read`）

与网页一致的现有接口，示例：

```bash
curl -H "Authorization: Bearer $MM_KEY" \
  "http://192.168.1.37/mediamanager/api/library.php?action=movies&page=1&pageSize=40"
curl -H "Authorization: Bearer $MM_KEY" \
  "http://192.168.1.37/mediamanager/api/library.php?action=item&id=mv_..."
curl -H "Authorization: Bearer $MM_KEY" \
  "http://192.168.1.37/mediamanager/api/search.php?q=breaking&limit=20"
curl -H "Authorization: Bearer $MM_KEY" -o poster.jpg \
  "http://192.168.1.37/mediamanager/api/image.php?path=...&w=320"
```

- `library.php?action=item`：Bearer `catalog:read` 等同于已登录浏览者，返回完整季/集与详情字段。
- 返回的图片地址/路径保持相对站点或媒体根目录的形式，不包含服务器本地绝对路径。
- 所有返回数据不包含 API Key 明文、服务器本地绝对路径、FFmpeg 命令行或内部临时目录。

## 4. 个人喜欢与播放进度（`personal:read` / `personal:write`）

个人接口支持 Bearer API Key 和网页登录 Cookie。读取需要 `personal:read`，写入需要 `personal:write`；网页写入还必须附带 `X-CSRF-Token`。喜欢仅支持电影和剧集条目，不包含单集。

```http
GET api/favorite.php?action=list&type=movie&page=1&pageSize=40
GET api/favorite.php?action=status&type=tv&id=tv_...
POST api/favorite.php
Content-Type: application/json

{"type":"movie","id":"mv_...","liked":true}
```

喜欢列表返回 `{ "ok": true, "items": [...], "total": 1, "page": 1, "pageSize": 40 }`；状态查询返回 `favorite` 布尔值。POST 使用 `liked: false` 取消喜欢，操作可重复调用。

```http
GET api/progress.php?action=list&limit=50
GET api/progress.php?action=get&itemId=mv_...
GET api/progress.php?action=get&episodeId=ep_...
POST api/progress.php
Content-Type: application/json

{"itemId":"mv_...","positionMs":125000,"durationMs":7200000,"playing":false}
```

进度 POST 的 `itemId`（电影）与 `episodeId`（剧集单集）二选一；`finished: true` 删除对应进度。列表与单项读取仅返回当前用户的数据。

示例中的认证请求通过 `Authorization: Bearer $MM_KEY` 发送；网页请求使用现有 Cookie + CSRF 机制。

## 5. 播放接口（Bearer `playback:play`）

### 5.1 启动播放

`POST api/playback.php?action=start`

请求体：

```json
{
  "itemId": "mv_...",          // 电影条目 ID（与 episodeId 二选一）
  "episodeId": "ep_...",       // 单集 ID
  "positionMs": 0,             // 起始毫秒，默认 0
  "audioTrack": 0,             // 可选，音轨 index（首版默认第一条=0）
  "subtitleTrack": null        // 可选，字幕轨 id；当前 NAS 能力为 none 时不支持选择
}
```

响应（成功）：

```json
{
  "ok": true,
  "sessionId": "3f2a...32hex",
  "mode": "direct",
  "mediaType": "movie",
  "mediaId": "mv_...",
  "title": "牯岭街少年杀人事件",
  "durationMs": 14700000,
  "positionMs": 1000,
  "requestedPositionMs": 1000,
  "expiresAt": "2026-12-28T08:00:00+00:00",
  "idleTimeoutSeconds": 120,
  "streamUrl": "api/playback.php?action=stream&sessionId=...",
  "hlsUrl": null,
  "urls": { "stream": "api/playback.php?action=stream&sessionId=...", "stop": "api/playback.php?action=stop" },
  "media": {
    "title": "牯岭街少年杀人事件",
    "container": "mov,mp4,m4a,3gp,3g2,mj2",
    "video": { "codec": "h264", "profile": "High", "level": null, "pixFmt": "yuv420p", "bitDepth": 8, "width": 1280, "height": 690, "hdr": false, "hdrType": null },
    "bitrate": 3000
  },
  "audioTracks": [
    { "index": 0, "codec": "aac", "profile": "LC", "channels": 2, "channel_layout": "stereo", "language": "zh", "title": null, "default": true }
  ],
  "selectedAudioTrack": 0,
  "subtitles": [],
  "selectedSubtitleTrack": null,
  "subtitleDelivery": "none",
  "hls": null,
  "plan": { "video": "passthrough", "videoCodec": "h264", "pixelFormat": "yuv420p", "audio": "passthrough" }
}
```

HLS 模式（`remux` / `transcode`）下 `streamUrl` 为 `null`，`hlsUrl` 为 `api/playback.php?action=hls&sessionId=<sid>&file=index.m3u8`，`hls` 字段给出 `segmentType: "mpegts"`、`segmentSeconds` 与 `relativeSegmentUrls: true`。

模式选择：
- `direct`：容器为 `mp4`/`m4v`/`mov`，视频 H.264 8-bit yuv420p，音频 AAC-LC 单/双声道（或无水印），且未指定非首条音轨/字幕。
- `remux`：视频 H.264 8-bit，但容器/音频不兼容（如 MKV + AC3、MP4 AAC 5.1）或选择了非首条音轨；视频 `-c:v copy`，仅音频转 AAC-LC 立体声。
- `transcode`：HEVC、10-bit、其他不兼容视频，或服务端支持字幕烧录时选择了文本字幕；统一转为 H.264 8-bit `yuv420p`（≤1080p，宽高比保持、偶数尺寸）+ AAC-LC 立体声 48kHz，多声道自动下混立体声；源无音轨时仅输出视频。
- HLS 输出固定为 MPEG-TS 分片（`.ts`），`index.m3u8` 为 EVENT 列表，播放列表内分片名一律为相对文件名（`seg_00000.ts`）。
- 起始位置：`-ss` 定位后生成新会话；拖动/跳转请重新调用 `start` 创建新会话，不需要对旧会话做字节偏移。
- 失败：返回 `ok:false` + 稳定 `code`（如 `playback_busy`、`transcoder_unavailable`、`unsupported_media`、`session_expired`、`file_missing`、`subtitle_unsupported`）。

### 5.2 直连流

`GET|HEAD api/playback.php?action=stream&sessionId=<sid>`

- 需要 `Authorization: Bearer <Key>`（与创建会话同一用户）。
- 支持单段 `Range: bytes=start-end`（含 `bytes=-suffix`、`bytes=start-`）；返回 `200`/`206`、`416`、`Accept-Ranges: bytes`、`Content-Length`、`Content-Range`、正确 `Content-Type`（`video/mp4` 等）、`Last-Modified`。
- 无 Cookie 要求；PHP 不持有会话锁；客户端断开后停止读取；仅读取会话登记的媒体根内真实文件。

示例：

```bash
curl -I -H "Authorization: Bearer $MM_KEY" \
  "http://192.168.1.37/mediamanager/api/playback.php?action=stream&sessionId=$SID"
curl -H "Authorization: Bearer $MM_KEY" -H "Range: bytes=0-1023" \
  "http://192.168.1.37/mediamanager/api/playback.php?action=stream&sessionId=$SID"
```

### 5.3 HLS 播放列表与分片

- 播放列表：`GET api/playback.php?action=hls&sessionId=<sid>&file=index.m3u8`（或 `action=playlist`）→ `application/vnd.apple.mpegurl`，内部为相对分片地址。
- 分片：`GET api/playback.php?action=hls&sessionId=<sid>&file=seg_00000.ts`（或 `action=segment&name=seg_00000.ts`）→ `video/mp2t`。
- 首次请求播放列表时会等待 FFmpeg 生成首个分片（最多约 12 秒）；若转码失败返回 503（`ok:false` 的对象可通过 `action=status` 获取 `errorCode`/`error`），尚未就绪返回 `transcoder_starting`，过期返回 410。
- 仅允许 `index.m3u8` 与 `seg_\d{5}\.ts`；其他文件名一律 404，不能读取任意路径。

### 5.4 状态与停止

- `GET api/playback.php?action=status&sessionId=<sid>`：返回模式、状态（`starting/running/exited/failed/stopped`）、`playlistReady`、`segments`、`plan`、`output`（对首个 HLS 分片用 FFmpeg 探测的编码信息，用于验证/诊断）、脱敏后的 `error`/`errorCode`。
- `POST api/playback.php?action=stop`，请求体 `{ "sessionId": "<sid>" }`：终止工作进程与 FFmpeg、删除会话临时目录；重复停止幂等返回 `{ "ok": true, "stopped": false }`。
- 客户端断开/未再访问：HLS 与直连会话超过空闲超时（默认 120s）自动回收；达到 `expiresAt`（默认 7200s）过期回收；工作进程异常退出后残留的孤儿进程与临时目录会在后续清理中回收。

### 5.5 会话资源与限制

- 会话临时目录位于站点根之外的数据目录：`<data>/playback/sessions/<32位随机会话ID>/`；会话记录含 `userId`、条目、起始位置、创建/过期时间、模式。
- 同时 `remux`/`transcode` 会话上限默认 **2**（`playback_max_concurrent`，可配置 1–4）；超限返回 `playback_busy`。直连会话不占转码并发名额。
- 单会话临时分片上限默认 2048MB，全局分片上限默认 4096MB，超限停止并回收（`temp_limit_exceeded`）。
- 工作进程由 PHP 以 `nohup ... &`（POSIX）/后台方式启动，不挂在单次 PHP-FPM 请求生命周期；FFmpeg 由工作进程管理。
- 日志/审计/响应均不包含 API Key 明文、内部临时目录与 FFmpeg 命令行。

## 6. FFmpeg 能力、探测缓存与限制

- 媒体探测使用 NAS FFmpeg（`ffmpeg -hide_banner -i`）解析实际媒体文件；当前 NAS 无 `ffprobe`，因此 `ffprobe` 不可用，探测质量由 FFmpeg 输出解析承担。
- 当前 NAS 在 `settings.php` 配置 `ffmpeg_bin = /usr/local/bin/ffmpeg7`（FFmpeg 7.1.5，含 libx264、原生 AAC/ libfdk_aac、HLS、libass 字幕滤镜，EAC3/DTS/TrueHD/AC3/AAC/FLAC 等解码器）。
- 未配置 `ffmpeg_bin` 时按候选顺序自动探测可执行 FFmpeg（优先 `/volume1/@appstore/CodecPack/pack/bin/ffmpeg41`，其次 `/usr/local/bin/ffmpeg`、`/usr/bin/ffmpeg`），并检测 H.264 编码器、AAC 编码器、HLS 复用器、`subtitles`/`ass` 滤镜与音频解码器清单；修改 `ffmpeg_bin` 后能力缓存自动按配置路径失效（`data/cache/ffmpeg-caps.json`）。
- 探测缓存表 `media_probe`（migration 13/14）缓存：时长、容器、视频编码/profile/level、像素格式、位深、HDR 信息、音轨（编码/profile/声道/语言/标题/默认/码率）、字幕（同目录外挂 + 内嵌）。文件大小/修改时间变化、全量重新扫描或定向刷新涉及目录时缓存失效/重探测。
- 若 FFmpeg 缺少所选音轨解码器，启动 HLS 播放会明确返回 `unsupported_media`（不静默丢音轨）；旧 CodecPack ffmpeg41 缺少 EAC3/DTS/TrueHD 解码器与 libass，升级到 ffmpeg7 后已全部可用。
- FFmpeg 能力可在 `api/health.php`（公开摘要）与 `api/probe.php`（管理员部署探测 → playback 分组）查看；缺 H.264/AAC/HLS 时 HLS 播放返回 `transcoder_unavailable`。

## 7. 网页兼容

- 现有网页登录/管理/扫描/刮削/整理/数据库/日志等功能保持原有 Cookie + CSRF 行为。
- 网页播放 `api/video.php` 已移除所有外部媒体服务器依赖：浏览器兼容格式直接 Range 输出，其余使用 NAS FFmpeg 本机转码为 H.264/AAC 渐进 MP4；客户端播放统一使用 `playback.php`。
- 平台设置页原有 Jellyfin 探测/联动配置保留为管理员诊断项，但播放模块不引用它们。

## 8. 数据库迁移与备份

- Migration 13：`users`、`api_keys`、`media_probe` 及索引；Migration 14：`media_probe` 缓存表；Migration 15：`playback_progress` 与 `user_media_favorites` 个人数据表及索引（PHP/Node 两侧结构一致）。
- 首次迁移前自动通过 `VACUUM INTO` 备份数据库到 `<data>/backups/db/app-pre-client-YYYYMMDD-HHMMSS.db`（SQLite 一致快照）；旧 `settings.php` 原样保留，迁移为初始管理员 `admin`（沿用原 `password_hash`，原密码继续可用）。
- 原有表/数据不变；未执行任何真实媒体写入（播放测试只读媒体并只写播放临时目录）。

## 9. 部署与自检

部署：`npm run build` → `node scripts/deploy.mjs`（创建 `<data>/playback/sessions`，保留远端 `settings.php` 与数据目录）。

自检：`MM_ADMIN_USERNAME=<管理员用户名> MM_ADMIN_PASSWORD=<密码> npm run verify`（默认用户名 `admin`、密码 `mediamanager`）。  
新版自检在原网页/接口/管理检查基础上增加：Key 鉴权矩阵（catalog/playback Scope、无效/过期/撤销/禁用 Key、禁用用户立即失效、管理员接口拒绝 Key）、Bearer 直连 HEAD/Range 206/416、remux 与 transcode 真实样本 HLS 输出编码探测、会话停止/空闲超时/并发上限、健康检查与部署探测播放诊断、源码级 Jellyfin 引用检查。

### 备注：`POST` 示例（创建 Key -> 启动 -> 拉流 -> 停止）

```bash
# 创建 Key（管理员网页会话 Cookie + X-CSRF-Token，或成员在账号页创建）
# 响应中的 key 明文仅返回一次
curl -X POST -H "Authorization: Bearer $MM_KEY" -H "Content-Type: application/json" \
  -d '{"itemId":"mv_...","positionMs":0}' \
  "http://192.168.1.37/mediamanager/api/playback.php?action=start"

# 停止
curl -X POST -H "Authorization: Bearer $MM_KEY" -H "Content-Type: application/json" \
  -d '{"sessionId":"<sid>"}' \
  "http://192.168.1.37/mediamanager/api/playback.php?action=stop"
```
