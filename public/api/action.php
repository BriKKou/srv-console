<?php
declare(strict_types=1);

require dirname(__DIR__, 2) . '/src/bootstrap.php';

use SrvConsole\Actions;
use SrvConsole\Apt;
use SrvConsole\Config;
use SrvConsole\Demo;
use SrvConsole\Http;
use SrvConsole\Util;

Http::requireMethod('POST');

// A custom header can't be sent cross-site without a CORS preflight we never answer
if (($_SERVER['HTTP_X_CONSOLE_ACTION'] ?? '') !== '1') {
	Http::json(403, ['ok' => false, 'error' => 'missing X-Console-Action header']);
}
if (!str_starts_with((string) ($_SERVER['CONTENT_TYPE'] ?? ''), 'application/json')) {
	Http::json(415, ['ok' => false, 'error' => 'expected application/json']);
}
$input = json_decode((string) file_get_contents('php://input'), true);
$verb = is_array($input) ? ($input['verb'] ?? null) : null;
$target = is_array($input) ? ($input['target'] ?? null) : null;
if (!is_string($verb) || !is_string($target)) {
	Http::json(400, ['ok' => false, 'error' => 'expected {"verb": string, "target": string}']);
}

$smart = in_array($verb, Actions::SMART_VERBS, true);
// Verbs whose answer is a JSON document rather than a message
$json = $smart || $verb === 'apt-preview';
$config = Config::load();
if ($config->get('demo')) {
	$data = $smart ? Demo::smartReport($verb, $target) : ($verb === 'apt-preview' ? Demo::aptPreview() : null);
	if ($smart && $data === null) {
		Http::json(403, ['ok' => false, 'error' => 'unknown drive']);
	}
	Http::json(200, ['ok' => true, 'message' => 'demo mode, nothing was done', 'data' => $data]);
}

$status = Util::readJson(rtrim((string) $config->get('data_dir'), '/') . '/status.json');
$known = array_column($status['docker']['containers'] ?? [], 'name');
$pending = $status['images']['available'] ?? [];
$snapshots = array_column((new Apt($config))->snapshots(), 'id');
$decision = Actions::resolve($config, $verb, $target, $known, is_array($pending) ? $pending : [], Actions::snapshotDrives($status), $snapshots);
if (isset($decision['error'])) {
	Http::json(403, ['ok' => false, 'error' => $decision['error']]);
}

// The root helper checks everything again against live data
[$out, $err, $code] = Util::run(['sudo', '-n', dirname(__DIR__, 2) . '/bin/srv-console-action', $verb, $target], 300);
if ($code !== 0) {
	Http::json(500, ['ok' => false, 'error' => trim($err !== '' ? $err : $out)]);
}
if ($json) {
	$data = json_decode($out, true);
	if (!is_array($data)) {
		Http::json(500, ['ok' => false, 'error' => 'unreadable answer from the helper']);
	}
	Http::json(200, ['ok' => true, 'data' => $data]);
}
Http::json(200, ['ok' => true, 'message' => trim($out)]);
