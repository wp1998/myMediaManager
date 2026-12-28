<?php
declare(strict_types=1);
if (!defined('MM_APP')) {
    http_response_code(404);
    exit;
}

/**
 * 平台自有视频播放服务（PHP 控制面）。
 * 独立于任何外部媒体服务器；媒体由 NAS FFmpeg / 播放工作进程处理。
 * 仅由 bootstrap.php 之后 require，不单独对外。
 */

function playback_limits(): array
{
    $s = load_settings();
    $maxConcurrent = (int)($s['playback_max_concurrent'] ?? 2);
    if ($maxConcurrent < 1) $maxConcurrent = 1;
    if ($maxConcurrent > 4) $maxConcurrent = 4;
    $idle = (int)($s['playback_idle_seconds'] ?? 120);
    if ($idle < 10) $idle = 10;
    if ($idle > 3600) $idle = 3600;
    $ttl = (int)($s['playback_session_ttl'] ?? 7200);
    if ($ttl < 30) $ttl = 30;
    if ($ttl > 43200) $ttl = 43200;
    $seg = (int)($s['playback_segment_seconds'] ?? 4);
    if ($seg < 2) $seg = 2;
    if ($seg > 15) $seg = 15;
    $maxTempMb = (int)($s['playback_max_temp_mb'] ?? 2048);
    if ($maxTempMb < 16) $maxTempMb = 16;
    $globalMb = (int)($s['playback_global_temp_mb'] ?? 4096);
    if ($globalMb < $maxTempMb) $globalMb = $maxTempMb;
    $maxHeight = (int)($s['playback_max_height'] ?? 1080);
    if ($maxHeight < 144) $maxHeight = 144;
    if ($maxHeight > 2160) $maxHeight = 2160;
    $videoBitrate = trim((string)($s['playback_video_bitrate'] ?? '4M'));
    if (!preg_match('/^\d+[kKmM]$/', $videoBitrate)) $videoBitrate = '4M';
    $audioBitrate = trim((string)($s['playback_audio_bitrate'] ?? '160k'));
    if (!preg_match('/^\d+[kKmM]$/', $audioBitrate)) $audioBitrate = '160k';
    return [
        'maxConcurrent' => $maxConcurrent,
        'idleSeconds' => $idle,
        'sessionTtl' => $ttl,
        'segmentSeconds' => $seg,
        'maxTempBytes' => $maxTempMb * 1024 * 1024,
        'globalTempBytes' => $globalMb * 1024 * 1024,
        'maxHeight' => $maxHeight,
        'videoBitrate' => $videoBitrate,
        'audioBitrate' => $audioBitrate,
    ];
}

function playback_run_cmd(string $bin, array $args, int $timeout = 12): array
{
    $parts = [escapeshellarg($bin)];
    foreach ($args as $a) $parts[] = escapeshellarg((string)$a);
    $cmd = implode(' ', $parts);
    $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $proc = @proc_open($cmd, $descriptors, $pipes);
    if (!is_resource($proc)) {
        return ['ok' => false, 'exit' => -1, 'output' => ''];
    }
    @fclose($pipes[0]);
    $out = stream_get_contents($pipes[1]);
    @fclose($pipes[1]);
    $err = stream_get_contents($pipes[2]);
    @fclose($pipes[2]);
    $exit = proc_close($proc);
    $text = (string)$out . "\n" . (string)$err;
    return ['ok' => $exit === 0, 'exit' => $exit, 'output' => $text];
}

function playback_ffmpeg_candidates(): array
{
    $s = load_settings();
    $list = [];
    $custom = trim((string)($s['ffmpeg_bin'] ?? ''));
    if ($custom !== '') $list[] = $custom;
    foreach ([
        '/volume1/@appstore/CodecPack/pack/bin/ffmpeg41',
        '/usr/local/bin/ffmpeg',
        '/usr/bin/ffmpeg',
    ] as $p) {
        if (!in_array($p, $list, true)) $list[] = $p;
    }
    if (DIRECTORY_SEPARATOR === '\\') {
        $list[] = 'ffmpeg';
    }
    return $list;
}

function playback_caps_cache_file(): string
{
    return data_dir() . '/cache/ffmpeg-caps.json';
}

/** 检测 FFmpeg 可执行与编码器/HLS/字幕滤镜能力（带 10 分钟文件缓存，可按配置路径失效） */
function playback_ffmpeg_capabilities(bool $force = false): array
{
    $s = load_settings();
    $configured = trim((string)($s['ffmpeg_bin'] ?? ''));
    $cacheFile = playback_caps_cache_file();
    if (!$force && is_file($cacheFile)) {
        $raw = @file_get_contents($cacheFile);
        $cache = is_string($raw) ? json_decode($raw, true) : null;
        if (is_array($cache) && isset($cache['ts'], $cache['configured'], $cache['result'], $cache['v']) && (int)$cache['v'] === 2 && $cache['configured'] === $configured && (time() - (int)$cache['ts']) < 600) {
            return $cache['result'];
        }
    }
    $candidates = playback_ffmpeg_candidates();
    $selected = null;
    $fallback = null;
    foreach ($candidates as $bin) {
        if (strpos($bin, '/') !== false || strpos($bin, '\\') !== false) {
            if (!@is_file($bin) || !@is_executable($bin)) continue;
        }
        $ver = playback_run_cmd($bin, ['-version'], 8);
        if (!$ver['ok'] || stripos($ver['output'], 'ffmpeg version') === false) continue;
        $versionLine = '';
        foreach (preg_split('/\r?\n/', $ver['output']) as $line) {
            if (stripos($line, 'ffmpeg version') !== false) { $versionLine = trim($line); break; }
        }
        $enc = playback_run_cmd($bin, ['-hide_banner', '-encoders'], 8);
        $mux = playback_run_cmd($bin, ['-hide_banner', '-muxers'], 8);
        $filt = playback_run_cmd($bin, ['-hide_banner', '-filters'], 8);
        $dec = playback_run_cmd($bin, ['-hide_banner', '-decoders'], 8);
        $encOut = $enc['output'];
        $muxOut = $mux['output'];
        $filtOut = $filt['output'];
        $decOut = $dec['output'];
        $audioDecoders = [];
        foreach (preg_split('/\r?\n/', $decOut) as $line) {
            if (preg_match('/^\s*A\S*\s+([a-z0-9_]+)\b/i', $line, $dm)) {
                $audioDecoders[] = strtolower($dm[1]);
            }
        }
        $audioDecoders = array_values(array_unique($audioDecoders));
        $caps = [
            'available' => true,
            'bin' => $bin,
            'basename' => basename($bin),
            'version' => $versionLine,
            'h264' => (bool)(preg_match('/\blibx264\b[^\r\n]*\(codec h264\)/i', $encOut) || preg_match('/^\s*V\S*\s+h264\b/im', $encOut)),
            'aac' => (bool)preg_match('/^\s*A\S*\s+(?:aac|libfdk_aac)\b/im', $encOut),
            'hls' => (bool)preg_match('/^\s*E\s+hls\b/im', $muxOut),
            'subtitles' => (bool)preg_match('/^\s*[.A-Z]{3}\s+(?:subtitles|ass)\s+/m', $filtOut),
            'audioDecoders' => $audioDecoders,
        ];
        if ($selected === null) $selected = $caps;
        if ($caps['h264'] && $caps['aac'] && $caps['hls']) {
            $selected = $caps;
            $fallback = $caps;
            break;
        }
        if ($fallback === null) $fallback = $caps;
    }
    if ($selected === null) {
        $selected = [
            'available' => false,
            'bin' => '',
            'basename' => '',
            'version' => '',
            'h264' => false,
            'aac' => false,
            'hls' => false,
            'subtitles' => false,
            'audioDecoders' => [],
        ];
    }
    try {
        $dir = dirname($cacheFile);
        if (!is_dir($dir)) @mkdir($dir, 0775, true);
        if (is_dir($dir) && is_writable($dir)) {
            @file_put_contents($cacheFile, json_encode(['v' => 2, 'ts' => time(), 'configured' => $configured, 'result' => $selected], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), LOCK_EX);
        }
    } catch (Throwable $e) {
        // ignore cache write failure
    }
    return $selected;
}

function playback_probe_capabilities_summary(array $caps): array
{
    return [
        'probe' => 'ffmpeg',
        'ffmpegBasename' => (string)($caps['basename'] ?? ''),
        'supportsTextSubtitleBurnIn' => !empty($caps['subtitles']),
    ];
}

function playback_temp_root(): string
{
    return data_dir() . '/playback';
}

function playback_sessions_root(): string
{
    return playback_temp_root() . '/sessions';
}

function playback_ensure_dirs(): bool
{
    $root = playback_sessions_root();
    if (!is_dir($root)) @mkdir($root, 0775, true);
    return is_dir($root) && is_writable($root);
}

function playback_valid_session_id(string $sid): bool
{
    return preg_match('/^[a-f0-9]{32}$/', $sid) === 1;
}

function playback_session_dir(string $sid): string
{
    return playback_sessions_root() . '/' . $sid;
}

function playback_write_json(string $file, array $data): bool
{
    $tmp = $file . '.tmp.' . bin2hex(random_bytes(3));
    $raw = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
    if ($raw === false) return false;
    if (@file_put_contents($tmp, $raw, LOCK_EX) === false) return false;
    if (!@rename($tmp, $file)) {
        @unlink($tmp);
        return false;
    }
    return true;
}

function playback_read_json_file(string $file): ?array
{
    if (!is_file($file)) return null;
    $raw = @file_get_contents($file);
    if (!is_string($raw) || $raw === '') return null;
    $data = json_decode($raw, true);
    return is_array($data) ? $data : null;
}

function playback_read_session(string $dir): ?array
{
    return playback_read_json_file($dir . '/session.json');
}

function playback_read_state(string $dir): ?array
{
    return playback_read_json_file($dir . '/state.json');
}

function playback_touch_access(string $dir): void
{
    try {
        $file = $dir . '/access';
        if (!is_file($file)) @file_put_contents($file, '');
        @touch($file, time());
    } catch (Throwable $e) {
        // ignore
    }
}

function playback_pid_alive(int $pid): bool
{
    if ($pid <= 0) return false;
    if (is_dir('/proc')) {
        return is_dir('/proc/' . $pid);
    }
    // Windows / 其他平台无法廉价判断时保守视为存活
    return DIRECTORY_SEPARATOR !== '\\';
}

function playback_kill_pid(int $pid): void
{
    if ($pid <= 0) return;
    if (DIRECTORY_SEPARATOR === '\\') {
        @exec('taskkill /PID ' . $pid . ' /T /F 2>NUL');
    } else {
        @exec('kill -TERM ' . $pid . ' 2>/dev/null');
    }
}

function playback_dir_bytes(string $dir): int
{
    $total = 0;
    if (!is_dir($dir)) return 0;
    $items = @scandir($dir);
    if (!is_array($items)) return 0;
    foreach ($items as $it) {
        if ($it === '.' || $it === '..') continue;
        $p = $dir . DIRECTORY_SEPARATOR . $it;
        if (is_link($p)) continue;
        if (is_file($p)) {
            $sz = @filesize($p);
            if ($sz !== false) $total += (int)$sz;
        }
    }
    return $total;
}

/** 安全递归删除会话目录（只允许位于 playback/sessions 下） */
function playback_remove_dir(string $dir): bool
{
    $root = realpath(playback_sessions_root());
    $real = realpath($dir);
    if ($root === false || $real === false) {
        if (is_dir($dir)) {
            // 会话目录可能已被删除或不可 realpath
        }
        return false;
    }
    $rootNorm = rtrim(str_replace('\\', '/', $root), '/');
    $realNorm = rtrim(str_replace('\\', '/', $real), '/');
    if ($realNorm === $rootNorm || strpos($realNorm, $rootNorm . '/') !== 0) return false;
    $walk = function (string $path) use (&$walk): void {
        if (is_link($path)) {
            @unlink($path);
            return;
        }
        if (is_dir($path)) {
            $items = @scandir($path);
            if (is_array($items)) {
                foreach ($items as $it) {
                    if ($it === '.' || $it === '..') continue;
                    $walk($path . DIRECTORY_SEPARATOR . $it);
                }
            }
            @rmdir($path);
            return;
        }
        @unlink($path);
    };
    $walk($real);
    return !is_dir($real);
}

function playback_stop_session_dir(string $dir, bool $kill = true): bool
{
    $session = playback_read_session($dir);
    $state = playback_read_state($dir);
    if ($kill) {
        $ff = $state && !empty($state['ffmpegPid']) ? (int)$state['ffmpegPid'] : 0;
        $wp = $state && !empty($state['pid']) ? (int)$state['pid'] : 0;
        if ($ff > 0 && playback_pid_alive($ff)) playback_kill_pid($ff);
        if ($wp > 0 && playback_pid_alive($wp)) playback_kill_pid($wp);
    }
    if (is_dir($dir)) {
        try {
            playback_remove_dir($dir);
        } catch (Throwable $e) {
            // ignore
        }
    }
    if (is_dir($dir)) {
        // Windows 下进程刚退出时文件可能短暂占用，稍后重试一次
        usleep(150000);
        @playback_remove_dir($dir);
    }
    return !is_dir($dir);
}

function playback_sanitize_error(string $text): string
{
    $out = trim($text);
    if ($out === '') return '';
    $needles = [data_dir(), playback_temp_root(), $GLOBALS['mm_playback_last_session_dir'] ?? ''];
    foreach (media_roots() as $r) $needles[] = $r;
    foreach ($needles as $n) {
        if (is_string($n) && $n !== '') {
            $out = str_replace([$n, str_replace('\\', '/', $n), str_replace('/', '\\', $n)], '[path]', $out);
        }
    }
    // 移除常见绝对路径片段
    $out = preg_replace('#(?:[A-Za-z]:\\\\|/)[^\s:：|]+#', '[path]', $out);
    $out = trim((string)$out);
    if (mb_strlen($out) > 240) $out = mb_substr($out, 0, 240) . '…';
    return $out;
}

/**
 * 清理过期/空闲/孤儿会话与超限临时分片。
 * @return array{removed:string[],activeSessions:int,activeTranscodes:int,tempBytes:int}
 */
function playback_cleanup_sessions(): array
{
    $limits = playback_limits();
    $root = playback_sessions_root();
    $removed = [];
    $activeSessions = 0;
    $activeTranscodes = 0;
    $tempBytes = 0;
    if (!is_dir($root)) {
        return ['removed' => [], 'activeSessions' => 0, 'activeTranscodes' => 0, 'tempBytes' => 0];
    }
    $items = @scandir($root);
    if (!is_array($items)) $items = [];
    $dirs = [];
    foreach ($items as $it) {
        if ($it === '.' || $it === '..') continue;
        if (!playback_valid_session_id($it)) continue;
        $dir = $root . DIRECTORY_SEPARATOR . $it;
        if (!is_dir($dir)) continue;
        $session = playback_read_session($dir);
        $state = playback_read_state($dir);
        $now = time();
        $accessFile = $dir . '/access';
        $lastAccess = is_file($accessFile) ? (int)@filemtime($accessFile) : (is_dir($dir) ? (int)@filemtime($dir) : $now);
        if (!$session) {
            $age = $now - (is_dir($dir) ? (int)@filemtime($dir) : $now);
            if ($age > 30) {
                playback_stop_session_dir($dir, true);
                $removed[] = $it;
                continue;
            }
        }
        $expired = false;
        $reason = '';
        if ($session) {
            $expiresAt = !empty($session['expiresAt']) ? strtotime((string)$session['expiresAt']) : false;
            $idle = isset($session['idleTimeout']) ? (int)$session['idleTimeout'] : $limits['idleSeconds'];
            if ($idle < 2) $idle = 2;
            if ($expiresAt !== false && $expiresAt <= $now) {
                $expired = true;
                $reason = 'session_expired';
            } elseif (($now - $lastAccess) > $idle) {
                $expired = true;
                $reason = 'session_expired';
            } elseif (($session['mode'] ?? 'direct') !== 'direct') {
                $status = $state['status'] ?? '';
                if (!in_array($status, ['exited', 'failed', 'stopped'], true)) {
                    $workerAlive = !empty($state['pid']) && playback_pid_alive((int)$state['pid']);
                    if (!$state || !$workerAlive) {
                        $created = !empty($session['createdAt']) ? (int)strtotime((string)$session['createdAt']) : $now;
                        if (($now - $created) > 5) {
                            $expired = true;
                            $reason = 'orphan';
                        }
                    }
                }
            }
        }
        if ($expired) {
            playback_stop_session_dir($dir, true);
            $removed[] = $it;
            continue;
        }
        $bytes = playback_dir_bytes($dir);
        $tempBytes += $bytes;
        $activeSessions++;
        if ($session && ($session['mode'] ?? '') !== 'direct') {
            $activeTranscodes++;
        }
        $dirs[] = ['dir' => $dir, 'sid' => $it, 'access' => $lastAccess, 'bytes' => $bytes, 'session' => $session];
    }
    // 全局临时分片总量上限：从最久未访问的会话开始回收
    if ($tempBytes > $limits['globalTempBytes'] && count($dirs) > 0) {
        usort($dirs, static fn($a, $b) => $a['access'] <=> $b['access']);
        foreach ($dirs as $d) {
            if ($tempBytes <= $limits['globalTempBytes']) break;
            if ($d['session'] && ($d['session']['mode'] ?? '') === 'direct') {
                // 直连不占分片，仅删元数据意义不大；仍可回收
            }
            playback_stop_session_dir($d['dir'], true);
            $removed[] = $d['sid'];
            $tempBytes -= $d['bytes'];
            $activeSessions = max(0, $activeSessions - 1);
            if ($d['session'] && ($d['session']['mode'] ?? '') !== 'direct') $activeTranscodes = max(0, $activeTranscodes - 1);
        }
    }
    return [
        'removed' => $removed,
        'activeSessions' => $activeSessions,
        'activeTranscodes' => $activeTranscodes,
        'tempBytes' => max(0, $tempBytes),
    ];
}

function playback_media_roots_for_path(string $kind): array
{
    $roots = [];
    if ($kind === 'movie') {
        $r = media_root_for_kind('movie');
        if ($r !== '') $roots[] = $r;
    } elseif ($kind === 'tv') {
        $r = media_root_for_kind('tv');
        if ($r !== '') $roots[] = $r;
    }
    return $roots;
}

function playback_video_mime(string $ext): string
{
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
    $e = strtolower($ext);
    return $types[$e] ?? 'application/octet-stream';
}

function playback_is_h264(string $codec): bool
{
    return in_array(strtolower(trim($codec)), ['h264', 'avc', 'avc1', 'x264'], true);
}

function playback_is_8bit_video(array $video): bool
{
    $bit = isset($video['bitDepth']) && $video['bitDepth'] !== null ? (int)$video['bitDepth'] : 8;
    if ($bit > 8) return false;
    $pix = strtolower((string)($video['pixFmt'] ?? ''));
    if ($pix !== '' && preg_match('/(?:10|12|16)(?:le|be)?$|p0(?:10|12|16)/', $pix)) return false;
    $profile = strtolower((string)($video['profile'] ?? ''));
    if (strpos($profile, 'main 10') !== false || strpos($profile, 'main10') !== false) return false;
    return true;
}

function playback_resolve_media_target(array $body): array
{
    $db = app_db();
    if (!$db) return ['ok' => false, 'status' => 200, 'code' => 'not_initialized', 'error' => '数据库尚未初始化'];
    $episodeId = isset($body['episodeId']) ? trim((string)$body['episodeId']) : '';
    $itemId = isset($body['itemId']) ? trim((string)$body['itemId']) : '';
    $id = isset($body['id']) ? trim((string)$body['id']) : '';
    if ($episodeId === '' && $itemId === '' && $id !== '') {
        if (strpos($id, 'ep_') === 0) $episodeId = $id;
        else $itemId = $id;
    }
    if ($episodeId !== '') {
        if (!preg_match('/^[A-Za-z0-9_.-]{1,120}$/', $episodeId)) return ['ok' => false, 'status' => 400, 'code' => 'bad_id', 'error' => '无效的单集 ID'];
        $stmt = $db->prepare(
            "SELECT e.id AS id, e.show_id, e.season, e.episode, e.title AS episode_title, e.video_path, s.title AS show_title
             FROM episodes e JOIN items s ON s.id = e.show_id
             WHERE e.id = ? AND s.type = 'tv' LIMIT 1"
        );
        $stmt->execute([$episodeId]);
        $row = $stmt->fetch();
        if (!$row) return ['ok' => false, 'status' => 404, 'code' => 'not_found', 'error' => '未找到单集'];
        $title = (string)$row['show_title'];
        if (!empty($row['season']) || !empty($row['episode'])) {
            $title .= ' S' . str_pad((string)(int)$row['season'], 2, '0', STR_PAD_LEFT) . 'E' . str_pad((string)(int)$row['episode'], 2, '0', STR_PAD_LEFT);
        }
        if (!empty($row['episode_title'])) $title .= ' · ' . (string)$row['episode_title'];
        return [
            'ok' => true,
            'mediaKind' => 'episode',
            'mediaId' => (string)$row['id'],
            'itemId' => (string)$row['show_id'],
            'episodeId' => (string)$row['id'],
            'title' => $title,
            'videoPath' => (string)($row['video_path'] ?? ''),
            'mediaType' => 'episode',
        ];
    }
    if ($itemId === '') return ['ok' => false, 'status' => 400, 'code' => 'bad_request', 'error' => '缺少 itemId 或 episodeId'];
    if (!preg_match('/^[A-Za-z0-9_.-]{1,120}$/', $itemId)) return ['ok' => false, 'status' => 400, 'code' => 'bad_id', 'error' => '无效的影片 ID'];
    $stmt = $db->prepare("SELECT id, title, video_path FROM items WHERE id = ? AND type = 'movie' LIMIT 1");
    $stmt->execute([$itemId]);
    $row = $stmt->fetch();
    if (!$row) return ['ok' => false, 'status' => 404, 'code' => 'not_found', 'error' => '未找到影片（电视剧请使用 episodeId）'];
    return [
        'ok' => true,
        'mediaKind' => 'movie',
        'mediaId' => (string)$row['id'],
        'itemId' => (string)$row['id'],
        'episodeId' => null,
        'title' => (string)$row['title'],
        'videoPath' => (string)($row['video_path'] ?? ''),
        'mediaType' => 'movie',
    ];
}

function playback_probe_media(string $mediaKind, string $mediaId, string $realPath, array $caps): array
{
    if (!empty($caps['available'])) {
        $ffmpegBin = (string)($caps['bin'] ?? '');
    } else {
        $ffmpegBin = '';
    }
    $payload = [
        'dataDir' => data_dir(),
        'mediaKind' => $mediaKind,
        'mediaId' => $mediaId,
        'filePath' => $realPath,
        'ffmpegBin' => $ffmpegBin,
        'force' => false,
    ];
    $res = engine_exec(['media-probe'], json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 45);
    if (!is_array($res) || empty($res['ok']) || empty($res['probe']) || !is_array($res['probe'])) {
        $code = isset($res['code']) && is_string($res['code']) && $res['code'] !== '' ? $res['code'] : 'probe_failed';
        if ($code === 'file_missing') return ['ok' => false, 'status' => 404, 'code' => 'file_missing', 'error' => '媒体文件不存在'];
        if (!$caps['available']) return ['ok' => false, 'status' => 503, 'code' => 'transcoder_unavailable', 'error' => 'FFmpeg 不可用，无法探测媒体'];
        return ['ok' => false, 'status' => 422, 'code' => 'unsupported_media', 'error' => '无法探测媒体信息'];
    }
    $probe = $res['probe'];
    if (!isset($probe['video']) || !is_array($probe['video'])) {
        return ['ok' => false, 'status' => 422, 'code' => 'unsupported_media', 'error' => '媒体文件不包含可播放的视频流'];
    }
    return ['ok' => true, 'probe' => $probe, 'cached' => !empty($res['cached'])];
}

function playback_audio_public(array $audioTracks): array
{
    $out = [];
    foreach ($audioTracks as $i => $a) {
        $out[] = [
            'index' => isset($a['index']) ? (int)$a['index'] : $i,
            'codec' => (string)($a['codec'] ?? ''),
            'profile' => isset($a['profile']) && $a['profile'] !== null ? (string)$a['profile'] : null,
            'channels' => isset($a['channels']) && $a['channels'] !== null ? (int)$a['channels'] : null,
            'channel_layout' => isset($a['channelLayout']) && $a['channelLayout'] !== null ? (string)$a['channelLayout'] : null,
            'language' => isset($a['language']) && $a['language'] !== null ? (string)$a['language'] : null,
            'title' => isset($a['title']) && $a['title'] !== null ? (string)$a['title'] : null,
            'default' => !empty($a['default']),
        ];
    }
    return $out;
}

function playback_subtitles_public(array $subtitles, bool $burnInAvailable): array
{
    $out = [];
    foreach ($subtitles as $s) {
        if (!is_array($s)) continue;
        $isImage = !empty($s['image']);
        $burnable = !$isImage && !empty($s['burnable']) && ($s['source'] ?? '') === 'external' && $burnInAvailable;
        $out[] = [
            'id' => (string)($s['id'] ?? ''),
            'source' => (string)($s['source'] ?? 'external'),
            'format' => (string)($s['format'] ?? ''),
            'language' => isset($s['language']) && $s['language'] !== null ? (string)$s['language'] : null,
            'title' => isset($s['title']) && $s['title'] !== null ? (string)$s['title'] : null,
            'image' => $isImage,
            'forced' => !empty($s['forced']),
            'default' => !empty($s['default']),
            'family' => $isImage ? 'image' : 'text',
            'burnable' => $burnable,
        ];
    }
    return $out;
}

/** 将外挂文本字幕统一转为 UTF-8（兼容常见 GBK/GB18030/UTF-16 BOM 字幕），便于 FFmpeg libass 烧录 */
function playback_normalize_subtitle_text(string $raw): string
{
    if ($raw === '') return '';
    if (substr($raw, 0, 3) === "\xEF\xBB\xBF") {
        $raw = substr($raw, 3);
    }
    $enc = null;
    if (substr($raw, 0, 2) === "\xFF\xFE") {
        $raw = substr($raw, 2);
        $enc = 'UTF-16LE';
    } elseif (substr($raw, 0, 2) === "\xFE\xFF") {
        $raw = substr($raw, 2);
        $enc = 'UTF-16BE';
    } elseif (function_exists('mb_check_encoding') && @mb_check_encoding($raw, 'UTF-8')) {
        return $raw;
    }
    if ($enc === null) {
        if (function_exists('mb_detect_encoding')) {
            $detected = @mb_detect_encoding($raw, ['GB18030', 'GBK', 'BIG-5', 'Windows-1252'], true);
            $enc = is_string($detected) && $detected !== '' ? $detected : 'GB18030';
        } else {
            $enc = 'GB18030';
        }
    }
    if (function_exists('mb_convert_encoding')) {
        $out = @mb_convert_encoding($raw, 'UTF-8', $enc);
        if (is_string($out) && $out !== '') return $out;
    }
    if (function_exists('iconv')) {
        foreach (array_unique([$enc, 'GB18030', 'CP936', 'BIG-5']) as $cand) {
            $out = @iconv($cand, 'UTF-8//IGNORE', $raw);
            if (is_string($out) && $out !== '') return $out;
        }
    }
    return $raw;
}

function playback_launch_worker(string $sessionDir, string $configFile): bool
{
    $node = node_bin();
    $engine = engine_file();
    if (!is_file($engine)) return false;
    $log = $sessionDir . '/worker.log';
    if (DIRECTORY_SEPARATOR === '\\') {
        $cmd = 'start "" /B ' . escapeshellarg($node) . ' ' . escapeshellarg($engine) . ' playback-worker ' . escapeshellarg($configFile) . ' >> ' . escapeshellarg($log) . ' 2>&1';
        $proc = @popen('cmd /c ' . $cmd, 'r');
        if (!is_resource($proc)) return false;
        @pclose($proc);
        return true;
    }
    $shellCmd = 'nohup ' . escapeshellarg($node) . ' ' . escapeshellarg($engine) . ' playback-worker ' . escapeshellarg($configFile)
        . ' >> ' . escapeshellarg($log) . ' 2>&1 &';
    $descriptors = [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']];
    $proc = @proc_open(['/bin/sh', '-c', $shellCmd], $descriptors, $pipes);
    if (!is_resource($proc)) return false;
    @proc_close($proc);
    return true;
}

function playback_build_start_error(int $status, string $code, string $message): array
{
    return ['ok' => false, 'httpStatus' => $status, 'code' => $code, 'error' => $message];
}

/** 启动播放会话：选择 direct / remux / transcode，返回客户端所需的公开信息 */
function playback_start_session(array $identity, array $body): array
{
    $limits = playback_limits();
    playback_cleanup_sessions();
    $target = playback_resolve_media_target($body);
    if (!$target['ok']) {
        return ['ok' => false, 'httpStatus' => $target['status'], 'code' => $target['code'], 'error' => $target['error']];
    }
    $videoPath = (string)$target['videoPath'];
    if ($videoPath === '') {
        return playback_build_start_error(404, 'file_missing', '媒体文件不存在');
    }
    $real = @realpath($videoPath);
    if ($real === false || !is_file($real) || !@is_readable($real) || !media_path_allowed($real)) {
        return playback_build_start_error(404, 'file_missing', '媒体文件不存在或不在允许的媒体目录内');
    }
    $caps = playback_ffmpeg_capabilities();
    $probeRes = playback_probe_media($target['mediaKind'], $target['mediaId'], $real, $caps);
    if (!$probeRes['ok']) {
        return ['ok' => false, 'httpStatus' => $probeRes['status'], 'code' => $probeRes['code'], 'error' => $probeRes['error']];
    }
    $probe = $probeRes['probe'];
    $video = is_array($probe['video'] ?? null) ? $probe['video'] : null;
    if (!$video) return playback_build_start_error(422, 'unsupported_media', '媒体文件不包含可播放的视频流');
    $durationMs = max(0, (int)($probe['durationMs'] ?? 0));
    $rawAudio = is_array($probe['audioTracks'] ?? null) ? $probe['audioTracks'] : [];
    $audioPublic = playback_audio_public($rawAudio);
    $rawSubs = is_array($probe['subtitles'] ?? null) ? $probe['subtitles'] : [];
    $hlsCapable = !empty($caps['available']) && !empty($caps['h264']) && !empty($caps['aac']) && !empty($caps['hls']);
    $burnInCapable = $hlsCapable && !empty($caps['subtitles']);

    // 起始位置
    $posRaw = array_key_exists('positionMs', $body) ? $body['positionMs'] : (array_key_exists('startMs', $body) ? $body['startMs'] : 0);
    if (!is_numeric($posRaw)) return playback_build_start_error(400, 'bad_position', 'positionMs 必须为非负整数');
    $positionMs = (int)$posRaw;
    if ($positionMs < 0) return playback_build_start_error(400, 'bad_position', 'positionMs 不能为负数');
    if ($durationMs > 0 && $positionMs > $durationMs + 1000) {
        return playback_build_start_error(400, 'bad_position', '起始位置超出媒体时长');
    }
    if ($durationMs > 0 && $positionMs >= $durationMs) {
        $positionMs = max(0, $durationMs - 500);
    }

    // 音轨（首版默认第一条）
    $audioCount = count($audioPublic);
    $selectedAudio = null;
    if ($audioCount > 0) {
        $audioRaw = $body['audioTrack'] ?? null;
        if ($audioRaw === null || $audioRaw === '') {
            $selectedAudio = 0;
        } else {
            if (!is_numeric($audioRaw)) return playback_build_start_error(400, 'invalid_audio_track', '音轨编号无效');
            $idx = (int)$audioRaw;
            if ($idx < 0 || $idx >= $audioCount) return playback_build_start_error(400, 'invalid_audio_track', '音轨不存在');
            $selectedAudio = $idx;
        }
    }
    // 字幕
    $selectedSub = null;
    $selectedSubRaw = $body['subtitleTrack'] ?? ($body['subtitle'] ?? null);
    if ($selectedSubRaw !== null && $selectedSubRaw !== '' && strtolower((string)$selectedSubRaw) !== 'none' && strtolower((string)$selectedSubRaw) !== 'off') {
        $found = null;
        foreach ($rawSubs as $s) {
            if (is_array($s) && (string)($s['id'] ?? '') === (string)$selectedSubRaw) {
                $found = $s;
                break;
            }
        }
        if (!$found) return playback_build_start_error(400, 'invalid_subtitle_track', '字幕轨不存在');
        if (!empty($found['image'])) {
            return playback_build_start_error(422, 'subtitle_unsupported', '图片字幕不支持服务端烧录');
        }
        if (($found['source'] ?? 'external') !== 'external' || empty($found['burnable'])) {
            return playback_build_start_error(422, 'subtitle_unsupported', '当前不支持该字幕轨的服务端烧录');
        }
        if (!$burnInCapable) {
            return playback_build_start_error(422, 'subtitle_unsupported', '当前 FFmpeg 缺少字幕烧录滤镜，首版仅返回字幕轨列表，不支持服务端字幕烧录');
        }
        $selectedSub = $found;
    }

    $ext = strtolower(pathinfo($real, PATHINFO_EXTENSION));
    $videoOkForDirect = playback_is_h264((string)($video['codec'] ?? '')) && playback_is_8bit_video($video);
    $containerOk = in_array($ext, ['mp4', 'm4v', 'mov'], true);
    $audioOkDirect = true;
    if ($selectedAudio !== null) {
        $a = $rawAudio[$selectedAudio] ?? null;
        if ($a) {
            $acodec = strtolower((string)($a['codec'] ?? ''));
            $ach = isset($a['channels']) && $a['channels'] !== null ? (int)$a['channels'] : 2;
            $aprofile = strtolower((string)($a['profile'] ?? ''));
            $audioOkDirect = $acodec === 'aac' && $ach <= 2 && (strpos($aprofile, 'he') === false);
            if ($aprofile !== '' && $aprofile !== 'lc' && $aprofile !== 'low') {
                // 未知/HE-AAC 等 profile 不走直连，交给 remux/transcode 统一转 AAC-LC
                $audioOkDirect = false;
            }
        }
        if ($selectedAudio !== 0) $audioOkDirect = false;
    }
    $directCapable = $containerOk && $videoOkForDirect && $audioOkDirect;

    $mode = '';
    if ($selectedSub !== null) {
        $mode = 'transcode';
    } elseif ($directCapable) {
        $mode = 'direct';
    } elseif ($videoOkForDirect) {
        $mode = 'remux';
    } else {
        $mode = 'transcode';
    }
    if ($mode !== 'direct' && !$hlsCapable) {
        return playback_build_start_error(503, 'transcoder_unavailable', '当前 FFmpeg 缺少 H.264/AAC/HLS 转码能力');
    }
    if ($mode === 'transcode' && $selectedSub !== null && !$burnInCapable) {
        return playback_build_start_error(422, 'subtitle_unsupported', '当前 FFmpeg 缺少字幕烧录滤镜');
    }
    // HLS 模式需要解码所选音轨；若本机 FFmpeg 缺少该音频解码器，明确返回不支持
    if ($mode !== 'direct' && $selectedAudio !== null && isset($rawAudio[$selectedAudio])) {
        $ac = strtolower((string)($rawAudio[$selectedAudio]['codec'] ?? ''));
        $alias = ['dts' => 'dca', 'ac3' => 'ac3', 'eac3' => 'eac3', 'truehd' => 'truehd', 'aac' => 'aac', 'flac' => 'flac', 'mp3' => 'mp3', 'opus' => 'opus', 'vorbis' => 'vorbis'];
        $need = $alias[$ac] ?? $ac;
        $decs = isset($caps['audioDecoders']) && is_array($caps['audioDecoders']) ? $caps['audioDecoders'] : [];
        if ($need !== '' && count($decs) > 0 && !in_array($need, $decs, true)) {
            return playback_build_start_error(422, 'unsupported_media', '当前 FFmpeg 不支持该音频编码：' . $ac . '（请选择其他音轨或使用直连兼容文件）');
        }
    }

    // 并发上限：remux/transcode 会话计入并发
    if ($mode !== 'direct') {
        $usage = playback_cleanup_sessions();
        if ($usage['activeTranscodes'] >= $limits['maxConcurrent']) {
            return playback_build_start_error(409, 'playback_busy', '当前转码/转封装会话已达上限，请稍后再试');
        }
    }

    // 字幕文件路径校验（仅完整转码烧录时使用）
    $subtitleCopyFile = null;
    if ($selectedSub !== null) {
        $subName = basename((string)($selectedSub['fileName'] ?? ''));
        $subPath = $subName !== '' ? dirname($real) . DIRECTORY_SEPARATOR . $subName : '';
        $subReal = $subPath !== '' ? @realpath($subPath) : false;
        if ($subReal === false || !is_file($subReal) || !media_path_allowed($subReal) || dirname($subReal) !== dirname($real)) {
            return playback_build_start_error(404, 'subtitle_file_missing', '字幕文件不存在');
        }
        $subtitleCopyFile = ['src' => $subReal, 'name' => $subName, 'ext' => strtolower(pathinfo($subName, PATHINFO_EXTENSION))];
    }

    $ttl = $limits['sessionTtl'];
    $idle = $limits['idleSeconds'];
    if (isset($body['idleSeconds']) && is_numeric($body['idleSeconds'])) {
        $idle = (int)$body['idleSeconds'];
        if ($idle < 2) $idle = 2;
        if ($idle > 3600) $idle = 3600;
    }
    if (isset($body['ttlSeconds']) && is_numeric($body['ttlSeconds'])) {
        $ttl = (int)$body['ttlSeconds'];
        if ($ttl < 10) $ttl = 10;
        if ($ttl > 43200) $ttl = 43200;
    }
    if (!playback_ensure_dirs()) {
        return playback_build_start_error(503, 'transcoder_unavailable', '播放临时目录不可写');
    }
    $sid = bin2hex(random_bytes(16));
    $sessionDir = playback_session_dir($sid);
    if (!@mkdir($sessionDir, 0775, true)) {
        return playback_build_start_error(503, 'transcoder_unavailable', '无法创建播放会话目录');
    }
    $now = time();
    $createdAt = gmdate('c', $now);
    $expiresAt = gmdate('c', $now + $ttl);
    $subtitleDelivery = $selectedSub !== null ? 'burn-in' : 'none';
    $session = [
        'sessionId' => $sid,
        'userId' => (int)$identity['user_id'],
        'keyId' => (int)$identity['key_id'],
        'username' => (string)$identity['username'],
        'mediaKind' => $target['mediaKind'],
        'mediaId' => $target['mediaId'],
        'itemId' => $target['itemId'],
        'episodeId' => $target['episodeId'],
        'title' => $target['title'],
        'mediaType' => $target['mediaType'],
        'mode' => $mode,
        'startMs' => $positionMs,
        'durationMs' => $durationMs,
        'createdAt' => $createdAt,
        'expiresAt' => $expiresAt,
        'idleTimeout' => $idle,
        'sourcePath' => $real,
        'ext' => $ext,
        'mime' => playback_video_mime($ext),
        'audioTracks' => $audioPublic,
        'selectedAudioTrack' => $selectedAudio,
        'subtitles' => playback_subtitles_public($rawSubs, $burnInCapable),
        'selectedSubtitleTrack' => $selectedSub ? (string)$selectedSub['id'] : null,
        'subtitleDelivery' => $subtitleDelivery,
        'segmentSeconds' => $limits['segmentSeconds'],
        'hlsSegmentType' => 'mpegts',
    ];
    if (!playback_write_json($sessionDir . '/session.json', $session)) {
        playback_stop_session_dir($sessionDir, false);
        return playback_build_start_error(503, 'transcoder_unavailable', '无法写入播放会话');
    }
    playback_touch_access($sessionDir);

    $streamUrl = null;
    $hlsUrl = null;
    if ($mode !== 'direct') {
        $workerCfg = [
            'sessionId' => $sid,
            'sessionDir' => $sessionDir,
            'inputPath' => $real,
            'mode' => $mode,
            'startMs' => $positionMs,
            'durationMs' => $durationMs,
            'ffmpegBin' => (string)$caps['bin'],
            'maxHeight' => $limits['maxHeight'],
            'segmentSeconds' => $limits['segmentSeconds'],
            'audioIndex' => $selectedAudio,
            'hasAudio' => $selectedAudio !== null && isset($rawAudio[$selectedAudio]),
            'subtitleFile' => null,
            'subtitleFormat' => null,
            'videoBitrate' => $limits['videoBitrate'],
            'audioBitrate' => $limits['audioBitrate'],
            'maxTempBytes' => $limits['maxTempBytes'],
            'idleTimeoutSec' => $idle,
            'ttlSec' => $ttl,
            'createdAtMs' => $now * 1000,
        ];
        if ($subtitleCopyFile !== null) {
            $safeExt = preg_replace('/[^a-z0-9]/', '', $subtitleCopyFile['ext']);
            if ($safeExt === '') $safeExt = 'srt';
            $destName = 'subtitle.' . $safeExt;
            $rawSub = @file_get_contents($subtitleCopyFile['src']);
            if (!is_string($rawSub)) {
                playback_stop_session_dir($sessionDir, false);
                return playback_build_start_error(404, 'subtitle_file_missing', '无法读取字幕文件');
            }
            $utf8Sub = playback_normalize_subtitle_text($rawSub);
            if (@file_put_contents($sessionDir . '/' . $destName, $utf8Sub, LOCK_EX) === false) {
                playback_stop_session_dir($sessionDir, false);
                return playback_build_start_error(404, 'subtitle_file_missing', '无法写入字幕文件');
            }
            $workerCfg['subtitleFile'] = $destName;
            $workerCfg['subtitleFormat'] = $safeExt;
        }
        if (!playback_write_json($sessionDir . '/config.json', $workerCfg)) {
            playback_stop_session_dir($sessionDir, false);
            return playback_build_start_error(503, 'transcoder_unavailable', '无法写入播放工作配置');
        }
        if (!playback_launch_worker($sessionDir, $sessionDir . '/config.json')) {
            playback_stop_session_dir($sessionDir, false);
            return playback_build_start_error(503, 'transcoder_unavailable', '播放工作进程启动失败');
        }
        $hlsUrl = 'api/playback.php?action=hls&sessionId=' . $sid . '&file=index.m3u8';
    } else {
        $streamUrl = 'api/playback.php?action=stream&sessionId=' . $sid;
    }

    $videoPublic = [
        'codec' => (string)($video['codec'] ?? ''),
        'profile' => isset($video['profile']) && $video['profile'] !== null ? (string)$video['profile'] : null,
        'level' => isset($video['level']) && $video['level'] !== null ? (float)$video['level'] : null,
        'pixFmt' => isset($video['pixFmt']) && $video['pixFmt'] !== null ? (string)$video['pixFmt'] : null,
        'bitDepth' => isset($video['bitDepth']) && $video['bitDepth'] !== null ? (int)$video['bitDepth'] : null,
        'width' => isset($video['width']) && $video['width'] !== null ? (int)$video['width'] : null,
        'height' => isset($video['height']) && $video['height'] !== null ? (int)$video['height'] : null,
        'hdr' => !empty($video['hdr']),
        'hdrType' => isset($video['hdrType']) && $video['hdrType'] !== null ? (string)$video['hdrType'] : null,
    ];
    $res = [
        'ok' => true,
        'sessionId' => $sid,
        'mode' => $mode,
        'mediaType' => $target['mediaType'],
        'mediaId' => $target['mediaId'],
        'title' => $target['title'],
        'durationMs' => $durationMs,
        'positionMs' => $positionMs,
        'requestedPositionMs' => (int)$posRaw,
        'expiresAt' => $expiresAt,
        'idleTimeoutSeconds' => $idle,
        'streamUrl' => $streamUrl,
        'hlsUrl' => $hlsUrl,
        'urls' => array_filter([
            'stream' => $streamUrl,
            'hls' => $hlsUrl,
            'playlist' => $hlsUrl,
            'stop' => 'api/playback.php?action=stop',
        ], static fn($v) => $v !== null),
        'media' => [
            'title' => $target['title'],
            'container' => (string)($probe['container'] ?? ''),
            'video' => $videoPublic,
            'bitrate' => isset($probe['bitrate']) ? (int)$probe['bitrate'] : null,
        ],
        'audioTracks' => $audioPublic,
        'selectedAudioTrack' => $selectedAudio,
        'subtitles' => $session['subtitles'],
        'selectedSubtitleTrack' => $session['selectedSubtitleTrack'],
        'subtitleDelivery' => $subtitleDelivery,
        'hls' => $mode === 'direct' ? null : [
            'segmentType' => 'mpegts',
            'segmentSeconds' => $limits['segmentSeconds'],
            'playlistUrl' => $hlsUrl,
            'relativeSegmentUrls' => true,
        ],
        'plan' => [
            'video' => $mode === 'remux' ? 'copy' : ($mode === 'direct' ? 'passthrough' : 'encode'),
            'videoCodec' => $mode === 'transcode' ? 'h264' : (string)($video['codec'] ?? ''),
            'pixelFormat' => $mode === 'transcode' ? 'yuv420p' : (string)($video['pixFmt'] ?? ''),
            'audio' => $selectedAudio === null ? 'none' : ($mode === 'direct' ? 'passthrough' : 'aac_low_stereo'),
        ],
    ];
    return $res;
}

function playback_find_owned_session(array $identity, string $sid): array
{
    if (!playback_valid_session_id($sid)) {
        return ['ok' => false, 'httpStatus' => 404, 'code' => 'session_expired', 'error' => '播放会话不存在或已过期'];
    }
    $dir = playback_session_dir($sid);
    if (!is_dir($dir)) return ['ok' => false, 'httpStatus' => 404, 'code' => 'session_expired', 'error' => '播放会话不存在或已过期'];
    $session = playback_read_session($dir);
    if (!$session) return ['ok' => false, 'httpStatus' => 404, 'code' => 'session_expired', 'error' => '播放会话不存在或已过期'];
    if ((int)($session['userId'] ?? -1) !== (int)$identity['user_id']) {
        return ['ok' => false, 'httpStatus' => 404, 'code' => 'session_expired', 'error' => '播放会话不存在或已过期'];
    }
    $now = time();
    $expiresAt = !empty($session['expiresAt']) ? strtotime((string)$session['expiresAt']) : false;
    $accessFile = $dir . '/access';
    $lastAccess = is_file($accessFile) ? (int)@filemtime($accessFile) : (int)@filemtime($dir);
    $idle = isset($session['idleTimeout']) ? (int)$session['idleTimeout'] : playback_limits()['idleSeconds'];
    if (($expiresAt !== false && $expiresAt <= $now) || ($now - $lastAccess) > $idle) {
        playback_stop_session_dir($dir, true);
        return ['ok' => false, 'httpStatus' => 410, 'code' => 'session_expired', 'error' => '播放会话已过期'];
    }
    return ['ok' => true, 'dir' => $dir, 'session' => $session];
}

function playback_stream_direct(array $identity, string $sid, string $method, string $rangeHeader): void
{
    $found = playback_find_owned_session($identity, $sid);
    if (!$found['ok']) {
        json_error($found['error'], $found['httpStatus'], $found['code']);
    }
    $dir = $found['dir'];
    $session = $found['session'];
    if (($session['mode'] ?? '') !== 'direct') {
        json_error('该会话不是直连模式', 409, 'invalid_mode');
    }
    $path = (string)($session['sourcePath'] ?? '');
    $real = $path !== '' ? @realpath($path) : false;
    if ($real === false || !is_file($real) || !@is_readable($real) || !media_path_allowed($real)) {
        playback_stop_session_dir($dir, false);
        json_error('媒体文件不存在', 404, 'file_missing');
    }
    $size = @filesize($real);
    if ($size === false || $size <= 0) {
        json_error('媒体文件不可用', 404, 'file_missing');
    }
    if (session_status() === PHP_SESSION_ACTIVE) {
        session_write_close();
    }
    @set_time_limit(0);
    $start = 0;
    $end = $size - 1;
    $range = trim($rangeHeader);
    $status = 200;
    if ($range !== '') {
        if (!preg_match('/^bytes=(\d*)-(\d*)$/i', $range, $m)) {
            header('Content-Range: bytes */' . $size);
            json_error('Range 不合法', 416, 'range_not_satisfiable');
        }
        if ($m[1] === '' && $m[2] === '') {
            header('Content-Range: bytes */' . $size);
            json_error('Range 不合法', 416, 'range_not_satisfiable');
        }
        if ($m[1] === '' && $m[2] !== '') {
            $suffix = (int)$m[2];
            if ($suffix <= 0) {
                header('Content-Range: bytes */' . $size);
                json_error('Range 不合法', 416, 'range_not_satisfiable');
            }
            $start = max(0, $size - $suffix);
        } else {
            $start = (int)$m[1];
            if ($m[2] !== '') $end = min((int)$m[2], $size - 1);
        }
        if ($start < 0 || $start > $end || $start >= $size) {
            header('Content-Range: bytes */' . $size);
            json_error('Range 超出范围', 416, 'range_not_satisfiable');
        }
        $status = 206;
    }
    $mime = playback_video_mime((string)($session['ext'] ?? pathinfo($real, PATHINFO_EXTENSION)));
    $mtime = @filemtime($real);
    while (ob_get_level() > 0) @ob_end_clean();
    http_response_code($status);
    header('Content-Type: ' . $mime);
    header('Accept-Ranges: bytes');
    header('Content-Length: ' . ($end - $start + 1));
    if ($status === 206) header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
    header('Cache-Control: private, no-store');
    header('X-Content-Type-Options: nosniff');
    if ($mtime !== false) header('Last-Modified: ' . gmdate('D, d M Y H:i:s', $mtime) . ' GMT');
    playback_touch_access($dir);
    if ($method === 'HEAD') {
        exit;
    }
    $fp = @fopen($real, 'rb');
    if ($fp === false) {
        http_response_code(500);
        exit;
    }
    @fseek($fp, $start);
    $remaining = $end - $start + 1;
    $lastTouch = time();
    while ($remaining > 0 && !feof($fp)) {
        $chunk = @fread($fp, (int)min(65536, $remaining));
        if ($chunk === false || $chunk === '') break;
        echo $chunk;
        $remaining -= strlen($chunk);
        @flush();
        if ((time() - $lastTouch) >= 2) {
            playback_touch_access($dir);
            $lastTouch = time();
        }
        if (connection_aborted()) break;
    }
    @fclose($fp);
    exit;
}

function playback_serve_hls(array $identity, string $sid, string $file, string $method): void
{
    $found = playback_find_owned_session($identity, $sid);
    if (!$found['ok']) {
        json_error($found['error'], $found['httpStatus'], $found['code']);
    }
    $dir = $found['dir'];
    $session = $found['session'];
    if (($session['mode'] ?? '') === 'direct') {
        json_error('该会话不是 HLS 模式', 409, 'invalid_mode');
    }
    $file = trim($file);
    if ($file === '') $file = 'index.m3u8';
    if ($file !== 'index.m3u8' && !preg_match('/^seg_\d{5}\.ts$/', $file)) {
        json_error('文件不存在', 404, 'file_not_found');
    }
    playback_touch_access($dir);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    @set_time_limit(0);
    $target = $dir . DIRECTORY_SEPARATOR . $file;
    if ($file === 'index.m3u8') {
        $deadline = microtime(true) + 12.0;
        while (!is_file($target) || filesize($target) < 10) {
            $state = playback_read_state($dir);
            $status = is_array($state) ? (string)($state['status'] ?? '') : '';
            if ($status === 'failed' || $status === 'stopped') {
                $code = (string)($state['errorCode'] ?? 'transcoder_failed');
                if (!in_array($code, ['transcoder_unavailable', 'temp_limit_exceeded', 'session_expired'], true)) $code = 'transcoder_failed';
                $msg = playback_sanitize_error((string)($state['error'] ?? '播放转码失败'));
                json_error($msg !== '' ? $msg : '播放转码失败', 503, $code);
            }
            if (!is_dir($dir)) {
                json_error('播放会话已过期', 410, 'session_expired');
            }
            if (microtime(true) >= $deadline) {
                if (is_file($target) && filesize($target) >= 10) break;
                json_error('播放列表尚未就绪', 503, 'transcoder_starting');
            }
            usleep(200000);
        }
        $raw = @file_get_contents($target);
        if (!is_string($raw) || strpos($raw, '#EXTM3U') === false) {
            json_error('播放列表不可用', 503, 'transcoder_starting');
        }
        $lines = preg_split('/\r?\n/', $raw);
        $out = [];
        foreach ($lines as $line) {
            $trim = trim($line);
            if ($trim === '') continue;
            if ($trim[0] === '#') {
                $out[] = $trim;
                continue;
            }
            // 播放列表内一律使用相对文件名（仅分片 basename）
            $name = basename(parse_url($trim, PHP_URL_PATH) ?: $trim);
            if (!preg_match('/^seg_\d{5}\.ts$/', $name)) continue;
            $out[] = $name;
        }
        $body = implode("\n", $out) . "\n";
        while (ob_get_level() > 0) @ob_end_clean();
        http_response_code(200);
        header('Content-Type: application/vnd.apple.mpegurl');
        header('Cache-Control: private, no-store');
        header('X-Content-Type-Options: nosniff');
        header('Content-Length: ' . strlen($body));
        if ($method === 'HEAD') exit;
        echo $body;
        exit;
    }
    $realDir = realpath($dir);
    $realFile = realpath($target);
    if ($realDir === false || $realFile === false || !is_file($realFile)) {
        json_error('分片尚不可用', 404, 'file_not_found');
    }
    $dirNorm = rtrim(str_replace('\\', '/', $realDir), '/');
    $fileNorm = str_replace('\\', '/', $realFile);
    if (strpos($fileNorm, $dirNorm . '/') !== 0) {
        json_error('文件不存在', 404, 'file_not_found');
    }
    $size = @filesize($realFile);
    if ($size === false || $size <= 0) {
        json_error('分片尚不可用', 404, 'file_not_found');
    }
    while (ob_get_level() > 0) @ob_end_clean();
    http_response_code(200);
    header('Content-Type: video/mp2t');
    header('Content-Length: ' . $size);
    header('Accept-Ranges: none');
    header('Cache-Control: private, max-age=60');
    header('X-Content-Type-Options: nosniff');
    if ($method === 'HEAD') exit;
    @readfile($realFile);
    exit;
}

function playback_stop_session(array $identity, string $sid): array
{
    if (!playback_valid_session_id($sid)) {
        return ['ok' => true, 'sessionId' => $sid, 'stopped' => false];
    }
    $dir = playback_session_dir($sid);
    if (!is_dir($dir)) {
        return ['ok' => true, 'sessionId' => $sid, 'stopped' => false];
    }
    $session = playback_read_session($dir);
    if ($session && (int)($session['userId'] ?? -1) !== (int)$identity['user_id']) {
        return ['ok' => false, 'httpStatus' => 404, 'code' => 'session_expired', 'error' => '播放会话不存在或已过期'];
    }
    playback_stop_session_dir($dir, true);
    return ['ok' => true, 'sessionId' => $sid, 'stopped' => !is_dir($dir)];
}

function playback_session_status(array $identity, string $sid): array
{
    $found = playback_find_owned_session($identity, $sid);
    if (!$found['ok']) {
        return ['ok' => false, 'httpStatus' => $found['httpStatus'], 'code' => $found['code'], 'error' => $found['error']];
    }
    $dir = $found['dir'];
    $session = $found['session'];
    $state = playback_read_state($dir);
    $playlistExists = is_file($dir . '/index.m3u8');
    $segmentCount = 0;
    if (is_dir($dir)) {
        foreach (@scandir($dir) ?: [] as $it) {
            if (preg_match('/^seg_\d{5}\.ts$/', $it)) $segmentCount++;
        }
    }
    $output = null;
    if (is_array($state) && isset($state['output']) && is_array($state['output'])) {
        $output = $state['output'];
    }
    $err = is_array($state) && !empty($state['error']) ? playback_sanitize_error((string)$state['error']) : null;
    return [
        'ok' => true,
        'sessionId' => $sid,
        'mode' => (string)$session['mode'],
        'status' => is_array($state) ? (string)($state['status'] ?? 'starting') : ($session['mode'] === 'direct' ? 'direct' : 'starting'),
        'playlistReady' => $playlistExists,
        'segments' => $segmentCount,
        'durationMs' => (int)($session['durationMs'] ?? 0),
        'positionMs' => (int)($session['startMs'] ?? 0),
        'expiresAt' => (string)($session['expiresAt'] ?? ''),
        'selectedAudioTrack' => $session['selectedAudioTrack'] ?? null,
        'selectedSubtitleTrack' => $session['selectedSubtitleTrack'] ?? null,
        'subtitleDelivery' => (string)($session['subtitleDelivery'] ?? 'none'),
        'plan' => [
            'video' => ($session['mode'] ?? '') === 'remux' ? 'copy' : (($session['mode'] ?? '') === 'direct' ? 'passthrough' : 'encode'),
            'audio' => ($session['mode'] ?? '') === 'direct' ? 'passthrough' : 'aac_low_stereo',
        ],
        'output' => $output,
        'error' => $err,
        'errorCode' => is_array($state) && !empty($state['errorCode']) ? (string)$state['errorCode'] : null,
    ];
}
