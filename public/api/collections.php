<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$action = isset($_GET['action']) ? trim((string)$_GET['action']) : 'list';
if ($action === '') $action = 'list';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$publicActions = ['list', 'detail'];
if (in_array($action, $publicActions, true)) {
    require_catalog_read_if_bearer();
} else {
    require_auth();
}
$db = app_db();

function col_table_exists(PDO $db, string $name): bool
{
    try {
        $stmt = $db->prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1");
        $stmt->execute([$name]);
        return (bool)$stmt->fetchColumn();
    } catch (Throwable $e) {
        return false;
    }
}

function col_tables_ready(PDO $db): bool
{
    return col_table_exists($db, 'collections') && col_table_exists($db, 'collection_parts');
}

function col_q(string $key): string
{
    return isset($_GET[$key]) ? trim((string)$_GET[$key]) : '';
}

function col_contains(string $haystack, string $needle): bool
{
    if ($needle === '') return true;
    if (function_exists('mb_stripos')) return mb_stripos($haystack, $needle) !== false;
    return stripos($haystack, $needle) !== false;
}

function col_today(): string
{
    return date('Y-m-d');
}

function col_is_unreleased($date, string $today): bool
{
    if (!is_string($date)) return false;
    $date = trim($date);
    return $date !== '' && preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) === 1 && $date > $today;
}

function col_empty_stats(): array
{
    return [
        'collections' => 0,
        'incomplete' => 0,
        'complete' => 0,
        'missingParts' => 0,
        'missingUnreleased' => 0,
        'classifiedMovies' => 0,
        'moviesTotal' => 0,
        'unclassifiedMovies' => 0,
        'moviesWithoutTmdb' => 0,
    ];
}

/**
 * 读取全部系列 / 条目 / 电影映射，供列表与详情复用。
 * @return array{0: array<int, array<string, mixed>>, 1: array<string, array<int, array<string, mixed>>>, 2: int, 3: int}
 */
function col_load(PDO $db): array
{
    $moviesByTmdb = [];
    $allMovies = 0;
    $withoutTmdb = 0;
    $stmt = $db->query("SELECT id, title, tmdb_id, year, state, poster_path, resolution, watched FROM items WHERE type = 'movie'");
    foreach ($stmt as $r) {
        $allMovies++;
        $tid = trim((string)($r['tmdb_id'] ?? ''));
        if ($tid === '' || !preg_match('/^\d+$/', $tid)) {
            $withoutTmdb++;
            continue;
        }
        $moviesByTmdb[$tid][] = $r;
    }
    foreach ($moviesByTmdb as &$list) {
        usort($list, function ($a, $b) {
            $sa = ((string)($a['state'] ?? '') === 'ok') ? 0 : 1;
            $sb = ((string)($b['state'] ?? '') === 'ok') ? 0 : 1;
            if ($sa !== $sb) return $sa - $sb;
            return strcmp((string)($a['id'] ?? ''), (string)($b['id'] ?? ''));
        });
    }
    unset($list);

    $collections = [];
    foreach ($db->query('SELECT * FROM collections') as $r) {
        $cid = (int)$r['tmdb_id'];
        if ($cid <= 0) continue;
        $collections[$cid] = [
            'id' => $cid,
            'name' => (string)$r['name'],
            'overview' => isset($r['overview']) && $r['overview'] !== null ? (string)$r['overview'] : null,
            'poster_path' => isset($r['poster_path']) && $r['poster_path'] !== null ? (string)$r['poster_path'] : null,
            'fanart_path' => isset($r['fanart_path']) && $r['fanart_path'] !== null ? (string)$r['fanart_path'] : null,
            'updated_at' => isset($r['updated_at']) && $r['updated_at'] !== null ? (string)$r['updated_at'] : null,
            'synced_at' => isset($r['synced_at']) && $r['synced_at'] !== null ? (string)$r['synced_at'] : null,
            'parts' => [],
        ];
    }
    if (!empty($collections)) {
        $sql = "SELECT * FROM collection_parts
                ORDER BY CASE WHEN release_date IS NULL OR release_date = '' THEN 1 ELSE 0 END,
                         release_date ASC, sort_order ASC, title ASC";
        foreach ($db->query($sql) as $p) {
            $cid = (int)$p['collection_id'];
            if (!isset($collections[$cid])) continue;
            $collections[$cid]['parts'][] = $p;
        }
    }
    return [$collections, $moviesByTmdb, $allMovies, $withoutTmdb];
}

function col_summary_row(array $col, array $moviesByTmdb, string $today): array
{
    $total = 0;
    $present = 0;
    $missing = 0;
    $unreleased = 0;
    $first = null;
    $last = null;
    foreach ($col['parts'] as $p) {
        $total++;
        $tid = trim((string)($p['tmdb_movie_id'] ?? ''));
        if ($tid !== '' && !empty($moviesByTmdb[$tid])) {
            $present++;
        } else {
            $missing++;
            if (col_is_unreleased($p['release_date'] ?? null, $today)) $unreleased++;
        }
        $rd = isset($p['release_date']) && $p['release_date'] !== null ? trim((string)$p['release_date']) : '';
        if (preg_match('/^(\d{4})/', $rd, $ym)) {
            $y = (int)$ym[1];
            if ($first === null || $y < $first) $first = $y;
            if ($last === null || $y > $last) $last = $y;
        }
    }
    return [
        'id' => (int)$col['id'],
        'name' => (string)$col['name'],
        'overview' => $col['overview'] !== null ? (string)$col['overview'] : null,
        'poster_path' => $col['poster_path'] !== null ? (string)$col['poster_path'] : null,
        'fanart_path' => $col['fanart_path'] !== null ? (string)$col['fanart_path'] : null,
        'total_parts' => $total,
        'present_count' => $present,
        'missing_count' => $missing,
        'missing_unreleased' => $unreleased,
        'first_year' => $first,
        'last_year' => $last,
        'updated_at' => $col['updated_at'] !== null ? (string)$col['updated_at'] : null,
        'synced_at' => $col['synced_at'] !== null ? (string)$col['synced_at'] : null,
    ];
}

function col_decode_job($row): ?array
{
    if (!is_array($row)) return null;
    if (isset($row['result_json']) && is_string($row['result_json']) && $row['result_json'] !== '') {
        $decoded = json_decode($row['result_json'], true);
        $row['result'] = is_array($decoded) ? $decoded : null;
    } else {
        $row['result'] = null;
    }
    unset($row['result_json'], $row['payload_json']);
    return $row;
}

function col_job(PDO $db, string $id = ''): ?array
{
    try {
        if ($id !== '') {
            $stmt = $db->prepare("SELECT * FROM jobs WHERE id = ? AND type = 'collections'");
            $stmt->execute([$id]);
            $row = $stmt->fetch();
        } else {
            $row = $db->query("SELECT * FROM jobs WHERE type = 'collections' ORDER BY created_at DESC LIMIT 1")->fetch();
        }
        return $row ? col_decode_job($row) : null;
    } catch (Throwable $e) {
        return null;
    }
}

function col_sync_running(): bool
{
    $lock = data_dir() . '/collections.lock';
    if (!is_file($lock)) return false;
    $age = time() - (int)@filemtime($lock);
    return $age < 7200;
}

if ($action === 'list') {
    if ($method !== 'GET') json_error('仅支持 GET', 405, 'method');
    $q = col_q('q');
    $filter = col_q('filter');
    if ($filter !== 'missing' && $filter !== 'complete') $filter = '';
    $stats = col_empty_stats();
    if (!$db) {
        json_out([
            'ok' => true,
            'initialized' => false,
            'synced' => false,
            'last_sync_at' => null,
            'stats' => $stats,
            'q' => $q,
            'filter' => $filter,
            'collections' => [],
        ]);
    }
    if (!col_tables_ready($db)) {
        try {
            $stats['moviesTotal'] = (int)$db->query("SELECT COUNT(*) FROM items WHERE type = 'movie'")->fetchColumn();
            $stats['moviesWithoutTmdb'] = (int)$db->query("SELECT COUNT(*) FROM items WHERE type = 'movie' AND (tmdb_id IS NULL OR TRIM(tmdb_id) = '')")->fetchColumn();
            $stats['unclassifiedMovies'] = $stats['moviesTotal'];
        } catch (Throwable $e) {
            // ignore
        }
        json_out([
            'ok' => true,
            'initialized' => true,
            'synced' => false,
            'last_sync_at' => null,
            'stats' => $stats,
            'q' => $q,
            'filter' => $filter,
            'collections' => [],
        ]);
    }

    list($collections, $moviesByTmdb, $allMovies, $withoutTmdb) = col_load($db);
    $today = col_today();
    $allRows = [];
    $partTmdb = [];
    $incomplete = 0;
    $complete = 0;
    $missingParts = 0;
    $missingUnreleased = 0;
    foreach ($collections as $col) {
        $row = col_summary_row($col, $moviesByTmdb, $today);
        $allRows[] = $row;
        if ($row['missing_count'] > 0) $incomplete++;
        else $complete++;
        $missingParts += $row['missing_count'];
        $missingUnreleased += $row['missing_unreleased'];
        foreach ($col['parts'] as $p) {
            $tid = trim((string)($p['tmdb_movie_id'] ?? ''));
            if ($tid !== '') $partTmdb[$tid] = true;
        }
    }
    $classified = 0;
    foreach ($partTmdb as $tid => $unused) {
        if (!empty($moviesByTmdb[$tid])) $classified += count($moviesByTmdb[$tid]);
    }
    $stats = [
        'collections' => count($allRows),
        'incomplete' => $incomplete,
        'complete' => $complete,
        'missingParts' => $missingParts,
        'missingUnreleased' => $missingUnreleased,
        'classifiedMovies' => $classified,
        'moviesTotal' => $allMovies,
        'unclassifiedMovies' => max(0, $allMovies - $classified),
        'moviesWithoutTmdb' => $withoutTmdb,
    ];

    $hasDoneJob = false;
    $lastSyncAt = null;
    try {
        $jr = $db->query("SELECT finished_at FROM jobs WHERE type = 'collections' AND status = 'done' ORDER BY created_at DESC LIMIT 1")->fetch();
        if ($jr) {
            $hasDoneJob = true;
            $lastSyncAt = isset($jr['finished_at']) && $jr['finished_at'] !== null ? (string)$jr['finished_at'] : null;
        }
    } catch (Throwable $e) {
        // ignore
    }
    if ($lastSyncAt === null) {
        foreach ($allRows as $row) {
            if ($row['synced_at'] !== null && ($lastSyncAt === null || $row['synced_at'] > $lastSyncAt)) {
                $lastSyncAt = $row['synced_at'];
            }
        }
    }

    $list = [];
    foreach ($allRows as $row) {
        if ($filter === 'missing' && $row['missing_count'] <= 0) continue;
        if ($filter === 'complete' && $row['missing_count'] > 0) continue;
        if ($q !== '' && !col_contains($row['name'], $q)) continue;
        $list[] = $row;
    }
    usort($list, function ($a, $b) {
        if ($a['missing_count'] !== $b['missing_count']) return $b['missing_count'] <=> $a['missing_count'];
        return strcasecmp((string)$a['name'], (string)$b['name']);
    });

    json_out([
        'ok' => true,
        'initialized' => true,
        'synced' => count($allRows) > 0 || $hasDoneJob,
        'last_sync_at' => $lastSyncAt,
        'stats' => $stats,
        'q' => $q,
        'filter' => $filter,
        'collections' => $list,
    ]);
}

if ($action === 'detail') {
    if ($method !== 'GET') json_error('仅支持 GET', 405, 'method');
    $idRaw = col_q('id');
    if ($idRaw === '' || !ctype_digit($idRaw) || (int)$idRaw <= 0) {
        json_error('缺少有效的系列 id', 400, 'bad_id');
    }
    $cid = (int)$idRaw;
    if (!$db) json_error('数据库尚未初始化，请先运行扫描', 200, 'not_initialized');
    if (!col_tables_ready($db)) json_error('系列数据尚未同步', 200, 'not_synced');
    list($collections, $moviesByTmdb) = col_load($db);
    if (!isset($collections[$cid])) json_error('未找到系列', 404, 'not_found');
    $col = $collections[$cid];
    $today = col_today();
    $summary = col_summary_row($col, $moviesByTmdb, $today);
    $parts = [];
    foreach ($col['parts'] as $p) {
        $tid = trim((string)($p['tmdb_movie_id'] ?? ''));
        $libItems = $tid !== '' && !empty($moviesByTmdb[$tid]) ? $moviesByTmdb[$tid] : [];
        $inLib = count($libItems) > 0;
        $primary = $inLib ? $libItems[0] : null;
        $partPoster = isset($p['poster_path']) && $p['poster_path'] !== null && (string)$p['poster_path'] !== ''
            ? (string)$p['poster_path']
            : null;
        $poster = null;
        $libTitle = null;
        if ($primary !== null) {
            $itemPoster = isset($primary['poster_path']) && $primary['poster_path'] !== null && (string)$primary['poster_path'] !== ''
                ? (string)$primary['poster_path']
                : null;
            $poster = $itemPoster !== null ? $itemPoster : $partPoster;
            $libTitle = isset($primary['title']) && $primary['title'] !== null ? (string)$primary['title'] : null;
        } else {
            $poster = $partPoster;
        }
        $parts[] = [
            'tmdb_movie_id' => (int)$tid,
            'title' => (string)($p['title'] ?? ''),
            'original_title' => isset($p['original_title']) && $p['original_title'] !== null ? (string)$p['original_title'] : null,
            'release_date' => isset($p['release_date']) && $p['release_date'] !== null ? (string)$p['release_date'] : null,
            'year' => isset($p['year']) && $p['year'] !== null ? (int)$p['year'] : null,
            'overview' => isset($p['overview']) && $p['overview'] !== null ? (string)$p['overview'] : null,
            'poster_path' => $poster,
            'in_library' => $inLib,
            'missing' => !$inLib,
            'unreleased' => !$inLib && col_is_unreleased($p['release_date'] ?? null, $today),
            'item_id' => $primary !== null ? (string)$primary['id'] : null,
            'item_count' => count($libItems),
            'item_state' => $primary !== null ? (string)($primary['state'] ?? '') : null,
            'item_resolution' => $primary !== null && isset($primary['resolution']) && $primary['resolution'] !== null ? (string)$primary['resolution'] : null,
            'item_watched' => $primary !== null ? (int)($primary['watched'] ?? 0) : 0,
            'library_title' => $libTitle,
        ];
    }
    json_out(['ok' => true, 'collection' => $summary, 'parts' => $parts]);
}

if ($action === 'sync_status') {
    if ($method !== 'GET') json_error('仅支持 GET', 405, 'method');
    $running = col_sync_running();
    if (!$db) {
        json_out(['ok' => true, 'initialized' => false, 'job' => null, 'running' => $running]);
    }
    $jobId = col_q('id');
    if ($jobId === '' && $running) {
        // 同步刚启动时新任务行可能尚未写入 jobs，优先按锁文件中的 jobId 查询，避免返回上一次已完成的任务
        $lockJob = trim((string)@file_get_contents(data_dir() . '/collections.lock'));
        if ($lockJob !== '') $jobId = $lockJob;
    }
    $job = col_job($db, $jobId);
    json_out(['ok' => true, 'initialized' => true, 'job' => $job, 'running' => $running]);
}

if ($action === 'sync') {
    if ($method !== 'POST') json_error('仅支持 POST', 405, 'method');
    require_csrf();
    if (!is_file(engine_file())) {
        json_error('Node 引擎 bundle 不存在：' . engine_file(), 200, 'no_engine');
    }
    $settings = load_settings();
    $tmdbKey = trim((string)($settings['tmdb_key'] ?? ''));
    if ($tmdbKey === '') {
        json_error('未配置 TMDB API Key，请先在设置中填写后再同步系列', 200, 'no_tmdb_key');
    }
    $body = request_json();
    $forceRaw = isset($body['force']) ? $body['force'] : false;
    $force = $forceRaw === true || $forceRaw === 1 || $forceRaw === '1' || $forceRaw === 'true';
    $lock = data_dir() . '/collections.lock';
    if (is_file($lock)) {
        $age = time() - (int)@filemtime($lock);
        if ($age < 7200) {
            $jid = trim((string)@file_get_contents($lock));
            json_out([
                'ok' => true,
                'already' => true,
                'jobId' => $jid,
                'job' => $db ? col_job($db, $jid) : null,
                'running' => true,
                'message' => '系列同步正在进行中',
            ]);
        }
        @unlink($lock);
    }
    $scanLock = data_dir() . '/scan.lock';
    if (is_file($scanLock)) {
        $age = time() - (int)@filemtime($scanLock);
        if ($age < 7200) {
            json_error('扫描正在进行中，请等待扫描完成后再同步系列', 409, 'scan_running');
        }
    }
    $jobId = 'col_' . date('Ymd_His') . '_' . bin2hex(random_bytes(3));
    $cfgFile = data_dir() . '/collections-config-' . $jobId . '.json';
    $cfg = [
        'dataDir' => data_dir(),
        'jobId' => $jobId,
        'tmdbKey' => $tmdbKey,
        'language' => 'zh-CN',
        'force' => $force,
    ];
    if (@file_put_contents($cfgFile, json_encode($cfg, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)) === false) {
        json_error('无法写入系列同步配置：数据目录不可写', 200, 'write_failed');
    }
    @file_put_contents($lock, $jobId);
    $logDir = data_dir() . '/logs';
    if (!is_dir($logDir)) @mkdir($logDir, 0775, true);
    $logFile = $logDir . '/collections-' . $jobId . '.log';
    $cmd = 'nohup ' . escapeshellarg(node_bin()) . ' ' . escapeshellarg(engine_file()) . ' collections '
        . escapeshellarg($jobId) . ' ' . escapeshellarg($cfgFile)
        . ' >> ' . escapeshellarg($logFile) . ' 2>&1 & echo $!';
    $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $proc = @proc_open($cmd, $descriptors, $pipes);
    if (!is_resource($proc)) {
        @unlink($lock);
        @unlink($cfgFile);
        json_error('无法启动系列同步进程（proc_open 失败）', 200, 'proc_open_failed');
    }
    @fclose($pipes[0]);
    $pid = trim((string)stream_get_contents($pipes[1]));
    @fclose($pipes[1]);
    @fclose($pipes[2]);
    proc_close($proc);
    json_out(['ok' => true, 'jobId' => $jobId, 'pid' => $pid, 'running' => true, 'log' => $logFile]);
}

json_error('未知操作', 400, 'bad_action');
