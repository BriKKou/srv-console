<?php
declare(strict_types=1);

require dirname(__DIR__, 2) . '/src/bootstrap.php';

use SrvConsole\Config;
use SrvConsole\Demo;
use SrvConsole\Http;
use SrvConsole\State;

Http::requireMethod('GET');
$config = Config::load();
// ?scope=fast: only the readings that change by the second (CPU, memory, network), for the quick refresh
if (($_GET['scope'] ?? '') === 'fast') {
	Http::json(200, $config->get('demo') ? Demo::fast() : State::fast($config));
}
Http::json(200, $config->get('demo') ? Demo::state($config) : State::build($config));
