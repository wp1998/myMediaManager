<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';
require_once __DIR__ . '/playback_lib.php';

require_auth();
// 探测包含外部网络检查，耗时较长；释放会话锁，避免阻塞同站其他接口（日志/编辑等）
if (session_status() === PHP_SESSION_ACTIVE) {
    session_write_close();
}

$checks = [];
$add = function (string $id, string $group, string $name, string $status, string $detail = '') use (&$checks): void {
    $checks[] = ['id' => $id, 'group' => $group, 'name' => $name, 'status' => $status, 'detail' => $detail];
};

// ---------- PHP environment ----------
$add('php_version', 'php', 'PHP 版本', version_compare(PHP_VERSION, '7.4.0', '>=') ? 'pass' : 'fail', PHP_VERSION . ' (' . PHP_SAPI . ')');

$required = ['pdo_sqlite', 'sqlite3', 'curl', 'mbstring', 'xml', 'json', 'session'];
$optional = ['openssl', 'zip'];
$missing = [];
$missingOptional = [];
$loadedList = [];
foreach ($required as $ext) {
    if (extension_loaded($ext)) {
        $loadedList[] = $ext;
    } else {
        $missing[] = $ext;
    }
}
foreach ($optional as $ext) {
    if (!extension_loaded($ext)) {
        $missingOptional[] = $ext;
    }
}
$extStatus = count($missing) > 0 ? 'fail' : (count($missingOptional) > 0 ? 'warn' : 'pass');
$extDetail = count($missing) > 0
    ? '缺失必需扩展：' . implode(', ', $missing)
    : '必需扩展可用：' . implode(', ', $loadedList) . (count($missingOptional) > 0 ? '；可选扩展未启用：' . implode(', ', $missingOptional) : '');
$add('php_ext', 'php', 'PHP 扩展', $extStatus, $extDetail);

$uid = function_exists('posix_getuid') ? posix_getuid() : null;
if ($uid === null) {
    $procStatus = @file_get_contents('/proc/self/status');
    if (is_string($procStatus) && preg_match('/^Uid:\s*(\d+)/m', $procStatus, $m)) {
        $uid = (int)$m[1];
    }
}
$uname = '';
if ($uid !== null && function_exists('posix_getpwuid')) {
    $pw = @posix_getpwuid($uid);
    if (is_array($pw) && isset($pw['name'])) {
        $uname = (string)$pw['name'];
    }
}
if ($uname === '' && $uid !== null) {
    $passwd = @file_get_contents('/etc/passwd');
    if (is_string($passwd)) {
        foreach (explode("\n", $passwd) as $line) {
            $cols = explode(':', $line);
            if (count($cols) >= 3 && (string)$cols[2] === (string)$uid) {
                $uname = $cols[0];
                break;
            }
        }
    }
}
$add('php_user', 'php', 'PHP 运行用户', 'pass', 'uid=' . ($uid === null ? 'n/a' : (string)$uid) . ($uname !== '' ? ' (' . $uname . ')' : ''));

$procOk = function_exists('proc_open') && function_exists('proc_close');
$add('php_proc', 'php', 'proc_open 可用（调用 Node 引擎）', $procOk ? 'pass' : 'fail',
    $procOk ? '可用' : '被 disable_functions 禁用');

// ---------- data dir ----------
$dataDir = data_dir();
if (!is_dir($dataDir)) {
    @mkdir($dataDir, 0775, true);
}
$dataWritable = is_dir($dataDir) && is_writable($dataDir);
$writeTest = false;
if ($dataWritable) {
    $tf = $dataDir . '/.write-test-' . bin2hex(random_bytes(4));
    $writeTest = @file_put_contents($tf, 'ok') !== false;
    @unlink($tf);
}
$add('data_dir', 'data', '数据目录可写', $writeTest ? 'pass' : 'fail',
    $dataDir . ' (is_dir=' . (is_dir($dataDir) ? 'yes' : 'no') . ', writable=' . ($dataWritable ? 'yes' : 'no') . ', write_test=' . ($writeTest ? 'ok' : 'fail') . ')');

// ---------- PHP SQLite ----------
if (extension_loaded('pdo_sqlite')) {
    $dbFile = $dataDir . '/probe-php.db';
    try {
        $pdo = new PDO('sqlite:' . $dbFile);
        $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $jm = $pdo->query('PRAGMA journal_mode=WAL')->fetchColumn();
        $pdo->exec('CREATE TABLE IF NOT EXISTS probe_php(id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)');
        $pdo->exec('DELETE FROM probe_php');
        $pdo->exec("INSERT INTO probe_php(v) VALUES ('ok')");
        $count = (int)$pdo->query('SELECT COUNT(*) FROM probe_php')->fetchColumn();
        $add('php_sqlite', 'php-sqlite', 'PDO SQLite 打开数据库', 'pass', 'journal_mode=' . (string)$jm . ', rows=' . $count . ', db=' . $dbFile);
    } catch (Throwable $e) {
        $add('php_sqlite', 'php-sqlite', 'PDO SQLite 打开数据库', 'fail', $e->getMessage());
        $pdo = null;
    }
    if (isset($pdo) && $pdo instanceof PDO) {
        try {
            $pdo->exec('DROP TABLE IF EXISTS probe_php_fts');
            $pdo->exec('CREATE VIRTUAL TABLE probe_php_fts USING fts5(v)');
            $pdo->exec("INSERT INTO probe_php_fts(v) VALUES ('hello world')");
            $fts = (int)$pdo->query("SELECT COUNT(*) FROM probe_php_fts WHERE probe_php_fts MATCH 'hello'")->fetchColumn();
            $add('php_fts5', 'php-sqlite', 'FTS5 全文检索', $fts === 1 ? 'pass' : 'fail', 'match rows=' . $fts);
        } catch (Throwable $e) {
            $add('php_fts5', 'php-sqlite', 'FTS5 全文检索（PHP）', 'warn',
                'PHP 的 SQLite 未编译 FTS5；全文检索将由 Node 引擎承担（Node FTS5 已单独验证）。' . substr($e->getMessage(), 0, 200));
        }
        try {
            $nodeDbFile = $dataDir . '/probe-node.db';
            if (is_file($nodeDbFile)) {
                $pdo2 = new PDO('sqlite:' . $nodeDbFile);
                $pdo2->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
                $rows = (int)$pdo2->query('SELECT COUNT(*) FROM probe')->fetchColumn();
                $add('php_read_node_db', 'php-sqlite', 'PHP 可读取 Node 创建的数据库', 'pass', 'probe-node.db rows=' . $rows);
                $pdo2 = null;
            } else {
                $add('php_read_node_db', 'php-sqlite', 'PHP 可读取 Node 创建的数据库', 'skip', 'probe-node.db 尚不存在');
            }
        } catch (Throwable $e) {
            $add('php_read_node_db', 'php-sqlite', 'PHP 可读取 Node 创建的数据库', 'warn', substr($e->getMessage(), 0, 200));
        }
        $pdo = null;
    }
} else {
    $add('php_sqlite', 'php-sqlite', 'PDO SQLite 打开数据库', 'fail', 'pdo_sqlite 扩展未启用');
}

// ---------- engine / node ----------
$settings = load_settings();
$engineFile = data_dir() . '/engine/engine.bundle.mjs';
$add('engine_file', 'engine', 'Node 引擎 bundle 存在', is_file($engineFile) ? 'pass' : 'fail', $engineFile);

$nodeBin = (string)($settings['node_bin'] ?? '');
$nodeExists = false;
if ($nodeBin !== '') {
    if (strpos($nodeBin, '/') !== false || strpos($nodeBin, '\\') !== false) {
        $nodeExists = @is_file($nodeBin) && @is_executable($nodeBin);
    } else {
        $nodeExists = true;
    }
}
$add('node_bin', 'engine', 'Node 可执行文件', $nodeExists ? 'pass' : 'fail', $nodeBin . ($nodeExists ? '' : ' (不存在或不可执行)'));

// ---------- media roots (PHP) ----------
$roots = isset($settings['roots']) && is_array($settings['roots']) ? $settings['roots'] : [];
foreach (['movie' => '电影', 'tv' => '电视剧'] as $kind => $label) {
    $kindRoots = media_roots_for_kind($kind);
    if ($kindRoots === []) {
        $add('php_root_' . $kind, 'media', $label . ' 目录（PHP）', 'fail', '未配置');
        continue;
    }
    foreach ($kindRoots as $idx => $root) {
        $exists = is_dir($root);
        $readable = $exists && is_readable($root);
        $writable = $exists && is_writable($root);
        $count = $readable ? @count(scandir($root) ?: []) - 2 : -1;
        $add('php_root_' . $kind . '_' . $idx, 'media', $label . ' 目录（PHP）' . (count($kindRoots) > 1 ? ' #' . ($idx + 1) : ''), $exists && $readable ? 'pass' : 'fail',
            $root . ' (exists=' . ($exists ? 'yes' : 'no') . ', readable=' . ($readable ? 'yes' : 'no') . ', writable=' . ($writable ? 'yes' : 'no') . ', entries=' . $count . ')');
    }
}

// ---------- call Node engine probe ----------
$engineResult = null;
if ($procOk && is_file($engineFile)) {
    $config = [
        'dataDir' => data_dir(),
        'roots' => $settings['roots'],
        'media_roots' => isset($settings['media_roots']) && is_array($settings['media_roots']) ? $settings['media_roots'] : [],
        'tmdbKey' => (string)($settings['tmdb_key'] ?? ''),
        'jellyfinUrl' => (string)($settings['jellyfin_url'] ?? ''),
        'jellyfinKey' => (string)($settings['jellyfin_key'] ?? ''),
        'probeFile' => (string)($settings['probe_file'] ?? ''),
    ];
    $node = $nodeExists ? $nodeBin : 'node';
    $cmd = escapeshellarg($node) . ' ' . escapeshellarg($engineFile) . ' probe --config-stdin';
    $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $proc = @proc_open($cmd, $descriptors, $pipes);
    if (is_resource($proc)) {
        @fwrite($pipes[0], json_encode($config, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        @fclose($pipes[0]);
        $stdout = stream_get_contents($pipes[1]);
        @fclose($pipes[1]);
        $stderr = stream_get_contents($pipes[2]);
        @fclose($pipes[2]);
        $exitCode = proc_close($proc);
        $parsed = json_decode((string)$stdout, true);
        if (is_array($parsed) && !empty($parsed['ok']) && isset($parsed['checks']) && is_array($parsed['checks'])) {
            $engineResult = $parsed;
            $engineResult['exitCode'] = $exitCode;
            if (is_string($stderr) && trim($stderr) !== '') {
                $engineResult['stderr'] = substr($stderr, 0, 1000);
            }
            foreach ($parsed['checks'] as $c) {
                if (is_array($c)) {
                    $checks[] = $c;
                }
            }
        } else {
            $engineResult = ['ok' => false, 'exitCode' => $exitCode, 'stdout' => substr((string)$stdout, 0, 1500), 'stderr' => substr((string)$stderr, 0, 1500)];
            $add('engine_probe', 'engine', 'Node 引擎探测执行', 'fail', '输出无法解析或执行失败 (exit=' . $exitCode . ') ' . substr((string)$stderr, 0, 300));
        }
    } else {
        $add('engine_probe', 'engine', 'Node 引擎探测执行', 'fail', 'proc_open 启动失败');
    }
} else {
    $add('engine_probe', 'engine', 'Node 引擎探测执行', 'skip', '引擎文件缺失或 proc_open 不可用');
}

// ---------- 平台自有播放服务诊断（不依赖 Jellyfin） ----------
$playbackCaps = playback_ffmpeg_capabilities(true);
$playbackLimits = playback_limits();
$playbackUsage = playback_cleanup_sessions();
$add('playback_ffmpeg', 'playback', '播放服务 FFmpeg 可执行', !empty($playbackCaps['available']) ? 'pass' : 'fail',
    !empty($playbackCaps['available'])
        ? ((string)$playbackCaps['bin'] . ' · ' . (string)$playbackCaps['version'])
        : '未找到可执行的 FFmpeg（候选：' . implode(', ', playback_ffmpeg_candidates()) . '）');
$add('playback_h264', 'playback', 'FFmpeg H.264 编码器（libx264）', !empty($playbackCaps['h264']) ? 'pass' : 'fail',
    !empty($playbackCaps['h264']) ? '可用' : '缺少 libx264/H.264 编码器');
$add('playback_aac', 'playback', 'FFmpeg AAC 编码器', !empty($playbackCaps['aac']) ? 'pass' : 'fail',
    !empty($playbackCaps['aac']) ? '可用' : '缺少 AAC 编码器');
$add('playback_hls', 'playback', 'FFmpeg HLS 复用器', !empty($playbackCaps['hls']) ? 'pass' : 'fail',
    !empty($playbackCaps['hls']) ? '可用（MPEG-TS 分片）' : '缺少 hls 复用器');
$add('playback_subtitles', 'playback', 'FFmpeg 字幕烧录滤镜（libass）', !empty($playbackCaps['subtitles']) ? 'pass' : 'warn',
    !empty($playbackCaps['subtitles']) ? '可用（仅完整转码烧录文本字幕）' : '不可用：首版仅返回字幕轨列表，不烧录');
$workerAvailable = is_file($engineFile) && $nodeExists;
$add('playback_worker', 'playback', '播放工作进程可用', $workerAvailable ? 'pass' : 'fail',
    $workerAvailable ? 'Node 26 单文件引擎播放工作进程（playback-worker）' : '引擎 bundle 缺失或 Node 不可用');
$sessionsDir = playback_sessions_root();
if (!is_dir($sessionsDir)) @mkdir($sessionsDir, 0775, true);
$sessionsWritable = is_dir($sessionsDir) && is_writable($sessionsDir);
$add('playback_temp', 'playback', '播放临时目录可写（站点根之外）', $sessionsWritable ? 'pass' : 'fail',
    $sessionsDir . ' (writable=' . ($sessionsWritable ? 'yes' : 'no') . ')');
$add('playback_sessions', 'playback', '播放会话与并发上限', 'pass',
    '并发上限=' . $playbackLimits['maxConcurrent'] . ', 活动会话=' . $playbackUsage['activeSessions']
    . ', 活动转封装/转码=' . $playbackUsage['activeTranscodes']
    . ', 临时分片=' . $playbackUsage['tempBytes'] . ' bytes'
    . ', 空闲超时=' . $playbackLimits['idleSeconds'] . 's, 会话有效期=' . $playbackLimits['sessionTtl'] . 's');

$summary = ['pass' => 0, 'fail' => 0, 'warn' => 0, 'skip' => 0];
foreach ($checks as $c) {
    $s = isset($c['status']) ? (string)$c['status'] : 'skip';
    if (isset($summary[$s])) {
        $summary[$s]++;
    }
}

json_out([
    'ok' => true,
    'time' => date('c'),
    'settings' => masked_settings($settings),
    'php' => [
        'version' => PHP_VERSION,
        'sapi' => PHP_SAPI,
        'uid' => $uid,
        'user' => $uname,
        'os' => PHP_OS,
        'dataDir' => $dataDir,
        'engineFile' => $engineFile,
    ],
    'engine' => $engineResult,
    'summary' => $summary,
    'checks' => $checks,
]);
