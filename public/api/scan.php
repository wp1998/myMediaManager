<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();

$action = isset($_GET['action']) ? (string)$_GET['action'] : 'latest';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

function scan_lock_file(): string
{
    return data_dir() . '/scan.lock';
}

function scan_latest(PDO $db): ?array
{
    $row = $db->query("SELECT * FROM jobs WHERE type = 'scan' ORDER BY created_at DESC LIMIT 1")->fetch();
    if (!$row) return null;
    if (isset($row['result_json']) && is_string($row['result_json']) && $row['result_json'] !== '') {
        $decoded = json_decode($row['result_json'], true);
        $row['result'] = is_array($decoded) ? $decoded : null;
    } else {
        $row['result'] = null;
    }
    unset($row['result_json'], $row['payload_json']);
    return $row;
}

if ($action === 'latest' || $action === 'status') {
    $db = app_db();
    if (!$db) {
        json_out(['ok' => true, 'initialized' => false, 'job' => null, 'running' => is_file(scan_lock_file())]);
    }
    if ($action === 'status') {
        $id = isset($_GET['id']) ? trim((string)$_GET['id']) : '';
        if ($id === '') json_error('缺少 id', 400, 'bad_id');
        $stmt = $db->prepare("SELECT * FROM jobs WHERE id = ? AND type = 'scan'");
        $stmt->execute([$id]);
        $row = $stmt->fetch();
        if (!$row) {
            json_out(['ok' => true, 'job' => null, 'pending' => true, 'running' => is_file(scan_lock_file())]);
        }
        if (isset($row['result_json']) && is_string($row['result_json']) && $row['result_json'] !== '') {
            $decoded = json_decode($row['result_json'], true);
            $row['result'] = is_array($decoded) ? $decoded : null;
        } else {
            $row['result'] = null;
        }
        unset($row['result_json'], $row['payload_json']);
        json_out(['ok' => true, 'job' => $row, 'running' => is_file(scan_lock_file())]);
    }
    json_out(['ok' => true, 'initialized' => true, 'job' => scan_latest($db), 'running' => is_file(scan_lock_file())]);
}

if ($action === 'start') {
    if ($method !== 'POST') json_error('仅支持 POST', 405, 'method');
    require_csrf();
    if (!is_file(engine_file())) {
        json_error('Node 引擎 bundle 不存在：' . engine_file(), 200, 'no_engine');
    }
    $lock = scan_lock_file();
    if (is_file($lock)) {
        $age = time() - (int)@filemtime($lock);
        if ($age < 7200) {
            $db = app_db();
            json_out([
                'ok' => true,
                'already' => true,
                'jobId' => trim((string)@file_get_contents($lock)),
                'message' => '扫描正在进行中',
                'job' => $db ? scan_latest($db) : null,
                'running' => true,
            ]);
        }
        @unlink($lock);
    }
    $settings = load_settings();
    $jobId = 'scan_' . date('Ymd_His') . '_' . bin2hex(random_bytes(3));
    $cfgFile = data_dir() . '/scan-config-' . $jobId . '.json';
    $cfg = [
        'dataDir' => data_dir(),
        'jobId' => $jobId,
        'roots' => $settings['roots'],
        'media_roots' => isset($settings['media_roots']) && is_array($settings['media_roots']) ? $settings['media_roots'] : [],
    ];
    if (@file_put_contents($cfgFile, json_encode($cfg, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)) === false) {
        json_error('无法写入扫描配置：数据目录不可写', 200, 'write_failed');
    }
    @file_put_contents($lock, $jobId);
    $logDir = data_dir() . '/logs';
    if (!is_dir($logDir)) @mkdir($logDir, 0775, true);
    $logFile = $logDir . '/scan-' . $jobId . '.log';
    $cmd = 'nohup ' . escapeshellarg(node_bin()) . ' ' . escapeshellarg(engine_file()) . ' scan '
        . escapeshellarg($jobId) . ' ' . escapeshellarg($cfgFile)
        . ' >> ' . escapeshellarg($logFile) . ' 2>&1 & echo $!';
    $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $proc = @proc_open($cmd, $descriptors, $pipes);
    if (!is_resource($proc)) {
        @unlink($lock);
        json_error('无法启动扫描进程（proc_open 失败）', 200, 'proc_open_failed');
    }
    @fclose($pipes[0]);
    $pid = trim((string)stream_get_contents($pipes[1]));
    @fclose($pipes[1]);
    @fclose($pipes[2]);
    proc_close($proc);
    json_out(['ok' => true, 'jobId' => $jobId, 'pid' => $pid, 'running' => true, 'log' => $logFile]);
}

json_error('未知操作', 400, 'bad_action');
