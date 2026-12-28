<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';
require_catalog_read_if_bearer();

@set_time_limit(0);

$id = isset($_GET['id']) ? trim((string)$_GET['id']) : '';
if ($id === '') {
    http_response_code(404);
    exit;
}
$db = app_db();
if (!$db) {
    http_response_code(404);
    exit;
}
$stmt = $db->prepare("SELECT theme_path FROM items WHERE id = ? AND type = 'tv'");
$stmt->execute([$id]);
$row = $stmt->fetch();
$path = $row ? (string)($row['theme_path'] ?? '') : '';
if ($path === '') {
    http_response_code(404);
    exit;
}
$real = realpath($path);
if ($real === false || !is_file($real) || !media_path_allowed($real)) {
    http_response_code(404);
    exit;
}
$ext = strtolower(pathinfo($real, PATHINFO_EXTENSION));
$types = [
    'mp3' => 'audio/mpeg',
    'flac' => 'audio/flac',
    'm4a' => 'audio/mp4',
    'aac' => 'audio/aac',
    'ogg' => 'audio/ogg',
    'opus' => 'audio/ogg',
    'wav' => 'audio/wav',
];
if (!isset($types[$ext])) {
    http_response_code(404);
    exit;
}
$size = @filesize($real);
if ($size === false || $size <= 0) {
    http_response_code(404);
    exit;
}

$start = 0;
$end = $size - 1;
$range = isset($_SERVER['HTTP_RANGE']) ? (string)$_SERVER['HTTP_RANGE'] : '';
if ($range !== '' && preg_match('/^bytes=(\d*)-(\d*)$/i', trim($range), $m)) {
    if ($m[1] === '' && $m[2] !== '') {
        $suffix = (int)$m[2];
        $start = max(0, $size - $suffix);
    } else {
        $start = (int)$m[1];
        if ($m[2] !== '') {
            $end = min((int)$m[2], $size - 1);
        }
    }
    if ($start < 0 || $start > $end || $start >= $size) {
        http_response_code(416);
        header('Content-Range: bytes */' . $size);
        exit;
    }
    http_response_code(206);
    header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
} else {
    http_response_code(200);
}

while (ob_get_level() > 0) {
    @ob_end_clean();
}
$mtime = @filemtime($real);
header('Content-Type: ' . $types[$ext]);
header('Accept-Ranges: bytes');
header('Content-Length: ' . ($end - $start + 1));
header('Cache-Control: private, max-age=3600');
header('X-Content-Type-Options: nosniff');
if ($mtime !== false) {
    header('Last-Modified: ' . gmdate('D, d M Y H:i:s', $mtime) . ' GMT');
}
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'HEAD') {
    exit;
}
$fp = @fopen($real, 'rb');
if ($fp === false) {
    http_response_code(500);
    exit;
}
fseek($fp, $start);
$remaining = $end - $start + 1;
while ($remaining > 0 && !feof($fp)) {
    $chunk = fread($fp, (int)min(65536, $remaining));
    if ($chunk === false || $chunk === '') {
        break;
    }
    echo $chunk;
    $remaining -= strlen($chunk);
    @flush();
    if (connection_aborted()) {
        break;
    }
}
fclose($fp);
