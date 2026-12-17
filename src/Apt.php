<?php
declare(strict_types=1);

namespace SrvConsole;

/**
 * System package upgrades from the dashboard (Debian/Ubuntu): preview, the
 * background job's files, the health checks around it and the rollback
 * snapshots. The job itself is bin/srv-console-apt, started by the root helper.
 */
final class Apt {
	public const UNIT = 'srv-console-apt';
	public const SNAPSHOT_ID = '/^\d{8}-\d{6}$/';

	/** Kernels keep their own way back (the previous one stays in the boot menu), and they are huge to repack. */
	public const KERNEL = '/^linux-/';

	public function __construct(private readonly Config $config) {
	}

	public function dir(): string {
		return rtrim((string) $this->config->get('data_dir'), '/');
	}

	/** Current or last job, world-readable. */
	public function jobFile(): string {
		return $this->dir() . '/apt.json';
	}

	/** Output of the current or last job, world-readable. */
	public function logFile(): string {
		return $this->dir() . '/apt.log';
	}

	/** Repacked packages, root only: they hold the current config files. */
	public function snapshotsDir(): string {
		return $this->dir() . '/apt-snapshots';
	}

	/** What the snapshots contain, world-readable. */
	public function indexFile(): string {
		return $this->dir() . '/apt-snapshots.json';
	}

	/** Packages held after a rollback, world-readable. */
	public function heldFile(): string {
		return $this->dir() . '/apt-held.json';
	}

	/**
	 * Refresh the package lists, then simulate the upgrade (root).
	 *
	 * @return array<string, mixed>
	 */
	public static function preview(): array {
		putenv('LC_ALL=C');
		[, $updErr, $updCode] = Util::run(['apt-get', 'update', '-qq'], 180);
		[$out, $err, $code] = Util::run(['apt-get', '-s', 'upgrade'], 120);
		$plan = self::parse($out);
		$plan['error'] = $code !== 0 ? trim($err) : ($updCode !== 0 ? trim($updErr) : null);
		return $plan;
	}

	/**
	 * Read `apt-get -s upgrade` output.
	 *
	 * @return array{packages: list<array<string, mixed>>, kept_back: list<string>, docker: bool, web: bool}
	 */
	public static function parse(string $out): array {
		$packages = [];
		preg_match_all('/^Inst (\S+) \[([^\]]+)\] \((\S+) ([^)]*)\)/m', $out, $m, PREG_SET_ORDER);
		foreach ($m as $line) {
			$packages[] = [
				'name'     => $line[1],
				'from'     => $line[2],
				'to'       => $line[3],
				'security' => str_contains($line[4], '-security'),
				'kernel'   => preg_match(self::KERNEL, $line[1]) === 1,
			];
		}
		$kept = [];
		if (preg_match('/kept back:\n((?:[ \t]+\S.*\n?)+)/', $out, $k) === 1) {
			$kept = preg_split('/\s+/', trim($k[1])) ?: [];
		}
		$names = array_column($packages, 'name');
		$any = static fn (string $pattern): bool => preg_grep($pattern, $names) !== [];
		return [
			'packages'  => $packages,
			'kept_back' => array_values($kept),
			'docker'    => $any('/^(docker-|containerd)/'),
			'web'       => $any('/^(apache2|nginx|php\d|libapache2-mod-php)/'),
		];
	}

	/**
	 * What runs now: failed units, running containers, services that answer (root for Docker).
	 *
	 * @return array{units: list<string>, containers: list<string>, services: list<string>}
	 */
	public static function health(Config $config): array {
		[$out] = Util::run(['systemctl', '--failed', '--no-legend', '--plain'], 15);
		$units = [];
		foreach (explode("\n", trim($out)) as $line) {
			$unit = strtok(trim($line), ' ');
			if (is_string($unit) && $unit !== '') {
				$units[] = $unit;
			}
		}
		[$out, , $code] = Util::run(['docker', 'ps', '--format', '{{.Names}}|{{.Status}}'], 15);
		$containers = [];
		if ($code === 0) {
			foreach (explode("\n", trim($out)) as $line) {
				[$name, $status] = array_pad(explode('|', $line, 2), 2, '');
				if ($name !== '' && str_starts_with($status, 'Up') && !str_contains($status, '(unhealthy)')) {
					$containers[] = $name;
				}
			}
		}
		$services = [];
		foreach (Metrics::services($config) as $svc) {
			if ($svc['up']) {
				$services[] = $svc['name'];
			}
		}
		return ['units' => $units, 'containers' => $containers, 'services' => $services];
	}

	/**
	 * What broke compared with a reading taken before: new failed units, containers or services gone.
	 *
	 * @param array{units: list<string>, containers: list<string>, services: list<string>} $before
	 * @param array{units: list<string>, containers: list<string>, services: list<string>} $now
	 * @return list<array{kind: string, name: string}>
	 */
	public static function problems(array $before, array $now): array {
		$list = [];
		foreach (array_diff($now['units'], $before['units']) as $unit) {
			$list[] = ['kind' => 'unit', 'name' => $unit];
		}
		foreach (array_diff($before['containers'], $now['containers']) as $name) {
			$list[] = ['kind' => 'container', 'name' => $name];
		}
		foreach (array_diff($before['services'], $now['services']) as $name) {
			$list[] = ['kind' => 'service', 'name' => $name];
		}
		return $list;
	}

	/**
	 * @return array<string, mixed>|null
	 */
	public function job(): ?array {
		return Util::readJson($this->jobFile());
	}

	/**
	 * @return list<array<string, mixed>> newest first
	 */
	public function snapshots(): array {
		$index = Util::readJson($this->indexFile());
		return is_array($index) && array_is_list($index) ? $index : [];
	}

	/**
	 * @return array{since: int|null, snapshot: string|null, packages: list<string>}
	 */
	public function held(): array {
		$held = Util::readJson($this->heldFile()) ?? [];
		return [
			'since'    => isset($held['since']) ? (int) $held['since'] : null,
			'snapshot' => isset($held['snapshot']) ? (string) $held['snapshot'] : null,
			'packages' => array_values(array_filter((array) ($held['packages'] ?? []), 'is_string')),
		];
	}

	public static function running(): bool {
		[$out] = Util::run(['systemctl', 'is-active', self::UNIT], 5);
		return in_array(trim($out), ['active', 'activating'], true);
	}

	/**
	 * What the updates tile needs, cheap enough for every refresh.
	 *
	 * @return array<string, mixed>
	 */
	public function summary(): array {
		$job = $this->job();
		$snapshots = $this->snapshots();
		return [
			'running'  => self::running(),
			'job'      => $job === null ? null : [
				'id'       => $job['id'] ?? null,
				'mode'     => $job['mode'] ?? null,
				'phase'    => $job['phase'] ?? null,
				'ok'       => $job['ok'] ?? null,
				'finished' => $job['finished'] ?? null,
				'count'    => count((array) ($job['packages'] ?? [])),
				'problems' => count((array) ($job['problems'] ?? [])),
			],
			'held'     => count($this->held()['packages']),
			'snapshot' => $snapshots[0]['id'] ?? null,
		];
	}
}
