<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();
$admin = current_session_user();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$db = app_db();
if (!$db) {
    json_error('数据库尚未初始化', 200, 'not_initialized');
}

function users_list_payload(PDO $db): array
{
    $users = [];
    foreach ($db->query('SELECT * FROM users ORDER BY CASE role WHEN \'admin\' THEN 0 ELSE 1 END, id ASC') as $row) {
        $u = user_public($row);
        $stmt = $db->prepare('SELECT COUNT(*) FROM api_keys WHERE user_id = ? AND revoked_at IS NULL');
        $stmt->execute([(int)$row['id']]);
        $u['key_count'] = (int)$stmt->fetchColumn();
        $stmt = $db->prepare('SELECT COUNT(*) FROM api_keys WHERE user_id = ? AND revoked_at IS NULL AND disabled = 0');
        $stmt->execute([(int)$row['id']]);
        $u['active_key_count'] = (int)$stmt->fetchColumn();
        $users[] = $u;
    }
    $keys = [];
    $sql = 'SELECT k.*, u.username, u.display_name, u.role, u.disabled AS user_disabled
            FROM api_keys k JOIN users u ON u.id = k.user_id ORDER BY k.id DESC';
    foreach ($db->query($sql) as $row) {
        $k = api_key_public($row);
        $k['username'] = (string)$row['username'];
        $k['display_name'] = (string)$row['display_name'];
        $k['user_role'] = (string)$row['role'];
        $k['user_disabled'] = (int)($row['user_disabled'] ?? 0) === 1;
        if ($k['status'] === 'active' && $k['user_disabled']) $k['status'] = 'user_disabled';
        $keys[] = $k;
    }
    return ['users' => $users, 'keys' => $keys];
}

if ($method === 'GET') {
    $payload = users_list_payload($db);
    json_out([
        'ok' => true,
        'users' => $payload['users'],
        'keys' => $payload['keys'],
        'scopes' => api_key_scope_labels(),
        'current_user_id' => (int)$admin['id'],
    ]);
}

if ($method !== 'POST') {
    json_error('仅支持 GET/POST', 405, 'method');
}

require_csrf();
$body = request_json();
$action = isset($_GET['action']) ? trim((string)$_GET['action']) : '';
if ($action === '') $action = isset($body['action']) ? trim((string)$body['action']) : '';
$now = gmdate('c');

if ($action === 'user_create') {
    $username = isset($body['username']) ? trim((string)$body['username']) : '';
    if (!preg_match('/^[A-Za-z0-9_.-]{2,32}$/', $username)) {
        json_error('用户名需为 2-32 位字母、数字、点、下划线或连字符', 200, 'bad_username');
    }
    $display = isset($body['display_name']) ? trim((string)$body['display_name']) : (isset($body['displayName']) ? trim((string)$body['displayName']) : '');
    if ($display === '') $display = $username;
    if (mb_strlen($display) > 60) json_error('显示名不能超过 60 个字符', 200, 'bad_display_name');
    $role = isset($body['role']) ? trim((string)$body['role']) : 'member';
    if (!in_array($role, ['admin', 'member'], true)) json_error('角色只能是 admin 或 member', 200, 'bad_role');
    $password = isset($body['password']) ? (string)$body['password'] : '';
    if (strlen($password) < 6) json_error('密码至少 6 位', 200, 'weak_password');
    try {
        $stmt = $db->prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE LIMIT 1');
        $stmt->execute([$username]);
        if ($stmt->fetchColumn()) json_error('用户名已存在', 200, 'username_exists');
        $hash = password_hash($password, PASSWORD_DEFAULT);
        $stmt = $db->prepare('INSERT INTO users(username, display_name, password_hash, role, disabled, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)');
        $stmt->execute([$username, $display, $hash, $role, $now, $now]);
        $id = (int)$db->lastInsertId();
        auth_audit_event($db, 'auth-user-create', 'create', '管理员 ' . $admin['username'] . ' 创建用户 ' . $username . '（' . $role . '）');
        $stmt = $db->prepare('SELECT * FROM users WHERE id = ?');
        $stmt->execute([$id]);
        json_out(['ok' => true, 'user' => user_public($stmt->fetch())]);
    } catch (Throwable $e) {
        json_error('创建用户失败：' . $e->getMessage(), 200, 'save_failed');
    }
}

if ($action === 'user_update') {
    $id = isset($body['id']) ? (int)$body['id'] : 0;
    $stmt = $db->prepare('SELECT * FROM users WHERE id = ? LIMIT 1');
    $stmt->execute([$id]);
    $target = $stmt->fetch();
    if (!$target) json_error('用户不存在', 404, 'user_not_found');
    $display = isset($body['display_name']) ? trim((string)$body['display_name']) : (isset($body['displayName']) ? trim((string)$body['displayName']) : (string)$target['display_name']);
    if ($display === '' || mb_strlen($display) > 60) json_error('显示名需为 1-60 个字符', 200, 'bad_display_name');
    $role = isset($body['role']) ? trim((string)$body['role']) : (string)$target['role'];
    if (!in_array($role, ['admin', 'member'], true)) json_error('角色只能是 admin 或 member', 200, 'bad_role');
    if ($target['role'] === 'admin' && $role !== 'admin' && (int)$target['disabled'] === 0) {
        $cnt = (int)$db->query("SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled = 0")->fetchColumn();
        if ($cnt <= 1) json_error('至少保留一个可用的管理员账号', 200, 'last_admin');
    }
    $db->prepare('UPDATE users SET display_name = ?, role = ?, updated_at = ? WHERE id = ?')->execute([$display, $role, $now, $id]);
    auth_audit_event($db, 'auth-user-update', 'modify', '管理员 ' . $admin['username'] . ' 更新用户 ' . $target['username'] . '（显示名 ' . $display . '，角色 ' . $role . '）');
    $stmt->execute([$id]);
    json_out(['ok' => true, 'user' => user_public($stmt->fetch())]);
}

if ($action === 'user_disable') {
    $id = isset($body['id']) ? (int)$body['id'] : 0;
    $disabled = !empty($body['disabled']);
    $stmt = $db->prepare('SELECT * FROM users WHERE id = ? LIMIT 1');
    $stmt->execute([$id]);
    $target = $stmt->fetch();
    if (!$target) json_error('用户不存在', 404, 'user_not_found');
    if ($disabled && $id === (int)$admin['id']) {
        json_error('不能禁用当前登录账号', 200, 'cannot_disable_self');
    }
    if ($disabled && $target['role'] === 'admin' && (int)$target['disabled'] === 0) {
        $cnt = (int)$db->query("SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled = 0")->fetchColumn();
        if ($cnt <= 1) json_error('至少保留一个可用的管理员账号', 200, 'last_admin');
    }
    $db->beginTransaction();
    try {
        $db->prepare('UPDATE users SET disabled = ?, updated_at = ? WHERE id = ?')->execute([$disabled ? 1 : 0, $now, $id]);
        if ($disabled) {
            // 禁用用户时一并禁用其所有 API Key（重新启用账号后 Key 仍需显式重新启用）
            $db->prepare('UPDATE api_keys SET disabled = 1 WHERE user_id = ? AND revoked_at IS NULL')->execute([$id]);
        }
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        json_error('更新用户状态失败', 200, 'save_failed');
    }
    auth_audit_event(
        $db,
        $disabled ? 'auth-user-disable' : 'auth-user-enable',
        'modify',
        '管理员 ' . $admin['username'] . ($disabled ? ' 禁用' : ' 启用') . '用户 ' . $target['username']
    );
    $stmt->execute([$id]);
    $payload = users_list_payload($db);
    json_out(['ok' => true, 'user' => user_public($stmt->fetch()), 'users' => $payload['users'], 'keys' => $payload['keys']]);
}

if ($action === 'user_delete') {
    $id = isset($body['id']) ? (int)$body['id'] : 0;
    $stmt = $db->prepare('SELECT * FROM users WHERE id = ? LIMIT 1');
    $stmt->execute([$id]);
    $target = $stmt->fetch();
    if (!$target) json_error('用户不存在', 404, 'user_not_found');
    if ($id === (int)$admin['id']) json_error('不能删除当前登录账号', 200, 'cannot_delete_self');
    if ($target['role'] === 'admin' && (int)$target['disabled'] === 0) {
        $cnt = (int)$db->query("SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled = 0")->fetchColumn();
        if ($cnt <= 1) json_error('至少保留一个可用的管理员账号', 200, 'last_admin');
    }
    $db->beginTransaction();
    try {
        $db->prepare('DELETE FROM api_keys WHERE user_id = ?')->execute([$id]);
        $db->prepare('DELETE FROM users WHERE id = ?')->execute([$id]);
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        json_error('删除用户失败', 200, 'save_failed');
    }
    auth_audit_event($db, 'auth-user-delete', 'delete', '管理员 ' . $admin['username'] . ' 删除用户 ' . $target['username']);
    $payload = users_list_payload($db);
    json_out(['ok' => true, 'users' => $payload['users'], 'keys' => $payload['keys']]);
}

if ($action === 'user_reset_password') {
    $id = isset($body['id']) ? (int)$body['id'] : 0;
    $password = isset($body['password']) ? (string)$body['password'] : '';
    if (strlen($password) < 6) json_error('密码至少 6 位', 200, 'weak_password');
    $stmt = $db->prepare('SELECT * FROM users WHERE id = ? LIMIT 1');
    $stmt->execute([$id]);
    $target = $stmt->fetch();
    if (!$target) json_error('用户不存在', 404, 'user_not_found');
    $hash = password_hash($password, PASSWORD_DEFAULT);
    $db->prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')->execute([$hash, $now, $id]);
    if (strcasecmp((string)$target['username'], 'admin') === 0) {
        $settings = load_settings();
        $settings['password_hash'] = $hash;
        save_settings($settings);
    }
    auth_audit_event($db, 'auth-user-reset-password', 'modify', '管理员 ' . $admin['username'] . ' 重置用户 ' . $target['username'] . ' 的密码');
    json_out(['ok' => true]);
}

if ($action === 'key_create') {
    $userId = isset($body['userId']) ? (int)$body['userId'] : (isset($body['user_id']) ? (int)$body['user_id'] : 0);
    $res = api_key_create_for_user(
        $db,
        $userId,
        isset($body['name']) ? (string)$body['name'] : '',
        $body['scopes'] ?? [],
        $body['expiresAt'] ?? ($body['expires_at'] ?? null)
    );
    if (!$res['ok']) {
        json_error($res['error'], $res['code'] === 'user_not_found' ? 404 : 200, $res['code']);
    }
    json_out([
        'ok' => true,
        'key' => $res['key'],
        'record' => $res['record'],
        'notice' => '请立即复制保存此 API Key，关闭后将无法再次查看明文',
    ]);
}

if ($action === 'key_revoke') {
    $id = isset($body['id']) ? (int)$body['id'] : 0;
    $stmt = $db->prepare('SELECT k.*, u.username FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.id = ? LIMIT 1');
    $stmt->execute([$id]);
    $row = $stmt->fetch();
    if (!$row) json_error('API Key 不存在', 404, 'key_not_found');
    if (empty($row['revoked_at'])) {
        $db->prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?')->execute([$now, $id]);
        auth_audit_event($db, 'auth-key-revoke', 'delete', '管理员 ' . $admin['username'] . ' 撤销用户 ' . $row['username'] . ' 的 API Key「' . $row['name'] . '」(前缀 ' . $row['prefix'] . '...' . $row['suffix'] . ')');
    }
    $payload = users_list_payload($db);
    $record = null;
    foreach ($payload['keys'] as $k) {
        if ((int)$k['id'] === $id) { $record = $k; break; }
    }
    json_out(['ok' => true, 'record' => $record, 'users' => $payload['users'], 'keys' => $payload['keys']]);
}

if ($action === 'key_disable') {
    $id = isset($body['id']) ? (int)$body['id'] : 0;
    $disabled = !empty($body['disabled']);
    $stmt = $db->prepare('SELECT k.*, u.username FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.id = ? LIMIT 1');
    $stmt->execute([$id]);
    $row = $stmt->fetch();
    if (!$row) json_error('API Key 不存在', 404, 'key_not_found');
    $db->prepare('UPDATE api_keys SET disabled = ? WHERE id = ?')->execute([$disabled ? 1 : 0, $id]);
    auth_audit_event(
        $db,
        $disabled ? 'auth-key-disable' : 'auth-key-enable',
        'modify',
        '管理员 ' . $admin['username'] . ($disabled ? ' 禁用' : ' 启用') . '用户 ' . $row['username'] . ' 的 API Key「' . $row['name'] . '」(前缀 ' . $row['prefix'] . '...' . $row['suffix'] . ')'
    );
    $payload = users_list_payload($db);
    $record = null;
    foreach ($payload['keys'] as $k) {
        if ((int)$k['id'] === $id) { $record = $k; break; }
    }
    json_out(['ok' => true, 'record' => $record, 'users' => $payload['users'], 'keys' => $payload['keys']]);
}

if ($action === 'key_update_scopes') {
    $id = isset($body['id']) ? (int)$body['id'] : 0;
    $res = api_key_update_scopes($db, $id, $body['scopes'] ?? []);
    if (!$res['ok']) {
        json_error($res['error'], $res['code'] === 'key_not_found' ? 404 : 200, $res['code']);
    }
    $payload = users_list_payload($db);
    $record = null;
    foreach ($payload['keys'] as $k) {
        if ((int)$k['id'] === $id) { $record = $k; break; }
    }
    json_out(['ok' => true, 'record' => $record, 'users' => $payload['users'], 'keys' => $payload['keys']]);
}

json_error('未知操作', 400, 'bad_action');
