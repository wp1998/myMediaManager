<?php
declare(strict_types=1);

ini_set('display_errors', '0');
error_reporting(E_ALL);
if (!defined('MM_APP')) {
    define('MM_APP', true);
}
if (!defined('MM_APP_VERSION')) {
    define('MM_APP_VERSION', '0.2.0');
}

function data_dir(): string
{
    $env = getenv('MM_DATA_DIR');
    if (is_string($env) && $env !== '') {
        return rtrim($env, "/\\");
    }
    $cfg = __DIR__ . '/data_dir.php';
    if (is_file($cfg)) {
        $custom = include $cfg;
        if (is_string($custom) && $custom !== '') {
            return rtrim($custom, "/\\");
        }
    }
    return dirname(__DIR__) . '/data';
}

function settings_file(): string
{
    return data_dir() . '/settings.php';
}

function default_settings(): array
{
    return [
        'password_hash' => '$2y$10$vC3k7XSlnVrYTWh8GkxE1eqKS02/AdzW1bJXNpeAX8Up6AOU7I3Kq',
        'tmdb_key' => '',
        'omdb_key' => '',
        'jellyfin_url' => 'http://192.168.1.37:8096',
        'jellyfin_key' => '',
        'roots' => ['movie' => '/volume1/电影', 'tv' => '/volume1/电视剧'],
        'media_roots' => ['movie' => ['/volume1/电影'], 'tv' => ['/volume1/电视剧']],
        'node_bin' => '/usr/local/bin/node',
        'probe_file' => '',
        'ffmpeg_bin' => '',
        'ffprobe_bin' => '',
        'playback_max_concurrent' => 2,
        'playback_idle_seconds' => 120,
        'playback_session_ttl' => 7200,
        'playback_segment_seconds' => 4,
        'playback_max_temp_mb' => 2048,
        'playback_global_temp_mb' => 4096,
        'playback_max_height' => 1080,
        'playback_video_bitrate' => '4M',
        'playback_audio_bitrate' => '160k',
        'site_title' => 'myMediaManager',
        'site_subtitle' => '',
        'site_intro' => '',
        'site_footer' => '',
    ];
}

function site_payload(array $settings): array
{
    $title = trim((string)($settings['site_title'] ?? ''));
    $subtitle = trim((string)($settings['site_subtitle'] ?? ''));
    $intro = trim((string)($settings['site_intro'] ?? ''));
    if ($intro === '') {
        $intro = $subtitle;
    }
    return [
        'title' => $title !== '' ? $title : 'myMediaManager',
        'subtitle' => $subtitle,
        'intro' => $intro,
        'footer' => (string)($settings['site_footer'] ?? ''),
    ];
}

function load_settings(): array
{
    $defaults = default_settings();
    $file = settings_file();
    if (!is_file($file)) {
        return $defaults;
    }
    $loaded = include $file;
    if (!is_array($loaded)) {
        return $defaults;
    }
    $settings = array_merge($defaults, $loaded);
    // 旧版 site_description 作为副标题迁移
    if (!array_key_exists('site_subtitle', $loaded) && array_key_exists('site_description', $loaded)) {
        $settings['site_subtitle'] = (string)$loaded['site_description'];
    }
    if (!isset($settings['roots']) || !is_array($settings['roots'])) {
        $settings['roots'] = $defaults['roots'];
    }
    $settings['roots'] = array_merge($defaults['roots'], $settings['roots']);
    $settings['media_roots'] = media_roots_normalize($settings['media_roots'] ?? null, $settings['roots']);
    foreach (['movie', 'tv'] as $kind) {
        if (!empty($settings['media_roots'][$kind])) {
            $settings['roots'][$kind] = $settings['media_roots'][$kind][0];
        }
    }
    return $settings;
}

/** 归一化多目录配置：每种类型至少保留一个有效目录（首项同步到主根 roots） */
function media_roots_normalize($raw, array $roots): array
{
    $out = [];
    foreach (['movie', 'tv'] as $kind) {
        $list = [];
        if (is_array($raw) && isset($raw[$kind]) && is_array($raw[$kind])) {
            foreach ($raw[$kind] as $item) {
                if (!is_string($item)) continue;
                $v = trim($item);
                if ($v === '' || in_array($v, $list, true)) continue;
                $list[] = $v;
            }
        }
        if ($list === []) {
            $primary = isset($roots[$kind]) && is_string($roots[$kind]) ? trim($roots[$kind]) : '';
            if ($primary !== '') $list = [$primary];
        }
        $out[$kind] = $list;
    }
    return $out;
}

/** 某类型全部媒体根目录（realpath 优先、原始配置兜底，统一 / 分隔并去重） */
function media_roots_for_kind(string $kind): array
{
    $settings = load_settings();
    $roots = isset($settings['roots']) && is_array($settings['roots']) ? $settings['roots'] : [];
    $list = media_roots_normalize($settings['media_roots'] ?? null, $roots)[$kind] ?? [];
    $out = [];
    foreach ($list as $root) {
        $real = realpath($root);
        $p = rtrim(str_replace('\\', '/', $real !== false ? (string)$real : $root), '/');
        if ($p !== '' && !in_array($p, $out, true)) $out[] = $p;
    }
    return $out;
}

function save_settings(array $settings): bool
{
    $dir = data_dir();
    if (!is_dir($dir) && !@mkdir($dir, 0775, true) && !is_dir($dir)) {
        return false;
    }
    $content = "<?php\nif (!defined('MM_APP')) { http_response_code(404); exit; }\nreturn " . var_export($settings, true) . ";\n";
    $tmp = settings_file() . '.tmp';
    if (@file_put_contents($tmp, $content, LOCK_EX) === false) {
        return false;
    }
    if (!@rename($tmp, settings_file())) {
        @unlink($tmp);
        return false;
    }
    clearstatcache(true, settings_file());
    // 避免 PHP OPcache 在保存后的短时间内继续返回旧配置（导致紧接着的 GET/刷新覆盖刚保存的值）
    if (function_exists('opcache_invalidate')) {
        @opcache_invalidate(settings_file(), true);
    }
    return true;
}

function json_out($payload, int $status = 200): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function json_error(string $message, int $status = 200, string $code = ''): void
{
    json_out(['ok' => false, 'error' => $message, 'code' => $code !== '' ? $code : null], $status);
}

function request_json(): array
{
    $raw = file_get_contents('php://input');
    if (!is_string($raw) || $raw === '') {
        return [];
    }
    $data = json_decode($raw, true);
    return is_array($data) ? $data : [];
}

function is_https_request(): bool
{
    if (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') {
        return true;
    }
    return isset($_SERVER['HTTP_X_FORWARDED_PROTO']) && $_SERVER['HTTP_X_FORWARDED_PROTO'] === 'https';
}

function start_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    $dir = data_dir() . '/sessions';
    if (!is_dir($dir)) {
        @mkdir($dir, 0775, true);
    }
    if (is_dir($dir) && is_writable($dir)) {
        session_save_path($dir);
    }
    session_set_cookie_params([
        'lifetime' => 0,
        'path' => '/',
        'secure' => is_https_request(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_start();
}

function require_auth(): void
{
    if (mm_api_identity() !== null) {
        json_error('管理员接口不接受 API Key', 403, 'api_key_not_allowed');
    }
    $user = current_session_user();
    if (!$user) {
        json_out(['ok' => false, 'error' => '未登录', 'code' => 'unauthorized'], 401);
    }
    if (($user['role'] ?? '') !== 'admin') {
        json_error('需要管理员权限', 403, 'admin_required');
    }
}

function is_authenticated(): bool
{
    return current_session_user() !== null;
}

/** 会话用户或有效 Bearer 都视为已登录浏览者（用于公开资料接口的额外字段判断） */
function viewer_is_authenticated(): bool
{
    return mm_api_identity() !== null || current_session_user() !== null;
}

/** 会话接口（账号设置等）：任何已登录网页用户可用，但拒绝 API Key */
function require_session_user(): array
{
    if (mm_api_identity() !== null) {
        json_error('该接口仅支持网页登录会话，不接受 API Key', 403, 'api_key_not_allowed');
    }
    $user = current_session_user();
    if (!$user) {
        json_out(['ok' => false, 'error' => '未登录', 'code' => 'unauthorized'], 401);
    }
    return $user;
}

/**
 * NAS Web Station 的 nginx 全局 error_page 会把 4xx/5xx 响应体替换为 HTML；
 * 客户端控制类接口使用平台现有包装（HTTP 200 + ok:false + 稳定 code + httpStatus）保证错误码可达，
 * 资源流接口（GET/HEAD/Range/HLS）仍返回真实 HTTP 状态码。
 */
function client_envelope_mode(): bool
{
    $script = basename(isset($_SERVER['SCRIPT_NAME']) ? (string)$_SERVER['SCRIPT_NAME'] : '');
    if ($script === 'client.php') return true;
    if ($script === 'playback.php') {
        $action = isset($_GET['action']) ? trim((string)$_GET['action']) : 'start';
        if ($action === '') $action = 'start';
        return !in_array($action, ['stream', 'hls', 'playlist', 'segment'], true);
    }
    return false;
}

function client_json_error(string $message, int $httpStatus, string $code): void
{
    if (client_envelope_mode()) {
        json_out(['ok' => false, 'error' => $message, 'code' => $code, 'httpStatus' => $httpStatus], 200);
    }
    json_error($message, $httpStatus, $code);
}

/** 客户端 Bearer 接口：要求有效 Key 且具备指定 Scope */
function require_api_identity(array $requiredScopes = [], bool $envelope = false): array
{
    $identity = mm_api_identity();
    if (!$identity) {
        if ($envelope || client_envelope_mode()) {
            json_out(['ok' => false, 'error' => '缺少 API Key（需要 Authorization: Bearer <key>）', 'code' => 'missing_api_key', 'httpStatus' => 401], 200);
        }
        json_out(['ok' => false, 'error' => '缺少 API Key（需要 Authorization: Bearer <key>）', 'code' => 'missing_api_key'], 401);
    }
    foreach ($requiredScopes as $scope) {
        if (!in_array($scope, $identity['scopes'], true)) {
            if ($envelope || client_envelope_mode()) {
                json_out(['ok' => false, 'error' => 'API Key 缺少权限：' . $scope, 'code' => 'insufficient_scope', 'httpStatus' => 403], 200);
            }
            json_error('API Key 缺少权限：' . $scope, 403, 'insufficient_scope');
        }
    }
    return $identity;
}

/** 公开资料接口：游客放行；携带 Bearer 时校验 catalog:read */
function require_catalog_read_if_bearer(): void
{
    $identity = mm_api_identity();
    if ($identity === null) {
        return;
    }
    if (!in_array('catalog:read', $identity['scopes'], true)) {
        json_error('API Key 缺少权限：catalog:read', 403, 'insufficient_scope');
    }
}

function require_csrf(): void
{
    $token = isset($_SERVER['HTTP_X_CSRF_TOKEN']) ? (string)$_SERVER['HTTP_X_CSRF_TOKEN'] : '';
    $expected = isset($_SESSION['mm_csrf']) ? (string)$_SESSION['mm_csrf'] : '';
    if ($expected === '' || $token === '' || !hash_equals($expected, $token)) {
        json_error('CSRF 校验失败', 403, 'csrf');
    }
}

/** 需要平台个人 Scope 的接口：Bearer Key 绑定 Key 用户，网页会话绑定登录用户。 */
function require_personal_user(string $scope): array
{
    $identity = mm_api_identity();
    if ($identity !== null) {
        if (!in_array($scope, $identity['scopes'], true)) {
            json_out(['ok' => false, 'error' => 'API Key 缺少权限：' . $scope, 'code' => 'insufficient_scope', 'httpStatus' => 403], 200);
        }
        return ['user_id' => (int)$identity['user_id'], 'via' => 'api_key'];
    }

    $user = current_session_user();
    if ($user === null) {
        json_out(['ok' => false, 'error' => '需要登录或有效 API Key', 'code' => 'unauthorized', 'httpStatus' => 401], 200);
    }
    if ($scope === 'personal:write') {
        require_csrf();
    }
    return ['user_id' => (int)$user['id'], 'via' => 'session'];
}

// ==================== 用户 / API Key / Bearer 鉴权 ====================

const API_KEY_SCOPES = ['catalog:read', 'playback:play', 'personal:read', 'personal:write'];

function api_key_scope_labels(): array
{
    return [
        'catalog:read' => '浏览资料库（列表/详情/搜索/图片）',
        'playback:play' => '启动播放、读取播放流/HLS 与停止会话',
        'personal:read' => '读取本人影视喜欢状态与播放进度',
        'personal:write' => '修改本人影视喜欢状态与播放进度',
    ];
}

/** 初始化用户、API Key、媒体探测缓存表（与 engine/db.ts migration 13/14 保持一致） */
function client_schema_ensure(PDO $db): void
{
    static $done = false;
    if ($done) {
        return;
    }
    $done = true;
    $hasUsers = false;
    $hasVersion13 = false;
    $hasVersion14 = false;
    $hasVersion15 = false;
    try {
        $hasUsers = (bool)$db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users' LIMIT 1")->fetchColumn();
    } catch (Throwable $e) {
        $hasUsers = false;
    }
    try {
        $hasVersion13 = (bool)$db->query('SELECT 1 FROM schema_migrations WHERE version = 13 LIMIT 1')->fetchColumn();
        $hasVersion14 = (bool)$db->query('SELECT 1 FROM schema_migrations WHERE version = 14 LIMIT 1')->fetchColumn();
        $hasVersion15 = (bool)$db->query('SELECT 1 FROM schema_migrations WHERE version = 15 LIMIT 1')->fetchColumn();
    } catch (Throwable $e) {
        $hasVersion13 = false;
        $hasVersion14 = false;
        $hasVersion15 = false;
    }
    if (!$hasUsers && !$hasVersion13) {
        // 迁移前对 app.db 做一致快照备份到 data/backups/db/
        try {
            $backupDir = data_dir() . '/backups/db';
            if (!is_dir($backupDir)) {
                @mkdir($backupDir, 0775, true);
            }
            if (is_dir($backupDir) && is_writable($backupDir)) {
                $base = 'app-pre-client-' . gmdate('Ymd-His');
                $dest = $backupDir . '/' . $base . '.db';
                $i = 1;
                while (file_exists($dest)) {
                    $dest = $backupDir . '/' . $base . '-' . $i . '.db';
                    $i++;
                }
                $db->exec('VACUUM INTO ' . $db->quote($dest));
            }
        } catch (Throwable $e) {
            // 备份失败不阻断但记录到错误日志
            @error_log('myMediaManager: pre-migration backup failed: ' . $e->getMessage());
        }
    }
    if (!$hasVersion15 && $hasUsers) {
        try {
            $backupDir = data_dir() . '/backups/db';
            if (!is_dir($backupDir)) @mkdir($backupDir, 0775, true);
            if (is_dir($backupDir) && is_writable($backupDir)) {
                $base = 'app-pre-personal-v15-' . gmdate('Ymd-His');
                $dest = $backupDir . '/' . $base . '.db';
                $i = 1;
                while (file_exists($dest)) {
                    $dest = $backupDir . '/' . $base . '-' . $i . '.db';
                    $i++;
                }
                $db->exec('VACUUM INTO ' . $db->quote($dest));
            }
        } catch (Throwable $e) {
            @error_log('myMediaManager: personal data pre-migration backup failed: ' . $e->getMessage());
        }
    }
    try {
        $db->exec("
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                display_name TEXT NOT NULL DEFAULT '',
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member',
                disabled INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                last_login_at TEXT
            );
            CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON users(username COLLATE NOCASE);
            CREATE TABLE IF NOT EXISTS api_keys (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                prefix TEXT NOT NULL,
                suffix TEXT NOT NULL,
                key_hash TEXT NOT NULL UNIQUE,
                scopes TEXT NOT NULL,
                expires_at TEXT,
                created_at TEXT NOT NULL,
                last_used_at TEXT,
                revoked_at TEXT,
                disabled INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);
            CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash);
            CREATE TABLE IF NOT EXISTS media_probe (
                media_kind TEXT NOT NULL,
                media_id TEXT NOT NULL,
                file_path TEXT NOT NULL,
                file_size INTEGER,
                file_mtime INTEGER,
                probe_json TEXT NOT NULL,
                probed_at TEXT NOT NULL,
                PRIMARY KEY (media_kind, media_id)
            );
            CREATE INDEX IF NOT EXISTS idx_media_probe_path ON media_probe(file_path);
            CREATE TABLE IF NOT EXISTS playback_progress (
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                media_kind TEXT NOT NULL,
                media_id TEXT NOT NULL,
                item_id TEXT NOT NULL,
                episode_id TEXT NOT NULL DEFAULT '',
                position_ms INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                playing INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (user_id, media_kind, media_id)
            );
            CREATE INDEX IF NOT EXISTS idx_playback_progress_user_updated ON playback_progress(user_id, updated_at DESC);
            CREATE TABLE IF NOT EXISTS user_media_favorites (
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                media_kind TEXT NOT NULL CHECK (media_kind IN ('movie', 'tv')),
                media_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                PRIMARY KEY (user_id, media_kind, media_id)
            );
            CREATE INDEX IF NOT EXISTS idx_user_media_favorites_user_kind_created
                ON user_media_favorites(user_id, media_kind, created_at DESC);
        ");
        $now = gmdate('c');
        if (!$hasVersion13) {
            $db->prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
                ->execute([13, 'client-auth-api-keys-media-probe', $now]);
        }
        if (!$hasVersion14) {
            $db->prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
                ->execute([14, 'media-probe-cache', $now]);
        }
        if (!$hasVersion15) {
            $db->prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
                ->execute([15, 'user-media-favorites-personal-scopes', $now]);
        }
        $count = (int)$db->query('SELECT COUNT(*) FROM users')->fetchColumn();
        if ($count === 0) {
            $settings = load_settings();
            $hash = (string)($settings['password_hash'] ?? '');
            if ($hash === '') {
                $defaults = default_settings();
                $hash = (string)$defaults['password_hash'];
            }
            $stmt = $db->prepare(
                "INSERT INTO users(username, display_name, password_hash, role, disabled, created_at, updated_at)
                 VALUES ('admin', ?, ?, 'admin', 0, ?, ?)"
            );
            $stmt->execute(['管理员', $hash, $now, $now]);
        }
    } catch (Throwable $e) {
        @error_log('myMediaManager: client schema ensure failed: ' . $e->getMessage());
    }
}

/** 打开应用数据库。数据库或 P1 表尚未建立时返回 null。 */
function app_db(): ?PDO
{
    static $cached = false;
    if ($cached !== false) {
        return $cached;
    }
    $file = data_dir() . '/app.db';
    if (!is_file($file)) {
        $cached = null;
        return null;
    }
    try {
        $pdo = new PDO('sqlite:' . $file, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        $pdo->exec('PRAGMA foreign_keys=ON');
        $pdo->exec('PRAGMA busy_timeout=5000');
        $has = $pdo->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='items' LIMIT 1")->fetchColumn();
        if (!$has) {
            $cached = null;
            return null;
        }
        client_schema_ensure($pdo);
        $cached = $pdo;
        return $pdo;
    } catch (Throwable $e) {
        $cached = null;
        return null;
    }
}

function client_ip(): string
{
    $ip = isset($_SERVER['REMOTE_ADDR']) ? (string)$_SERVER['REMOTE_ADDR'] : '';
    if (isset($_SERVER['HTTP_X_REAL_IP']) && $ip === '127.0.0.1') {
        $fwd = trim((string)$_SERVER['HTTP_X_REAL_IP']);
        if ($fwd !== '') $ip = $fwd;
    }
    return $ip !== '' ? $ip : 'unknown';
}

/** 轻量失败限流（文件滑动窗口，不含任何密钥明文） */
function auth_limit_update(string $bucket, bool $record, int $max, int $windowSec): bool
{
    $dir = data_dir() . '/cache';
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    $file = $dir . '/auth-limit.json';
    $fp = @fopen($file, 'c+');
    if (!$fp) return false;
    @flock($fp, LOCK_EX);
    $raw = stream_get_contents($fp);
    $data = is_string($raw) && $raw !== '' ? json_decode($raw, true) : [];
    if (!is_array($data)) $data = [];
    $now = time();
    $arr = isset($data[$bucket]) && is_array($data[$bucket]) ? $data[$bucket] : [];
    $kept = [];
    foreach ($arr as $ts) {
        if (is_int($ts) && ($now - $ts) < $windowSec) $kept[] = $ts;
    }
    $exceeded = count($kept) >= $max;
    if ($record && !$exceeded) $kept[] = $now;
    $data[$bucket] = $kept;
    foreach ($data as $k => $v) {
        if (!is_array($v) || count($v) === 0) unset($data[$k]);
    }
    @ftruncate($fp, 0);
    @rewind($fp);
    @fwrite($fp, json_encode($data));
    @fflush($fp);
    @flock($fp, LOCK_UN);
    @fclose($fp);
    return $exceeded;
}

function auth_limit_clear(string $bucket): void
{
    $file = data_dir() . '/cache/auth-limit.json';
    if (!is_file($file)) return;
    $fp = @fopen($file, 'c+');
    if (!$fp) return;
    @flock($fp, LOCK_EX);
    $raw = stream_get_contents($fp);
    $data = is_string($raw) && $raw !== '' ? json_decode($raw, true) : [];
    if (is_array($data) && isset($data[$bucket])) {
        unset($data[$bucket]);
        @ftruncate($fp, 0);
        @rewind($fp);
        @fwrite($fp, json_encode($data));
        @fflush($fp);
    }
    @flock($fp, LOCK_UN);
    @fclose($fp);
}

function request_authorization_header(): ?string
{
    if (isset($_SERVER['HTTP_AUTHORIZATION']) && $_SERVER['HTTP_AUTHORIZATION'] !== '') {
        return (string)$_SERVER['HTTP_AUTHORIZATION'];
    }
    if (isset($_SERVER['REDIRECT_HTTP_AUTHORIZATION']) && $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] !== '') {
        return (string)$_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
    }
    if (function_exists('apache_request_headers')) {
        $headers = @apache_request_headers();
        if (is_array($headers)) {
            foreach ($headers as $k => $v) {
                if (strcasecmp((string)$k, 'Authorization') === 0 && (string)$v !== '') {
                    return (string)$v;
                }
            }
        }
    }
    return null;
}

/** 解析并校验 Authorization: Bearer <key>；无效时不降级游客/Cookie，直接 401 */
function mm_init_bearer(): void
{
    $GLOBALS['mm_api_identity'] = null;
    $header = request_authorization_header();
    if ($header === null) {
        return;
    }
    $ip = client_ip();
    $bucket = 'bearer:' . $ip;
    if (auth_limit_update($bucket, false, 20, 60)) {
        header('Retry-After: 60');
        if (client_envelope_mode()) {
            json_out(['ok' => false, 'error' => '鉴权失败次数过多，请稍后再试', 'code' => 'too_many_attempts', 'httpStatus' => 429], 200);
        }
        json_error('鉴权失败次数过多，请稍后再试', 429, 'too_many_attempts');
    }
    $token = '';
    if (preg_match('/^Bearer\s+(\S+)\s*$/i', trim($header), $m)) {
        $token = $m[1];
    }
    $fail = static function (string $message, string $code) use ($bucket): void {
        auth_limit_update($bucket, true, 20, 60);
        usleep(250000);
        if (client_envelope_mode()) {
            json_out(['ok' => false, 'error' => $message, 'code' => $code, 'httpStatus' => 401], 200);
        }
        json_out(['ok' => false, 'error' => $message, 'code' => $code], 401);
    };
    if ($token === '' || !preg_match('/^[A-Za-z0-9._-]{16,200}$/', $token)) {
        $fail('API Key 无效', 'invalid_api_key');
    }
    $db = app_db();
    if (!$db) {
        $fail('API Key 无效', 'invalid_api_key');
    }
    try {
        $hash = hash('sha256', $token);
        $stmt = $db->prepare(
            'SELECT k.*, u.username, u.display_name, u.role, u.disabled AS user_disabled
             FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.key_hash = ? LIMIT 1'
        );
        $stmt->execute([$hash]);
        $row = $stmt->fetch();
    } catch (Throwable $e) {
        $row = null;
    }
    if (!$row) {
        $fail('API Key 无效', 'invalid_api_key');
    }
    if (!empty($row['revoked_at'])) {
        $fail('API Key 已撤销', 'key_revoked');
    }
    if ((int)($row['disabled'] ?? 0) === 1) {
        $fail('API Key 已禁用', 'key_disabled');
    }
    if (!empty($row['expires_at'])) {
        $exp = strtotime((string)$row['expires_at']);
        if ($exp !== false && $exp <= time()) {
            $fail('API Key 已过期', 'key_expired');
        }
    }
    if ((int)($row['user_disabled'] ?? 0) === 1) {
        $fail('账号已被禁用', 'user_disabled');
    }
    $scopes = [];
    $decoded = json_decode((string)($row['scopes'] ?? '[]'), true);
    if (is_array($decoded)) {
        foreach ($decoded as $sc) {
            $sc = trim((string)$sc);
            if (in_array($sc, API_KEY_SCOPES, true) && !in_array($sc, $scopes, true)) $scopes[] = $sc;
        }
    }
    $now = time();
    $last = !empty($row['last_used_at']) ? strtotime((string)$row['last_used_at']) : 0;
    if ($last === false || ($now - $last) > 60) {
        try {
            $db->prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?')->execute([gmdate('c', $now), (int)$row['id']]);
        } catch (Throwable $e) {
            // ignore write failures
        }
    }
    $GLOBALS['mm_api_identity'] = [
        'key_id' => (int)$row['id'],
        'key_name' => (string)$row['name'],
        'key_prefix' => (string)$row['prefix'],
        'key_suffix' => (string)$row['suffix'],
        'scopes' => $scopes,
        'expires_at' => !empty($row['expires_at']) ? (string)$row['expires_at'] : null,
        'created_at' => (string)$row['created_at'],
        'last_used_at' => !empty($row['last_used_at']) ? (string)$row['last_used_at'] : null,
        'user_id' => (int)$row['user_id'],
        'username' => (string)$row['username'],
        'display_name' => (string)$row['display_name'],
        'role' => (string)$row['role'],
    ];
}

function mm_api_identity(): ?array
{
    $id = isset($GLOBALS['mm_api_identity']) ? $GLOBALS['mm_api_identity'] : null;
    return is_array($id) ? $id : null;
}

function clear_session_auth(): void
{
    unset($_SESSION['mm_auth'], $_SESSION['mm_user_id'], $_SESSION['mm_username']);
}

/** 当前网页会话用户（校验账号仍存在且未被禁用，被禁用立即失效） */
function current_session_user(): ?array
{
    if (session_status() !== PHP_SESSION_ACTIVE) {
        start_session();
    }
    if (empty($_SESSION['mm_auth']) && empty($_SESSION['mm_user_id'])) {
        return null;
    }
    $db = app_db();
    if (!$db) {
        clear_session_auth();
        return null;
    }
    try {
        $uid = isset($_SESSION['mm_user_id']) ? (int)$_SESSION['mm_user_id'] : 0;
        if ($uid <= 0) {
            // 兼容旧会话：绑定到初始 admin 用户
            $row = $db->query("SELECT id, username, display_name, role, password_hash, disabled, created_at, updated_at, last_login_at FROM users WHERE username = 'admin' LIMIT 1")->fetch();
            if (!$row) {
                clear_session_auth();
                return null;
            }
            $uid = (int)$row['id'];
            $_SESSION['mm_user_id'] = $uid;
        } else {
            $stmt = $db->prepare('SELECT id, username, display_name, role, password_hash, disabled, created_at, updated_at, last_login_at FROM users WHERE id = ? LIMIT 1');
            $stmt->execute([$uid]);
            $row = $stmt->fetch();
        }
        if (!$row || (int)($row['disabled'] ?? 0) === 1) {
            clear_session_auth();
            return null;
        }
        return [
            'id' => (int)$row['id'],
            'username' => (string)$row['username'],
            'display_name' => (string)$row['display_name'],
            'role' => (string)$row['role'],
            'disabled' => (int)($row['disabled'] ?? 0),
            'created_at' => (string)($row['created_at'] ?? ''),
            'updated_at' => (string)($row['updated_at'] ?? ''),
            'last_login_at' => !empty($row['last_login_at']) ? (string)$row['last_login_at'] : null,
        ];
    } catch (Throwable $e) {
        clear_session_auth();
        return null;
    }
}

function auth_audit_event(PDO $db, string $type, string $action, string $description): void
{
    try {
        $opId = 'auth_' . gmdate('Ymd_His') . '_' . bin2hex(random_bytes(4));
        $now = gmdate('c');
        $db->prepare('INSERT INTO operations(id, type, item_id, status, created_at) VALUES (?, ?, NULL, ?, ?)')
            ->execute([$opId, $type, 'done', $now]);
        $db->prepare('INSERT INTO operation_steps(operation_id, action, src, dst, backup_path, status) VALUES (?, ?, ?, NULL, NULL, ?)')
            ->execute([$opId, $action, mb_substr($description, 0, 500), 'done']);
    } catch (Throwable $e) {
        // 审计失败不影响主流程
    }
}

function api_key_scopes_from_input($input): array
{
    if (is_string($input)) {
        $parts = preg_split('/[\s,]+/', trim($input));
        $input = is_array($parts) ? $parts : [];
    }
    if (!is_array($input)) {
        return ['scopes' => [], 'error' => 'Scope 必须为数组'];
    }
    $scopes = [];
    foreach ($input as $raw) {
        $sc = trim((string)$raw);
        if ($sc === '') continue;
        if (!in_array($sc, API_KEY_SCOPES, true)) {
            return ['scopes' => [], 'error' => '不支持的 Scope：' . $sc];
        }
        if (!in_array($sc, $scopes, true)) $scopes[] = $sc;
    }
    if (count($scopes) === 0) {
        return ['scopes' => [], 'error' => '请至少选择一个 Scope'];
    }
    // 统一顺序
    $ordered = [];
    foreach (API_KEY_SCOPES as $s) {
        if (in_array($s, $scopes, true)) $ordered[] = $s;
    }
    return ['scopes' => $ordered, 'error' => ''];
}

function api_key_expiry_from_input($input): array
{
    if ($input === null || (is_string($input) && trim($input) === '')) {
        return ['value' => null, 'error' => ''];
    }
    if (!is_string($input)) {
        return ['value' => null, 'error' => '过期时间格式不正确'];
    }
    $ts = strtotime(trim($input));
    if ($ts === false) {
        return ['value' => null, 'error' => '过期时间格式不正确'];
    }
    if ($ts <= time()) {
        return ['value' => null, 'error' => '过期时间必须晚于当前时间'];
    }
    return ['value' => gmdate('Y-m-d\TH:i:s\Z', $ts), 'error' => ''];
}

function api_key_status(array $row): string
{
    if (!empty($row['revoked_at'])) return 'revoked';
    if ((int)($row['disabled'] ?? 0) === 1) return 'disabled';
    if (!empty($row['expires_at'])) {
        $ts = strtotime((string)$row['expires_at']);
        if ($ts !== false && $ts <= time()) return 'expired';
    }
    return 'active';
}

function api_key_public(array $row): array
{
    $scopes = [];
    $decoded = json_decode((string)($row['scopes'] ?? '[]'), true);
    if (is_array($decoded)) {
        foreach ($decoded as $s) {
            $s = trim((string)$s);
            if ($s !== '') $scopes[] = $s;
        }
    }
    return [
        'id' => (int)$row['id'],
        'user_id' => (int)$row['user_id'],
        'name' => (string)$row['name'],
        'prefix' => (string)$row['prefix'],
        'suffix' => (string)$row['suffix'],
        'masked' => (string)$row['prefix'] . '...' . (string)$row['suffix'],
        'scopes' => $scopes,
        'expires_at' => !empty($row['expires_at']) ? (string)$row['expires_at'] : null,
        'created_at' => (string)$row['created_at'],
        'last_used_at' => !empty($row['last_used_at']) ? (string)$row['last_used_at'] : null,
        'revoked_at' => !empty($row['revoked_at']) ? (string)$row['revoked_at'] : null,
        'disabled' => (int)($row['disabled'] ?? 0) === 1,
        'status' => api_key_status($row),
    ];
}

function user_public(array $row): array
{
    return [
        'id' => (int)$row['id'],
        'username' => (string)$row['username'],
        'display_name' => (string)($row['display_name'] ?? ''),
        'role' => (string)$row['role'],
        'disabled' => (int)($row['disabled'] ?? 0) === 1,
        'created_at' => (string)($row['created_at'] ?? ''),
        'updated_at' => (string)($row['updated_at'] ?? ''),
        'last_login_at' => !empty($row['last_login_at']) ? (string)$row['last_login_at'] : null,
    ];
}

function api_key_create_for_user(PDO $db, int $userId, string $name, $scopesInput, $expiresInput): array
{
    $name = trim($name);
    if ($name === '' || mb_strlen($name) > 80) {
        return ['ok' => false, 'error' => 'Key 名称不能为空且不超过 80 个字符', 'code' => 'bad_name'];
    }
    $stmt = $db->prepare('SELECT * FROM users WHERE id = ? LIMIT 1');
    $stmt->execute([$userId]);
    $user = $stmt->fetch();
    if (!$user) return ['ok' => false, 'error' => '用户不存在', 'code' => 'user_not_found'];
    if ((int)$user['disabled'] === 1) return ['ok' => false, 'error' => '用户已禁用，无法创建 API Key', 'code' => 'user_disabled'];
    $scopeRes = api_key_scopes_from_input($scopesInput);
    if ($scopeRes['error'] !== '') return ['ok' => false, 'error' => $scopeRes['error'], 'code' => 'bad_scope'];
    $scopes = $scopeRes['scopes'];
    $expRes = api_key_expiry_from_input($expiresInput);
    if ($expRes['error'] !== '') return ['ok' => false, 'error' => $expRes['error'], 'code' => 'bad_expiry'];
    $plain = 'mm_' . rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    $prefix = substr($plain, 0, 11);
    $suffix = substr($plain, -4);
    $hash = hash('sha256', $plain);
    $now = gmdate('c');
    $stmt = $db->prepare(
        'INSERT INTO api_keys(user_id, name, prefix, suffix, key_hash, scopes, expires_at, created_at, last_used_at, revoked_at, disabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0)'
    );
    $stmt->execute([$userId, $name, $prefix, $suffix, $hash, json_encode($scopes, JSON_UNESCAPED_SLASHES), $expRes['value'], $now]);
    $id = (int)$db->lastInsertId();
    $stmt = $db->prepare('SELECT * FROM api_keys WHERE id = ?');
    $stmt->execute([$id]);
    $row = $stmt->fetch();
    $scopeText = implode(',', $scopes);
    auth_audit_event(
        $db,
        'auth-key-create',
        'create',
        '为用户 ' . (string)$user['username'] . ' 创建 API Key「' . $name . '」(前缀 ' . $prefix . '...' . $suffix . '，Scope ' . $scopeText . '，过期 ' . ($expRes['value'] ?? '永久') . ')'
    );
    return ['ok' => true, 'key' => $plain, 'record' => api_key_public($row)];
}

/** 修改现有 API Key 的 Scope；传入 $ownerUserId 时仅允许修改该用户自己的 Key */
function api_key_update_scopes(PDO $db, int $keyId, $scopesInput, ?int $ownerUserId = null): array
{
    $scopeRes = api_key_scopes_from_input($scopesInput);
    if ($scopeRes['error'] !== '') {
        return ['ok' => false, 'error' => $scopeRes['error'], 'code' => 'bad_scope'];
    }
    $newScopes = $scopeRes['scopes'];
    if ($ownerUserId === null) {
        $stmt = $db->prepare('SELECT k.*, u.username FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.id = ? LIMIT 1');
        $stmt->execute([$keyId]);
    } else {
        $stmt = $db->prepare('SELECT k.*, u.username FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.id = ? AND k.user_id = ? LIMIT 1');
        $stmt->execute([$keyId, $ownerUserId]);
    }
    $row = $stmt->fetch();
    if (!$row) {
        return ['ok' => false, 'error' => 'API Key 不存在', 'code' => 'key_not_found'];
    }
    if (!empty($row['revoked_at'])) {
        return ['ok' => false, 'error' => '已撤销的 API Key 不能修改权限', 'code' => 'key_revoked'];
    }
    $oldScopes = [];
    $decoded = json_decode((string)$row['scopes'], true);
    if (is_array($decoded)) {
        foreach ($decoded as $s) {
            $s = trim((string)$s);
            if ($s !== '') $oldScopes[] = $s;
        }
    }
    $encoded = json_encode($newScopes, JSON_UNESCAPED_SLASHES);
    if ($oldScopes !== $newScopes) {
        $db->prepare('UPDATE api_keys SET scopes = ? WHERE id = ?')->execute([$encoded, $keyId]);
        auth_audit_event(
            $db,
            'auth-key-update-scopes',
            'modify',
            '修改用户 ' . (string)$row['username'] . ' 的 API Key「' . (string)$row['name'] . '」(前缀 ' . (string)$row['prefix'] . '...' . (string)$row['suffix'] . ') 权限：' . (count($oldScopes) ? implode(',', $oldScopes) : '(无)') . ' -> ' . implode(',', $newScopes)
        );
    }
    $row['scopes'] = $encoded;
    return ['ok' => true, 'record' => api_key_public($row)];
}

// 每个请求自动解析 Authorization: Bearer（无效不降级）
mm_init_bearer();

/** 允许访问的媒体根目录真实路径（统一使用 / 分隔） */
function media_roots(): array
{
    static $roots = null;
    if ($roots !== null) {
        return $roots;
    }
    $settings = load_settings();
    $roots = [];
    foreach (['movie', 'tv'] as $kind) {
        foreach (media_roots_for_kind($kind) as $root) {
            $real = realpath($root);
            if ($real !== false) {
                $norm = rtrim(str_replace('\\', '/', $real), '/');
                if (!in_array($norm, $roots, true)) $roots[] = $norm;
            }
        }
    }
    return $roots;
}

function media_path_allowed(string $realPath): bool
{
    $norm = str_replace('\\', '/', $realPath);
    foreach (media_roots() as $root) {
        if ($norm === $root || strpos($norm, $root . '/') === 0) {
            return true;
        }
    }
    return false;
}

/** 指定类型（movie / tv）的媒体根目录（统一 / 分隔；优先 realpath，其次原始配置） */
function media_root_for_kind(string $kind): string
{
    $settings = load_settings();
    $root = isset($settings['roots'][$kind]) ? trim((string)$settings['roots'][$kind]) : '';
    if ($root === '') return '';
    $real = realpath($root);
    $path = $real !== false ? (string)$real : $root;
    return rtrim(str_replace('\\', '/', $path), '/');
}

/**
 * 将电影 / 电视剧媒体根目录下的绝对路径转为相对根目录的显示路径（统一 / 分隔）。
 * 根目录本身返回空字符串；不在根目录内（或未配置根）时返回规范化后的路径。
 */
function media_display_rel($path, string $kind): string
{
    $trimmed = rtrim(trim(str_replace('\\', '/', (string)$path)), '/');
    if ($trimmed === '') return '';
    $settings = load_settings();
    $candidates = [];
    $root = media_root_for_kind($kind);
    if ($root !== '') $candidates[] = $root;
    foreach (media_roots_for_kind($kind) as $extraRoot) {
        if ($extraRoot !== '' && !in_array($extraRoot, $candidates, true)) $candidates[] = $extraRoot;
    }
    $rawRoot = isset($settings['roots'][$kind]) ? rtrim(trim(str_replace('\\', '/', (string)$settings['roots'][$kind])), '/') : '';
    if ($rawRoot !== '' && !in_array($rawRoot, $candidates, true)) $candidates[] = $rawRoot;
    $real = realpath($trimmed);
    if ($real !== false) {
        $realNorm = rtrim(str_replace('\\', '/', (string)$real), '/');
        if ($realNorm !== '' && !in_array($realNorm, $candidates, true)) $candidates[] = $realNorm;
    }
    foreach ($candidates as $rootPath) {
        if ($rootPath === '') continue;
        if ($trimmed === $rootPath) return '';
        if (strpos($trimmed, $rootPath . '/') === 0) return substr($trimmed, strlen($rootPath) + 1);
        if (DIRECTORY_SEPARATOR === '\\' && stripos($trimmed, $rootPath . '/') === 0) {
            return substr($trimmed, strlen($rootPath) + 1);
        }
    }
    return $trimmed;
}

function engine_file(): string
{
    return data_dir() . '/engine/engine.bundle.mjs';
}

function node_bin(): string
{
    $settings = load_settings();
    $node = trim((string)($settings['node_bin'] ?? ''));
    return $node !== '' ? $node : 'node';
}

/**
 * 调用 Node 引擎命令。
 * @param array<int,string> $argv 引擎子命令及参数（自动 escapeshellarg）
 * @param array|string|null $payload 写入 stdin 的 JSON
 */
function engine_exec(array $argv, $payload = null, int $timeout = 120): array
{
    $file = engine_file();
    if (!is_file($file)) {
        return ['ok' => false, 'error' => 'Node 引擎 bundle 不存在：' . $file, 'exitCode' => -1];
    }
    $nodeExe = node_bin();
    $enginePath = $file;
    if (DIRECTORY_SEPARATOR === '\\') {
        // Windows 本地开发：以参数数组直接启动，绕过 cmd.exe 的引号/正斜杠解析问题
        $cmd = array_merge(
            [str_replace('/', '\\', $nodeExe), str_replace('/', '\\', $enginePath)],
            array_map(static fn($a) => (string)$a, array_values($argv))
        );
    } else {
        $cmd = escapeshellarg($nodeExe) . ' ' . escapeshellarg($enginePath);
        foreach ($argv as $a) {
            $cmd .= ' ' . escapeshellarg((string)$a);
        }
    }
    @set_time_limit($timeout + 15);
    $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $proc = @proc_open($cmd, $descriptors, $pipes);
    if (!is_resource($proc)) {
        return ['ok' => false, 'error' => '无法启动 Node 引擎（proc_open 失败）', 'exitCode' => -1];
    }
    if ($payload !== null) {
        $raw = is_string($payload) ? $payload : json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        @fwrite($pipes[0], (string)$raw);
    }
    @fclose($pipes[0]);
    $stdout = stream_get_contents($pipes[1]);
    @fclose($pipes[1]);
    $stderr = stream_get_contents($pipes[2]);
    @fclose($pipes[2]);
    $exit = proc_close($proc);
    $parsed = json_decode((string)$stdout, true);
    if (!is_array($parsed)) {
        return [
            'ok' => false,
            'error' => '引擎输出无法解析',
            'exitCode' => $exit,
            'stdout' => substr((string)$stdout, 0, 2000),
            'stderr' => substr((string)$stderr, 0, 2000),
        ];
    }
    $parsed['exitCode'] = $exit;
    if (is_string($stderr) && trim($stderr) !== '') {
        $parsed['stderr'] = substr($stderr, 0, 2000);
    }
    return $parsed;
}

/** LIKE 查询转义（配合 ESCAPE '\\' 使用） */
function like_term(string $q): string
{
    return '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $q) . '%';
}

function masked_settings(array $settings): array
{
    return [
        'tmdb_key_set' => (string)($settings['tmdb_key'] ?? '') !== '',
        'tmdb_key_len' => strlen((string)($settings['tmdb_key'] ?? '')),
        'omdb_key_set' => (string)($settings['omdb_key'] ?? '') !== '',
        'omdb_key_len' => strlen((string)($settings['omdb_key'] ?? '')),
        'jellyfin_url' => (string)($settings['jellyfin_url'] ?? ''),
        'jellyfin_key_set' => (string)($settings['jellyfin_key'] ?? '') !== '',
        'roots' => $settings['roots'],
        'media_roots' => media_roots_normalize($settings['media_roots'] ?? null, isset($settings['roots']) && is_array($settings['roots']) ? $settings['roots'] : []),
        'node_bin' => (string)($settings['node_bin'] ?? ''),
        'probe_file' => (string)($settings['probe_file'] ?? ''),
        'ffmpeg_bin' => (string)($settings['ffmpeg_bin'] ?? ''),
        'playback_max_concurrent' => (int)($settings['playback_max_concurrent'] ?? 2),
        'playback_idle_seconds' => (int)($settings['playback_idle_seconds'] ?? 120),
        'playback_session_ttl' => (int)($settings['playback_session_ttl'] ?? 7200),
        'playback_segment_seconds' => (int)($settings['playback_segment_seconds'] ?? 4),
        'playback_max_temp_mb' => (int)($settings['playback_max_temp_mb'] ?? 2048),
        'playback_global_temp_mb' => (int)($settings['playback_global_temp_mb'] ?? 4096),
        'playback_max_height' => (int)($settings['playback_max_height'] ?? 1080),
        'site_title' => (string)($settings['site_title'] ?? 'myMediaManager'),
        'site_subtitle' => (string)($settings['site_subtitle'] ?? ''),
        'site_intro' => (string)($settings['site_intro'] ?? ''),
        'site_footer' => (string)($settings['site_footer'] ?? ''),
    ];
}
