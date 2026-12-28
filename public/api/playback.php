<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';
require_once __DIR__ . '/playback_lib.php';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = isset($_GET['action']) ? trim((string)$_GET['action']) : 'start';
if ($action === '') $action = 'start';

if ($action === 'stream') {
    if ($method !== 'GET' && $method !== 'HEAD') {
        json_error('仅支持 GET/HEAD', 405, 'method');
    }
    $identity = require_api_identity(['playback:play']);
    $sid = isset($_GET['sessionId']) ? trim((string)$_GET['sessionId']) : '';
    $range = isset($_SERVER['HTTP_RANGE']) ? (string)$_SERVER['HTTP_RANGE'] : '';
    playback_stream_direct($identity, $sid, $method, $range);
    exit;
}

if ($action === 'hls' || $action === 'playlist' || $action === 'segment') {
    if ($method !== 'GET' && $method !== 'HEAD') {
        json_error('仅支持 GET/HEAD', 405, 'method');
    }
    $identity = require_api_identity(['playback:play']);
    $sid = isset($_GET['sessionId']) ? trim((string)$_GET['sessionId']) : '';
    if ($action === 'playlist') {
        $file = isset($_GET['file']) ? trim((string)$_GET['file']) : 'index.m3u8';
        if ($file === '') $file = 'index.m3u8';
    } elseif ($action === 'segment') {
        $file = isset($_GET['name']) ? trim((string)$_GET['name']) : (isset($_GET['file']) ? trim((string)$_GET['file']) : '');
    } else {
        $file = isset($_GET['file']) ? trim((string)$_GET['file']) : 'index.m3u8';
        if ($file === '') $file = 'index.m3u8';
    }
    playback_serve_hls($identity, $sid, $file, $method);
    exit;
}

if ($action === 'status') {
    if ($method !== 'GET' && $method !== 'HEAD') {
        client_json_error('仅支持 GET/HEAD', 405, 'method');
    }
    $identity = require_api_identity(['playback:play'], true);
    $sid = isset($_GET['sessionId']) ? trim((string)$_GET['sessionId']) : '';
    $res = playback_session_status($identity, $sid);
    if (empty($res['ok'])) {
        client_json_error((string)($res['error'] ?? '播放会话不存在或已过期'), (int)($res['httpStatus'] ?? 404), (string)($res['code'] ?? 'session_expired'));
    }
    json_out($res);
}

if ($action === 'stop') {
    if ($method !== 'POST') {
        client_json_error('仅支持 POST', 405, 'method');
    }
    $identity = require_api_identity(['playback:play'], true);
    $body = request_json();
    $sid = isset($body['sessionId']) ? trim((string)$body['sessionId']) : (isset($_GET['sessionId']) ? trim((string)$_GET['sessionId']) : '');
    $res = playback_stop_session($identity, $sid);
    if (empty($res['ok'])) {
        client_json_error((string)($res['error'] ?? '停止播放失败'), (int)($res['httpStatus'] ?? 404), (string)($res['code'] ?? 'session_expired'));
    }
    json_out($res);
}

if ($action === 'start') {
    if ($method !== 'POST') {
        client_json_error('仅支持 POST', 405, 'method');
    }
    $identity = require_api_identity(['playback:play'], true);
    $body = request_json();
    $res = playback_start_session($identity, $body);
    if (empty($res['ok'])) {
        client_json_error((string)($res['error'] ?? '启动播放失败'), (int)($res['httpStatus'] ?? 400), (string)($res['code'] ?? 'playback_failed'));
    }
    json_out($res);
}

client_json_error('未知操作', 400, 'bad_action');
