<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$user = require_session_user();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$db = app_db();
if (!$db) {
    json_error('数据库尚未初始化', 200, 'not_initialized');
}

$action = isset($_GET['action']) ? trim((string)$_GET['action']) : '';
if ($method === 'GET') {
    if ($action === '' || $action === 'overview' || $action === 'keys') {
        $stmt = $db->prepare('SELECT * FROM api_keys WHERE user_id = ? ORDER BY id DESC');
        $stmt->execute([(int)$user['id']]);
        $keys = [];
        foreach ($stmt as $row) {
            $keys[] = api_key_public($row);
        }
        json_out([
            'ok' => true,
            'user' => user_public($user),
            'keys' => $keys,
            'scopes' => api_key_scope_labels(),
        ]);
    }
    json_error('未知操作', 400, 'bad_action');
}

if ($method !== 'POST') {
    json_error('仅支持 GET/POST', 405, 'method');
}

require_csrf();
$body = request_json();
if ($action === '') {
    $action = isset($body['action']) ? trim((string)$body['action']) : '';
}
$uid = (int)$user['id'];

if ($action === 'key_create') {
    $res = api_key_create_for_user(
        $db,
        $uid,
        isset($body['name']) ? (string)$body['name'] : '',
        $body['scopes'] ?? [],
        $body['expiresAt'] ?? ($body['expires_at'] ?? null)
    );
    if (!$res['ok']) {
        json_error($res['error'], 200, $res['code']);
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
    $stmt = $db->prepare('SELECT * FROM api_keys WHERE id = ? AND user_id = ? LIMIT 1');
    $stmt->execute([$id, $uid]);
    $row = $stmt->fetch();
    if (!$row) json_error('API Key 不存在', 404, 'key_not_found');
    if (empty($row['revoked_at'])) {
        $now = gmdate('c');
        $db->prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?')->execute([$now, $id]);
        auth_audit_event($db, 'auth-key-revoke', 'delete', '用户 ' . $user['username'] . ' 撤销 API Key「' . (string)$row['name'] . '」(前缀 ' . (string)$row['prefix'] . '...' . (string)$row['suffix'] . ')');
    }
    $stmt->execute([$id, $uid]);
    json_out(['ok' => true, 'record' => api_key_public($stmt->fetch())]);
}

if ($action === 'key_disable') {
    $id = isset($body['id']) ? (int)$body['id'] : 0;
    $disabled = !empty($body['disabled']);
    $stmt = $db->prepare('SELECT * FROM api_keys WHERE id = ? AND user_id = ? LIMIT 1');
    $stmt->execute([$id, $uid]);
    $row = $stmt->fetch();
    if (!$row) json_error('API Key 不存在', 404, 'key_not_found');
    $db->prepare('UPDATE api_keys SET disabled = ? WHERE id = ?')->execute([$disabled ? 1 : 0, $id]);
    auth_audit_event(
        $db,
        $disabled ? 'auth-key-disable' : 'auth-key-enable',
        $disabled ? 'modify' : 'modify',
        '用户 ' . $user['username'] . ($disabled ? ' 禁用' : ' 启用') . ' API Key「' . (string)$row['name'] . '」(前缀 ' . (string)$row['prefix'] . '...' . (string)$row['suffix'] . ')'
    );
    $stmt->execute([$id, $uid]);
    json_out(['ok' => true, 'record' => api_key_public($stmt->fetch())]);
}

if ($action === 'key_update_scopes') {
    $id = isset($body['id']) ? (int)$body['id'] : 0;
    $res = api_key_update_scopes($db, $id, $body['scopes'] ?? [], $uid);
    if (!$res['ok']) {
        json_error($res['error'], $res['code'] === 'key_not_found' ? 404 : 200, $res['code']);
    }
    json_out(['ok' => true, 'record' => $res['record']]);
}

if ($action === 'password_change') {
    $current = isset($body['current_password']) ? (string)$body['current_password'] : '';
    $next = isset($body['new_password']) ? (string)$body['new_password'] : '';
    if (strlen($next) < 6) json_error('新密码至少 6 位', 200, 'weak_password');
    $stmt = $db->prepare('SELECT password_hash FROM users WHERE id = ? LIMIT 1');
    $stmt->execute([$uid]);
    $hash = (string)$stmt->fetchColumn();
    if ($hash === '' || !password_verify($current, $hash)) {
        usleep(250000);
        json_error('当前密码不正确', 200, 'bad_password');
    }
    $now = gmdate('c');
    $newHash = password_hash($next, PASSWORD_DEFAULT);
    $db->prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')->execute([$newHash, $now, $uid]);
    if (strcasecmp($user['username'], 'admin') === 0) {
        $settings = load_settings();
        $settings['password_hash'] = $newHash;
        save_settings($settings);
    }
    auth_audit_event($db, 'auth-user-reset-password', 'modify', '用户 ' . $user['username'] . ' 修改了自己的密码');
    json_out(['ok' => true]);
}

json_error('未知操作', 400, 'bad_action');
