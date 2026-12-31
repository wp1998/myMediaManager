<?php
declare(strict_types=1);
/**
 * 动态首页入口：读取 app.html（SPA 壳），把网站标题与网站介绍写入 HTML 源码
 * 的 <title> 与 <meta name="description">。脚本资源仍由 Vite 构建产物提供。
 */
define('MM_APP', true);
require __DIR__ . '/api/bootstrap.php';

$settings = load_settings();
$site = site_payload($settings);
$title = (string)$site['title'];
$intro = trim((string)$site['intro']);
$esc = static fn(string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

$html = @file_get_contents(__DIR__ . '/app.html');
if (!is_string($html) || trim($html) === '') {
    $html = "<!doctype html>\n<html lang=\"zh-CN\">\n  <head>\n    <meta charset=\"UTF-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n  </head>\n  <body>\n    <div id=\"root\"></div>\n  </body>\n</html>\n";
}

$titleTag = '<title>' . $esc($title) . '</title>';
if (preg_match('#<title>.*?</title>#is', $html)) {
    $html = preg_replace_callback('#<title>.*?</title>#is', static fn() => $titleTag, $html, 1) ?? $html;
} else {
    $html = preg_replace_callback('#</head>#i', static fn() => $titleTag . "\n  </head>", $html, 1) ?? $html;
}

$scheme = ((!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https')) ? 'https' : 'http';
$host = trim((string)($_SERVER['HTTP_HOST'] ?? ''));
if ($host === '' || !preg_match('/^[A-Za-z0-9.\-:\[\]]+$/', $host)) {
    $host = '192.168.1.37';
}
$scriptName = str_replace('\\', '/', (string)($_SERVER['SCRIPT_NAME'] ?? '/index.php'));
$baseDir = rtrim(str_replace('\\', '/', dirname($scriptName)), '/');
$baseUrl = $scheme . '://' . $host . $baseDir . '/';
// 分享卡片使用站点 favicon（不再使用单独的 share.png 分享大图）
$shareUrl = $baseUrl . 'favicon.png';

$metaTags = ['<meta name="application-name" content="myMediaManager" />'];
if ($intro !== '') {
    $metaTags[] = '<meta name="description" content="' . $esc($intro) . '" />';
}
$metaTags[] = '<meta name="apple-mobile-web-app-capable" content="yes" />';
$metaTags[] = '<meta name="mobile-web-app-capable" content="yes" />';
$metaTags[] = '<meta name="apple-mobile-web-app-title" content="' . $esc($title) . '" />';
$metaTags[] = '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />';
$metaTags[] = '<meta property="og:type" content="website" />';
$metaTags[] = '<meta property="og:site_name" content="' . $esc($title) . '" />';
$metaTags[] = '<meta property="og:title" content="' . $esc($title) . '" />';
if ($intro !== '') {
    $metaTags[] = '<meta property="og:description" content="' . $esc($intro) . '" />';
}
$metaTags[] = '<meta property="og:url" content="' . $esc($baseUrl) . '" />';
$metaTags[] = '<meta property="og:image" content="' . $esc($shareUrl) . '" />';
$metaTags[] = '<meta property="og:image:type" content="image/png" />';
$metaTags[] = '<meta property="og:image:width" content="256" />';
$metaTags[] = '<meta property="og:image:height" content="256" />';
$metaTags[] = '<meta property="og:image:alt" content="' . $esc($title) . '" />';
$metaTags[] = '<link rel="image_src" href="' . $esc($shareUrl) . '" />';
$metaTags[] = '<meta name="twitter:card" content="summary" />';
$metaTags[] = '<meta name="twitter:title" content="' . $esc($title) . '" />';
if ($intro !== '') {
    $metaTags[] = '<meta name="twitter:description" content="' . $esc($intro) . '" />';
}
$metaTags[] = '<meta name="twitter:image" content="' . $esc($shareUrl) . '" />';
$metaHtml = implode("\n    ", $metaTags);
if (preg_match('#<meta\s+name="description"[^>]*>#i', $html)) {
    $html = preg_replace_callback('#<meta\s+name="description"[^>]*>#i', static fn() => $metaHtml, $html, 1) ?? $html;
} elseif (preg_match('#<meta\s+name="viewport"[^>]*>#i', $html)) {
    $html = preg_replace_callback('#<meta\s+name="viewport"[^>]*>#i', static fn(array $m) => $m[0] . "\n    " . $metaHtml, $html, 1) ?? $html;
} else {
    $html = preg_replace_callback('#</head>#i', static fn() => '    ' . $metaHtml . "\n  </head>", $html, 1) ?? $html;
}

header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-cache, must-revalidate');
echo $html;
