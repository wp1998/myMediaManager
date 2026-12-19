<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$settings = load_settings();
$action = isset($_GET['action']) ? (string)$_GET['action'] : 'status';

if ($method === 'POST') {
    require_csrf();
    $body = request_json();
    if (isset($body['action']) && is_string($body['action']) && $body['action'] !== '') {
        $action = $body['action'];
    }
}

if (!in_array($action, ['run', 'undo', 'status', 'reset'], true)) {
    json_error('未知 P0 动作', 200, 'bad_action');
}

$roots = isset($settings['roots']) && is_array($settings['roots']) ? $settings['roots'] : [];
$movieRoot = isset($roots['movie']) ? (string)$roots['movie'] : '';
if ($movieRoot === '') {
    json_error('未配置电影根目录', 200, 'no_root');
}

$engineFile = data_dir() . '/engine/engine.bundle.mjs';
if (!is_file($engineFile)) {
    json_error('Node 引擎 bundle 不存在：' . $engineFile, 200, 'no_engine');
}

$config = [
    'action' => $action,
    'dataDir' => data_dir(),
    'roots' => $roots,
    'tmdbKey' => (string)($settings['tmdb_key'] ?? ''),
    'jellyfinUrl' => (string)($settings['jellyfin_url'] ?? ''),
    'jellyfinKey' => (string)($settings['jellyfin_key'] ?? ''),
    'p0Root' => rtrim($movieRoot, '/') . '/__mm_p0_test__',
    'tmdbId' => 10403,
    'language' => 'zh-CN',
];

$nodeBin = (string)($settings['node_bin'] ?? '');
$node = $nodeBin !== '' ? $nodeBin : 'node';
$cmd = escapeshellarg($node) . ' ' . escapeshellarg($engineFile) . ' p0 --config-stdin';

@set_time_limit(180);
$descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
$proc = @proc_open($cmd, $descriptors, $pipes);
if (!is_resource($proc)) {
    json_error('无法启动 Node 引擎', 200, 'proc_open_failed');
}
@fwrite($pipes[0], json_encode($config, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
@fclose($pipes[0]);
$stdout = stream_get_contents($pipes[1]);
@fclose($pipes[1]);
$stderr = stream_get_contents($pipes[2]);
@fclose($pipes[2]);
$exitCode = proc_close($proc);
$parsed = json_decode((string)$stdout, true);
if (!is_array($parsed)) {
    json_out([
        'ok' => false,
        'action' => $action,
        'error' => '引擎输出无法解析',
        'exitCode' => $exitCode,
        'stdout' => substr((string)$stdout, 0, 2000),
        'stderr' => substr((string)$stderr, 0, 2000),
        'steps' => [],
    ]);
}
$parsed['exitCode'] = $exitCode;
if (is_string($stderr) && trim($stderr) !== '') {
    $parsed['stderr'] = substr($stderr, 0, 2000);
}
json_out($parsed);
