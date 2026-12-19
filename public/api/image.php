<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';


$path = isset($_GET['path']) ? (string)$_GET['path'] : '';
if ($path === '') {
    http_response_code(404);
    exit;
}
$settings = load_settings();
$roots = [];
foreach (['movie', 'tv'] as $kind) {
    $root = isset($settings['roots'][$kind]) ? (string)$settings['roots'][$kind] : '';
    if ($root === '') continue;
    $real = realpath($root);
    if ($real !== false) $roots[] = rtrim(str_replace('\\', '/', $real), '/');
}
$realFile = realpath($path);
if ($realFile === false || !is_file($realFile)) {
    http_response_code(404);
    exit;
}
$norm = str_replace('\\', '/', $realFile);
$allowed = false;
foreach ($roots as $root) {
    if ($norm === $root || strpos($norm, $root . '/') === 0) {
        $allowed = true;
        break;
    }
}
// 系列电影缓存的本地图片（data/collections/<系列ID>/poster|fanart|part-<tmdbId>.*）
$collectionsRoot = realpath(data_dir() . '/collections');
if (!$allowed && $collectionsRoot !== false && is_dir($collectionsRoot)) {
    $collectionsRootNorm = rtrim(str_replace('\\', '/', $collectionsRoot), '/');
    if (strpos($norm, $collectionsRootNorm . '/') === 0) {
        $base = basename($norm);
        if (preg_match('/^(poster|fanart|part-\d+)\.(jpg|jpeg|png|webp)$/i', $base) === 1) {
            $allowed = true;
        }
    }
}
if (!$allowed) {
    http_response_code(404);
    exit;
}
$ext = strtolower(pathinfo($norm, PATHINFO_EXTENSION));
$types = [
    'jpg' => 'image/jpeg',
    'jpeg' => 'image/jpeg',
    'png' => 'image/png',
    'webp' => 'image/webp',
    'gif' => 'image/gif',
    'bmp' => 'image/bmp',
];
if (!isset($types[$ext])) {
    http_response_code(404);
    exit;
}
$size = @filesize($realFile);
$mtime = @filemtime($realFile);
header('Content-Type: ' . $types[$ext]);
if ($size !== false) header('Content-Length: ' . (string)$size);
header('Cache-Control: private, max-age=86400');
header('X-Content-Type-Options: nosniff');
if ($mtime !== false) header('Last-Modified: ' . gmdate('D, d M Y H:i:s', $mtime) . ' GMT');
@readfile($realFile);
