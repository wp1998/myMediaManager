<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'POST') json_error('仅支持 POST', 405, 'method');
require_csrf();
$body = request_json();
$action = isset($body['action']) && is_string($body['action']) ? trim($body['action']) : 'backfill';
if ($action !== 'backfill') json_error('未知操作', 400, 'bad_action');
if (!is_file(engine_file())) json_error('Node 引擎 bundle 不存在：' . engine_file(), 200, 'no_engine');
$settings = load_settings();
$tmdbKey = trim((string)($settings['tmdb_key'] ?? ''));
if ($tmdbKey === '') json_error('未配置 TMDB API Key', 200, 'no_tmdb_key');
$forceRaw = isset($body['force']) ? $body['force'] : false;
$force = $forceRaw === true || $forceRaw === 1 || $forceRaw === '1' || $forceRaw === 'true';
$cfg = [
    'dataDir' => data_dir(),
    'tmdbKey' => $tmdbKey,
    'language' => 'zh-CN',
    'limit' => isset($body['limit']) && is_numeric($body['limit']) ? (int)$body['limit'] : 60,
    'afterId' => isset($body['afterId']) && is_string($body['afterId']) ? $body['afterId'] : '',
    'force' => $force,
];
$res = engine_exec(['companies-backfill'], json_encode($cfg, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 180);
if (empty($res['ok'])) {
    $msg = isset($res['error']) && is_string($res['error']) && $res['error'] !== '' ? $res['error'] : '公司/平台回填失败';
    json_error($msg, 200, 'backfill_failed');
}
json_out($res);
