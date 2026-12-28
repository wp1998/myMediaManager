<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';
require_catalog_read_if_bearer();

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

function image_send(string $file, string $contentType, string $etag, int $maxAge, string $method): void
{
    header('ETag: ' . $etag);
    header('Cache-Control: private, max-age=' . $maxAge);
    $ifNone = isset($_SERVER['HTTP_IF_NONE_MATCH']) ? trim((string)$_SERVER['HTTP_IF_NONE_MATCH']) : '';
    if ($ifNone !== '' && ($ifNone === $etag || $ifNone === 'W/' . $etag)) {
        http_response_code(304);
        exit;
    }
    $size = @filesize($file);
    header('Content-Type: ' . $contentType);
    if ($size !== false) header('Content-Length: ' . (string)$size);
    header('X-Content-Type-Options: nosniff');
    if ($method === 'HEAD') exit;
    @readfile($file);
    exit;
}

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
if ($size === false || $size <= 0 || $mtime === false) {
    http_response_code(404);
    exit;
}

$origEtag = '"orig-' . md5($norm . '|' . $mtime . '|' . $size) . '"';
$requestedW = isset($_GET['w']) ? (int)$_GET['w'] : 0;

/**
 * 网页缩略图：按 w 参数等比缩小并缓存为 WebP（不可用时 JPEG），仅写 data/cache/images，不修改原图。
 * 宽度量化到固定档位；原图宽度不大于目标宽度时直接返回原图。
 * 优先使用 PHP GD；NAS PHP 未启用 GD 时回退 Node 引擎 image-resize（ffmpeg，优先 libwebp，失败回退 mjpeg）。
 */
if ($requestedW > 0) {
    if ($requestedW > 2560) $requestedW = 2560;
    $buckets = [120, 160, 200, 240, 320, 400, 500, 640, 780, 960, 1280, 1600, 1920, 2560];
    $targetW = 2560;
    foreach ($buckets as $b) {
        if ($b >= $requestedW) {
            $targetW = $b;
            break;
        }
    }
    $dims = @getimagesize($realFile);
    if (is_array($dims) && !empty($dims[0]) && !empty($dims[1])) {
        $origW = (int)$dims[0];
        $origH = (int)$dims[1];
        if ($origW > $targetW) {
            $cacheDir = data_dir() . '/cache/images';
            if (!is_dir($cacheDir)) @mkdir($cacheDir, 0775, true);
            if (is_dir($cacheDir) && is_writable($cacheDir)) {
                $hash = sha1($norm . '|' . $mtime . '|' . $size . '|' . $targetW . '|v2');
                $webpFile = $cacheDir . '/' . $hash . '.webp';
                $jpgFile = $cacheDir . '/' . $hash . '.jpg';
                $serveFile = '';
                if (is_file($webpFile) && (int)@filesize($webpFile) > 0) $serveFile = $webpFile;
                elseif (is_file($jpgFile) && (int)@filesize($jpgFile) > 0) $serveFile = $jpgFile;

                if ($serveFile === '' && function_exists('imagecreatetruecolor')) {
                    $im = null;
                    $mime = isset($dims['mime']) ? (string)$dims['mime'] : '';
                    try {
                        if ($mime === 'image/jpeg' && function_exists('imagecreatefromjpeg')) $im = @imagecreatefromjpeg($realFile);
                        elseif ($mime === 'image/png' && function_exists('imagecreatefrompng')) $im = @imagecreatefrompng($realFile);
                        elseif ($mime === 'image/webp' && function_exists('imagecreatefromwebp')) $im = @imagecreatefromwebp($realFile);
                        elseif ($mime === 'image/gif' && function_exists('imagecreatefromgif')) $im = @imagecreatefromgif($realFile);
                        elseif ($mime === 'image/bmp' && function_exists('imagecreatefrombmp')) $im = @imagecreatefrombmp($realFile);
                    } catch (Throwable $e) {
                        $im = null;
                    }
                    if ($im) {
                        if (!imageistruecolor($im) && function_exists('imagepalettetotruecolor')) @imagepalettetotruecolor($im);
                        $newH = max(1, (int)round($origH * $targetW / $origW));
                        $out = false;
                        if (function_exists('imagescale')) {
                            $filter = defined('IMG_BICUBIC') ? IMG_BICUBIC : IMG_BILINEAR_FIXED;
                            $out = @imagescale($im, $targetW, $newH, $filter);
                        }
                        if (!$out) {
                            $out = @imagecreatetruecolor($targetW, $newH);
                            if ($out) @imagecopyresampled($out, $im, 0, 0, 0, 0, $targetW, $newH, $origW, $origH);
                        }
                        if ($out) {
                            if (function_exists('imagewebp')) {
                                $tmp = $webpFile . '.tmp-' . bin2hex(random_bytes(4));
                                if (@imagewebp($out, $tmp, 80) && (int)@filesize($tmp) > 0) {
                                    if (@rename($tmp, $webpFile)) {
                                        @chmod($webpFile, 0644);
                                        $serveFile = $webpFile;
                                    }
                                }
                                if (is_file($tmp)) @unlink($tmp);
                            }
                            if ($serveFile === '' && function_exists('imagejpeg')) {
                                $tmp = $jpgFile . '.tmp-' . bin2hex(random_bytes(4));
                                if (@imagejpeg($out, $tmp, 82) && (int)@filesize($tmp) > 0) {
                                    if (@rename($tmp, $jpgFile)) {
                                        @chmod($jpgFile, 0644);
                                        $serveFile = $jpgFile;
                                    }
                                }
                                if (is_file($tmp)) @unlink($tmp);
                            }
                            @imagedestroy($out);
                        }
                        @imagedestroy($im);
                    }
                }

                if ($serveFile === '' && is_file(engine_file())) {
                    $res = engine_exec(
                        ['image-resize'],
                        json_encode([
                            'dataDir' => data_dir(),
                            'sourcePath' => $realFile,
                            'targetWidth' => $targetW,
                            'cacheKey' => $hash,
                        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                        40
                    );
                    if (!empty($res['ok'])) {
                        if (is_file($webpFile) && (int)@filesize($webpFile) > 0) $serveFile = $webpFile;
                        elseif (is_file($jpgFile) && (int)@filesize($jpgFile) > 0) $serveFile = $jpgFile;
                    }
                }

                if ($serveFile !== '') {
                    $isWebp = substr($serveFile, -5) === '.webp';
                    $etag = '"thumb-' . substr($hash, 0, 16) . '-' . $targetW . ($isWebp ? 'w' : 'j') . '"';
                    image_send($serveFile, $isWebp ? 'image/webp' : 'image/jpeg', $etag, 604800, $method);
                }
            }
        }
    }
}

image_send($realFile, $types[$ext], $origEtag, 86400, $method);
