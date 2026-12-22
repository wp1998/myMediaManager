<?php
declare(strict_types=1);
/**
 * PWA / 移动端主屏幕图标与名称清单：名称与介绍读取网站设置。
 */
define('MM_APP', true);
require __DIR__ . '/api/bootstrap.php';

$site = site_payload(load_settings());
$title = (string)$site['title'];
$intro = trim((string)$site['intro']);

header('Content-Type: application/manifest+json; charset=utf-8');
header('Cache-Control: no-cache, must-revalidate');
echo json_encode([
    'name' => $title,
    'short_name' => $title,
    'description' => $intro,
    'lang' => 'zh-CN',
    'id' => './',
    'start_url' => './',
    'scope' => './',
    'display' => 'standalone',
    'background_color' => '#0b1220',
    'theme_color' => '#0b1220',
    'icons' => [
        ['src' => 'icon-192.png', 'sizes' => '192x192', 'type' => 'image/png', 'purpose' => 'any'],
        ['src' => 'icon-512.png', 'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'any'],
        ['src' => 'icon-maskable-512.png', 'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'maskable'],
    ],
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
