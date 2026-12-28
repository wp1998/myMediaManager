<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';
require_once __DIR__ . '/playback_lib.php';

$caps = playback_ffmpeg_capabilities();
$limits = playback_limits();
$usage = playback_cleanup_sessions();
$engineExists = is_file(engine_file());
$node = node_bin();
$nodeOk = true;
if (strpos($node, '/') !== false || strpos($node, '\\') !== false) {
    $nodeOk = @is_file($node);
}
$tempRoot = playback_sessions_root();
if (!is_dir($tempRoot)) @mkdir($tempRoot, 0775, true);
$tempWritable = is_dir($tempRoot) && is_writable($tempRoot);
json_out([
    'ok' => true,
    'app' => 'myMediaManager',
    'version' => MM_APP_VERSION,
    'time' => date('c'),
    'playback' => [
        'ffmpeg' => [
            'available' => !empty($caps['available']),
            'bin' => (string)($caps['basename'] ?? ''),
            'version' => (string)($caps['version'] ?? ''),
            'h264' => !empty($caps['h264']),
            'aac' => !empty($caps['aac']),
            'hls' => !empty($caps['hls']),
            'subtitles' => !empty($caps['subtitles']),
        ],
        'worker' => [
            'available' => $engineExists && $nodeOk,
            'engine' => $engineExists,
            'node' => $nodeOk,
        ],
        'tempDirWritable' => $tempWritable,
        'maxConcurrent' => $limits['maxConcurrent'],
        'activeSessions' => $usage['activeSessions'],
        'activeTranscodes' => $usage['activeTranscodes'],
        'tempBytes' => $usage['tempBytes'],
    ],
]);
