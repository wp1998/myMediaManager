<?php
/**
 * 客户端播放进度同步接口（Bearer API Key）。
 *
 * GET  ?action=list[&limit=50]  返回当前用户的最近播放进度（电影/分集）
 * POST JSON { episodeId? | itemId, positionMs, durationMs, playing, finished }
 *      保存进度；finished=true 时删除该条进度。
 *
 * 读取允许 catalog:read 或 playback:play，写入需要 playback:play。
 */
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$identity = require_api_identity([], true);
$scopes = isset($identity['scopes']) && is_array($identity['scopes']) ? $identity['scopes'] : [];
$canPlay = in_array('playback:play', $scopes, true);
$canRead = $canPlay || in_array('catalog:read', $scopes, true);

function progress_fail(string $message, string $code, int $httpStatus = 400): void
{
    json_out(['ok' => false, 'error' => $message, 'code' => $code, 'httpStatus' => $httpStatus], 200);
}

function progress_media_id_valid(string $id): bool
{
    return (bool)preg_match('/^[A-Za-z0-9_.-]{1,120}$/', $id);
}

if ($method === 'GET') {
    if (!$canRead) {
        progress_fail('API Key 缺少权限', 'insufficient_scope', 403);
    }
    $db = app_db();
    if (!$db) {
        progress_fail('数据库尚未初始化', 'not_initialized', 500);
    }
    $limit = (int)($_GET['limit'] ?? 50);
    if ($limit < 1) {
        $limit = 50;
    }
    if ($limit > 200) {
        $limit = 200;
    }
    $userId = (int)$identity['user_id'];
    $sql = "SELECT p.media_kind, p.media_id, p.item_id, p.episode_id, p.position_ms, p.duration_ms,
                   p.playing, p.updated_at,
                   i.title AS item_title, i.poster_path, i.fanart_path, i.year, i.runtime AS item_runtime,
                   e.title AS episode_title, e.season, e.episode, e.image_path AS episode_image,
                   e.runtime AS episode_runtime
            FROM playback_progress p
            LEFT JOIN items i ON i.id = p.item_id
            LEFT JOIN episodes e ON e.id = p.episode_id
            WHERE p.user_id = ?
            ORDER BY p.updated_at DESC, p.rowid DESC
            LIMIT " . $limit;
    $stmt = $db->prepare($sql);
    $stmt->execute([$userId]);
    $items = [];
    foreach ($stmt->fetchAll() as $row) {
        $isEpisode = (string)$row['media_kind'] === 'episode';
        $posterPath = (string)($row['poster_path'] ?? '');
        $imagePath = (string)($row['episode_image'] ?? '');
        $items[] = [
            'kind' => $isEpisode ? 'tv' : 'movie',
            'media_id' => (string)$row['media_id'],
            'item_id' => (string)$row['item_id'],
            'episode_id' => (string)($row['episode_id'] ?? ''),
            'title' => (string)($row['item_title'] ?? ''),
            'episode_title' => (string)($row['episode_title'] ?? ''),
            'season' => $row['season'] !== null ? (int)$row['season'] : 0,
            'episode' => $row['episode'] !== null ? (int)$row['episode'] : 0,
            'poster_path' => $posterPath,
            'image_path' => $imagePath,
            'runtime' => $isEpisode ? (int)($row['episode_runtime'] ?? 0) : (int)($row['item_runtime'] ?? 0),
            'position_ms' => (int)$row['position_ms'],
            'duration_ms' => (int)$row['duration_ms'],
            'playing' => (int)$row['playing'] === 1,
            'updated_at' => (string)$row['updated_at'],
        ];
    }
    json_out(['ok' => true, 'items' => $items]);
}

if ($method !== 'POST') {
    progress_fail('不支持的方法', 'method', 405);
}
if (!$canPlay) {
    progress_fail('API Key 缺少权限：playback:play', 'insufficient_scope', 403);
}

$body = request_json();
$episodeId = trim((string)($body['episodeId'] ?? ($body['episode_id'] ?? '')));
$itemId = trim((string)($body['itemId'] ?? ($body['item_id'] ?? '')));
$positionMs = max(0, (int)($body['positionMs'] ?? ($body['position_ms'] ?? 0)));
$durationMs = max(0, (int)($body['durationMs'] ?? ($body['duration_ms'] ?? 0)));
$playing = !empty($body['playing']);
$finished = !empty($body['finished']);

if ($episodeId === '' && $itemId === '') {
    progress_fail('缺少媒体 ID', 'bad_request', 400);
}

$db = app_db();
if (!$db) {
    progress_fail('数据库尚未初始化', 'not_initialized', 500);
}
$userId = (int)$identity['user_id'];

if ($episodeId !== '') {
    if (!progress_media_id_valid($episodeId)) {
        progress_fail('无效的分集 ID', 'bad_request', 400);
    }
    $stmt = $db->prepare(
        "SELECT e.id, e.show_id, e.runtime FROM episodes e
         JOIN items s ON s.id = e.show_id AND s.type = 'tv'
         WHERE e.id = ? LIMIT 1"
    );
    $stmt->execute([$episodeId]);
    $row = $stmt->fetch();
    if (!$row) {
        progress_fail('分集不存在', 'not_found', 404);
    }
    $mediaKind = 'episode';
    $mediaId = (string)$row['id'];
    $resolvedItemId = (string)$row['show_id'];
    if ($durationMs <= 0 && (int)$row['runtime'] > 0) {
        $durationMs = (int)$row['runtime'] * 60000;
    }
} else {
    if (!progress_media_id_valid($itemId)) {
        progress_fail('无效的电影 ID', 'bad_request', 400);
    }
    $stmt = $db->prepare("SELECT id, runtime FROM items WHERE id = ? AND type = 'movie' LIMIT 1");
    $stmt->execute([$itemId]);
    $row = $stmt->fetch();
    if (!$row) {
        progress_fail('电影不存在', 'not_found', 404);
    }
    $mediaKind = 'movie';
    $mediaId = (string)$row['id'];
    $resolvedItemId = (string)$row['id'];
    if ($durationMs <= 0 && (int)$row['runtime'] > 0) {
        $durationMs = (int)$row['runtime'] * 60000;
    }
}

if ($finished) {
    $stmt = $db->prepare('DELETE FROM playback_progress WHERE user_id = ? AND media_kind = ? AND media_id = ?');
    $stmt->execute([$userId, $mediaKind, $mediaId]);
    json_out(['ok' => true, 'finished' => true, 'media_kind' => $mediaKind, 'media_id' => $mediaId]);
}

$now = gmdate('c');
$stmt = $db->prepare(
    'INSERT INTO playback_progress(user_id, media_kind, media_id, item_id, episode_id, position_ms, duration_ms, playing, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, media_kind, media_id) DO UPDATE SET
       item_id = excluded.item_id,
       episode_id = excluded.episode_id,
       position_ms = excluded.position_ms,
       duration_ms = excluded.duration_ms,
       playing = excluded.playing,
       updated_at = excluded.updated_at'
);
$stmt->execute([
    $userId,
    $mediaKind,
    $mediaId,
    $resolvedItemId,
    $mediaKind === 'episode' ? $mediaId : '',
    $positionMs,
    $durationMs,
    $playing ? 1 : 0,
    $now,
]);

json_out([
    'ok' => true,
    'progress' => [
        'kind' => $mediaKind === 'episode' ? 'tv' : 'movie',
        'media_id' => $mediaId,
        'item_id' => $resolvedItemId,
        'episode_id' => $mediaKind === 'episode' ? $mediaId : '',
        'position_ms' => $positionMs,
        'duration_ms' => $durationMs,
        'playing' => $playing,
        'updated_at' => $now,
    ],
]);
