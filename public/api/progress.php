<?php
/**
 * 当前用户的电影/剧集播放进度。
 *
 * GET  ?action=list[&limit=50]            读取继续观看列表，需要 personal:read
 * GET  ?action=get&itemId=<id>            读取电影进度
 * GET  ?action=get&episodeId=<id>         读取剧集单集进度
 * POST { itemId | episodeId, positionMs, durationMs, playing, finished }
 *      幂等更新或清除已完成进度，需要 personal:write
 * POST { action: 'delete', mediaKind: 'movie' | 'episode' | 'tv', mediaId: '<id>' }
 *      删除单条播放进度记录，需要 personal:write
 *
 * Bearer Key 按 Key 所属用户鉴权；Cookie 网页会话按登录用户鉴权并对写操作校验 CSRF。
 */
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

function progress_fail(string $message, string $code, int $httpStatus = 400): void
{
    json_out(['ok' => false, 'error' => $message, 'code' => $code, 'httpStatus' => $httpStatus], 200);
}

function progress_media_id_valid(string $id): bool
{
    return (bool)preg_match('/^[A-Za-z0-9_.-]{1,120}$/', $id);
}

function progress_row_payload(PDO $db, int $userId, string $mediaKind, string $mediaId): ?array
{
    $stmt = $db->prepare(
        "SELECT p.media_kind, p.media_id, p.item_id, p.episode_id, p.position_ms, p.duration_ms,
                p.playing, p.updated_at,
                i.title AS item_title, i.poster_path, i.fanart_path, i.year, i.runtime AS item_runtime,
                e.title AS episode_title, e.season, e.episode, e.image_path AS episode_image,
                e.runtime AS episode_runtime
         FROM playback_progress p
         LEFT JOIN items i ON i.id = p.item_id
         LEFT JOIN episodes e ON e.id = p.episode_id
         WHERE p.user_id = ? AND p.media_kind = ? AND p.media_id = ?
         LIMIT 1"
    );
    $stmt->execute([$userId, $mediaKind, $mediaId]);
    $row = $stmt->fetch();
    if (!$row) return null;
    $isEpisode = (string)$row['media_kind'] === 'episode';
    return [
        'kind' => $isEpisode ? 'tv' : 'movie',
        'media_id' => (string)$row['media_id'],
        'item_id' => (string)$row['item_id'],
        'episode_id' => (string)($row['episode_id'] ?? ''),
        'title' => (string)($row['item_title'] ?? ''),
        'episode_title' => (string)($row['episode_title'] ?? ''),
        'season' => $row['season'] !== null ? (int)$row['season'] : 0,
        'episode' => $row['episode'] !== null ? (int)$row['episode'] : 0,
        'poster_path' => (string)($row['poster_path'] ?? ''),
        'fanart_path' => (string)($row['fanart_path'] ?? ''),
        'year' => $row['year'] !== null ? (int)$row['year'] : 0,
        'runtime' => $isEpisode ? (int)($row['episode_runtime'] ?? 0) : (int)($row['item_runtime'] ?? 0),
        'image_path' => (string)($row['episode_image'] ?? ''),
        'position_ms' => (int)$row['position_ms'],
        'duration_ms' => (int)$row['duration_ms'],
        'playing' => (int)$row['playing'] === 1,
        'updated_at' => (string)$row['updated_at'],
    ];
}

if ($method === 'GET') {
    $identity = require_personal_user('personal:read');
    $db = app_db();
    if (!$db) progress_fail('数据库尚未初始化', 'not_initialized', 500);
    $action = isset($_GET['action']) ? trim((string)$_GET['action']) : 'list';

    if ($action === 'get') {
        $episodeId = trim((string)($_GET['episodeId'] ?? ($_GET['episode_id'] ?? '')));
        $itemId = trim((string)($_GET['itemId'] ?? ($_GET['item_id'] ?? '')));
        if (($episodeId === '') === ($itemId === '')) progress_fail('请提供一个电影 ID 或单集 ID', 'bad_request');
        $isEpisode = $episodeId !== '';
        $id = $isEpisode ? $episodeId : $itemId;
        if (!progress_media_id_valid($id)) progress_fail('媒体 ID 无效', 'bad_request');
        json_out([
            'ok' => true,
            'progress' => progress_row_payload($db, (int)$identity['user_id'], $isEpisode ? 'episode' : 'movie', $id),
        ]);
    }

    if ($action !== 'list') progress_fail('未知操作', 'bad_action');
    $limit = (int)($_GET['limit'] ?? 50);
    if ($limit < 1) $limit = 50;
    if ($limit > 200) $limit = 200;
    $stmt = $db->prepare(
        "SELECT p.media_kind, p.media_id
         FROM playback_progress p
         WHERE p.user_id = ?
         ORDER BY p.updated_at DESC, p.rowid DESC
         LIMIT " . $limit
    );
    $stmt->execute([(int)$identity['user_id']]);
    $items = [];
    foreach ($stmt->fetchAll() as $row) {
        $item = progress_row_payload($db, (int)$identity['user_id'], (string)$row['media_kind'], (string)$row['media_id']);
        if ($item !== null) $items[] = $item;
    }
    json_out(['ok' => true, 'items' => $items]);
}

if ($method !== 'POST') progress_fail('不支持的方法', 'method', 405);
$identity = require_personal_user('personal:write');
$body = request_json();
$action = isset($body['action']) && is_string($body['action']) ? trim($body['action']) : '';
if ($action === 'delete') {
    $db = app_db();
    if (!$db) progress_fail('数据库尚未初始化', 'not_initialized', 500);
    $rawKind = strtolower(trim((string)($body['mediaKind'] ?? ($body['media_kind'] ?? ''))));
    $mediaKind = $rawKind === 'movie' ? 'movie' : ($rawKind === 'episode' || $rawKind === 'tv' ? 'episode' : '');
    $rawId = trim((string)($body['mediaId'] ?? ($body['media_id'] ?? '')));
    if ($mediaKind === '' || $rawId === '' || !progress_media_id_valid($rawId)) {
        progress_fail('请提供有效的媒体类型和 ID', 'bad_request');
    }
    $stmt = $db->prepare('DELETE FROM playback_progress WHERE user_id = ? AND media_kind = ? AND media_id = ?');
    $stmt->execute([(int)$identity['user_id'], $mediaKind, $rawId]);
    json_out(['ok' => true, 'deleted' => $stmt->rowCount() > 0, 'media_kind' => $mediaKind, 'media_id' => $rawId]);
}
$episodeId = trim((string)($body['episodeId'] ?? ($body['episode_id'] ?? '')));
$itemId = trim((string)($body['itemId'] ?? ($body['item_id'] ?? '')));
$positionMs = max(0, (int)($body['positionMs'] ?? ($body['position_ms'] ?? 0)));
$durationMs = max(0, (int)($body['durationMs'] ?? ($body['duration_ms'] ?? 0)));
$playing = !empty($body['playing']);
$finished = !empty($body['finished']);

if (($episodeId === '') === ($itemId === '')) progress_fail('请提供一个电影 ID 或单集 ID', 'bad_request');
$db = app_db();
if (!$db) progress_fail('数据库尚未初始化', 'not_initialized', 500);
$userId = (int)$identity['user_id'];

if ($episodeId !== '') {
    if (!progress_media_id_valid($episodeId)) progress_fail('无效的分集 ID', 'bad_request');
    $stmt = $db->prepare(
        "SELECT e.id, e.show_id, e.runtime FROM episodes e
         JOIN items s ON s.id = e.show_id AND s.type = 'tv'
         WHERE e.id = ? LIMIT 1"
    );
    $stmt->execute([$episodeId]);
    $row = $stmt->fetch();
    if (!$row) progress_fail('分集不存在', 'not_found', 404);
    $mediaKind = 'episode';
    $mediaId = (string)$row['id'];
    $resolvedItemId = (string)$row['show_id'];
    if ($durationMs <= 0 && (int)$row['runtime'] > 0) $durationMs = (int)$row['runtime'] * 60000;
} else {
    if (!progress_media_id_valid($itemId)) progress_fail('无效的电影 ID', 'bad_request');
    $stmt = $db->prepare("SELECT id, runtime FROM items WHERE id = ? AND type = 'movie' LIMIT 1");
    $stmt->execute([$itemId]);
    $row = $stmt->fetch();
    if (!$row) progress_fail('电影不存在', 'not_found', 404);
    $mediaKind = 'movie';
    $mediaId = (string)$row['id'];
    $resolvedItemId = (string)$row['id'];
    if ($durationMs <= 0 && (int)$row['runtime'] > 0) $durationMs = (int)$row['runtime'] * 60000;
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
    'progress' => progress_row_payload($db, $userId, $mediaKind, $mediaId),
]);
