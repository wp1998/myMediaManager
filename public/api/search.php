<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';
require_catalog_read_if_bearer();

$q = isset($_GET['q']) ? trim((string)$_GET['q']) : '';
$limit = isset($_GET['limit']) ? (int)$_GET['limit'] : 30;
if ($limit < 1) $limit = 1;
if ($limit > 100) $limit = 100;
if ($q === '') {
    json_out(['ok' => true, 'query' => '', 'match' => '', 'total' => 0, 'items' => [], 'episodes' => []]);
}
if (!app_db()) {
    json_out(['ok' => true, 'initialized' => false, 'query' => $q, 'match' => '', 'total' => 0, 'items' => [], 'episodes' => []]);
}
$result = engine_exec(['search'], ['dataDir' => data_dir(), 'query' => $q, 'limit' => $limit], 60);
$result['initialized'] = true;
json_out($result);
