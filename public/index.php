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

$metaTags = ['<meta name="application-name" content="myMediaManager" />'];
if ($intro !== '') {
    $metaTags[] = '<meta name="description" content="' . $esc($intro) . '" />';
    $metaTags[] = '<meta property="og:title" content="' . $esc($title) . '" />';
    $metaTags[] = '<meta property="og:description" content="' . $esc($intro) . '" />';
}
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
