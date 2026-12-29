<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';
require_once __DIR__ . '/playback_lib.php';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'GET' && $method !== 'HEAD') {
    json_error('仅支持 GET/HEAD', 405, 'method');
}
$identity = require_api_identity([], true);
$caps = playback_ffmpeg_capabilities();
$limits = playback_limits();
$hlsAvailable = !empty($caps['h264']) && !empty($caps['aac']) && !empty($caps['hls']) && !empty($caps['available']);
$subtitleMode = ($hlsAvailable && !empty($caps['subtitles'])) ? 'burn-in' : 'none';
$modes = ['direct'];
if ($hlsAvailable) {
    $modes[] = 'remux';
    $modes[] = 'transcode';
}
$media = playback_probe_capabilities_summary($caps);
json_out([
    'ok' => true,
    'user' => [
        'id' => $identity['user_id'],
        'username' => $identity['username'],
        'display_name' => $identity['display_name'],
        'role' => $identity['role'],
    ],
    'key' => [
        'id' => $identity['key_id'],
        'name' => $identity['key_name'],
        'prefix' => $identity['key_prefix'],
        'suffix' => $identity['key_suffix'],
        'scopes' => $identity['scopes'],
        'expires_at' => $identity['expires_at'],
        'last_used_at' => $identity['last_used_at'],
        'created_at' => $identity['created_at'],
    ],
    'platform' => [
        'id' => 'myMediaManager',
        'name' => 'myMediaManager',
        'version' => MM_APP_VERSION,
        'apiBase' => 'api/',
    ],
    'capabilities' => [
        'playbackModes' => $modes,
        'hls' => $hlsAvailable,
        'hlsSegmentType' => 'mpegts',
        'subtitles' => $subtitleMode,
        'subtitleDelivery' => [
            'direct' => 'none',
            'remux' => 'none',
            'transcode' => $subtitleMode === 'burn-in' ? 'burn-in' : 'none',
        ],
        'subtitleFormats' => ['srt', 'ass', 'ssa', 'vtt'],
        'imageSubtitleBurnIn' => false,
        'audioTrackSelection' => true,
        'defaultAudioTrack' => 'first',
        'maxConcurrentHls' => $limits['maxConcurrent'],
        'maxHeight' => $limits['maxHeight'],
        'videoCodec' => 'h264',
        'videoBitDepth' => 8,
        'pixelFormat' => 'yuv420p',
        'audioCodec' => 'aac',
        'audioProfile' => 'aac_low',
        'audioChannels' => 2,
        'ffmpeg' => [
            'available' => !empty($caps['available']),
            'h264' => !empty($caps['h264']),
            'aac' => !empty($caps['aac']),
            'hls' => !empty($caps['hls']),
            'subtitles' => !empty($caps['subtitles']),
        ],
        'media' => $media,
        'progressSync' => true,
    ],
]);
