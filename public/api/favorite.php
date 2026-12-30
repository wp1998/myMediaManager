<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

function favorite_fail(string $message, string $code, int $httpStatus = 400): void
{
    json_out(['ok' => false, 'error' => $message, 'code' => $code, 'httpStatus' => $httpStatus], 200);
}

function favorite_media_kind(string $kind): string
{
    $kind = strtolower(trim($kind));
    if ($kind === 'movie' || $kind === 'movies') return 'movie';
    if ($kind === 'tv' || $kind === 'series' || $kind === 'show') return 'tv';
    return '';
}

function favorite_media_id_valid(string $id): bool
{
    return (bool)preg_match('/^[A-Za-z0-9_.-]{1,120}$/', $id);
}

function favorite_summary(array $row): array
{
    return [
        'id' => (string)$row['id'],
        'type' => (string)$row['media_kind'],
        'title' => (string)($row['title'] ?? ''),
        'original_title' => (string)($row['original_title'] ?? ''),
        'year' => $row['year'] !== null ? (int)$row['year'] : null,
        'rating' => $row['rating'] !== null ? (float)$row['rating'] : null,
        'poster_path' => (string)($row['poster_path'] ?? ''),
        'favorite' => true,
        'created_at' => (string)$row['created_at'],
    ];
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'GET') {
    $identity = require_personal_user('personal:read');
    $db = app_db();
    if (!$db) favorite_fail('数据库尚未初始化', 'not_initialized', 500);
    $action = isset($_GET['action']) ? trim((string)$_GET['action']) : 'list';
    $userId = (int)$identity['user_id'];

    if ($action === 'status' || $action === 'get') {
        $id = trim((string)($_GET['id'] ?? ($_GET['itemId'] ?? ($_GET['item_id'] ?? ''))));
        $kind = favorite_media_kind((string)($_GET['type'] ?? ($_GET['mediaType'] ?? '')));
        if ($id === '' || !favorite_media_id_valid($id) || $kind === '') favorite_fail('请提供有效的媒体类型和条目 ID', 'bad_request');
        $stmt = $db->prepare('SELECT 1 FROM user_media_favorites WHERE user_id = ? AND media_kind = ? AND media_id = ? LIMIT 1');
        $stmt->execute([$userId, $kind, $id]);
        json_out(['ok' => true, 'id' => $id, 'type' => $kind, 'favorite' => (bool)$stmt->fetchColumn()]);
    }

    if ($action !== 'list') favorite_fail('未知操作', 'bad_action');
    $kind = favorite_media_kind((string)($_GET['type'] ?? ''));
    if (isset($_GET['type']) && trim((string)$_GET['type']) !== '' && $kind === '') favorite_fail('媒体类型只能是 movie 或 tv', 'bad_media_type');
    $page = max(1, (int)($_GET['page'] ?? 1));
    $pageSize = min(100, max(1, (int)($_GET['pageSize'] ?? ($_GET['limit'] ?? 40))));
    $whereKind = $kind !== '' ? ' AND f.media_kind = ?' : '';
    $params = $kind !== '' ? [$userId, $kind] : [$userId];
    $count = $db->prepare('SELECT COUNT(*) FROM user_media_favorites f WHERE f.user_id = ?' . $whereKind);
    $count->execute($params);
    $total = (int)$count->fetchColumn();
    $stmt = $db->prepare(
        'SELECT f.media_kind, f.media_id AS id, f.created_at, i.title, i.original_title, i.year, i.rating, i.poster_path
         FROM user_media_favorites f
         JOIN items i ON i.id = f.media_id AND i.type = f.media_kind
         WHERE f.user_id = ?' . $whereKind . '
         ORDER BY f.created_at DESC, f.media_id DESC
         LIMIT ' . $pageSize . ' OFFSET ' . (($page - 1) * $pageSize)
    );
    $stmt->execute($params);
    $items = [];
    foreach ($stmt->fetchAll() as $row) $items[] = favorite_summary($row);
    json_out(['ok' => true, 'items' => $items, 'total' => $total, 'page' => $page, 'pageSize' => $pageSize]);
}

if ($method !== 'POST') favorite_fail('仅支持 GET/POST', 'method', 405);
$identity = require_personal_user('personal:write');
$body = request_json();
$id = trim((string)($body['id'] ?? ($body['itemId'] ?? ($body['item_id'] ?? ''))));
$kind = favorite_media_kind((string)($body['type'] ?? ($body['mediaType'] ?? '')));
if ($id === '' || !favorite_media_id_valid($id) || $kind === '') favorite_fail('请提供有效的媒体类型和条目 ID', 'bad_request');
if (!array_key_exists('liked', $body) || !is_bool($body['liked'])) favorite_fail('liked 必须为布尔值', 'bad_request');

$db = app_db();
if (!$db) favorite_fail('数据库尚未初始化', 'not_initialized', 500);
$stmt = $db->prepare('SELECT id FROM items WHERE id = ? AND type = ? LIMIT 1');
$stmt->execute([$id, $kind]);
if (!$stmt->fetchColumn()) favorite_fail('影视条目不存在', 'not_found', 404);

$userId = (int)$identity['user_id'];
if ($body['liked']) {
    $stmt = $db->prepare(
        'INSERT INTO user_media_favorites(user_id, media_kind, media_id, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, media_kind, media_id) DO NOTHING'
    );
    $stmt->execute([$userId, $kind, $id, gmdate('c')]);
} else {
    $stmt = $db->prepare('DELETE FROM user_media_favorites WHERE user_id = ? AND media_kind = ? AND media_id = ?');
    $stmt->execute([$userId, $kind, $id]);
}

json_out(['ok' => true, 'id' => $id, 'type' => $kind, 'favorite' => (bool)$body['liked']]);
