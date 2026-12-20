<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

@set_time_limit(0);

require_auth();
// 流式输出大文件前释放会话锁，避免长时间播放阻塞同用户的其他接口请求
if (session_status() === PHP_SESSION_ACTIVE) {
    session_write_close();
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'GET' && $method !== 'HEAD') {
    json_error('仅支持 GET/HEAD', 405, 'method');
}

function video_basename(string $p): string
{
    $norm = str_replace('\\', '/', $p);
    $i = strrpos($norm, '/');
    return $i === false ? $norm : substr($norm, $i + 1);
}

/** 在 Jellyfin 中按视频文件名匹配电影/分集条目，用于不支持音频的浏览器兼容转码 */
function video_jellyfin_target(array $settings, array $titles, string $videoPath, string $itemType = 'Movie'): ?array
{
    $base = rtrim(trim((string)($settings['jellyfin_url'] ?? '')), '/');
    $key = trim((string)($settings['jellyfin_key'] ?? ''));
    if ($base === '' || $key === '' || !function_exists('curl_init')) return null;
    $want = video_basename($videoPath);
    if ($want === '') return null;
    $terms = [];
    foreach ($titles as $t) {
        $t = trim((string)$t);
        if ($t !== '') $terms[] = $t;
    }
    $stem = pathinfo($want, PATHINFO_FILENAME);
    if ($stem !== '') $terms[] = $stem;
    $limit = $itemType === 'Episode' ? '300' : '50';
    foreach (array_unique($terms) as $term) {
        $query = http_build_query([
            'Recursive' => 'true',
            'IncludeItemTypes' => $itemType,
            'Fields' => 'Path,MediaSources',
            'SearchTerm' => $term,
            'Limit' => $limit,
        ]);
        $ch = @curl_init($base . '/Items?' . $query);
        if ($ch === false) continue;
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => 10,
            CURLOPT_HTTPHEADER => ['X-Emby-Token: ' . $key, 'Accept: application/json'],
        ]);
        $raw = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if (!is_string($raw) || $code !== 200) continue;
        $data = json_decode($raw, true);
        if (!is_array($data) || !isset($data['Items']) || !is_array($data['Items'])) continue;
        foreach ($data['Items'] as $item) {
            if (!is_array($item) || empty($item['Id'])) continue;
            $itemId = (string)$item['Id'];
            $sources = isset($item['MediaSources']) && is_array($item['MediaSources']) ? $item['MediaSources'] : [];
            foreach ($sources as $ms) {
                if (!is_array($ms)) continue;
                $msPath = (string)($ms['Path'] ?? '');
                if ($msPath !== '' && video_basename($msPath) === $want) {
                    return ['itemId' => $itemId, 'sourceId' => (string)($ms['Id'] ?? $itemId)];
                }
            }
            if (video_basename((string)($item['Path'] ?? '')) === $want) {
                return ['itemId' => $itemId, 'sourceId' => $itemId];
            }
        }
    }
    return null;
}

/** 代理 Jellyfin 转码流（视频 H.264 + 音频 AAC），解决 AC3/DTS 等浏览器无声音问题 */
function video_jellyfin_proxy(array $settings, array $target): bool
{
    $base = rtrim(trim((string)($settings['jellyfin_url'] ?? '')), '/');
    $key = trim((string)($settings['jellyfin_key'] ?? ''));
    $params = [
        'static' => 'false',
        'MediaSourceId' => (string)$target['sourceId'],
        'VideoCodec' => 'h264',
        'AudioCodec' => 'aac',
        'Container' => 'mp4',
        'TranscodingProtocol' => 'http',
        'TranscodingContainer' => 'mp4',
        'AudioChannels' => '2',
        'MaxAudioChannels' => '2',
        'BreakOnNonKeyFrames' => 'true',
        'PlaySessionId' => bin2hex(random_bytes(8)),
    ];
    $url = $base . '/Videos/' . rawurlencode((string)$target['itemId']) . '/stream?' . http_build_query($params);
    $ch = @curl_init($url);
    if ($ch === false) return false;
    $headersSent = false;
    $jfStatus = 0;
    curl_setopt_array($ch, [
        CURLOPT_HTTPHEADER => ['X-Emby-Token: ' . $key],
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 3,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => 0,
        CURLOPT_HEADERFUNCTION => static function ($ch, string $line) use (&$jfStatus): int {
            if (preg_match('#^HTTP/\S+\s+(\d+)#', $line, $m)) $jfStatus = (int)$m[1];
            return strlen($line);
        },
        CURLOPT_WRITEFUNCTION => static function ($ch, string $data) use (&$headersSent, &$jfStatus): int {
            if (!$headersSent) {
                if ($jfStatus >= 400 || $data === '') return 0;
                while (ob_get_level() > 0) {
                    @ob_end_clean();
                }
                http_response_code(200);
                header('Content-Type: video/mp4');
                header('Cache-Control: private, no-store');
                header('X-Content-Type-Options: nosniff');
                $headersSent = true;
            }
            echo $data;
            @flush();
            if (connection_aborted()) return 0;
            return strlen($data);
        },
    ]);
    curl_exec($ch);
    curl_close($ch);
    return $headersSent;
}

$id = isset($_GET['id']) ? trim((string)$_GET['id']) : '';
$episodeId = isset($_GET['episodeId']) ? trim((string)$_GET['episodeId']) : '';
if ($id === '' && $episodeId === '') {
    http_response_code(404);
    exit;
}
$db = app_db();
if (!$db) {
    http_response_code(404);
    exit;
}
$jellyfinItemType = 'Movie';
$jellyfinTitles = [];
if ($episodeId !== '') {
    $stmt = $db->prepare(
        "SELECT s.title AS show_title, e.title AS episode_title, e.video_path, e.nfo_path, e.audio_codec, '' AS video_codec
         FROM episodes e JOIN items s ON s.id = e.show_id
         WHERE e.id = ? AND s.type = 'tv'"
    );
    $stmt->execute([$episodeId]);
    $row = $stmt->fetch() ?: null;
    $jellyfinItemType = 'Episode';
    $jellyfinTitles = [
        $row ? (string)($row['episode_title'] ?? '') : '',
        $row ? (string)($row['show_title'] ?? '') : '',
    ];
} else {
    $stmt = $db->prepare("SELECT title, video_path, nfo_path, audio_codec, video_codec FROM items WHERE id = ? AND type = 'movie'");
    $stmt->execute([$id]);
    $row = $stmt->fetch() ?: null;
    $jellyfinTitles = [$row ? (string)($row['title'] ?? '') : ''];
}
$path = $row ? (string)($row['video_path'] ?? '') : '';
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
    'mp4' => 'video/mp4',
    'm4v' => 'video/mp4',
    'mkv' => 'video/x-matroska',
    'webm' => 'video/webm',
    'mov' => 'video/quicktime',
    'avi' => 'video/x-msvideo',
    'ts' => 'video/mp2t',
    'm2ts' => 'video/mp2t',
    'mts' => 'video/mp2t',
    'wmv' => 'video/x-ms-wmv',
    'flv' => 'video/x-flv',
    'rmvb' => 'application/vnd.rn-realmedia-vbr',
    'rm' => 'application/vnd.rn-realmedia',
    'mpg' => 'video/mpeg',
    'mpeg' => 'video/mpeg',
    'vob' => 'video/dvd',
    'ogv' => 'video/ogg',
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

$streamCodecs = static function (string $nfoPath): array {
    $out = ['audio' => '', 'video' => ''];
    if ($nfoPath === '' || !is_file($nfoPath) || !is_readable($nfoPath)) return $out;
    $xml = @file_get_contents($nfoPath);
    if (!is_string($xml) || $xml === '') return $out;
    if (preg_match('#<video>[\s\S]*?<codec>([^<]+)</codec>#i', $xml, $m)) {
        $out['video'] = strtolower(trim(html_entity_decode($m[1], ENT_QUOTES | ENT_XML1, 'UTF-8')));
    }
    if (preg_match('#<audio>[\s\S]*?<codec>([^<]+)</codec>#i', $xml, $m)) {
        $out['audio'] = strtolower(trim(html_entity_decode($m[1], ENT_QUOTES | ENT_XML1, 'UTF-8')));
    }
    return $out;
};
$nfoCodecs = $streamCodecs((string)($row['nfo_path'] ?? ''));
$audioCodec = $nfoCodecs['audio'] !== '' ? $nfoCodecs['audio'] : strtolower(trim((string)($row['audio_codec'] ?? '')));
$videoCodec = $nfoCodecs['video'] !== '' ? $nfoCodecs['video'] : strtolower(trim((string)($row['video_codec'] ?? '')));

// 浏览器原生支持的音频/容器直接流式输出；AC3/DTS/EAC3/TrueHD 等不被浏览器支持的音频自动通过 ffmpeg 转为 AAC
$browserAudio = ['aac', 'mp3', 'opus', 'vorbis', 'flac'];
$browserContainers = ['mp4', 'm4v', 'webm', 'mkv', 'mov'];
$directPlay = in_array($ext, $browserContainers, true) && in_array($audioCodec, $browserAudio, true);

if (!$directPlay) {
    $settings = load_settings();
    $jfTarget = video_jellyfin_target($settings, $jellyfinTitles, $path, $jellyfinItemType);
    if ($jfTarget !== null) {
        if ($method === 'HEAD') {
            http_response_code(200);
            header('Content-Type: video/mp4');
            header('Cache-Control: private, no-store');
            header('X-Content-Type-Options: nosniff');
            exit;
        }
        if (video_jellyfin_proxy($settings, $jfTarget)) {
            exit;
        }
    }

    // 回退：使用本机 ffmpeg 转码（NAS 自带 ffmpeg 编解码能力有限，优先走 Jellyfin 转码）
    $ffmpeg = '/usr/bin/ffmpeg';
    $safeVideo = ['h264', 'avc', 'avc1', 'hevc', 'h265', 'hvc1', 'hev1', 'vp8', 'vp9', 'av1', 'av01', ''];
    $copyVideo = in_array($videoCodec, $safeVideo, true);
    $hasAudio = $audioCodec !== '';
    $cmd = [
        $ffmpeg,
        '-hide_banner',
        '-loglevel', 'error',
        '-nostdin',
        '-i', $real,
        '-map', '0:v:0',
    ];
    if ($hasAudio) {
        $cmd[] = '-map';
        $cmd[] = '0:a:0';
    }
    foreach (['-sn', '-dn', '-map_metadata', '-1'] as $arg) {
        $cmd[] = $arg;
    }
    if ($copyVideo) {
        $cmd[] = '-c:v';
        $cmd[] = 'copy';
    } else {
        foreach (['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p'] as $arg) {
            $cmd[] = $arg;
        }
    }
    if ($hasAudio) {
        foreach (['-c:a', 'libmp3lame', '-b:a', '192k', '-ac', '2', '-ar', '44100'] as $arg) {
            $cmd[] = $arg;
        }
    } else {
        $cmd[] = '-an';
    }
    foreach (['-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1'] as $arg) {
        $cmd[] = $arg;
    }
    $errTarget = DIRECTORY_SEPARATOR === '\\' ? 'NUL' : '/dev/null';
    $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['file', $errTarget, 'w']];
    $proc = @proc_open($cmd, $descriptors, $pipes);
    if (!is_resource($proc)) {
        http_response_code(500);
        exit;
    }
    @fclose($pipes[0]);
    register_shutdown_function(static function () use (&$proc): void {
        if (is_resource($proc)) {
            $st = @proc_get_status($proc);
            if (is_array($st) && !empty($st['running'])) {
                @proc_terminate($proc);
            }
            @proc_close($proc);
        }
    });
    $first = fread($pipes[1], 65536);
    if ($first === false || $first === '') {
        $st = @proc_get_status($proc);
        if (is_array($st) && !empty($st['running'])) @proc_terminate($proc);
        @proc_close($proc);
        $proc = null;
        http_response_code(500);
        exit;
    }
    while (ob_get_level() > 0) {
        @ob_end_clean();
    }
    http_response_code(200);
    header('Content-Type: video/mp4');
    header('Cache-Control: private, no-store');
    header('X-Content-Type-Options: nosniff');
    if ($method === 'HEAD') {
        @proc_terminate($proc);
        @proc_close($proc);
        $proc = null;
        exit;
    }
    echo $first;
    @flush();
    while (!feof($pipes[1])) {
        $chunk = fread($pipes[1], 65536);
        if ($chunk === false) break;
        if ($chunk === '') {
            if (feof($pipes[1])) break;
            continue;
        }
        echo $chunk;
        @flush();
        if (connection_aborted()) break;
    }
    @fclose($pipes[1]);
    $st = @proc_get_status($proc);
    if (is_array($st) && !empty($st['running'])) @proc_terminate($proc);
    @proc_close($proc);
    $proc = null;
    exit;
}

$start = 0;
$end = $size - 1;
$range = isset($_SERVER['HTTP_RANGE']) ? (string)$_SERVER['HTTP_RANGE'] : '';
if ($range !== '' && preg_match('/^bytes=(\d*)-(\d*)$/i', trim($range), $m)) {
    if ($m[1] === '' && $m[2] !== '') {
        $suffix = (int)$m[2];
        if ($suffix <= 0) {
            http_response_code(416);
            header('Content-Range: bytes */' . $size);
            exit;
        }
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
header('Cache-Control: private, no-store');
header('X-Content-Type-Options: nosniff');
if ($mtime !== false) {
    header('Last-Modified: ' . gmdate('D, d M Y H:i:s', $mtime) . ' GMT');
}
if ($method === 'HEAD') {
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
