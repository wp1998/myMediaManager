<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

start_session();
$action = isset($_GET['action']) ? (string)$_GET['action'] : 'status';

if ($action === 'status') {
    $user = current_session_user();
    $authed = $user !== null;
    json_out([
        'ok' => true,
        'authenticated' => $authed,
        'csrf' => $authed && isset($_SESSION['mm_csrf']) ? (string)$_SESSION['mm_csrf'] : null,
        'user' => $user ? [
            'id' => $user['id'],
            'username' => $user['username'],
            'display_name' => $user['display_name'],
            'role' => $user['role'],
        ] : null,
    ]);
}

if ($action === 'login') {
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        json_error('仅支持 POST', 405, 'method');
    }
    $body = request_json();
    $username = isset($body['username']) ? trim((string)$body['username']) : '';
    if ($username === '') $username = 'admin';
    $password = isset($body['password']) ? (string)$body['password'] : '';
    $bucket = 'login:' . client_ip();
    if (auth_limit_update($bucket, false, 15, 300)) {
        header('Retry-After: 300');
        json_error('登录失败次数过多，请稍后再试', 429, 'too_many_attempts');
    }
    $db = app_db();
    $row = null;
    if ($db) {
        try {
            if (strcasecmp($username, 'admin') === 0 && count($db->query('SELECT 1 FROM users')->fetchAll()) === 0) {
                // 极端情况下 users 表为空：由迁移逻辑补建初始 admin
            }
            $stmt = $db->prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE LIMIT 1');
            $stmt->execute([$username]);
            $row = $stmt->fetch() ?: null;
        } catch (Throwable $e) {
            $row = null;
        }
    }
    if (!$row || !password_verify($password, (string)$row['password_hash'])) {
        auth_limit_update($bucket, true, 15, 300);
        usleep(300000);
        json_error('用户名或密码不正确', 200, 'bad_password');
    }
    if ((int)($row['disabled'] ?? 0) === 1) {
        auth_limit_update($bucket, true, 15, 300);
        usleep(300000);
        json_error('账号已被禁用', 200, 'user_disabled');
    }
    auth_limit_clear($bucket);
    session_regenerate_id(true);
    $now = gmdate('c');
    $_SESSION['mm_auth'] = true;
    $_SESSION['mm_user_id'] = (int)$row['id'];
    $_SESSION['mm_username'] = (string)$row['username'];
    $_SESSION['mm_csrf'] = bin2hex(random_bytes(16));
    try {
        $db->prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?')->execute([$now, $now, (int)$row['id']]);
    } catch (Throwable $e) {
        // ignore
    }
    json_out([
        'ok' => true,
        'authenticated' => true,
        'csrf' => $_SESSION['mm_csrf'],
        'user' => [
            'id' => (int)$row['id'],
            'username' => (string)$row['username'],
            'display_name' => (string)$row['display_name'],
            'role' => (string)$row['role'],
        ],
    ]);
}

if ($action === 'logout') {
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $p = session_get_cookie_params();
        setcookie(session_name(), '', time() - 42000, $p['path'], $p['domain'], $p['secure'], $p['httponly']);
    }
    session_destroy();
    json_out(['ok' => true]);
}

json_error('未知操作', 400, 'bad_action');
