<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';
require_catalog_read_if_bearer();

$id = isset($_GET['id']) ? trim((string)$_GET['id']) : '';
if ($id === '' || !preg_match('/^[A-Za-z0-9_-]+$/', $id)) {
    http_response_code(404);
    exit;
}

$dir = data_dir() . '/avatars';
if (!is_dir($dir)) {
    @mkdir($dir, 0775, true);
}
$types = ['jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp'];
$file = '';
$contentType = '';

$findCached = static function () use ($dir, $id, $types, &$file, &$contentType): bool {
    $base = realpath($dir);
    if ($base === false) return false;
    $baseNorm = rtrim(str_replace('\\', '/', $base), '/');
    foreach ($types as $ext => $type) {
        $f = $base . DIRECTORY_SEPARATOR . $id . '.' . $ext;
        if (!is_file($f)) continue;
        $real = realpath($f);
        if ($real === false) continue;
        $realNorm = str_replace('\\', '/', $real);
        if (strpos($realNorm, $baseNorm . '/') !== 0) continue;
        $file = $real;
        $contentType = $type;
        return true;
    }
    return false;
};

$downloadWithPhp = static function (string $url, string $personId) use ($dir): bool {
    if (!function_exists('curl_init')) return false;
    $ch = curl_init($url);
    if ($ch === false) return false;
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 3,
        CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_TIMEOUT => 20,
        CURLOPT_USERAGENT => 'myMediaManager/1.0',
        CURLOPT_FAILONERROR => true,
    ]);
    $data = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if (!is_string($data) || $code !== 200) return false;
    $len = strlen($data);
    if ($len < 100 || $len > 5242880) return false;
    $ext = '';
    if (substr($data, 0, 3) === "\xFF\xD8\xFF") $ext = 'jpg';
    elseif (substr($data, 0, 8) === "\x89PNG\r\n\x1A\n") $ext = 'png';
    elseif (substr($data, 0, 4) === 'RIFF' && substr($data, 8, 4) === 'WEBP') $ext = 'webp';
    if ($ext === '') return false;
    $final = $dir . DIRECTORY_SEPARATOR . $personId . '.' . $ext;
    $tmp = $dir . DIRECTORY_SEPARATOR . '.' . $personId . '.' . getmypid() . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (@file_put_contents($tmp, $data, LOCK_EX) === false) return false;
    if (!@rename($tmp, $final)) {
        @unlink($tmp);
        return false;
    }
    @chmod($final, 0644);
    return true;
};

if (!$findCached()) {
    $photoUrl = '';
    $db = app_db();
    if ($db) {
        try {
            $stmt = $db->prepare('SELECT photo_url FROM people WHERE id = ?');
            $stmt->execute([$id]);
            $row = $stmt->fetch();
            $photoUrl = trim((string)($row['photo_url'] ?? ''));
        } catch (Throwable $e) {
            $photoUrl = '';
        }
    }
    if ($photoUrl !== '') {
        $downloadWithPhp($photoUrl, $id);
        if (!$findCached()) {
            $res = engine_exec(['person-avatar'], ['dataDir' => data_dir(), 'personId' => $id], 25);
            if (!empty($res['ok'])) {
                $findCached();
            }
        }
    }
}

if ($file === '') {
    http_response_code(404);
    header('Cache-Control: no-store');
    exit;
}

$size = @filesize($file);
$mtime = @filemtime($file);
$etag = '"' . md5($file . '|' . ($mtime ?: 0) . '|' . ($size ?: 0)) . '"';
$ifNone = isset($_SERVER['HTTP_IF_NONE_MATCH']) ? trim((string)$_SERVER['HTTP_IF_NONE_MATCH']) : '';
header('Cache-Control: private, max-age=2592000');
header('ETag: ' . $etag);
if ($ifNone !== '' && $ifNone === $etag) {
    http_response_code(304);
    exit;
}
header('Content-Type: ' . $contentType);
if ($size !== false) header('Content-Length: ' . (string)$size);
header('X-Content-Type-Options: nosniff');
if ($mtime !== false) header('Last-Modified: ' . gmdate('D, d M Y H:i:s', $mtime) . ' GMT');
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'HEAD') {
    @readfile($file);
}
