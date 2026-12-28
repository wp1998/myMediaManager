<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';
require_once __DIR__ . '/playback_lib.php';

/**
 * 网页端兼容播放接口（Cookie 管理员会话）。
 * 已完全移除外置媒体服务器依赖：浏览器兼容格式直接 Range 输出，其余使用 NAS FFmpeg 本机转码为 H.264/AAC 渐进 MP4。
 * 客户端统一播放服务见 playback.php（Bearer API Key + direct/remux/transcode HLS）。
 */
@set_time_limit(0);

require_auth();
if (session_status() === PHP_SESSION_ACTIVE) {
    session_write_close();
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'GET' && $method !== 'HEAD') {
    json_error('仅支持 GET/HEAD', 405, 'method');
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
if ($episodeId !== '') {
    $stmt = $db->prepare(
        "SELECT s.title AS show_title, e.title AS episode_title, e.video_path, e.nfo_path, e.audio_codec, '' AS video_codec
         FROM episodes e JOIN items s ON s.id = e.show_id
         WHERE e.id = ? AND s.type = 'tv'"
    );
    $stmt->execute([$episodeId]);
    $row = $stmt->fetch() ?: null;
} else {
    $stmt = $db->prepare("SELECT title, video_path, nfo_path, audio_codec, video_codec FROM items WHERE id = ? AND type = 'movie'");
    $stmt->execute([$id]);
    $row = $stmt->fetch() ?: null;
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
$allowedExts = ['mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'ts', 'm2ts', 'mts', 'wmv', 'flv', 'rmvb', 'rm', 'mpg', 'mpeg', 'vob', 'ogv'];
if (!in_array($ext, $allowedExts, true)) {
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

// 浏览器原生支持：常用容器 + 浏览器可解码音频，且不是 HEVC 10-bit 等
$browserAudio = ['aac', 'mp3', 'opus', 'vorbis', 'flac', ''];
$browserContainers = ['mp4', 'm4v', 'webm', 'mkv', 'mov'];
$videoUnsupported = in_array($videoCodec, ['hevc', 'h265', 'hvc1', 'hev1'], true);
$directPlay = in_array($ext, $browserContainers, true) && in_array($audioCodec, $browserAudio, true) && !$videoUnsupported;

if (!$directPlay) {
    $caps = playback_ffmpeg_capabilities();
    if (empty($caps['available']) || empty($caps['h264']) || empty($caps['aac'])) {
        json_error('本机 FFmpeg 缺少 H.264/AAC 转码能力，无法播放该格式', 503, 'transcoder_unavailable');
    }
    $ffmpeg = (string)$caps['bin'];
    $videoCopy = in_array($videoCodec, ['h264', 'avc', 'avc1'], true) && !$videoUnsupported;
    $cmd = [
        $ffmpeg,
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-i',
        $real,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
    ];
    foreach (['-sn', '-dn', '-map_metadata', '-1'] as $arg) $cmd[] = $arg;
    if ($videoCopy) {
        $cmd[] = '-c:v';
        $cmd[] = 'copy';
    } else {
        foreach ([
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
            '-vf', "scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2",
        ] as $arg) {
            $cmd[] = $arg;
        }
    }
    foreach (['-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '160k', '-ac', '2', '-ar', '48000'] as $arg) $cmd[] = $arg;
    foreach (['-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1'] as $arg) $cmd[] = $arg;
    if ($method === 'HEAD') {
        while (ob_get_level() > 0) @ob_end_clean();
        http_response_code(200);
        header('Content-Type: video/mp4');
        header('Cache-Control: private, no-store');
        header('X-Content-Type-Options: nosniff');
        exit;
    }
    $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $proc = @proc_open($cmd, $descriptors, $pipes);
    if (!is_resource($proc)) {
        json_error('本机 FFmpeg 启动失败', 503, 'transcoder_unavailable');
    }
    @fclose($pipes[0]);
    register_shutdown_function(static function () use (&$proc, &$pipes): void {
        if (isset($pipes[1]) && is_resource($pipes[1])) @fclose($pipes[1]);
        if (isset($pipes[2]) && is_resource($pipes[2])) @fclose($pipes[2]);
        if (is_resource($proc)) {
            $st = @proc_get_status($proc);
            if (is_array($st) && !empty($st['running'])) @proc_terminate($proc);
            @proc_close($proc);
        }
    });
    $first = fread($pipes[1], 65536);
    if ($first === false || $first === '') {
        $st = @proc_get_status($proc);
        if (is_array($st) && !empty($st['running'])) @proc_terminate($proc);
        @proc_close($proc);
        $proc = null;
        json_error('本机转码输出为空', 503, 'transcoder_failed');
    }
    while (ob_get_level() > 0) @ob_end_clean();
    http_response_code(200);
    header('Content-Type: video/mp4');
    header('Cache-Control: private, no-store');
    header('X-Content-Type-Options: nosniff');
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

// 直出：支持 Range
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
        if ($m[2] !== '') $end = min((int)$m[2], $size - 1);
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

while (ob_get_level() > 0) @ob_end_clean();
$mtime = @filemtime($real);
header('Content-Type: ' . playback_video_mime($ext));
header('Accept-Ranges: bytes');
header('Content-Length: ' . ($end - $start + 1));
header('Cache-Control: private, no-store');
header('X-Content-Type-Options: nosniff');
if ($mtime !== false) header('Last-Modified: ' . gmdate('D, d M Y H:i:s', $mtime) . ' GMT');
if ($method === 'HEAD') exit;
$fp = @fopen($real, 'rb');
if ($fp === false) {
    http_response_code(500);
    exit;
}
fseek($fp, $start);
$remaining = $end - $start + 1;
while ($remaining > 0 && !feof($fp)) {
    $chunk = fread($fp, (int)min(65536, $remaining));
    if ($chunk === false || $chunk === '') break;
    echo $chunk;
    $remaining -= strlen($chunk);
    @flush();
    if (connection_aborted()) break;
}
fclose($fp);
