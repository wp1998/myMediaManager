<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = 'list';
$cfg = ['dataDir' => data_dir(), 'action' => 'list'];

if ($method === 'GET') {
    if (isset($_GET['action']) && is_string($_GET['action']) && trim($_GET['action']) !== '' && trim($_GET['action']) !== 'list') {
        json_error('该类型管理操作仅支持 POST', 405, 'method');
    }
} elseif ($method === 'POST') {
    require_csrf();
    $body = request_json();
    $action = isset($body['action']) && is_string($body['action']) ? trim($body['action']) : '';
    if (!in_array($action, ['save', 'delete', 'reset'], true)) {
        json_error('未知类型管理操作：' . $action, 400, 'bad_action');
    }
    $cfg['action'] = $action;
    if (array_key_exists('original', $body)) $cfg['original'] = $body['original'];
    if (array_key_exists('name', $body)) $cfg['name'] = $body['name'];
} else {
    json_error('仅支持 GET / POST', 405, 'method');
}

$result = engine_exec(['genres'], json_encode($cfg, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 30);
if (!is_array($result)) {
    json_error('类型管理引擎返回无效结果', 500, 'engine_failed');
}
json_out($result);
