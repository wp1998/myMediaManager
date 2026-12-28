<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$action = isset($_GET['action']) ? (string)$_GET['action'] : 'stats';
$publicActions = ['stats', 'movies', 'tv', 'item', 'facets', 'person', 'suggest', 'playback_samples'];
if (in_array($action, $publicActions, true)) {
    if ($action !== 'playback_samples') require_catalog_read_if_bearer();
    else require_auth();
} else {
    require_auth();
}
$db = app_db();

function q_int(string $key, int $default, int $min, int $max): int
{
    $v = isset($_GET[$key]) ? (int)$_GET[$key] : $default;
    if ($v < $min) $v = $min;
    if ($v > $max) $v = $max;
    return $v;
}

function q_str(string $key): string
{
    return isset($_GET[$key]) ? trim((string)$_GET[$key]) : '';
}

/** 与引擎 engine/seasonDir.ts 保持一致的季目录名识别；无法识别返回 null。 */
function parse_season_dir_name(string $name): ?int
{
    $input = trim($name);
    if ($input === '') return null;
    $found = [];
    if (preg_match_all('/(?:^|[^a-z0-9])(?:season|s)[\s._-]*(\d{1,2})(?![a-z0-9])/i', $input, $m)) {
        foreach ($m[1] as $raw) {
            $n = (int)$raw;
            if ($n >= 0 && $n <= 99) $found[$n] = true;
        }
    }
    if (preg_match_all('/第\s*([0-9]{1,2}|[零一二两三四五六七八九十]{1,3})\s*季/u', $input, $mc)) {
        $digits = ['零' => 0, '一' => 1, '二' => 2, '两' => 2, '三' => 3, '四' => 4, '五' => 5, '六' => 6, '七' => 7, '八' => 8, '九' => 9];
        foreach ($mc[1] as $raw) {
            $s = trim((string)$raw);
            $n = null;
            if (preg_match('/^\d{1,2}$/', $s)) {
                $n = (int)$s;
            } elseif ($s === '十') {
                $n = 10;
            } elseif (mb_strlen($s) === 1 && isset($digits[$s])) {
                $n = $digits[$s];
            } else {
                $pos = mb_strpos($s, '十');
                if ($pos !== false) {
                    $leftRaw = mb_substr($s, 0, $pos);
                    $rightRaw = mb_substr($s, $pos + 1);
                    $left = $leftRaw === '' ? 1 : ($digits[$leftRaw] ?? null);
                    $right = $rightRaw === '' ? 0 : (mb_strlen($rightRaw) === 1 ? ($digits[$rightRaw] ?? null) : null);
                    if ($left !== null && $right !== null) $n = $left * 10 + $right;
                }
            }
            if ($n !== null && $n >= 0 && $n <= 99) $found[$n] = true;
        }
    }
    if (preg_match('/(?:^|[^a-z0-9])specials?(?![a-z0-9])/i', $input)) $found[0] = true;
    if (count($found) !== 1) return null;
    return (int)array_key_first($found);
}

function split_genres($value): array
{
    if (!is_string($value) || $value === '') return [];
    return array_values(array_filter(array_map('trim', explode(' / ', $value)), fn($x) => $x !== ''));
}

function decode_expected_seasons($value): array
{
    if (!is_string($value) || trim($value) === '') return [];
    $arr = json_decode($value, true);
    if (!is_array($arr)) return [];
    $out = [];
    $seen = [];
    foreach ($arr as $x) {
        if (!is_array($x)) continue;
        $season = isset($x['season']) ? (int)$x['season'] : 0;
        if ($season < 1 || isset($seen[$season])) continue;
        $seen[$season] = true;
        $ec = null;
        if (isset($x['episode_count']) && $x['episode_count'] !== null && is_numeric($x['episode_count'])) {
            $ec = (int)$x['episode_count'];
        }
        $out[] = [
            'season' => $season,
            'name' => isset($x['name']) ? trim((string)$x['name']) : '',
            'episode_count' => $ec,
            'air_date' => isset($x['air_date']) && is_string($x['air_date']) && $x['air_date'] !== '' ? $x['air_date'] : null,
        ];
    }
    usort($out, static fn($a, $b) => $a['season'] <=> $b['season']);
    return $out;
}

/** 计算所有电视剧的预期季/本地季/缺失季状态（用于列表筛选与卡片标记） */
function tv_season_status(PDO $db): array
{
    $rows = $db->query("SELECT id, expected_seasons_json FROM items WHERE type = 'tv'")->fetchAll();
    $local = [];
    foreach ($db->query('SELECT DISTINCT show_id, season FROM episodes WHERE season IS NOT NULL AND season >= 1') as $r) {
        $local[(string)$r['show_id']][(int)$r['season']] = true;
    }
    $out = [];
    foreach ($rows as $r) {
        $id = (string)$r['id'];
        $expected = decode_expected_seasons($r['expected_seasons_json'] ?? null);
        $have = $local[$id] ?? [];
        $missing = [];
        foreach ($expected as $s) {
            $n = (int)$s['season'];
            if (empty($have[$n])) $missing[] = $n;
        }
        $out[$id] = [
            'expected_count' => count($expected),
            'missing_count' => count($missing),
            'missing' => $missing,
        ];
    }
    return $out;
}

function item_row(array $row): array
{
    $row['has_poster'] = (int)($row['has_poster'] ?? 0) === 1;
    unset($row['has_fanart']);
    $row['genres'] = split_genres($row['genres'] ?? '');
    foreach (['rating', 'tmdb_rating', 'imdb_rating'] as $rk) {
        if (array_key_exists($rk, $row)) {
            $row[$rk] = $row[$rk] !== null ? (float)$row[$rk] : null;
        }
    }
    foreach (['votes', 'tmdb_votes', 'imdb_votes'] as $vk) {
        if (array_key_exists($vk, $row)) {
            $row[$vk] = $row[$vk] !== null ? (int)$row[$vk] : null;
        }
    }
    return $row;
}

function parse_nfo_streamdetails(string $content): array
{
    $result = [
        'resolution' => null,
        'aspect' => null,
        'video_codec' => null,
        'audio_codec' => null,
        'channels' => null,
    ];
    if (!preg_match('#<streamdetails>(.*?)</streamdetails>#is', $content, $m)) {
        return $result;
    }
    $sd = $m[1];
    $tag = static function (string $xml, string $name): ?string {
        if (preg_match('#<' . $name . '>(.*?)</' . $name . '>#is', $xml, $mm)) {
            $v = trim(html_entity_decode(strip_tags($mm[1]), ENT_QUOTES | ENT_XML1, 'UTF-8'));
            return $v === '' ? null : $v;
        }
        return null;
    };
    $width = null;
    $height = null;
    if (preg_match('#<video>(.*?)</video>#is', $sd, $vm)) {
        $v = $vm[1];
        $codec = $tag($v, 'codec');
        if ($codec !== null) $result['video_codec'] = strtolower($codec);
        $w = $tag($v, 'width');
        $h = $tag($v, 'height');
        if ($w !== null && ctype_digit($w)) $width = (int)$w;
        if ($h !== null && ctype_digit($h)) $height = (int)$h;
        $res = $tag($v, 'resolution');
        if ($res !== null) {
            $result['resolution'] = ctype_digit($res) ? $res . 'p' : strtolower($res);
        } elseif ($height !== null) {
            if ($height >= 2000) $result['resolution'] = '2160p';
            elseif ($height >= 1000) $result['resolution'] = '1080p';
            elseif ($height >= 700) $result['resolution'] = '720p';
            elseif ($height >= 460) $result['resolution'] = '480p';
            elseif ($height >= 340) $result['resolution'] = '360p';
            else $result['resolution'] = $height . 'p';
        }
        $aspect = $tag($v, 'aspect');
        if ($aspect !== null && is_numeric($aspect)) {
            $result['aspect'] = number_format((float)$aspect, 2, '.', '');
        } elseif ($width !== null && $height !== null && $height > 0) {
            $result['aspect'] = number_format($width / $height, 2, '.', '');
        }
    }
    if (preg_match('#<audio>(.*?)</audio>#is', $sd, $am)) {
        $a = $am[1];
        $codec = $tag($a, 'codec');
        if ($codec !== null) $result['audio_codec'] = strtolower($codec);
        $ch = $tag($a, 'channels');
        if ($ch !== null && ctype_digit($ch)) $result['channels'] = (int)$ch;
    }
    return $result;
}

function item_media_info(array $item): ?array
{
    $info = [
        'resolution' => null,
        'aspect' => null,
        'video_codec' => null,
        'audio_codec' => null,
        'channels' => null,
    ];
    $nfoPath = (string)($item['nfo_path'] ?? '');
    $real = $nfoPath !== '' ? realpath($nfoPath) : false;
    if ($real !== false && is_file($real) && media_path_allowed($real) && strtolower(pathinfo($real, PATHINFO_EXTENSION)) === 'nfo') {
        $size = @filesize($real);
        if ($size === false || $size <= 2097152) {
            $content = @file_get_contents($real);
            if (is_string($content) && $content !== '') {
                if (function_exists('mb_check_encoding') && !mb_check_encoding($content, 'UTF-8')) {
                    $converted = @mb_convert_encoding($content, 'UTF-8', 'GB18030, Windows-1252');
                    if (is_string($converted)) $content = $converted;
                }
                $parsed = parse_nfo_streamdetails($content);
                foreach (['resolution', 'aspect', 'video_codec', 'audio_codec', 'channels'] as $k) {
                    if ($parsed[$k] !== null && $parsed[$k] !== '') $info[$k] = $parsed[$k];
                }
            }
        }
    }
    if ($info['resolution'] === null && !empty($item['resolution'])) {
        $r = strtolower(trim((string)$item['resolution']));
        $info['resolution'] = ctype_digit($r) ? $r . 'p' : $r;
    }
    if ($info['video_codec'] === null && !empty($item['video_codec'])) {
        $info['video_codec'] = strtolower(trim((string)$item['video_codec']));
    }
    if ($info['audio_codec'] === null && !empty($item['audio_codec'])) {
        $info['audio_codec'] = strtolower(trim((string)$item['audio_codec']));
    }
    $hasAny = false;
    foreach ($info as $v) {
        if ($v !== null && $v !== '') {
            $hasAny = true;
            break;
        }
    }
    return $hasAny ? $info : null;
}

function latest_scan_job(PDO $db): ?array
{
    $row = $db->query("SELECT * FROM jobs WHERE type = 'scan' ORDER BY created_at DESC LIMIT 1")->fetch();
    if (!$row) return null;
    if (isset($row['result_json']) && is_string($row['result_json']) && $row['result_json'] !== '') {
        $decoded = json_decode($row['result_json'], true);
        $row['result'] = is_array($decoded) ? $decoded : null;
    } else {
        $row['result'] = null;
    }
    unset($row['result_json'], $row['payload_json']);
    return $row;
}

function build_dir_tree(string $dir, int $depth = 0): array
{
    $real = realpath($dir);
    $name = basename(str_replace('\\', '/', $dir));
    if ($real === false || !is_dir($real) || $depth > 8) {
        return ['type' => 'dir', 'name' => $name, 'size' => 0, 'files' => 0, 'dirs' => 0, 'children' => []];
    }
    $entries = @scandir($real);
    $dirs = [];
    $fileNames = [];
    if (is_array($entries)) {
        foreach ($entries as $e) {
            if ($e === '.' || $e === '..' || $e === '' || $e[0] === '.') continue;
            $full = $real . DIRECTORY_SEPARATOR . $e;
            if (is_link($full)) continue;
            if (is_dir($full)) {
                $dirs[] = $e;
            } elseif (is_file($full)) {
                $fileNames[] = $e;
            }
        }
    }
    usort($dirs, 'strnatcasecmp');
    usort($fileNames, 'strnatcasecmp');
    $children = [];
    $totalSize = 0;
    $fileCount = 0;
    $dirCount = 0;
    foreach ($dirs as $d) {
        $child = build_dir_tree($real . DIRECTORY_SEPARATOR . $d, $depth + 1);
        $children[] = $child;
        $totalSize += (int)$child['size'];
        $fileCount += (int)$child['files'];
        $dirCount += 1 + (int)$child['dirs'];
    }
    foreach ($fileNames as $f) {
        $fsize = @filesize($real . DIRECTORY_SEPARATOR . $f);
        $size = $fsize === false ? 0 : (int)$fsize;
        $children[] = ['type' => 'file', 'name' => $f, 'size' => $size];
        $totalSize += $size;
        $fileCount++;
    }
    return [
        'type' => 'dir',
        'name' => $name,
        'size' => $totalSize,
        'files' => $fileCount,
        'dirs' => $dirCount,
        'children' => $children,
    ];
}

if ($action === 'stats') {
    if (!$db) {
        json_out(['ok' => true, 'initialized' => false, 'lastScan' => null]);
    }
    $byTypeState = [];
    foreach ($db->query('SELECT type, state, COUNT(*) AS c FROM items GROUP BY type, state') as $r) {
        $byTypeState[(string)$r['type']][(string)$r['state']] = (int)$r['c'];
    }
    $epTotal = (int)$db->query('SELECT COUNT(*) FROM episodes')->fetchColumn();
    $epPending = (int)$db->query("SELECT COUNT(*) FROM episodes WHERE state = 'pending'")->fetchColumn();
    $pending = ['pending' => 0, 'anomaly' => 0, 'ignored' => 0];
    $pendingByType = [];
    foreach ($db->query('SELECT status, guessed_type, COUNT(*) AS c FROM pending_items GROUP BY status, guessed_type') as $r) {
        $st = (string)$r['status'];
        if (isset($pending[$st])) $pending[$st] += (int)$r['c'];
        $pendingByType[(string)$r['guessed_type']][$st] = (int)$r['c'];
    }
    $movieSize = (int)$db->query("SELECT COALESCE(SUM(video_size),0) FROM items WHERE type = 'movie'")->fetchColumn();
    $epSize = (int)$db->query('SELECT COALESCE(SUM(video_size),0) FROM episodes')->fetchColumn();

    $recent = [];
    $stmt = $db->query(
        "SELECT i.id, i.type, i.title, i.original_title, i.year, i.rating, i.votes,
                i.tmdb_rating, i.tmdb_votes, i.imdb_rating, i.imdb_votes, i.state,
                i.poster_path, i.poster_path IS NOT NULL AS has_poster, i.episode_count, i.season_count,
                (SELECT GROUP_CONCAT(g.name, ' / ') FROM item_genres ig JOIN genres g ON g.id = ig.genre_id WHERE ig.item_id = i.id) AS genres
         FROM items i ORDER BY COALESCE(i.folder_created_at, i.created_at) DESC, i.title ASC LIMIT 16"
    );
    foreach ($stmt as $r) {
        $recent[] = item_row($r);
    }

    $genres = [];
    $stmt = $db->query(
        "SELECT g.name, COUNT(*) AS c FROM genres g
         JOIN item_genres ig ON ig.genre_id = g.id
         JOIN items i ON i.id = ig.item_id
         GROUP BY g.name ORDER BY c DESC, g.name ASC LIMIT 24"
    );
    foreach ($stmt as $r) {
        $genres[] = ['name' => (string)$r['name'], 'count' => (int)$r['c']];
    }

    // 扫描结果 / 扫描任务信息仅登录用户可见
    $authed = viewer_is_authenticated();
    $moviesTotal = array_sum($byTypeState['movie'] ?? []);
    $tvShows = array_sum($byTypeState['tv'] ?? []);
    if (!$authed) {
        json_out([
            'ok' => true,
            'initialized' => true,
            'movies' => [
                'total' => $moviesTotal,
                'size' => $movieSize,
            ],
            'tv' => [
                'shows' => $tvShows,
                'episodes' => $epTotal,
                'size' => $epSize,
            ],
            'recent' => $recent,
            'genres' => $genres,
            'lastScan' => null,
        ]);
    }

    json_out([
        'ok' => true,
        'initialized' => true,
        'movies' => [
            'total' => $moviesTotal,
            'ok' => (int)($byTypeState['movie']['ok'] ?? 0),
            'missing_artwork' => (int)($byTypeState['movie']['missing_artwork'] ?? 0),
            'size' => $movieSize,
        ],
        'tv' => [
            'shows' => $tvShows,
            'ok' => (int)($byTypeState['tv']['ok'] ?? 0),
            'missing_artwork' => (int)($byTypeState['tv']['missing_artwork'] ?? 0),
            'episodes' => $epTotal,
            'episodes_pending' => $epPending,
            'size' => $epSize,
        ],
        'pending' => $pending,
        'pending_by_type' => $pendingByType,
        'recent' => $recent,
        'genres' => $genres,
        'lastScan' => latest_scan_job($db),
    ]);
}

if ($action === 'movies' || $action === 'tv') {
    $type = $action === 'movies' ? 'movie' : 'tv';
    if (!$db) {
        json_out(['ok' => true, 'initialized' => false, 'total' => 0, 'page' => 1, 'pageSize' => 40, 'items' => []]);
    }
    $page = q_int('page', 1, 1, 100000);
    $pageSize = q_int('pageSize', 40, 1, 200);
    $q = q_str('q');
    $genre = q_str('genre');
    $state = q_str('state');
    $org = q_str('org');
    $year = q_int('year', 0, 0, 3000);
    $yearFrom = q_int('year_from', 0, 0, 3000);
    $yearTo = q_int('year_to', 0, 0, 3000);

    $where = ['i.type = ?'];
    $args = [$type];
    if ($q !== '') {
        $where[] = "(i.title LIKE ? ESCAPE '\\' OR i.original_title LIKE ? ESCAPE '\\' OR i.folder_path LIKE ? ESCAPE '\\')";
        $term = like_term($q);
        $args[] = $term;
        $args[] = $term;
        $args[] = $term;
    }
    if ($genre !== '') {
        $where[] = 'EXISTS (SELECT 1 FROM item_genres ig JOIN genres g ON g.id = ig.genre_id WHERE ig.item_id = i.id AND g.name = ?)';
        $args[] = $genre;
    }
    if ($org !== '') {
        $encodedOrg = json_encode($org, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if (!is_string($encodedOrg)) $encodedOrg = '"' . $org . '"';
        $orgTerm = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $encodedOrg) . '%';
        if ($type === 'tv') {
            $where[] = "(i.production_companies LIKE ? ESCAPE '\\' OR i.networks LIKE ? ESCAPE '\\')";
            $args[] = $orgTerm;
            $args[] = $orgTerm;
        } else {
            $where[] = "i.production_companies LIKE ? ESCAPE '\\'";
            $args[] = $orgTerm;
        }
    }
    if ($state === 'ok' || $state === 'missing_artwork') {
        $where[] = 'i.state = ?';
        $args[] = $state;
    }
    if ($year > 0) {
        $where[] = 'i.year = ?';
        $args[] = $year;
    } elseif ($yearFrom > 0 || $yearTo > 0) {
        if ($yearFrom > 0) {
            $where[] = 'i.year >= ?';
            $args[] = $yearFrom;
        }
        if ($yearTo > 0) {
            $where[] = 'i.year <= ?';
            $args[] = $yearTo;
        }
    }
    $tvStatus = $type === 'tv' ? tv_season_status($db) : [];
    $seasonsFilter = $type === 'tv' ? q_str('seasons') : '';
    if ($seasonsFilter !== 'missing' && $seasonsFilter !== 'complete') $seasonsFilter = '';
    if ($seasonsFilter !== '') {
        $seasonIds = [];
        foreach ($tvStatus as $sid => $st) {
            if ($st['expected_count'] <= 0) continue;
            if ($seasonsFilter === 'missing' && $st['missing_count'] > 0) $seasonIds[] = $sid;
            elseif ($seasonsFilter === 'complete' && $st['missing_count'] === 0) $seasonIds[] = $sid;
        }
        if (count($seasonIds) === 0) {
            json_out(['ok' => true, 'initialized' => true, 'total' => 0, 'page' => $page, 'pageSize' => $pageSize, 'items' => []]);
        }
        $where[] = 'i.id IN (' . implode(',', array_fill(0, count($seasonIds), '?')) . ')';
        $args = array_merge($args, $seasonIds);
    }
    $whereSql = implode(' AND ', $where);

    $sortMap = [
        'title' => 'i.title COLLATE NOCASE',
        'year' => 'i.year',
        'rating' => 'i.rating',
        'added' => 'COALESCE(i.folder_created_at, i.created_at)',
        'updated' => 'COALESCE(i.video_updated_at, i.updated_at)',
        'size' => 'i.video_size',
    ];
    $sortKey = q_str('sort');
    if (!isset($sortMap[$sortKey])) $sortKey = 'added';
    $sort = $sortMap[$sortKey];
    $defaultOrder = $sortKey === 'title' ? 'asc' : 'desc';
    $orderParam = strtolower(q_str('order'));
    $order = strtoupper($orderParam === 'asc' || $orderParam === 'desc' ? $orderParam : $defaultOrder);

    $countStmt = $db->prepare('SELECT COUNT(*) FROM items i WHERE ' . $whereSql);
    $countStmt->execute($args);
    $total = (int)$countStmt->fetchColumn();

    $offset = ($page - 1) * $pageSize;
    $sql =
        "SELECT i.id, i.type, i.title, i.original_title, i.year, i.rating, i.votes,
                i.tmdb_rating, i.tmdb_votes, i.imdb_rating, i.imdb_votes, i.state,
                i.poster_path, i.fanart_path, i.poster_path IS NOT NULL AS has_poster, i.fanart_path IS NOT NULL AS has_fanart,
                i.episode_count, i.season_count, i.episode_pending, i.resolution, i.video_size,
                i.folder_path, i.watched, i.created_at, i.updated_at, i.folder_created_at, i.video_updated_at,
                (SELECT GROUP_CONCAT(g.name, ' / ') FROM item_genres ig JOIN genres g ON g.id = ig.genre_id WHERE ig.item_id = i.id) AS genres
         FROM items i WHERE " . $whereSql . ' ORDER BY ' . $sort . ' ' . $order . ', i.id ASC LIMIT ? OFFSET ?';
    $stmt = $db->prepare($sql);
    $params = array_merge($args, [$pageSize, $offset]);
    $stmt->execute($params);
    $items = [];
    foreach ($stmt as $r) {
        $it = item_row($r);
        if ($type === 'tv') {
            $st = $tvStatus[(string)$it['id']] ?? null;
            $it['expected_season_count'] = $st ? $st['expected_count'] : 0;
            $it['missing_season_count'] = $st ? $st['missing_count'] : 0;
        }
        $items[] = $it;
    }
    json_out(['ok' => true, 'initialized' => true, 'total' => $total, 'page' => $page, 'pageSize' => $pageSize, 'items' => $items]);
}

if ($action === 'item') {
    $id = q_str('id');
    if ($id === '') json_error('缺少 id', 400, 'bad_id');
    if (!$db) json_error('数据库尚未初始化，请先运行扫描', 200, 'not_initialized');
    $stmt = $db->prepare(
        "SELECT i.*, i.poster_path IS NOT NULL AS has_poster, i.fanart_path IS NOT NULL AS has_fanart
         FROM items i WHERE i.id = ?"
    );
    $stmt->execute([$id]);
    $item = $stmt->fetch();
    if (!$item) json_error('未找到条目', 404, 'not_found');
    $extra = [];
    if (isset($item['extra_json']) && is_string($item['extra_json']) && $item['extra_json'] !== '') {
        $decoded = json_decode($item['extra_json'], true);
        if (is_array($decoded)) $extra = $decoded;
    }
    // 未登录用户不能查看剧集季目录文件详情（季目录路径/统计/文件列表）
    if ((string)$item['type'] === 'tv' && !viewer_is_authenticated() && isset($extra['seasons']) && is_array($extra['seasons'])) {
        foreach ($extra['seasons'] as &$seasonRow) {
            if (!is_array($seasonRow)) continue;
            unset($seasonRow['dir'], $seasonRow['file_count'], $seasonRow['video_size'], $seasonRow['total_size'], $seasonRow['files']);
        }
        unset($seasonRow);
    }
    unset($item['extra_json']);
    foreach (['rating', 'tmdb_rating', 'imdb_rating'] as $rk) {
        if (array_key_exists($rk, $item)) $item[$rk] = $item[$rk] !== null ? (float)$item[$rk] : null;
    }
    foreach (['votes', 'tmdb_votes', 'imdb_votes'] as $vk) {
        if (array_key_exists($vk, $item)) $item[$vk] = $item[$vk] !== null ? (int)$item[$vk] : null;
    }
    $item['extra'] = $extra;
    $item['has_poster'] = (int)($item['has_poster'] ?? 0) === 1;
    $item['has_fanart'] = (int)($item['has_fanart'] ?? 0) === 1;
    $item['collection'] = null;
    if ((string)$item['type'] === 'movie') {
        $tmdbId = trim((string)($item['tmdb_id'] ?? ''));
        if ($tmdbId !== '') {
            try {
                $stmt = $db->prepare(
                    'SELECT c.tmdb_id, c.name FROM collection_parts cp
                     JOIN collections c ON c.tmdb_id = cp.collection_id
                     WHERE cp.tmdb_movie_id = ? LIMIT 1'
                );
                $stmt->execute([$tmdbId]);
                $cr = $stmt->fetch();
                if ($cr) {
                    $cid = (int)$cr['tmdb_id'];
                    $totalStmt = $db->prepare('SELECT COUNT(*) FROM collection_parts WHERE collection_id = ?');
                    $totalStmt->execute([$cid]);
                    $totalParts = (int)$totalStmt->fetchColumn();
                    $missStmt = $db->prepare(
                        "SELECT COUNT(*) FROM collection_parts cp
                         WHERE cp.collection_id = ? AND NOT EXISTS (
                             SELECT 1 FROM items i2 WHERE i2.type = 'movie' AND TRIM(i2.tmdb_id) = cp.tmdb_movie_id
                         )"
                    );
                    $missStmt->execute([$cid]);
                    $missingParts = (int)$missStmt->fetchColumn();
                    $item['collection'] = [
                        'id' => $cid,
                        'name' => (string)$cr['name'],
                        'total_parts' => $totalParts,
                        'missing_parts' => $missingParts,
                    ];
                }
            } catch (Throwable $e) {
                $item['collection'] = null;
            }
        }
    }
    $stmt = $db->prepare('SELECT g.name FROM genres g JOIN item_genres ig ON ig.genre_id = g.id WHERE ig.item_id = ? ORDER BY g.name');
    $stmt->execute([$id]);
    $item['genres'] = array_map(fn($r) => (string)$r['name'], $stmt->fetchAll());
    $decodeOrgList = static function ($value): array {
        if (!is_string($value) || trim($value) === '') return [];
        $arr = json_decode($value, true);
        if (!is_array($arr)) return [];
        $out = [];
        $seen = [];
        foreach ($arr as $x) {
            $name = trim((string)$x);
            if ($name === '' || isset($seen[$name])) continue;
            $seen[$name] = true;
            $out[] = $name;
        }
        return $out;
    };
    $prodRaw = array_key_exists('production_companies', $item) ? $item['production_companies'] : null;
    $netRaw = array_key_exists('networks', $item) ? $item['networks'] : null;
    $prodList = $decodeOrgList($prodRaw);
    $netList = $decodeOrgList($netRaw);
    if ($prodRaw === null && $netRaw === null && isset($extra['studios']) && is_array($extra['studios'])) {
        $seenLegacy = [];
        foreach ($extra['studios'] as $x) {
            $name = trim((string)$x);
            if ($name === '' || isset($seenLegacy[$name])) continue;
            $seenLegacy[$name] = true;
            $prodList[] = $name;
        }
    }
    $item['production_companies'] = $prodList;
    $item['networks'] = $netList;
    $item['media_info'] = (string)$item['type'] === 'movie' ? item_media_info($item) : null;
    $credits = [];
    try {
        $stmt = $db->prepare(
            "SELECT p.id AS person_id, p.name, p.tmdb_id, p.photo_url, ip.role, ip.character, ip.position
             FROM item_people ip JOIN people p ON p.id = ip.person_id
             WHERE ip.item_id = ?
             ORDER BY CASE ip.role WHEN 'director' THEN 0 WHEN 'writer' THEN 1 ELSE 2 END, ip.position ASC"
        );
        $stmt->execute([$id]);
        foreach ($stmt as $r) {
            $credits[] = [
                'person_id' => (string)$r['person_id'],
                'name' => (string)$r['name'],
                'role' => (string)$r['role'],
                'character' => $r['character'] !== null ? (string)$r['character'] : null,
                'tmdb_id' => $r['tmdb_id'] !== null ? (string)$r['tmdb_id'] : null,
                'photo_url' => $r['photo_url'] !== null ? (string)$r['photo_url'] : null,
            ];
        }
    } catch (Throwable $e) {
        $credits = [];
    }
    $item['credits'] = $credits;

    $episodes = [];
    if ((string)$item['type'] === 'tv') {
        $mediaCache = [];
        try {
            $ms = $db->prepare('SELECT episode_id, media_json FROM episode_media WHERE show_id = ?');
            $ms->execute([$id]);
            foreach ($ms as $mrRow) {
                $decoded = json_decode((string)($mrRow['media_json'] ?? ''), true);
                if (is_array($decoded)) $mediaCache[(string)$mrRow['episode_id']] = $decoded;
            }
        } catch (Throwable $e) {
            $mediaCache = [];
        }
        $stmt = $db->prepare(
            'SELECT id, season, episode, title, original_title, overview, air_date, runtime, rating,
                    imdb_id, tmdb_rating, tmdb_votes, imdb_rating, imdb_votes, watched, play_count,
                    state, resolution, audio_codec, nfo_path, video_path, video_size, image_path, image_path IS NOT NULL AS has_image
             FROM episodes WHERE show_id = ? ORDER BY season ASC, episode ASC'
        );
        $stmt->execute([$id]);
        foreach ($stmt as $r) {
            $r['has_image'] = (int)($r['has_image'] ?? 0) === 1;
            foreach (['rating', 'tmdb_rating', 'imdb_rating'] as $rk) {
                if (array_key_exists($rk, $r)) $r[$rk] = $r[$rk] !== null ? (float)$r[$rk] : null;
            }
            foreach (['tmdb_votes', 'imdb_votes'] as $vk) {
                if (array_key_exists($vk, $r)) $r[$vk] = $r[$vk] !== null ? (int)$r[$vk] : null;
            }
            $mi = [
                'resolution' => null,
                'aspect' => null,
                'video_codec' => null,
                'audio_codec' => null,
                'channels' => null,
            ];
            if (!empty($r['resolution'])) {
                $res = strtolower(trim((string)$r['resolution']));
                $mi['resolution'] = ctype_digit($res) ? $res . 'p' : $res;
            }
            if (!empty($r['audio_codec'])) $mi['audio_codec'] = strtolower(trim((string)$r['audio_codec']));
            $epId = (string)$r['id'];
            if (isset($mediaCache[$epId]) && is_array($mediaCache[$epId])) {
                foreach (['resolution', 'aspect', 'video_codec', 'audio_codec', 'channels'] as $mk) {
                    if (isset($mediaCache[$epId][$mk]) && $mediaCache[$epId][$mk] !== null && $mediaCache[$epId][$mk] !== '') {
                        if ($mk === 'channels' && (int)$mediaCache[$epId][$mk] <= 0) continue;
                        $mi[$mk] = $mediaCache[$epId][$mk];
                    }
                }
            }
            $hasMi = false;
            foreach ($mi as $mv) {
                if ($mv !== null && $mv !== '') {
                    $hasMi = true;
                    break;
                }
            }
            $r['media_info'] = $hasMi ? $mi : null;
            unset($r['nfo_path'], $r['audio_codec']);
            $episodes[] = $r;
        }
    }
    if ((string)$item['type'] === 'tv') {
        $expectedSeasons = decode_expected_seasons($item['expected_seasons_json'] ?? null);
        $localSeasons = [];
        foreach ($episodes as $ep) {
            $sn = isset($ep['season']) ? (int)$ep['season'] : 0;
            if ($sn >= 1) $localSeasons[$sn] = true;
        }
        $missingSeasons = array_values(array_filter($expectedSeasons, static fn($s) => empty($localSeasons[(int)$s['season']])));
        $item['expected_seasons'] = $expectedSeasons;
        $item['missing_seasons'] = $missingSeasons;
        $item['missing_season_count'] = count($missingSeasons);
    } else {
        $item['expected_seasons'] = [];
        $item['missing_seasons'] = [];
        $item['missing_season_count'] = 0;
    }
    unset($item['expected_seasons_json']);
    // 详情页文件信息展示相对媒体根目录的路径（隐藏电影 / 电视剧根目录前缀）
    $itemKind = (string)$item['type'] === 'tv' ? 'tv' : 'movie';
    foreach (['folder_path', 'video_path', 'nfo_path', 'theme_path'] as $pathKey) {
        if (isset($item[$pathKey]) && is_string($item[$pathKey]) && trim($item[$pathKey]) !== '') {
            $item[$pathKey] = media_display_rel($item[$pathKey], $itemKind);
        }
    }
    json_out(['ok' => true, 'item' => $item, 'episodes' => $episodes]);
}

if ($action === 'episode_media') {
    if (!$db) json_out(['ok' => true, 'media' => []]);
    $itemId = q_str('itemId');
    if ($itemId === '') json_error('缺少 itemId', 400, 'bad_id');
    $ids = [];
    foreach (explode(',', q_str('ids')) as $rawId) {
        $rawId = trim($rawId);
        if ($rawId !== '') $ids[] = $rawId;
    }
    $ids = array_values(array_unique($ids));
    if (count($ids) === 0) json_out(['ok' => true, 'media' => []]);
    if (count($ids) > 60) json_error('一次最多查询 60 个分集', 400, 'too_many');
    if (!is_file(engine_file())) json_error('Node 引擎 bundle 不存在：' . engine_file(), 200, 'no_engine');
    $res = engine_exec(
        ['episode-media'],
        json_encode(['dataDir' => data_dir(), 'itemId' => $itemId, 'episodeIds' => $ids], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        110
    );
    if (empty($res['ok'])) {
        $msg = isset($res['error']) && is_string($res['error']) && $res['error'] !== '' ? $res['error'] : '获取分集视频信息失败';
        json_error($msg, 200, 'probe_failed');
    }
    json_out([
        'ok' => true,
        'media' => isset($res['media']) && is_array($res['media']) ? $res['media'] : [],
        'errors' => isset($res['errors']) && is_array($res['errors']) ? $res['errors'] : [],
    ]);
}

if ($action === 'facets') {
    $type = q_str('type') === 'tv' ? 'tv' : 'movie';
    if (!$db) {
        json_out(['ok' => true, 'initialized' => false, 'genres' => [], 'years' => [], 'states' => [], 'orgs' => []]);
    }
    $genres = [];
    $stmt = $db->prepare(
        'SELECT g.name, COUNT(*) AS c FROM genres g
         JOIN item_genres ig ON ig.genre_id = g.id
         JOIN items i ON i.id = ig.item_id
         WHERE i.type = ? GROUP BY g.name ORDER BY c DESC, g.name ASC'
    );
    $stmt->execute([$type]);
    foreach ($stmt as $r) {
        $genres[] = ['name' => (string)$r['name'], 'count' => (int)$r['c']];
    }
    $years = [];
    $stmt = $db->prepare('SELECT year, COUNT(*) AS c FROM items WHERE type = ? AND year IS NOT NULL GROUP BY year ORDER BY year DESC');
    $stmt->execute([$type]);
    foreach ($stmt as $r) {
        $years[] = ['year' => (int)$r['year'], 'count' => (int)$r['c']];
    }
    $states = [];
    $stmt = $db->prepare('SELECT state, COUNT(*) AS c FROM items WHERE type = ? GROUP BY state');
    $stmt->execute([$type]);
    foreach ($stmt as $r) {
        $states[(string)$r['state']] = (int)$r['c'];
    }
    // 公司 / 平台筛选项：电影仅制作公司；电视剧合并制作公司与播放平台（同一部剧去重）
    $orgs = [];
    $counts = [];
    try {
        $stmt = $db->prepare('SELECT production_companies, networks, extra_json FROM items WHERE type = ?');
        $stmt->execute([$type]);
        foreach ($stmt as $r) {
            $prod = [];
            $nets = [];
            $pc = array_key_exists('production_companies', $r) ? $r['production_companies'] : null;
            $nw = array_key_exists('networks', $r) ? $r['networks'] : null;
            if ($pc !== null || $nw !== null) {
                foreach ([0 => $pc, 1 => $nw] as $idx => $json) {
                    if (!is_string($json) || trim($json) === '') continue;
                    $arr = json_decode($json, true);
                    if (!is_array($arr)) continue;
                    foreach ($arr as $x) {
                        $name = trim((string)$x);
                        if ($name === '') continue;
                        if ($idx === 0) $prod[$name] = true;
                        else $nets[$name] = true;
                    }
                }
            } else {
                $extra = json_decode((string)($r['extra_json'] ?? '{}'), true);
                if (is_array($extra) && isset($extra['studios']) && is_array($extra['studios'])) {
                    foreach ($extra['studios'] as $x) {
                        $name = trim((string)$x);
                        if ($name !== '') $prod[$name] = true;
                    }
                }
            }
            $seen = [];
            foreach ($prod as $name => $unused) $seen[(string)$name] = true;
            foreach ($nets as $name => $unused) $seen[(string)$name] = true;
            foreach ($seen as $name => $unused) {
                $counts[$name] = ($counts[$name] ?? 0) + 1;
            }
        }
        foreach ($counts as $name => $c) {
            $orgs[] = ['name' => (string)$name, 'count' => (int)$c];
        }
        usort($orgs, function ($a, $b) {
            if ($a['count'] !== $b['count']) return $b['count'] <=> $a['count'];
            return strcasecmp((string)$a['name'], (string)$b['name']);
        });
    } catch (Throwable $e) {
        // 旧库尚未迁移新列时回退 extra_json.studios
        try {
            $stmt = $db->prepare('SELECT extra_json FROM items WHERE type = ?');
            $stmt->execute([$type]);
            $counts = [];
            foreach ($stmt as $r) {
                $extra = json_decode((string)($r['extra_json'] ?? '{}'), true);
                if (!is_array($extra) || !isset($extra['studios']) || !is_array($extra['studios'])) continue;
                $seen = [];
                foreach ($extra['studios'] as $x) {
                    $name = trim((string)$x);
                    if ($name !== '') $seen[$name] = true;
                }
                foreach ($seen as $name => $unused) $counts[(string)$name] = ($counts[(string)$name] ?? 0) + 1;
            }
            foreach ($counts as $name => $c) $orgs[] = ['name' => (string)$name, 'count' => (int)$c];
            usort($orgs, function ($a, $b) {
                if ($a['count'] !== $b['count']) return $b['count'] <=> $a['count'];
                return strcasecmp((string)$a['name'], (string)$b['name']);
            });
        } catch (Throwable $e2) {
            $orgs = [];
        }
    }
    $seasonFilters = ['missing' => 0, 'complete' => 0, 'unknown' => 0];
    if ($type === 'tv') {
        foreach (tv_season_status($db) as $st) {
            if ($st['expected_count'] <= 0) $seasonFilters['unknown']++;
            elseif ($st['missing_count'] > 0) $seasonFilters['missing']++;
            else $seasonFilters['complete']++;
        }
    }
    json_out(['ok' => true, 'initialized' => true, 'genres' => $genres, 'years' => $years, 'states' => $states, 'orgs' => $orgs, 'seasonFilters' => $seasonFilters]);
}

if ($action === 'suggest') {
    $type = q_str('type') === 'tv' ? 'tv' : 'movie';
    $q = q_str('q');
    $limit = q_int('limit', 8, 1, 20);
    if (!$db || $q === '') {
        json_out(['ok' => true, 'items' => []]);
    }
    $term = like_term($q);
    $escaped = str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $q);
    $prefix = $escaped . '%';
    $sql =
        "SELECT i.id, i.type, i.title, i.original_title, i.year, i.poster_path, i.resolution, i.state, i.folder_path,
                i.rating
         FROM items i
         WHERE i.type = ?
           AND (i.title LIKE ? ESCAPE '\\' OR i.original_title LIKE ? ESCAPE '\\' OR i.folder_path LIKE ? ESCAPE '\\')
         ORDER BY
           CASE
             WHEN i.title = ? COLLATE NOCASE THEN 0
             WHEN i.title LIKE ? ESCAPE '\\' THEN 1
             WHEN i.title LIKE ? ESCAPE '\\' THEN 2
             WHEN i.original_title LIKE ? ESCAPE '\\' THEN 3
             ELSE 4
           END,
           COALESCE(i.rating, 0) DESC,
           i.year DESC,
           i.title COLLATE NOCASE ASC
         LIMIT ?";
    $stmt = $db->prepare($sql);
    $stmt->execute([$type, $term, $term, $term, $q, $prefix, $term, $prefix, $limit]);
    $items = [];
    foreach ($stmt as $r) {
        $folder = (string)($r['folder_path'] ?? '');
        $parts = array_values(array_filter(explode('/', str_replace('\\', '/', $folder)), static fn($x) => $x !== ''));
        $items[] = [
            'id' => (string)$r['id'],
            'type' => (string)$r['type'],
            'title' => (string)$r['title'],
            'original_title' => $r['original_title'] !== null ? (string)$r['original_title'] : null,
            'year' => $r['year'] !== null ? (int)$r['year'] : null,
            'poster_path' => $r['poster_path'] !== null ? (string)$r['poster_path'] : null,
            'resolution' => $r['resolution'] !== null ? (string)$r['resolution'] : null,
            'state' => (string)($r['state'] ?? ''),
            'folder_name' => $parts ? end($parts) : $folder,
        ];
    }
    json_out(['ok' => true, 'items' => $items]);
}

if ($action === 'playback_samples') {
    // 仅管理员网页会话可用的播放样本发现接口（供部署自检选择真实 direct/remux/transcode 样本）
    if (!$db) json_out(['ok' => true, 'initialized' => false, 'movies' => [], 'episodes' => []]);
    $movies = [];
    $stmt = $db->query(
        "SELECT id, title, year, resolution, video_codec, audio_codec, video_size, video_path
         FROM items WHERE type = 'movie' AND video_path IS NOT NULL AND video_path <> ''
         ORDER BY video_size DESC LIMIT 2500"
    );
    foreach ($stmt as $r) {
        $movies[] = [
            'id' => (string)$r['id'],
            'title' => (string)$r['title'],
            'year' => $r['year'] !== null ? (int)$r['year'] : null,
            'resolution' => $r['resolution'] !== null ? (string)$r['resolution'] : null,
            'video_codec' => $r['video_codec'] !== null ? (string)$r['video_codec'] : null,
            'audio_codec' => $r['audio_codec'] !== null ? (string)$r['audio_codec'] : null,
            'video_size' => $r['video_size'] !== null ? (int)$r['video_size'] : null,
            'video_path' => media_display_rel((string)$r['video_path'], 'movie'),
        ];
    }
    $episodes = [];
    $stmt = $db->query(
        "SELECT e.id, e.show_id, e.season, e.episode, e.title, e.video_path, s.title AS show_title
         FROM episodes e JOIN items s ON s.id = e.show_id
         WHERE e.video_path IS NOT NULL AND e.video_path <> ''
         ORDER BY e.id LIMIT 60"
    );
    foreach ($stmt as $r) {
        $episodes[] = [
            'id' => (string)$r['id'],
            'show_id' => (string)$r['show_id'],
            'show_title' => (string)$r['show_title'],
            'season' => $r['season'] !== null ? (int)$r['season'] : null,
            'episode' => $r['episode'] !== null ? (int)$r['episode'] : null,
            'title' => (string)$r['title'],
            'video_path' => media_display_rel((string)$r['video_path'], 'tv'),
        ];
    }
    json_out(['ok' => true, 'initialized' => true, 'movies' => $movies, 'episodes' => $episodes]);
}

if ($action === 'pending_count') {
    if (!$db) {
        json_out(['ok' => true, 'total' => 0, 'pending' => 0, 'anomaly' => 0]);
    }
    $summary = ['pending' => 0, 'anomaly' => 0];
    foreach ($db->query("SELECT status, COUNT(*) AS c FROM pending_items WHERE status IN ('pending','anomaly') GROUP BY status") as $r) {
        $st = (string)$r['status'];
        if (isset($summary[$st])) $summary[$st] = (int)$r['c'];
    }
    json_out([
        'ok' => true,
        'pending' => $summary['pending'],
        'anomaly' => $summary['anomaly'],
        'total' => $summary['pending'] + $summary['anomaly'],
    ]);
}

if ($action === 'pending') {
    if (!$db) {
        json_out(['ok' => true, 'initialized' => false, 'total' => 0, 'items' => [], 'summary' => ['pending' => 0, 'anomaly' => 0]]);
    }
    $status = q_str('status');
    $type = q_str('type');
    $q = q_str('q');
    $where = ["status IN ('pending','anomaly')"];
    $args = [];
    if ($status === 'pending' || $status === 'anomaly') {
        $where = ['status = ?'];
        $args[] = $status;
    }
    if ($type === 'movie' || $type === 'tv' || $type === 'episode') {
        $where[] = 'guessed_type = ?';
        $args[] = $type;
    }
    if ($q !== '') {
        $where[] = "(title LIKE ? ESCAPE '\\' OR source_path LIKE ? ESCAPE '\\' OR show_hint LIKE ? ESCAPE '\\')";
        $term = like_term($q);
        $args[] = $term;
        $args[] = $term;
        $args[] = $term;
    }
    $whereSql = implode(' AND ', $where);
    $stmt = $db->prepare('SELECT COUNT(*) FROM pending_items WHERE ' . $whereSql);
    $stmt->execute($args);
    $total = (int)$stmt->fetchColumn();
    $stmt = $db->prepare(
        'SELECT id, source_path, guessed_type, title, year, season, episode, show_hint, confidence, reason, status, created_at, updated_at
         FROM pending_items WHERE ' . $whereSql . " ORDER BY CASE status WHEN 'anomaly' THEN 0 ELSE 1 END, source_path ASC LIMIT 500"
    );
    $stmt->execute($args);
    $items = $stmt->fetchAll();

    // 分集待整理分组：同剧同季且该季尚无已整理分集时视为「整季待整理」，前端合并为一行
    $tvRows = $db->query("SELECT id, title, year, folder_path FROM items WHERE type = 'tv'")->fetchAll();
    $showByDir = [];
    foreach ($tvRows as $tvRow) {
        $dirKey = rtrim(str_replace('\\', '/', (string)($tvRow['folder_path'] ?? '')), '/');
        if ($dirKey !== '') $showByDir[$dirKey] = $tvRow;
    }
    $okCounts = [];
    foreach ($db->query("SELECT show_id, season, COUNT(*) AS c FROM episodes WHERE state = 'ok' AND season IS NOT NULL GROUP BY show_id, season") as $r) {
        $okCounts[(string)$r['show_id']][(int)$r['season']] = (int)$r['c'];
    }
    $episodeContext = static function (array $prow) use ($showByDir, $okCounts): array {
        $norm = rtrim(str_replace('\\', '/', (string)($prow['source_path'] ?? '')), '/');
        $parent = preg_replace('#/[^/]+$#', '', $norm);
        if (!is_string($parent)) $parent = $norm;
        $parentName = basename($parent);
        $parentSeason = parse_season_dir_name($parentName);
        $seasonDir = $parentSeason !== null ? $parent : null;
        $showDir = $seasonDir !== null ? preg_replace('#/[^/]+$#', '', $seasonDir) : $parent;
        if (!is_string($showDir)) $showDir = $parent;
        $season = isset($prow['season']) && $prow['season'] !== null ? (int)$prow['season'] : null;
        if ($season === null && $seasonDir !== null && $parentSeason !== null) {
            $season = $parentSeason;
        }
        if ($season === null && preg_match('/(?:^|[^a-z0-9])s(\d{1,2})e\d{1,3}/i', basename($norm), $m)) {
            $season = (int)$m[1];
        }
        $show = $showByDir[$showDir] ?? null;
        $showId = $show ? (string)$show['id'] : '';
        $okCount = ($showId !== '' && $season !== null && isset($okCounts[$showId][$season])) ? (int)$okCounts[$showId][$season] : 0;
        $newSeason = $season !== null && $okCount === 0;
        return [
            'show_dir' => $showDir,
            'show_title' => $show ? (string)($show['title'] ?? '') : (string)($prow['show_hint'] ?? ''),
            'show_year' => $show && $show['year'] !== null ? (int)$show['year'] : (isset($prow['year']) && $prow['year'] !== null ? (int)$prow['year'] : null),
            'season' => $season,
            'season_dir' => $seasonDir,
            'season_ok_count' => $okCount,
            'new_season' => $newSeason,
            'group_key' => $season !== null ? $showDir . '|' . $season : null,
        ];
    };
    $allPendingEpisodes = $db->query(
        "SELECT id, source_path, title, year, season, episode, show_hint
         FROM pending_items WHERE guessed_type = 'episode' AND status IN ('pending','anomaly') ORDER BY source_path ASC"
    )->fetchAll();
    $groupCounts = [];
    $groupMembers = [];
    foreach ($allPendingEpisodes as $erow) {
        $ctx = $episodeContext($erow);
        if ($ctx['group_key'] === null) continue;
        $gk = $ctx['group_key'];
        $groupCounts[$gk] = ($groupCounts[$gk] ?? 0) + 1;
        $groupMembers[$gk][] = [
            'id' => (int)$erow['id'],
            'season' => $erow['season'] !== null ? (int)$erow['season'] : $ctx['season'],
            'episode' => $erow['episode'] !== null ? (int)$erow['episode'] : null,
            'title' => $erow['title'] !== null ? (string)$erow['title'] : '',
            'source_path' => (string)$erow['source_path'],
        ];
    }
    foreach ($groupMembers as &$members) {
        usort($members, static function ($a, $b) {
            return (($a['season'] ?? 0) <=> ($b['season'] ?? 0))
                ?: (($a['episode'] ?? 0) <=> ($b['episode'] ?? 0))
                ?: strcmp((string)$a['source_path'], (string)$b['source_path']);
        });
    }
    unset($members);

    foreach ($items as &$prow) {
        $sp = isset($prow['source_path']) ? (string)$prow['source_path'] : '';
        if ($sp !== '' && @is_dir($sp)) {
            $prow['kind'] = 'dir';
        } elseif ($sp !== '' && @is_file($sp)) {
            $prow['kind'] = 'file';
        } else {
            $prow['kind'] = 'missing';
        }
        if (($prow['guessed_type'] ?? '') === 'episode') {
            $ctx = $episodeContext($prow);
            $gk = $ctx['group_key'];
            $prow['tv_show_dir'] = $ctx['show_dir'];
            $prow['tv_show_title'] = $ctx['show_title'];
            $prow['tv_show_year'] = $ctx['show_year'];
            $prow['tv_season'] = $ctx['season'];
            $prow['tv_season_dir'] = $ctx['season_dir'];
            $prow['tv_season_ok_count'] = $ctx['season_ok_count'];
            $prow['tv_group_mode'] = $ctx['season'] === null ? 'episode' : ($ctx['new_season'] ? 'new_season' : 'existing_season');
            $prow['tv_group_key'] = $gk;
            $prow['tv_group_count'] = $gk !== null ? (int)($groupCounts[$gk] ?? 1) : 1;
            $prow['tv_group_members'] = $gk !== null ? ($groupMembers[$gk] ?? []) : [];
        }
    }
    unset($prow);
    $summary = ['pending' => 0, 'anomaly' => 0];
    foreach ($db->query("SELECT status, COUNT(*) AS c FROM pending_items WHERE status IN ('pending','anomaly') GROUP BY status") as $r) {
        $summary[(string)$r['status']] = (int)$r['c'];
    }
    json_out(['ok' => true, 'initialized' => true, 'total' => $total, 'items' => $items, 'summary' => $summary]);
}

if ($action === 'person') {
    $id = q_str('id');
    if ($id === '') json_error('缺少 id', 200, 'bad_id');
    if (!$db) json_error('数据库尚未初始化，请先运行扫描', 200, 'not_initialized');
    $person = false;
    try {
        $stmt = $db->prepare('SELECT * FROM people WHERE id = ?');
        $stmt->execute([$id]);
        $person = $stmt->fetch();
    } catch (Throwable $e) {
        $person = false;
    }
    if (!$person) json_error('未找到演职人员', 200, 'not_found');
    $stmt = $db->prepare(
        "SELECT ip.item_id, ip.role, ip.character, ip.position,
                i.type, i.title, i.original_title, i.year, i.rating, i.votes,
                i.tmdb_rating, i.tmdb_votes, i.imdb_rating, i.imdb_votes, i.watched, i.state, i.poster_path,
                i.poster_path IS NOT NULL AS has_poster, i.episode_count, i.season_count, i.resolution
         FROM item_people ip JOIN items i ON i.id = ip.item_id
         WHERE ip.person_id = ?
         ORDER BY i.year DESC, i.title ASC, i.id ASC"
    );
    $stmt->execute([$id]);
    $byItem = [];
    foreach ($stmt as $r) {
        $iid = (string)$r['item_id'];
        if (!isset($byItem[$iid])) {
            $byItem[$iid] = [
                'id' => $iid,
                'type' => (string)$r['type'],
                'title' => (string)$r['title'],
                'original_title' => $r['original_title'],
                'year' => $r['year'] !== null ? (int)$r['year'] : null,
                'rating' => $r['rating'] !== null ? (float)$r['rating'] : null,
                'votes' => $r['votes'] !== null ? (int)$r['votes'] : null,
                'tmdb_rating' => $r['tmdb_rating'] !== null ? (float)$r['tmdb_rating'] : null,
                'tmdb_votes' => $r['tmdb_votes'] !== null ? (int)$r['tmdb_votes'] : null,
                'imdb_rating' => $r['imdb_rating'] !== null ? (float)$r['imdb_rating'] : null,
                'imdb_votes' => $r['imdb_votes'] !== null ? (int)$r['imdb_votes'] : null,
                'watched' => (int)($r['watched'] ?? 0),
                'state' => (string)$r['state'],
                'has_poster' => (int)($r['has_poster'] ?? 0) === 1,
                'poster_path' => $r['poster_path'],
                'episode_count' => (int)($r['episode_count'] ?? 0),
                'season_count' => (int)($r['season_count'] ?? 0),
                'resolution' => $r['resolution'],
                'roles' => [],
            ];
        }
        $byItem[$iid]['roles'][] = [
            'role' => (string)$r['role'],
            'character' => $r['character'] !== null ? (string)$r['character'] : null,
        ];
    }
    $movies = [];
    $tv = [];
    foreach ($byItem as $it) {
        if ($it['type'] === 'tv') $tv[] = $it;
        else $movies[] = $it;
    }
    $aliases = [];
    if (isset($person['also_known_as']) && is_string($person['also_known_as']) && $person['also_known_as'] !== '') {
        $decodedAliases = json_decode($person['also_known_as'], true);
        if (is_array($decodedAliases)) {
            $aliases = array_values(array_filter(array_map(static fn($x) => (string)$x, $decodedAliases), static fn($x) => $x !== ''));
        }
    }
    $strOrNull = static function ($v): ?string {
        if ($v === null) return null;
        $s = trim((string)$v);
        return $s === '' ? null : $s;
    };
    json_out([
        'ok' => true,
        'person' => [
            'id' => (string)$person['id'],
            'name' => (string)$person['name'],
            'tmdb_id' => $person['tmdb_id'] !== null ? (string)$person['tmdb_id'] : null,
            'photo_url' => $person['photo_url'] !== null ? (string)$person['photo_url'] : null,
            'movie_count' => count($movies),
            'tv_count' => count($tv),
            'biography' => $strOrNull($person['biography'] ?? null),
            'birthday' => $strOrNull($person['birthday'] ?? null),
            'deathday' => $strOrNull($person['deathday'] ?? null),
            'place_of_birth' => $strOrNull($person['place_of_birth'] ?? null),
            'gender' => isset($person['gender']) && $person['gender'] !== null ? (int)$person['gender'] : null,
            'known_for_department' => $strOrNull($person['known_for_department'] ?? null),
            'also_known_as' => $aliases,
            'homepage' => $strOrNull($person['homepage'] ?? null),
            'imdb_id' => $strOrNull($person['imdb_id'] ?? null),
            'popularity' => isset($person['popularity']) && $person['popularity'] !== null ? (float)$person['popularity'] : null,
            'details_updated_at' => $strOrNull($person['details_updated_at'] ?? null),
        ],
        'movies' => $movies,
        'tv' => $tv,
    ]);
}

if ($action === 'tree') {
    $id = q_str('id');
    $dirParam = q_str('dir');
    if ($id === '') json_error('缺少 id', 200, 'bad_id');
    if (!$db) json_error('数据库尚未初始化，请先运行扫描', 200, 'not_initialized');
    $stmt = $db->prepare('SELECT id, type, folder_path FROM items WHERE id = ?');
    $stmt->execute([$id]);
    $item = $stmt->fetch();
    if (!$item) json_error('未找到条目', 404, 'not_found');
    $folder = (string)($item['folder_path'] ?? '');
    $real = $folder !== '' ? realpath($folder) : false;
    if ($real === false || !is_dir($real) || !media_path_allowed($real)) {
        json_error('目录不存在或不在允许的媒体根目录内', 200, 'bad_dir');
    }
    $treeRoot = $real;
    $displayFolder = $folder;
    if ($dirParam !== '') {
        if (strpos($dirParam, "\0") !== false || preg_match('#^([/\\\\]|[A-Za-z]:)#', $dirParam)) {
            json_error('非法的子目录参数', 200, 'bad_dir');
        }
        $subPath = str_replace(['/', '\\'], DIRECTORY_SEPARATOR, $dirParam);
        $candidate = realpath($real . DIRECTORY_SEPARATOR . $subPath);
        $rootNorm = rtrim(str_replace('\\', '/', $real), '/');
        $candNorm = $candidate !== false ? str_replace('\\', '/', $candidate) : '';
        if ($candidate === false || !is_dir($candidate) || !media_path_allowed($candidate) || strpos($candNorm, $rootNorm . '/') !== 0) {
            json_error('子目录不存在或不在条目目录内', 200, 'bad_dir');
        }
        $treeRoot = $candidate;
        $displayFolder = $rootNorm . '/' . str_replace('\\', '/', trim($dirParam, '/\\'));
    }
    $tree = build_dir_tree($treeRoot);
    $itemKind = (string)($item['type'] ?? '') === 'tv' ? 'tv' : 'movie';
    json_out([
        'ok' => true,
        'id' => $id,
        'folder_path' => media_display_rel($displayFolder, $itemKind),
        'summary' => ['dirs' => (int)$tree['dirs'], 'files' => (int)$tree['files'], 'total_size' => (int)$tree['size']],
        'tree' => $tree,
    ]);
}

if ($action === 'nfo') {
    $id = q_str('id');
    if ($id === '') json_error('缺少 id', 200, 'bad_id');
    if (!$db) json_error('数据库尚未初始化，请先运行扫描', 200, 'not_initialized');
    $stmt = $db->prepare('SELECT id, type, nfo_path FROM items WHERE id = ?');
    $stmt->execute([$id]);
    $item = $stmt->fetch();
    if (!$item) json_error('未找到条目', 404, 'not_found');
    $nfoPath = (string)($item['nfo_path'] ?? '');
    $real = $nfoPath !== '' ? realpath($nfoPath) : false;
    if ($real === false || !is_file($real) || !media_path_allowed($real)) {
        json_error('NFO 文件不存在或不在允许的媒体根目录内', 200, 'nfo_missing');
    }
    if (strtolower(pathinfo($real, PATHINFO_EXTENSION)) !== 'nfo') {
        json_error('不是 NFO 文件', 200, 'not_nfo');
    }
    $size = @filesize($real);
    if ($size !== false && $size > 2097152) {
        json_error('NFO 文件过大，无法显示', 200, 'nfo_too_large');
    }
    $content = @file_get_contents($real);
    if ($content === false) {
        json_error('读取 NFO 文件失败', 200, 'nfo_read_failed');
    }
    if (function_exists('mb_check_encoding') && !mb_check_encoding($content, 'UTF-8')) {
        $converted = @mb_convert_encoding($content, 'UTF-8', 'GB18030, Windows-1252');
        if (is_string($converted)) {
            $content = $converted;
        }
    }
    $itemKind = (string)($item['type'] ?? '') === 'tv' ? 'tv' : 'movie';
    json_out([
        'ok' => true,
        'id' => $id,
        'path' => media_display_rel($nfoPath, $itemKind),
        'size' => strlen($content),
        'content' => $content,
    ]);
}

json_error('未知操作', 400, 'bad_action');
