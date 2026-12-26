<?php
declare(strict_types=1);

ini_set('display_errors', '0');
error_reporting(E_ALL);
if (!defined('MM_APP')) {
    define('MM_APP', true);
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
        'node_bin' => '/usr/local/bin/node',
        'probe_file' => '',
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
    return $settings;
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
    start_session();
    if (empty($_SESSION['mm_auth'])) {
        json_out(['ok' => false, 'error' => '未登录', 'code' => 'unauthorized'], 401);
    }
}

function is_authenticated(): bool
{
    start_session();
    return !empty($_SESSION['mm_auth']);
}

function require_csrf(): void
{
    $token = isset($_SERVER['HTTP_X_CSRF_TOKEN']) ? (string)$_SERVER['HTTP_X_CSRF_TOKEN'] : '';
    $expected = isset($_SESSION['mm_csrf']) ? (string)$_SESSION['mm_csrf'] : '';
    if ($expected === '' || $token === '' || !hash_equals($expected, $token)) {
        json_error('CSRF 校验失败', 403, 'csrf');
    }
}

/** 打开应用数据库（只读查询用途）。数据库或 P1 表尚未建立时返回 null。 */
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
        $pdo->exec('PRAGMA busy_timeout=5000');
        $has = $pdo->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='items' LIMIT 1")->fetchColumn();
        if (!$has) {
            $cached = null;
            return null;
        }
        $cached = $pdo;
        return $pdo;
    } catch (Throwable $e) {
        $cached = null;
        return null;
    }
}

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
        $root = isset($settings['roots'][$kind]) ? (string)$settings['roots'][$kind] : '';
        if ($root === '') continue;
        $real = realpath($root);
        if ($real !== false) {
            $roots[] = rtrim(str_replace('\\', '/', $real), '/');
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
        'node_bin' => (string)($settings['node_bin'] ?? ''),
        'probe_file' => (string)($settings['probe_file'] ?? ''),
        'site_title' => (string)($settings['site_title'] ?? 'myMediaManager'),
        'site_subtitle' => (string)($settings['site_subtitle'] ?? ''),
        'site_intro' => (string)($settings['site_intro'] ?? ''),
        'site_footer' => (string)($settings['site_footer'] ?? ''),
    ];
}
