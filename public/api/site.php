<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
    json_error('仅支持 GET', 405, 'method');
}
$settings = load_settings();
json_out(['ok' => true, 'site' => site_payload($settings)]);
