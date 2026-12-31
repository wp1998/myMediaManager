<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

require_auth();

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = isset($_GET['action']) ? trim((string)$_GET['action']) : '';
$settings = load_settings();
$roots = isset($settings['roots']) && is_array($settings['roots']) ? $settings['roots'] : [];
$mediaRoots = isset($settings['media_roots']) && is_array($settings['media_roots']) ? $settings['media_roots'] : [];

$getActions = ['inspect', 'tmdb_search', 'image_candidates', 'item_delete_info', 'season_delete_info', 'episode_candidates'];
$postActions = ['rename', 'rebuild_nfo', 'delete_dir', 'scrape_rename', 'item_rescrape', 'item_set_image', 'item_set_theme', 'item_delete_files', 'item_delete', 'item_delete_season', 'item_episode_rescrape'];
$lockFp = null;
$uploadTmpPath = null;
$contentType = isset($_SERVER['CONTENT_TYPE']) ? strtolower((string)$_SERVER['CONTENT_TYPE']) : '';
$isMultipart = $method === 'POST' && strpos($contentType, 'multipart/form-data') !== false;

if ($method === 'GET') {
    if ($action === '') $action = 'inspect';
    if (!in_array($action, $getActions, true)) {
        json_error('该管理操作仅支持 POST：' . $action, 405, 'method');
    }
    $pendingId = isset($_GET['id']) ? (int)$_GET['id'] : 0;
    $itemId = isset($_GET['itemId']) && is_string($_GET['itemId']) ? trim($_GET['itemId']) : '';
    if ($action === 'image_candidates' || $action === 'item_delete_info' || $action === 'season_delete_info' || $action === 'episode_candidates') {
        if ($itemId === '') json_error('缺少有效的条目 id', 400, 'bad_id');
    } elseif ($itemId === '') {
        if ($pendingId <= 0) json_error('缺少有效的待整理项 id', 400, 'bad_id');
    }
    $cfg = [
        'action' => $action,
        'dataDir' => data_dir(),
        'roots' => $roots,
        'media_roots' => $mediaRoots,
        'tmdbKey' => (string)($settings['tmdb_key'] ?? ''),
        'language' => 'zh-CN',
        'pendingId' => $pendingId > 0 ? $pendingId : null,
    ];
    if ($itemId !== '') $cfg['itemId'] = $itemId;
    if ($action === 'season_delete_info' && isset($_GET['season']) && is_numeric($_GET['season'])) {
        $cfg['season'] = (int)$_GET['season'];
    }
    if ($action === 'tmdb_search') {
        if (array_key_exists('q', $_GET) && is_string($_GET['q'])) {
            $cfg['query'] = trim($_GET['q']);
        }
        if (array_key_exists('year', $_GET) && is_string($_GET['year'])) {
            $cfg['year'] = trim($_GET['year']);
        }
    }
    if ($action === 'image_candidates') {
        $cfg['kind'] = isset($_GET['kind']) && is_string($_GET['kind']) ? trim($_GET['kind']) : 'poster';
        if (isset($_GET['season']) && is_numeric($_GET['season'])) {
            $cfg['season'] = (int)$_GET['season'];
        }
        if (isset($_GET['episodeId']) && is_string($_GET['episodeId'])) {
            $cfg['episodeId'] = trim($_GET['episodeId']);
        }
    }
} elseif ($method === 'POST') {
    require_csrf();
    $body = $isMultipart ? $_POST : request_json();
    if ($isMultipart && empty($_POST) && empty($_FILES) && (int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 0) {
        json_error('上传内容超过服务器限制或格式无效，请压缩图片后重试', 200, 'upload_too_large');
    }
    if (isset($body['action']) && is_string($body['action']) && trim($body['action']) !== '') {
        $action = trim($body['action']);
    }
    if (!in_array($action, $postActions, true)) {
        json_error('未知管理操作：' . $action, 400, 'bad_action');
    }
    $pendingId = isset($body['id']) ? (int)$body['id'] : 0;
    $itemId = isset($body['itemId']) && is_string($body['itemId']) ? trim($body['itemId']) : '';
    $isItemAction = in_array($action, ['item_rescrape', 'item_set_image', 'item_set_theme', 'item_delete_files', 'item_delete', 'item_delete_season', 'item_episode_rescrape'], true);
    if ($isItemAction) {
        if ($itemId === '') json_error('缺少有效的条目 id', 400, 'bad_id');
    } else {
        if ($pendingId <= 0) json_error('缺少有效的待整理项 id', 400, 'bad_id');
    }
    $cfg = [
        'action' => $action,
        'dataDir' => data_dir(),
        'roots' => $roots,
        'media_roots' => $mediaRoots,
        'tmdbKey' => (string)($settings['tmdb_key'] ?? ''),
        'language' => 'zh-CN',
        'pendingId' => $pendingId > 0 ? $pendingId : null,
    ];
    if ($itemId !== '') $cfg['itemId'] = $itemId;
    foreach (['dirName', 'confirm', 'query', 'kind', 'tmdbPath', 'localName', 'episodeId', 'dir', 'url', 'source'] as $k) {
        if (array_key_exists($k, $body) && is_string($body[$k])) {
            $cfg[$k] = $body[$k];
        }
    }
    if (array_key_exists('year', $body)) {
        $cfg['year'] = $body['year'];
    }
    if (isset($body['season']) && is_numeric($body['season'])) {
        $cfg['season'] = (int)$body['season'];
    }
    if (isset($body['tmdbSeason']) && is_numeric($body['tmdbSeason'])) {
        $cfg['tmdbSeason'] = (int)$body['tmdbSeason'];
    }
    if (isset($body['tmdbEpisode']) && is_numeric($body['tmdbEpisode'])) {
        $cfg['tmdbEpisode'] = (int)$body['tmdbEpisode'];
    }
    if (isset($body['tmdbId']) && is_numeric($body['tmdbId'])) {
        $cfg['tmdbId'] = (int)$body['tmdbId'];
    }
    if (isset($body['allowExisting']) && $body['allowExisting'] === true) {
        $cfg['allowExisting'] = true;
    }
    if (array_key_exists('renames', $body)) {
        if (!is_array($body['renames'])) {
            json_error('renames 必须是数组', 400, 'bad_request');
        }
        $clean = [];
        foreach ($body['renames'] as $r) {
            if (!is_array($r)) continue;
            $clean[] = [
                'from' => isset($r['from']) && is_string($r['from']) ? $r['from'] : '',
                'to' => isset($r['to']) && is_string($r['to']) ? $r['to'] : '',
            ];
        }
        $cfg['renames'] = $clean;
    }
    if (array_key_exists('deletes', $body)) {
        if (!is_array($body['deletes'])) {
            json_error('deletes 必须是数组', 400, 'bad_request');
        }
        $delClean = [];
        foreach ($body['deletes'] as $d) {
            if (is_string($d) && trim($d) !== '') $delClean[] = $d;
        }
        $cfg['deletes'] = $delClean;
    }
    if (array_key_exists('parts', $body)) {
        if (!is_array($body['parts'])) {
            json_error('parts 必须是数组', 400, 'bad_request');
        }
        $partClean = [];
        foreach ($body['parts'] as $p) {
            if (is_string($p) && trim($p) !== '') $partClean[] = trim($p);
        }
        $cfg['parts'] = $partClean;
    }
    // 人工写操作：扫描进行中时拒绝，避免与扫描互相干扰；并用文件锁串行化写操作
    $scanLock = data_dir() . '/scan.lock';
    if (is_file($scanLock)) {
        $age = time() - (int)@filemtime($scanLock);
        if ($age < 7200) {
            json_error('扫描正在进行中，请等待扫描完成后再执行人工操作', 409, 'scan_running');
        }
    }
    $lockFile = data_dir() . '/manage.lock';
    $lockFp = @fopen($lockFile, 'c');
    if (!$lockFp) {
        json_error('无法创建人工管理锁文件', 500, 'lock_failed');
    }
    if (!@flock($lockFp, LOCK_EX | LOCK_NB)) {
        @fclose($lockFp);
        $lockFp = null;
        json_error('另一个人工管理操作正在进行中，请稍后重试', 409, 'manage_busy');
    }
} else {
    json_error('仅支持 GET / POST', 405, 'method');
}

if ($isMultipart) {
    $uploadKind = $action === 'item_set_image' ? 'image' : ($action === 'item_set_theme' ? 'theme' : '');
    if (!isset($_FILES['file'])) {
        if ($uploadKind === 'image') json_error('请选择要上传的图片文件', 200, 'bad_upload');
        if ($uploadKind === 'theme') json_error('请选择要上传的音频文件', 200, 'bad_upload');
    } else {
        if ($uploadKind === '') json_error('该操作不支持上传文件', 400, 'bad_action');
        $file = $_FILES['file'];
        if (!is_array($file) || !isset($file['error']) || is_array($file['error'])) {
            json_error('无效的上传请求', 200, 'bad_upload');
        }
        $errCode = (int)$file['error'];
        $uploadLabel = $uploadKind === 'theme' ? '音频' : '图片';
        if ($errCode !== UPLOAD_ERR_OK) {
            $msg = in_array($errCode, [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true)
                ? '上传' . $uploadLabel . '过大，超出服务器上传限制（' . ini_get('upload_max_filesize') . '）'
                : '上传' . $uploadLabel . '失败（错误码 ' . $errCode . '）';
            json_error($msg, 200, 'upload_failed');
        }
        $tmpName = isset($file['tmp_name']) && is_string($file['tmp_name']) ? $file['tmp_name'] : '';
        $origName = isset($file['name']) && is_string($file['name']) ? basename(str_replace('\\', '/', $file['name'])) : ($uploadKind === 'theme' ? 'upload.mp3' : 'upload.jpg');
        $fileSize = isset($file['size']) ? (int)$file['size'] : 0;
        if ($tmpName === '' || !is_uploaded_file($tmpName)) json_error('无效的上传文件', 200, 'bad_upload');
        if ($fileSize <= 0) json_error('上传' . $uploadLabel . '为空', 200, 'bad_upload');
        $limitBytes = $uploadKind === 'theme' ? 50 * 1024 * 1024 : 20 * 1024 * 1024;
        if ($fileSize > $limitBytes) json_error('上传' . $uploadLabel . '过大（最大 ' . ($uploadKind === 'theme' ? '50MB' : '20MB') . '）', 200, 'upload_too_large');
        $uploadDir = data_dir() . '/tmp';
        if (!is_dir($uploadDir)) @mkdir($uploadDir, 0775, true);
        if (!is_dir($uploadDir) || !is_writable($uploadDir)) json_error('无法创建上传临时目录', 200, 'upload_failed');
        $staleFiles = glob($uploadDir . '/upload_*');
        if (is_array($staleFiles)) {
            foreach ($staleFiles as $oldFile) {
                if (is_file($oldFile) && time() - (int)@filemtime($oldFile) > 86400) @unlink($oldFile);
            }
        }
        $origExt = strtolower(pathinfo($origName, PATHINFO_EXTENSION));
        $okExts = $uploadKind === 'theme' ? ['mp3', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wav'] : ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'];
        $tmpExt = in_array($origExt, $okExts, true) ? $origExt : ($uploadKind === 'theme' ? 'bin' : 'jpg');
        $tmpDest = $uploadDir . '/upload_' . bin2hex(random_bytes(8)) . '.' . $tmpExt;
        if (!move_uploaded_file($tmpName, $tmpDest)) json_error('保存上传' . $uploadLabel . '失败', 200, 'upload_failed');
        $uploadTmpPath = $tmpDest;
        $cfg['uploadPath'] = $tmpDest;
        $cfg['uploadName'] = $origName !== '' ? $origName : ($uploadKind === 'theme' ? 'upload.mp3' : 'upload.jpg');
    }
}
$result = engine_exec(['manage'], json_encode($cfg, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 180);
if ($uploadTmpPath !== null) {
    @unlink($uploadTmpPath);
    $uploadTmpPath = null;
}
// 人工重命名 / 重建 NFO / 重选刮削 / 更换图片后仅定向刷新当前影视，不触发全库扫描
$updatedParts = isset($result['updatedParts']) && is_array($result['updatedParts'])
    ? array_values(array_map('strval', $result['updatedParts']))
    : null;
if (!empty($result['ok']) && $method === 'POST' && in_array($action, ['rename', 'rebuild_nfo', 'scrape_rename', 'item_rescrape', 'item_set_image', 'item_set_theme', 'item_delete_files', 'item_episode_rescrape'], true)) {
    $targets = [];
    if (in_array($action, ['rename', 'scrape_rename', 'item_rescrape', 'item_set_image', 'item_set_theme', 'item_delete_files', 'item_episode_rescrape'], true)) {
        $src = isset($result['sourcePath']) && is_string($result['sourcePath']) ? $result['sourcePath'] : '';
        if ($src !== '') $targets[] = $src;
    } else {
        $nfo = isset($result['nfoPath']) && is_string($result['nfoPath']) ? $result['nfoPath'] : '';
        if ($nfo !== '') $targets[] = $nfo;
    }
    if (count($targets) > 0) {
        $refreshCfg = [
            'dataDir' => data_dir(),
            'roots' => $roots,
        'media_roots' => $mediaRoots,
            'targets' => $targets,
        ];
        $prev = isset($result['previousPath']) && is_string($result['previousPath']) ? $result['previousPath'] : '';
        if ($prev !== '') $refreshCfg['oldPaths'] = [$prev];
        if (isset($result['productionCompanies']) && is_array($result['productionCompanies'])) {
            $refreshCfg['companyData'] = [
                'productionCompanies' => array_values(array_map('strval', $result['productionCompanies'])),
                'networks' => isset($result['networks']) && is_array($result['networks']) ? array_values(array_map('strval', $result['networks'])) : [],
            ];
        }
        $expectedSeasons = null;
        if (isset($result['expectedSeasons']) && is_array($result['expectedSeasons'])) {
            $expectedSeasons = $result['expectedSeasons'];
        } elseif (isset($result['nfoRebuild']) && is_array($result['nfoRebuild']) && isset($result['nfoRebuild']['expectedSeasons']) && is_array($result['nfoRebuild']['expectedSeasons'])) {
            $expectedSeasons = $result['nfoRebuild']['expectedSeasons'];
        }
        if ($expectedSeasons !== null) {
            $refreshCfg['expectedSeasons'] = $expectedSeasons;
        }
        // 电影削刮（待整理刮削电影 / 电影详情重选刮削）后自动刷新该电影所属的 TMDB 系列与缺失信息；
        // 重选刮削未选择「外部 ID」时不更新 TMDB 归属，跳过系列刷新
        $itemIdsUpdated = $action === 'item_rescrape'
            && ($updatedParts === null || in_array('ids', $updatedParts, true) || in_array('basic', $updatedParts, true));
        if ($action === 'scrape_rename' || $itemIdsUpdated) {
            $tmdbInfo = isset($result['tmdb']) && is_array($result['tmdb']) ? $result['tmdb'] : [];
            $mediaType = isset($result['mediaType']) && is_string($result['mediaType'])
                ? $result['mediaType']
                : (isset($tmdbInfo['mediaType']) && is_string($tmdbInfo['mediaType']) ? $tmdbInfo['mediaType'] : '');
            if ($mediaType === 'movie') {
                $refreshCfg['collectionRefresh'] = true;
                $refreshCfg['tmdbKey'] = (string)($settings['tmdb_key'] ?? '');
                $refreshCfg['language'] = 'zh-CN';
            }
        }
        $refresh = engine_exec(['refresh'], json_encode($refreshCfg, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 120);
        $result['refresh'] = $refresh;
    }
}
if (is_resource($lockFp)) {
    @flock($lockFp, LOCK_UN);
    @fclose($lockFp);
}
json_out($result);
