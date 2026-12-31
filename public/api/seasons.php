<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'POST') json_error('仅支持 POST', 405, 'method');
require_csrf();
$body = request_json();
$action = isset($body['action']) && is_string($body['action']) ? trim($body['action']) : 'normalize';
if ($action === 'sync_expected') {
    if (!is_file(engine_file())) json_error('Node 引擎 bundle 不存在：' . engine_file(), 200, 'no_engine');
    $settings = load_settings();
    $tmdbKey = trim((string)($settings['tmdb_key'] ?? ''));
    if ($tmdbKey === '') json_error('未配置 TMDB API Key', 200, 'no_tmdb_key');
    $scanLock = data_dir() . '/scan.lock';
    if (is_file($scanLock)) {
        $age = time() - (int)@filemtime($scanLock);
        if ($age < 7200) json_error('扫描正在进行中，请等待扫描完成后再执行人工操作', 409, 'scan_running');
    }
    $lockFile = data_dir() . '/manage.lock';
    $lockFp = @fopen($lockFile, 'c');
    if (!$lockFp) json_error('无法创建人工管理锁文件', 500, 'lock_failed');
    if (!@flock($lockFp, LOCK_EX | LOCK_NB)) {
        @fclose($lockFp);
        json_error('另一个人工管理操作正在进行中，请稍后重试', 409, 'manage_busy');
    }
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
    $res = engine_exec(['tv-seasons-backfill'], json_encode($cfg, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 300);
    @flock($lockFp, LOCK_UN);
    @fclose($lockFp);
    if (empty($res['ok'])) {
        $msg = isset($res['error']) && is_string($res['error']) && $res['error'] !== '' ? $res['error'] : '电视剧预期季回填失败';
        json_error($msg, 200, 'tv_seasons_sync_failed');
    }
    json_out($res);
}
if ($action !== 'normalize') json_error('未知操作', 400, 'bad_action');
if (!is_file(engine_file())) json_error('Node 引擎 bundle 不存在：' . engine_file(), 200, 'no_engine');
$settings = load_settings();
$roots = isset($settings['roots']) && is_array($settings['roots']) ? $settings['roots'] : [];
$applyRaw = array_key_exists('apply', $body) ? $body['apply'] : false;
$apply = $applyRaw === true || $applyRaw === 1 || $applyRaw === '1' || $applyRaw === 'true';
$lockFp = null;
if ($apply) {
    // 写操作：扫描进行中时拒绝，并与其它人工管理操作互斥
    $scanLock = data_dir() . '/scan.lock';
    if (is_file($scanLock)) {
        $age = time() - (int)@filemtime($scanLock);
        if ($age < 7200) json_error('扫描正在进行中，请等待扫描完成后再执行人工操作', 409, 'scan_running');
    }
    $lockFile = data_dir() . '/manage.lock';
    $lockFp = @fopen($lockFile, 'c');
    if (!$lockFp) json_error('无法创建人工管理锁文件', 500, 'lock_failed');
    if (!@flock($lockFp, LOCK_EX | LOCK_NB)) {
        @fclose($lockFp);
        $lockFp = null;
        json_error('另一个人工管理操作正在进行中，请稍后重试', 409, 'manage_busy');
    }
}
$cfg = [
    'dataDir' => data_dir(),
    'roots' => $roots,
    'media_roots' => isset($settings['media_roots']) && is_array($settings['media_roots']) ? $settings['media_roots'] : [],
    'apply' => $apply,
];
$itemId = isset($body['itemId']) && is_string($body['itemId']) ? trim($body['itemId']) : '';
if ($itemId !== '') {
    $db = app_db();
    if (!$db) json_error('数据库尚未初始化', 200, 'not_initialized');
    $stmt = $db->prepare("SELECT folder_path FROM items WHERE id = ? AND type = 'tv'");
    $stmt->execute([$itemId]);
    $folderPath = trim((string)$stmt->fetchColumn());
    if ($folderPath === '') json_error('未找到电视剧条目：' . $itemId, 200, 'not_found');
    $folderReal = realpath($folderPath);
    if ($folderReal === false) json_error('电视剧目录不存在', 200, 'bad_path');
    $folderNorm = str_replace('\\', '/', $folderReal);
    $insideTvRoot = false;
    foreach (media_roots_for_kind('tv') as $tvRootNorm) {
        if ($folderNorm !== $tvRootNorm && strpos($folderNorm, $tvRootNorm . '/') === 0) {
            $insideTvRoot = true;
            break;
        }
    }
    if (!$insideTvRoot) {
        json_error('电视剧目录不在配置的电视剧根目录内', 200, 'bad_path');
    }
    $cfg['targets'] = [$folderPath];
}
$res = engine_exec(['normalize-season-dirs'], json_encode($cfg, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 300);
if (is_resource($lockFp)) {
    @flock($lockFp, LOCK_UN);
    @fclose($lockFp);
}
if (empty($res['ok'])) {
    $msg = isset($res['error']) && is_string($res['error']) && $res['error'] !== '' ? $res['error'] : '季目录规范化失败';
    if (!empty($res['changes']) || !empty($res['skipped'])) {
        $res['error'] = $msg;
        json_out($res);
    }
    json_error($msg, 200, 'normalize_failed');
}
json_out($res);
