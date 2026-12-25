<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = isset($_GET['action']) ? trim((string)$_GET['action']) : 'summary';

function imdb_lock_file(): string
{
    return data_dir() . '/imdb.lock';
}

function imdb_stop_file(): string
{
    return data_dir() . '/imdb-sync.stop';
}

function imdb_decode_job(?array $row): ?array
{
    if (!$row) return null;
    if (isset($row['result_json']) && is_string($row['result_json']) && $row['result_json'] !== '') {
        $decoded = json_decode($row['result_json'], true);
        $row['result'] = is_array($decoded) ? $decoded : null;
    } else {
        $row['result'] = null;
    }
    if (isset($row['payload_json']) && is_string($row['payload_json']) && $row['payload_json'] !== '') {
        $decoded = json_decode($row['payload_json'], true);
        $row['payload'] = is_array($decoded) ? $decoded : null;
    }
    unset($row['result_json'], $row['payload_json']);
    return $row;
}

function imdb_latest_job(PDO $db): ?array
{
    try {
        $row = $db->query("SELECT * FROM jobs WHERE type = 'imdb_sync' ORDER BY created_at DESC LIMIT 1")->fetch();
        return is_array($row) ? imdb_decode_job($row) : null;
    } catch (Throwable $e) {
        return null;
    }
}

function imdb_lock_running(): bool
{
    $lock = imdb_lock_file();
    if (!is_file($lock)) return false;
    $age = time() - (int)@filemtime($lock);
    if ($age >= 7200) {
        @unlink($lock);
        return false;
    }
    return true;
}

function imdb_usage_today(PDO $db): int
{
    try {
        $stmt = $db->prepare('SELECT requests FROM api_usage WHERE provider = ? AND day = ?');
        $stmt->execute(['omdb', gmdate('Y-m-d')]);
        return (int)$stmt->fetchColumn();
    } catch (Throwable $e) {
        return 0;
    }
}

function imdb_summary(PDO $db): array
{
    $items = [
        'movie' => ['total' => 0, 'imdb' => 0, 'tmdb' => 0, 'pending' => 0, 'no_rating' => 0],
        'tv' => ['total' => 0, 'imdb' => 0, 'tmdb' => 0, 'pending' => 0, 'no_rating' => 0],
    ];
    $episodes = ['total' => 0, 'imdb' => 0, 'tmdb' => 0, 'pending' => 0, 'no_rating' => 0, 'ineligible' => 0];
    try {
        $rows = $db->query(
            "SELECT type, COUNT(*) AS total,
                    SUM(CASE WHEN imdb_rating IS NOT NULL THEN 1 ELSE 0 END) AS imdb_count,
                    SUM(CASE WHEN tmdb_rating IS NOT NULL THEN 1 ELSE 0 END) AS tmdb_count,
                    SUM(CASE WHEN imdb_rating IS NULL AND imdb_checked_at IS NULL THEN 1 ELSE 0 END) AS pending_count,
                    SUM(CASE WHEN imdb_rating IS NULL AND imdb_checked_at IS NOT NULL THEN 1 ELSE 0 END) AS no_rating_count
             FROM items GROUP BY type"
        )->fetchAll();
        foreach ($rows as $r) {
            $t = (string)$r['type'];
            if (!isset($items[$t])) continue;
            $items[$t] = [
                'total' => (int)$r['total'],
                'imdb' => (int)$r['imdb_count'],
                'tmdb' => (int)$r['tmdb_count'],
                'pending' => (int)$r['pending_count'],
                'no_rating' => (int)$r['no_rating_count'],
            ];
        }
        $ep = $db->query(
            "SELECT COUNT(*) AS total,
                    SUM(CASE WHEN imdb_rating IS NOT NULL THEN 1 ELSE 0 END) AS imdb_count,
                    SUM(CASE WHEN tmdb_rating IS NOT NULL THEN 1 ELSE 0 END) AS tmdb_count,
                    SUM(CASE WHEN season IS NOT NULL AND episode IS NOT NULL AND imdb_rating IS NULL AND imdb_checked_at IS NULL THEN 1 ELSE 0 END) AS pending_count,
                    SUM(CASE WHEN season IS NOT NULL AND episode IS NOT NULL AND imdb_rating IS NULL AND imdb_checked_at IS NOT NULL THEN 1 ELSE 0 END) AS no_rating_count,
                    SUM(CASE WHEN season IS NULL OR episode IS NULL THEN 1 ELSE 0 END) AS ineligible_count
             FROM episodes"
        )->fetch();
        if (is_array($ep)) {
            $episodes = [
                'total' => (int)$ep['total'],
                'imdb' => (int)$ep['imdb_count'],
                'tmdb' => (int)$ep['tmdb_count'],
                'pending' => (int)$ep['pending_count'],
                'no_rating' => (int)$ep['no_rating_count'],
                'ineligible' => (int)$ep['ineligible_count'],
            ];
        }
    } catch (Throwable $e) {
        // 旧库尚未迁移时返回零值
    }
    return [
        'movies' => $items['movie'],
        'tv' => $items['tv'],
        'episodes' => $episodes,
        'items_pending' => $items['movie']['pending'] + $items['tv']['pending'],
        'total_pending' => $items['movie']['pending'] + $items['tv']['pending'] + $episodes['pending'],
    ];
}

if ($method === 'GET') {
    if ($action !== 'summary' && $action !== 'status') json_error('未知操作', 400, 'bad_action');
    $settings = load_settings();
    $db = app_db();
    $dailyLimit = 900;
    $todayUsed = $db ? imdb_usage_today($db) : 0;
    $job = null;
    $running = imdb_lock_running();
    if ($db) {
        if ($action === 'status' && isset($_GET['id']) && trim((string)$_GET['id']) !== '') {
            try {
                $stmt = $db->prepare("SELECT * FROM jobs WHERE id = ? AND type = 'imdb_sync'");
                $stmt->execute([trim((string)$_GET['id'])]);
                $row = $stmt->fetch();
                $job = is_array($row) ? imdb_decode_job($row) : null;
            } catch (Throwable $e) {
                $job = null;
            }
        } else {
            $job = imdb_latest_job($db);
        }
    }
    $remainingToday = max(0, $dailyLimit - $todayUsed);
    json_out([
        'ok' => true,
        'has_key' => trim((string)($settings['omdb_key'] ?? '')) !== '',
        'daily_limit' => $dailyLimit,
        'today_used' => $todayUsed,
        'remaining_today' => $remainingToday,
        'counts' => $db ? imdb_summary($db) : null,
        'job' => $job,
        'running' => $running,
    ]);
}

if ($method !== 'POST') json_error('仅支持 GET/POST', 405, 'method');
require_csrf();
$body = request_json();
if (isset($body['action']) && is_string($body['action']) && trim($body['action']) !== '') {
    $action = trim($body['action']);
}
$settings = load_settings();

if ($action === 'test') {
    $key = trim((string)($settings['omdb_key'] ?? ''));
    if ($key === '') json_error('未配置 OMDb API Key，请先保存 Key 后再测试', 200, 'no_omdb_key');
    $res = engine_exec(['omdb-test'], json_encode(['omdbKey' => $key], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 30);
    if (empty($res['ok'])) {
        $msg = isset($res['error']) && is_string($res['error']) && $res['error'] !== '' ? $res['error'] : 'OMDb 测试失败';
        json_error($msg, 200, 'omdb_test_failed');
    }
    json_out([
        'ok' => true,
        'result' => isset($res['result']) && is_array($res['result']) ? $res['result'] : null,
    ]);
}

if ($action === 'start') {
    if (!is_file(engine_file())) {
        json_error('Node 引擎 bundle 不存在：' . engine_file(), 200, 'no_engine');
    }
    $key = trim((string)($settings['omdb_key'] ?? ''));
    if ($key === '') json_error('未配置 OMDb API Key，请先在设置页填写并保存', 200, 'no_omdb_key');
    $scanLock = data_dir() . '/scan.lock';
    if (is_file($scanLock) && time() - (int)@filemtime($scanLock) < 7200) {
        json_error('扫描正在进行中，请等待扫描完成后再同步 IMDb 评分', 409, 'scan_running');
    }
    $lock = imdb_lock_file();
    if (imdb_lock_running()) {
        $db = app_db();
        $current = trim((string)@file_get_contents($lock));
        json_out([
            'ok' => true,
            'already' => true,
            'jobId' => $current,
            'message' => 'IMDb 评分同步正在进行中',
            'job' => $db ? imdb_latest_job($db) : null,
            'running' => true,
        ]);
    }
    $dailyLimit = 900;
    if (isset($body['daily_limit']) && is_numeric($body['daily_limit'])) {
        $dailyLimit = max(1, min(100000, (int)$body['daily_limit']));
    }
    $force = isset($body['force']) && $body['force'] === true;
    $jobId = 'imdb_' . date('Ymd_His') . '_' . bin2hex(random_bytes(3));
    $cfgFile = data_dir() . '/imdb-config-' . $jobId . '.json';
    $cfg = [
        'dataDir' => data_dir(),
        'jobId' => $jobId,
        'omdbKey' => $key,
        'dailyLimit' => $dailyLimit,
        'force' => $force,
    ];
    if (@file_put_contents($cfgFile, json_encode($cfg, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)) === false) {
        json_error('无法写入 IMDb 同步配置：数据目录不可写', 200, 'write_failed');
    }
    @chmod($cfgFile, 0600);
    @file_put_contents($lock, $jobId);
    $logDir = data_dir() . '/logs';
    if (!is_dir($logDir)) @mkdir($logDir, 0775, true);
    $logFile = $logDir . '/imdb-' . $jobId . '.log';
    $cmd = 'nohup ' . escapeshellarg(node_bin()) . ' ' . escapeshellarg(engine_file()) . ' imdb-sync '
        . escapeshellarg($jobId) . ' ' . escapeshellarg($cfgFile)
        . ' >> ' . escapeshellarg($logFile) . ' 2>&1 & echo $!';
    $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $proc = @proc_open($cmd, $descriptors, $pipes);
    if (!is_resource($proc)) {
        @unlink($lock);
        @unlink($cfgFile);
        json_error('无法启动 IMDb 同步进程（proc_open 失败）', 200, 'proc_open_failed');
    }
    @fclose($pipes[0]);
    $pid = trim((string)stream_get_contents($pipes[1]));
    @fclose($pipes[1]);
    @fclose($pipes[2]);
    proc_close($proc);
    json_out([
        'ok' => true,
        'jobId' => $jobId,
        'pid' => $pid,
        'running' => true,
        'daily_limit' => $dailyLimit,
        'force' => $force,
        'log' => $logFile,
    ]);
}

if ($action === 'stop') {
    $lock = imdb_lock_file();
    if (!is_file($lock)) {
        json_out(['ok' => true, 'stopped' => false, 'message' => '当前没有正在进行的 IMDb 同步']);
    }
    $jobId = trim((string)@file_get_contents($lock));
    if ($jobId === '') $jobId = '*';
    if (@file_put_contents(imdb_stop_file(), $jobId) === false) {
        json_error('无法写入停止标记', 200, 'write_failed');
    }
    json_out(['ok' => true, 'stopped' => true, 'jobId' => $jobId, 'message' => '已发送停止请求']);
}

json_error('未知操作', 400, 'bad_action');
