<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    json_error('仅支持 POST', 405, 'method');
}

$body = request_json();
$id = isset($body['id']) ? trim((string)$body['id']) : '';
if ($id === '' || !preg_match('/^[A-Za-z0-9_-]+$/', $id)) {
    json_error('无效的人物 ID', 200, 'bad_id');
}

// 人物资料尚未刮削时允许未登录访问（首次打开自动刮削）；已有资料后刷新仅登录用户可操作
$hasDetails = false;
$db = app_db();
if ($db) {
    try {
        $stmt = $db->prepare('SELECT details_updated_at FROM people WHERE id = ?');
        $stmt->execute([$id]);
        $row = $stmt->fetch();
        if ($row && trim((string)($row['details_updated_at'] ?? '')) !== '') {
            $hasDetails = true;
        }
    } catch (Throwable $e) {
        $hasDetails = false;
    }
}
if ($hasDetails) {
    require_auth();
    require_csrf();
}

$settings = load_settings();
$tmdbKey = trim((string)($settings['tmdb_key'] ?? ''));
if ($tmdbKey === '') {
    json_error('未配置 TMDB API Key，请在设置中配置后重试', 200, 'no_tmdb_key');
}
$res = engine_exec(['person-scrape'], [
    'dataDir' => data_dir(),
    'personId' => $id,
    'tmdbKey' => $tmdbKey,
    'language' => 'zh-CN',
], 45);
if (empty($res['ok'])) {
    json_error((string)($res['error'] ?? '刮削人物详情失败'), 200, 'scrape_failed');
}
json_out([
    'ok' => true,
    'personId' => $id,
    'tmdbId' => isset($res['tmdbId']) ? (string)$res['tmdbId'] : null,
]);
