<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';
json_out(['ok' => true, 'app' => 'myMediaManager', 'time' => date('c')]);
