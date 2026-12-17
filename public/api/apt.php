<?php
declare(strict_types=1);

require dirname(__DIR__, 2) . '/src/bootstrap.php';

use SrvConsole\Actions;
use SrvConsole\Apt;
use SrvConsole\Config;
use SrvConsole\Demo;
use SrvConsole\Http;
use SrvConsole\Util;

/** Lines of the job output sent to the dialog. */
const LOG_LINES = 80;

Http::requireMethod('GET');
$config = Config::load();
if ($config->get('demo')) {
	Http::json(200, Demo::aptStatus());
}
if (!Actions::capabilities($config, [])['apt']) {
	Http::json(403, ['ok' => false, 'error' => 'system updates are disabled']);
}

$apt = new Apt($config);
$job = $apt->job();
$running = Apt::running();
// A job file left half-way with no unit behind it: the job was killed
if (is_array($job) && ($job['finished'] ?? null) === null && !$running) {
	$job['phase'] = 'done';
	$job['ok'] = false;
	$job['error'] = 'interrupted';
}
$log = Util::read($apt->logFile()) ?? '';
Http::json(200, [
	'ok'        => true,
	'running'   => $running,
	'job'       => $job,
	'log'       => array_slice(explode("\n", rtrim(substr($log, -20000))), -LOG_LINES),
	'snapshots' => $apt->snapshots(),
	'held'      => $apt->held(),
]);
