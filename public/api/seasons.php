<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'POST') json_error('仅支持 POST', 405, 'method');
require_csrf();
$body = request_json();
$action = isset($body['action']) && is_string($body['action']) ? trim($body['action']) : 'normalize';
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
    'apply' => $apply,
];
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
