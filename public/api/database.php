<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = isset($_GET['action']) ? trim((string)$_GET['action']) : 'info';
if ($action === '') $action = 'info';

function db_backup_name_ok(string $name): bool
{
    return preg_match('/^app-\d{8}-\d{6}(?:-[0-9a-f]{4,8})?\.db$/', $name) === 1;
}

/**
 * 解析虚拟表（如 FTS5）CREATE 语句中的列定义。
 * 某些 PHP SQLite 未编译 FTS5 模块，PRAGMA table_info 会抛 "no such module: fts5"，用此回退展示结构。
 */
function db_parse_virtual_columns(string $sql): array
{
    if (!preg_match('/USING\s+[A-Za-z0-9_]+\s*\((.*)\)/is', $sql, $m)) return [];
    $body = $m[1];
    $parts = [];
    $depth = 0;
    $quote = '';
    $cur = '';
    $len = strlen($body);
    for ($i = 0; $i < $len; $i++) {
        $ch = $body[$i];
        if ($quote !== '') {
            $cur .= $ch;
            if ($ch === $quote) {
                if ($i + 1 < $len && $body[$i + 1] === $quote) {
                    $cur .= $body[++$i];
                } else {
                    $quote = '';
                }
            }
            continue;
        }
        if ($ch === '"' || $ch === "'" || $ch === '`') {
            $quote = $ch;
            $cur .= $ch;
            continue;
        }
        if ($ch === '(') $depth++;
        elseif ($ch === ')') $depth--;
        if ($ch === ',' && $depth === 0) {
            $parts[] = $cur;
            $cur = '';
            continue;
        }
        $cur .= $ch;
    }
    if (trim($cur) !== '') $parts[] = $cur;
    $cols = [];
    foreach ($parts as $part) {
        $part = trim($part);
        if ($part === '') continue;
        // 跳过 tokenize= / prefix= 等表级选项
        if (preg_match('/^[A-Za-z_][A-Za-z0-9_]*\s*=/', $part)) continue;
        if (preg_match('/^"([^"]+)"|^`([^`]+)`|^\[([^\]]+)\]|^([^\s(]+)/', $part, $cm)) {
            $name = '';
            for ($i = 1; $i <= 4; $i++) {
                if (isset($cm[$i]) && $cm[$i] !== '') {
                    $name = $cm[$i];
                    break;
                }
            }
            if ($name === '') continue;
            $cols[] = ['name' => $name, 'type' => 'TEXT', 'notnull' => false, 'default' => null, 'pk' => false];
        }
    }
    return $cols;
}

if ($action === 'info') {
    if ($method !== 'GET') json_error('仅支持 GET', 405, 'method');
    $db = app_db();
    $dbFile = data_dir() . '/app.db';
    $exists = is_file($dbFile);
    $real = $exists ? realpath($dbFile) : false;
    $size = $exists ? (int)@filesize($dbFile) : 0;
    $walFile = $dbFile . '-wal';
    $walSize = is_file($walFile) ? (int)@filesize($walFile) : 0;

    $migrations = [];
    $schemaVersion = null;
    $schemaName = null;
    $sqliteVersion = null;
    $tables = [];
    if ($db) {
        try {
            $sqliteVersion = (string)$db->query('SELECT sqlite_version()')->fetchColumn();
        } catch (Throwable $e) {
            $sqliteVersion = null;
        }
        try {
            $stmt = $db->query('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC');
            foreach ($stmt as $r) {
                $migrations[] = [
                    'version' => (int)$r['version'],
                    'name' => (string)($r['name'] ?? ''),
                    'applied_at' => isset($r['applied_at']) && $r['applied_at'] !== null ? (string)$r['applied_at'] : null,
                ];
            }
            if (count($migrations) > 0) {
                $last = $migrations[count($migrations) - 1];
                $schemaVersion = $last['version'];
                $schemaName = $last['name'];
            }
        } catch (Throwable $e) {
            // schema_migrations 尚未建立时忽略
        }
        try {
            $rows = $db->query(
                "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_fts_%' ORDER BY name ASC"
            )->fetchAll();
            foreach ($rows as $row) {
                $tname = (string)($row['name'] ?? '');
                if ($tname === '') continue;
                $tableSql = isset($row['sql']) && $row['sql'] !== null ? (string)$row['sql'] : '';
                $quoted = '"' . str_replace('"', '""', $tname) . '"';
                $cols = [];
                try {
                    foreach ($db->query('PRAGMA table_info(' . $quoted . ')') as $c) {
                        $cols[] = [
                            'name' => (string)($c['name'] ?? ''),
                            'type' => (string)($c['type'] ?? ''),
                            'notnull' => ((int)($c['notnull'] ?? 0)) === 1,
                            'default' => isset($c['dflt_value']) && $c['dflt_value'] !== null ? (string)$c['dflt_value'] : null,
                            'pk' => ((int)($c['pk'] ?? 0)) > 0,
                        ];
                    }
                } catch (Throwable $e) {
                    $cols = db_parse_virtual_columns($tableSql);
                    if (count($cols) === 0 && $tname === 'search_fts') {
                        foreach (['doc_id', 'doc_type', 'parent_id', 'title', 'original_title', 'overview', 'cast_text', 'meta_text'] as $fname) {
                            $cols[] = ['name' => $fname, 'type' => 'TEXT', 'notnull' => false, 'default' => null, 'pk' => false];
                        }
                    }
                }
                $count = 0;
                try {
                    $count = (int)$db->query('SELECT COUNT(*) FROM ' . $quoted)->fetchColumn();
                } catch (Throwable $e) {
                    $count = 0;
                    if ($tname === 'search_fts') {
                        try {
                            $count = (int)$db->query('SELECT COUNT(*) FROM "search_fts_content"')->fetchColumn();
                        } catch (Throwable $e2) {
                            $count = 0;
                        }
                    }
                }
                $tables[] = ['name' => $tname, 'row_count' => $count, 'columns' => $cols];
            }
        } catch (Throwable $e) {
            $tables = [];
        }
    }

    $backups = [];
    $backupDir = data_dir() . '/backups/db';
    if (is_dir($backupDir)) {
        $files = glob($backupDir . '/app-*.db');
        if (is_array($files)) {
            foreach ($files as $f) {
                if (!is_file($f)) continue;
                $n = basename($f);
                if (!db_backup_name_ok($n)) continue;
                $backups[] = [
                    'name' => $n,
                    'size' => (int)@filesize($f),
                    'mtime' => date('c', (int)@filemtime($f)),
                ];
            }
        }
        usort($backups, function ($a, $b) {
            return strcmp((string)$b['mtime'], (string)$a['mtime']);
        });
    }

    json_out([
        'ok' => true,
        'initialized' => $db !== null,
        'exists' => $exists,
        'path' => str_replace('\\', '/', $real !== false ? $real : $dbFile),
        'size' => $size,
        'wal_size' => $walSize,
        'total_size' => $size + $walSize,
        'sqlite_version' => $sqliteVersion,
        'schema_version' => $schemaVersion,
        'schema_name' => $schemaName,
        'migrations' => $migrations,
        'tables' => $tables,
        'backups' => $backups,
        'backup_dir' => str_replace('\\', '/', $backupDir),
    ]);
}

if ($action === 'backup') {
    if ($method !== 'POST') json_error('仅支持 POST', 405, 'method');
    require_csrf();
    if (!is_file(engine_file())) {
        json_error('Node 引擎 bundle 不存在：' . engine_file(), 200, 'no_engine');
    }
    $result = engine_exec(['db-backup'], json_encode(['dataDir' => data_dir()], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 120);
    if (empty($result['ok'])) {
        $msg = isset($result['error']) && is_string($result['error']) && $result['error'] !== '' ? $result['error'] : '数据库备份失败';
        json_error($msg, 200, 'backup_failed');
    }
    $name = isset($result['name']) && is_string($result['name']) ? $result['name'] : '';
    if ($name === '' || !db_backup_name_ok($name)) {
        json_error('备份文件名无效', 200, 'backup_failed');
    }
    $size = isset($result['size']) ? (int)$result['size'] : 0;
    $createdAt = isset($result['createdAt']) && is_string($result['createdAt']) ? $result['createdAt'] : date('c');
    json_out([
        'ok' => true,
        'backup' => ['name' => $name, 'size' => $size, 'created_at' => $createdAt],
        'download_url' => 'api/database.php?action=download&name=' . rawurlencode($name),
    ]);
}

if ($action === 'download') {
    if ($method !== 'GET' && $method !== 'HEAD') json_error('仅支持 GET', 405, 'method');
    $name = isset($_GET['name']) ? trim((string)$_GET['name']) : '';
    if ($name === '' || !db_backup_name_ok($name)) {
        http_response_code(400);
        header('Content-Type: text/plain; charset=utf-8');
        header('Cache-Control: no-store');
        echo '无效的备份文件名';
        exit;
    }
    $dir = realpath(data_dir() . '/backups/db');
    $file = $dir !== false ? realpath($dir . DIRECTORY_SEPARATOR . $name) : false;
    if ($dir === false || $file === false || !is_file($file)) {
        http_response_code(404);
        header('Content-Type: text/plain; charset=utf-8');
        header('Cache-Control: no-store');
        echo '备份文件不存在';
        exit;
    }
    $dirNorm = rtrim(str_replace('\\', '/', $dir), '/');
    $fileNorm = str_replace('\\', '/', $file);
    if (strpos($fileNorm, $dirNorm . '/') !== 0) {
        http_response_code(404);
        header('Content-Type: text/plain; charset=utf-8');
        header('Cache-Control: no-store');
        echo '备份文件不存在';
        exit;
    }
    @set_time_limit(0);
    while (ob_get_level() > 0) {
        @ob_end_clean();
    }
    $size = (int)@filesize($file);
    header('Content-Type: application/octet-stream');
    header('Content-Disposition: attachment; filename="' . $name . '"');
    header('Content-Length: ' . (string)$size);
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    if ($method === 'HEAD') exit;
    $fp = @fopen($file, 'rb');
    if ($fp !== false) {
        while (!feof($fp)) {
            $chunk = fread($fp, 1048576);
            if ($chunk === false) break;
            echo $chunk;
            @flush();
        }
        fclose($fp);
    }
    exit;
}

json_error('未知操作', 400, 'bad_action');
