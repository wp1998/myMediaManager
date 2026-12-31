<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

function web_cache_dir(): string
{
    return data_dir() . '/cache/images';
}

function web_cache_stats(): array
{
    $dir = web_cache_dir();
    $files = 0;
    $size = 0;
    if (is_dir($dir)) {
        $items = @scandir($dir);
        if (is_array($items)) {
            foreach ($items as $it) {
                if ($it === '.' || $it === '..') continue;
                $p = $dir . DIRECTORY_SEPARATOR . $it;
                if (is_link($p) || !is_file($p)) continue;
                $files++;
                $sz = @filesize($p);
                if ($sz !== false) $size += (int)$sz;
            }
        }
    }
    return [
        'dir' => str_replace('\\', '/', $dir),
        'exists' => is_dir($dir),
        'files' => $files,
        'size' => $size,
    ];
}

function web_cache_clear(): array
{
    $dir = web_cache_dir();
    $cleared = ['files' => 0, 'size' => 0, 'failed' => 0];
    if (is_dir($dir)) {
        $items = @scandir($dir);
        if (is_array($items)) {
            foreach ($items as $it) {
                if ($it === '.' || $it === '..') continue;
                $p = $dir . DIRECTORY_SEPARATOR . $it;
                if (is_link($p) || !is_file($p)) continue;
                $sz = @filesize($p);
                if ($sz === false) $sz = 0;
                if (@unlink($p)) {
                    $cleared['files']++;
                    $cleared['size'] += (int)$sz;
                } else {
                    $cleared['failed']++;
                }
            }
        }
    }
    return $cleared;
}

if ($method === 'GET') {
    $settings = load_settings();
    json_out(['ok' => true, 'settings' => masked_settings($settings), 'cache' => web_cache_stats()]);
}

if ($method !== 'POST') {
    json_error('仅支持 GET/POST', 405, 'method');
}

require_csrf();
$body = request_json();
if (isset($body['action']) && is_string($body['action']) && trim($body['action']) === 'clear_cache') {
    $cleared = web_cache_clear();
    $settings = load_settings();
    json_out(['ok' => true, 'cleared' => $cleared, 'cache' => web_cache_stats(), 'site' => site_payload($settings)]);
}
$settings = load_settings();

if (array_key_exists('site_title', $body) && is_string($body['site_title'])) {
    $title = trim($body['site_title']);
    if ($title === '') $title = 'myMediaManager';
    if (mb_strlen($title) > 80) json_error('网站标题不能超过 80 个字符', 200, 'bad_title');
    $settings['site_title'] = $title;
}
if (array_key_exists('site_subtitle', $body) && is_string($body['site_subtitle'])) {
    $subtitle = trim($body['site_subtitle']);
    if (mb_strlen($subtitle) > 300) json_error('副标题不能超过 300 个字符', 200, 'bad_subtitle');
    $settings['site_subtitle'] = $subtitle;
    unset($settings['site_description']);
} elseif (array_key_exists('site_description', $body) && is_string($body['site_description'])) {
    $subtitle = trim($body['site_description']);
    if (mb_strlen($subtitle) > 300) json_error('副标题不能超过 300 个字符', 200, 'bad_subtitle');
    $settings['site_subtitle'] = $subtitle;
    unset($settings['site_description']);
}
if (array_key_exists('site_intro', $body) && is_string($body['site_intro'])) {
    $intro = trim($body['site_intro']);
    if (mb_strlen($intro) > 300) json_error('网站介绍不能超过 300 个字符', 200, 'bad_intro');
    $settings['site_intro'] = $intro;
}
if (array_key_exists('site_footer', $body) && is_string($body['site_footer'])) {
    $footer = trim($body['site_footer']);
    if (mb_strlen($footer) > 300) json_error('底部说明不能超过 300 个字符', 200, 'bad_footer');
    $settings['site_footer'] = $footer;
}

if (array_key_exists('tmdb_key', $body) && is_string($body['tmdb_key'])) {
    $settings['tmdb_key'] = trim($body['tmdb_key']);
}
if (array_key_exists('omdb_key', $body) && is_string($body['omdb_key'])) {
    $settings['omdb_key'] = trim($body['omdb_key']);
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
if (isset($body['media_roots']) && is_array($body['media_roots'])) {
    $newMediaRoots = [];
    foreach (['movie', 'tv'] as $kind) {
        $list = isset($body['media_roots'][$kind]) && is_array($body['media_roots'][$kind]) ? $body['media_roots'][$kind] : null;
        if ($list === null) json_error('目录设置必须同时包含电影与电视剧目录', 200, 'bad_roots');
        $clean = [];
        foreach ($list as $item) {
            if (!is_string($item)) json_error('目录路径必须是字符串', 200, 'bad_roots');
            $v = trim($item);
            if ($v === '' || in_array($v, $clean, true)) continue;
            $clean[] = $v;
        }
        if ($clean === []) json_error('每种类型至少保留一个目录', 200, 'bad_roots');
        if (count($clean) > 20) json_error('每种类型的目录数量不能超过 20 个', 200, 'bad_roots');
        $newMediaRoots[$kind] = $clean;
    }
    $settings['media_roots'] = $newMediaRoots;
    foreach (['movie', 'tv'] as $kind) {
        $settings['roots'][$kind] = $newMediaRoots[$kind][0];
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
    $newHash = password_hash($body['new_password'], PASSWORD_DEFAULT);
    $settings['password_hash'] = $newHash;
    $dbForUser = app_db();
    $sessionUser = current_session_user();
    if ($dbForUser && $sessionUser) {
        $dbForUser->prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
            ->execute([$newHash, gmdate('c'), (int)$sessionUser['id']]);
        auth_audit_event($dbForUser, 'auth-user-reset-password', 'modify', '管理员 ' . $sessionUser['username'] . ' 在设置页修改了自己的密码');
    }
}

if (!save_settings($settings)) {
    json_error('保存设置失败：数据目录不可写', 200, 'save_failed');
}
json_out(['ok' => true, 'settings' => masked_settings($settings), 'site' => site_payload($settings)]);
