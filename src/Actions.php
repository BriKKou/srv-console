<?php
declare(strict_types=1);

namespace SrvConsole;

/**
 * What the action buttons are allowed to do. Checked twice: by the web
 * endpoint, then again by the root helper against live data.
 */
final class Actions {
	private const NAME = '/^[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$/';

	/** Verbs that read a drive's SMART report or start its short self-test. */
	public const SMART_VERBS = ['smart', 'smart-test'];

	/** Verbs for system packages: list what would change, upgrade, put a snapshot back, release held packages. */
	public const APT_VERBS = ['apt-preview', 'apt-upgrade', 'apt-rollback', 'apt-release'];

	/**
	 * Targets the UI may offer, given the containers the collector saw.
	 *
	 * @param list<array<string, mixed>> $containers
	 * @return array{actions: bool, reboot: bool, smart: bool, apt: bool, containers: list<string>, units: list<string>}
	 */
	public static function capabilities(Config $config, array $containers): array {
		if (!$config->get('actions.enabled', false)) {
			return ['actions' => false, 'reboot' => false, 'smart' => false, 'apt' => false, 'containers' => [], 'units' => []];
		}
		$names = array_column($containers, 'name');
		$policy = $config->get('actions.containers', 'all');
		$allowed = $policy === 'all' ? $names : array_values(array_intersect((array) $policy, $names));
		return [
			'actions'    => true,
			'reboot'     => (bool) $config->get('actions.reboot', false),
			'smart'      => self::smartAllowed($config),
			'apt'        => self::aptAllowed($config),
			'containers' => array_values($allowed),
			'units'      => array_values(array_map('strval', (array) $config->get('actions.units', []))),
		];
	}

	/**
	 * Decide whether a request is allowed.
	 *
	 * @param list<string> $knownContainers container names that exist right now
	 * @param list<string> $pending         containers with a newer image waiting (images.status_file)
	 * @param list<string> $knownDrives     physical drives that exist right now
	 * @param list<string> $snapshots       package snapshots that exist right now
	 * @return array{kind: string}|array{error: string}
	 */
	public static function resolve(Config $config, string $verb, string $target, array $knownContainers, array $pending = [], array $knownDrives = [], array $snapshots = []): array {
		if (!$config->get('actions.enabled', false)) {
			return ['error' => 'actions are disabled'];
		}
		if ($verb === 'reboot') {
			return $target === 'now' && $config->get('actions.reboot', false) ? ['kind' => 'reboot'] : ['error' => 'reboot is not allowed'];
		}
		if (in_array($verb, self::SMART_VERBS, true)) {
			if (!self::smartAllowed($config)) {
				return ['error' => 'SMART is disabled'];
			}
			if (preg_match(Smart::DRIVE, $target) !== 1 || !in_array($target, $knownDrives, true)) {
				return ['error' => 'unknown drive'];
			}
			return ['kind' => $verb === 'smart' ? 'smart' : 'smart-test'];
		}
		if (in_array($verb, self::APT_VERBS, true)) {
			if (!self::aptAllowed($config)) {
				return ['error' => 'system updates are disabled'];
			}
			if ($verb === 'apt-rollback') {
				return preg_match(Apt::SNAPSHOT_ID, $target) === 1 && in_array($target, $snapshots, true) ? ['kind' => $verb] : ['error' => 'unknown snapshot'];
			}
			return $target === 'now' ? ['kind' => $verb] : ['error' => 'invalid request'];
		}
		if (!in_array($verb, ['restart', 'update'], true) || preg_match(self::NAME, $target) !== 1) {
			return ['error' => 'invalid request'];
		}
		if ($verb === 'restart' && in_array($target, array_map('strval', (array) $config->get('actions.units', [])), true)) {
			return ['kind' => 'unit'];
		}
		$policy = $config->get('actions.containers', 'all');
		$listed = $policy === 'all' || in_array($target, (array) $policy, true);
		if (!$listed || !in_array($target, $knownContainers, true)) {
			return ['error' => 'target is not allowed'];
		}
		if ($verb === 'update') {
			return in_array($target, $pending, true) ? ['kind' => 'update'] : ['error' => 'no update waiting for this container'];
		}
		return ['kind' => 'container'];
	}

	/**
	 * The SMART button rides on the actions switch, unless SMART itself is turned off.
	 */
	private static function smartAllowed(Config $config): bool {
		return (bool) $config->get('actions.smart', true) && (bool) $config->get('smart.enabled', true);
	}

	/**
	 * System upgrades are off unless asked for, and need the updates part of the collector.
	 */
	private static function aptAllowed(Config $config): bool {
		return (bool) $config->get('actions.apt', false) && (bool) $config->get('updates.enabled', true);
	}

	/**
	 * Drives listed under the disks of a collector snapshot.
	 *
	 * @param array<string, mixed>|null $status
	 * @return list<string>
	 */
	public static function snapshotDrives(?array $status): array {
		$drives = [];
		foreach ($status['disks'] ?? [] as $d) {
			foreach ((array) ($d['drives'] ?? []) as $drive) {
				if (is_string($drive)) {
					$drives[] = $drive;
				}
			}
		}
		return array_values(array_unique($drives));
	}
}
