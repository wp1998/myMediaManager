<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET') {
    $settings = load_settings();
    json_out(['ok' => true, 'settings' => masked_settings($settings)]);
}

if ($method !== 'POST') {
    json_error('仅支持 GET/POST', 405, 'method');
}

require_csrf();
$body = request_json();
$settings = load_settings();

if (array_key_exists('tmdb_key', $body) && is_string($body['tmdb_key'])) {
    $settings['tmdb_key'] = trim($body['tmdb_key']);
}
if (array_key_exists('jellyfin_key', $body) && is_string($body['jellyfin_key'])) {
    $settings['jellyfin_key'] = trim($body['jellyfin_key']);
}
if (array_key_exists('jellyfin_url', $body) && is_string($body['jellyfin_url'])) {
    $url = trim($body['jellyfin_url']);
    if ($url === '' || !preg_match('#^https?://#i', $url)) {
        json_error('Jellyfin URL 必须以 http:// 或 https:// 开头', 200, 'bad_url');
    }
    $settings['jellyfin_url'] = rtrim($url, '/');
}
if (isset($body['roots']) && is_array($body['roots'])) {
    foreach (['movie', 'tv'] as $kind) {
        if (isset($body['roots'][$kind]) && is_string($body['roots'][$kind]) && trim($body['roots'][$kind]) !== '') {
            $settings['roots'][$kind] = trim($body['roots'][$kind]);
        }
    }
}
if (array_key_exists('node_bin', $body) && is_string($body['node_bin']) && trim($body['node_bin']) !== '') {
    $settings['node_bin'] = trim($body['node_bin']);
}
if (array_key_exists('probe_file', $body) && is_string($body['probe_file'])) {
    $settings['probe_file'] = trim($body['probe_file']);
}
if (isset($body['new_password']) && is_string($body['new_password']) && $body['new_password'] !== '') {
    if (strlen($body['new_password']) < 6) {
        json_error('新密码至少 6 位', 200, 'weak_password');
    }
    $settings['password_hash'] = password_hash($body['new_password'], PASSWORD_DEFAULT);
}

if (!save_settings($settings)) {
    json_error('保存设置失败：数据目录不可写', 200, 'save_failed');
}
json_out(['ok' => true, 'settings' => masked_settings($settings)]);
