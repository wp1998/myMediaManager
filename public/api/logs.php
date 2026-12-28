<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();

$db = app_db();
if (!$db) {
    json_out(['ok' => true, 'initialized' => false, 'total' => 0, 'page' => 1, 'pageSize' => 50, 'pages' => 0, 'items' => [], 'counts' => ['all' => 0, 'add' => 0, 'modify' => 0, 'delete' => 0]]);
}

$category = isset($_GET['category']) ? trim((string)$_GET['category']) : '';
if (!in_array($category, ['add', 'modify', 'delete'], true)) $category = '';
$action = isset($_GET['action']) ? trim((string)$_GET['action']) : '';
$q = isset($_GET['q']) ? trim((string)$_GET['q']) : '';
$page = isset($_GET['page']) ? (int)$_GET['page'] : 1;
$pageSize = isset($_GET['pageSize']) ? (int)$_GET['pageSize'] : 50;
if ($page < 1) $page = 1;
if ($pageSize < 1) $pageSize = 20;
if ($pageSize > 200) $pageSize = 200;

function log_action_meta(string $action, ?string $backupPath): array
{
    switch ($action) {
        case 'rename':
            return ['modify', '重命名'];
        case 'delete':
            return ['delete', '删除'];
        case 'mkdir':
            return ['add', '新建目录'];
        case 'move':
            return ['add', '移动文件'];
        case 'write':
            return ($backupPath !== null && $backupPath !== '') ? ['modify', '修改文件'] : ['add', '新建文件'];
    }
    $a = strtolower($action);
    if (strpos($a, 'delete') !== false || strpos($a, 'remove') !== false || strpos($a, 'unlink') !== false) return ['delete', $action];
    if (strpos($a, 'add') !== false || strpos($a, 'create') !== false || strpos($a, 'mkdir') !== false || strpos($a, 'move') !== false) return ['add', $action];
    return ['modify', $action];
}

$opLabels = [
    'manual-rename' => '人工重命名',
    'manual-rebuild-nfo' => '人工重建 NFO',
    'manual-delete' => '人工删除目录',
    'manual-delete-files' => '人工删除文件',
    'manual-delete-item' => '人工删除影视条目',
    'manual-delete-season' => '人工删除电视剧季',
    'p0-organize' => 'P0 整理流程',
    'p0-undo' => 'P0 撤销整理',
    'manual-scrape-images' => '刮削下载图片',
    'manual-scrape-tv' => '刮削电视剧分集 NFO/图片',
    'nfo-genre-zh' => '旧 NFO 类型中文化',
    'manual-rescrape-item' => '重选刮削',
    'manual-rescrape-episode' => '重新刮削单集',
    'manual-set-image' => '更换封面/同人画',
    'manual-set-theme' => '手动刮削主题曲',
    'normalize-season-dirs' => '季目录规范化',
    'auth-user-create' => '创建用户',
    'auth-user-update' => '更新用户',
    'auth-user-disable' => '禁用用户',
    'auth-user-enable' => '启用用户',
    'auth-user-reset-password' => '重置用户密码',
    'auth-user-delete' => '删除用户',
    'auth-key-create' => '创建 API Key',
    'auth-key-revoke' => '撤销 API Key',
    'auth-key-disable' => '禁用 API Key',
    'auth-key-enable' => '启用 API Key',
];

$counts = ['all' => 0, 'add' => 0, 'modify' => 0, 'delete' => 0];
foreach ($db->query('SELECT action, backup_path FROM operation_steps') as $row) {
    $meta = log_action_meta((string)$row['action'], isset($row['backup_path']) && $row['backup_path'] !== null ? (string)$row['backup_path'] : null);
    $counts['all']++;
    $counts[$meta[0]]++;
}

$where = [];
$args = [];
if ($category === 'add') {
    $where[] = "((s.action IN ('mkdir','move','add','create')) OR (s.action = 'write' AND (s.backup_path IS NULL OR s.backup_path = '')))";
} elseif ($category === 'modify') {
    $where[] = "((s.action IN ('rename','update','modify')) OR (s.action = 'write' AND s.backup_path IS NOT NULL AND s.backup_path <> ''))";
} elseif ($category === 'delete') {
    $where[] = "(s.action IN ('delete','remove'))";
}
if ($action !== '') {
    $where[] = 's.action = ?';
    $args[] = $action;
}
if ($q !== '') {
    $term = like_term($q);
    $where[] = "(s.src LIKE ? ESCAPE '\\' OR s.dst LIKE ? ESCAPE '\\' OR s.backup_path LIKE ? ESCAPE '\\' OR o.id LIKE ? ESCAPE '\\' OR o.item_id LIKE ? ESCAPE '\\' OR o.type LIKE ? ESCAPE '\\' OR s.action LIKE ? ESCAPE '\\')";
    for ($i = 0; $i < 7; $i++) $args[] = $term;
}
$whereSql = count($where) > 0 ? (' WHERE ' . implode(' AND ', $where)) : '';

$countStmt = $db->prepare('SELECT COUNT(*) FROM operation_steps s JOIN operations o ON o.id = s.operation_id' . $whereSql);
$countStmt->execute($args);
$total = (int)$countStmt->fetchColumn();
$pages = $total > 0 ? (int)ceil($total / $pageSize) : 0;
if ($pages > 0 && $page > $pages) $page = $pages;
$offset = ($page - 1) * $pageSize;

$sql = 'SELECT s.id AS step_id, s.operation_id, s.action, s.src, s.dst, s.backup_path, s.status AS step_status,
               o.type AS operation_type, o.item_id, o.status AS operation_status, o.created_at, o.undone_at
        FROM operation_steps s JOIN operations o ON o.id = s.operation_id' . $whereSql . '
        ORDER BY s.id DESC LIMIT ' . (int)$pageSize . ' OFFSET ' . (int)$offset;
$stmt = $db->prepare($sql);
$stmt->execute($args);
$items = [];
foreach ($stmt as $r) {
    $backup = isset($r['backup_path']) && $r['backup_path'] !== null ? (string)$r['backup_path'] : null;
    $meta = log_action_meta((string)$r['action'], $backup);
    $opType = (string)$r['operation_type'];
    $items[] = [
        'id' => (int)$r['step_id'],
        'operation_id' => (string)$r['operation_id'],
        'operation_type' => $opType,
        'operation_type_label' => $opLabels[$opType] ?? $opType,
        'operation_status' => (string)$r['operation_status'],
        'undone_at' => $r['undone_at'] !== null ? (string)$r['undone_at'] : null,
        'item_id' => $r['item_id'] !== null ? (string)$r['item_id'] : null,
        'action' => (string)$r['action'],
        'action_label' => $meta[1],
        'category' => $meta[0],
        'src' => $r['src'] !== null ? (string)$r['src'] : null,
        'dst' => $r['dst'] !== null ? (string)$r['dst'] : null,
        'backup_path' => $backup,
        'step_status' => (string)$r['step_status'],
        'created_at' => (string)$r['created_at'],
    ];
}

json_out([
    'ok' => true,
    'initialized' => true,
    'total' => $total,
    'page' => $page,
    'pageSize' => $pageSize,
    'pages' => $pages,
    'counts' => $counts,
    'items' => $items,
]);
