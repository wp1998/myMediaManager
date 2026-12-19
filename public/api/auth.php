<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

start_session();
$action = isset($_GET['action']) ? (string)$_GET['action'] : 'status';

if ($action === 'status') {
    $authed = !empty($_SESSION['mm_auth']);
    json_out([
        'ok' => true,
        'authenticated' => $authed,
        'csrf' => $authed && isset($_SESSION['mm_csrf']) ? (string)$_SESSION['mm_csrf'] : null,
    ]);
}

if ($action === 'login') {
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        json_error('仅支持 POST', 405, 'method');
    }
    $body = request_json();
    $password = isset($body['password']) ? (string)$body['password'] : '';
    $settings = load_settings();
    if (!password_verify($password, (string)$settings['password_hash'])) {
        usleep(300000);
        json_error('密码不正确', 200, 'bad_password');
    }
    session_regenerate_id(true);
    $_SESSION['mm_auth'] = true;
    $_SESSION['mm_csrf'] = bin2hex(random_bytes(16));
    json_out(['ok' => true, 'authenticated' => true, 'csrf' => $_SESSION['mm_csrf']]);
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
