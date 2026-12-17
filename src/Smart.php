<?php
declare(strict_types=1);

namespace SrvConsole;

/**
 * On-demand SMART: which physical drives sit under a mount point, the full
 * report of one drive, and its short self-test. The lookups read sysfs only
 * (no I/O to the drive); reading or testing runs through the root helper.
 */
final class Smart {
	/** Whole-disk block device names the buttons may target. */
	public const DRIVE = '/^(sd[a-z]{1,3}|hd[a-z]|vd[a-z]{1,2}|xvd[a-z]{1,2}|nvme\d{1,3}n\d{1,3}|mmcblk\d{1,3})$/';

	/** Device types tried in turn: some USB enclosures only answer the 12-byte SAT variant. */
	private const TYPES = ['auto', 'sat', 'sat,12'];

	/** ATA attributes worth showing on their own, by id. */
	private const ATA_COUNTERS = [5 => 'reallocated', 197 => 'pending', 198 => 'uncorrectable', 199 => 'crc'];

	/**
	 * Physical drives behind a mount source (/dev/sda1, an LVM volume, a RAID array...), from sysfs.
	 *
	 * @return list<string> e.g. ['sda']
	 */
	public static function drives(string $source): array {
		if (!str_starts_with($source, '/dev/')) {
			return [];
		}
		$real = realpath($source);
		if ($real === false) {
			return [];
		}
		$found = [];
		self::walk(basename($real), $found, 0);
		return array_values(array_unique($found));
	}

	/**
	 * @param list<string> $found
	 */
	private static function walk(string $block, array &$found, int $depth): void {
		$sys = '/sys/class/block/' . $block;
		if ($depth > 8 || !is_dir($sys)) {
			return;
		}
		$slaves = glob($sys . '/slaves/*') ?: [];
		if ($slaves !== []) {
			foreach ($slaves as $slave) {
				self::walk(basename($slave), $found, $depth + 1);
			}
			return;
		}
		if (is_file($sys . '/partition')) {
			$parent = realpath($sys);
			$block = $parent === false ? '' : basename(dirname($parent));
		}
		if (preg_match(self::DRIVE, $block) === 1) {
			$found[] = $block;
		}
	}

	/**
	 * Whether a drive exists on this machine right now.
	 */
	public static function exists(string $drive): bool {
		return preg_match(self::DRIVE, $drive) === 1 && is_dir('/sys/block/' . $drive);
	}

	/**
	 * Match an exclude list against the device path, its /dev/disk/by-id names
	 * and the model reported by sysfs (no I/O to the drive).
	 *
	 * @param list<string> $exclude lowercase needles
	 */
	public static function excluded(string $device, array $exclude): bool {
		if ($exclude === []) {
			return false;
		}
		$names = [$device];
		$real = realpath($device) ?: $device;
		foreach (glob('/dev/disk/by-id/*') ?: [] as $link) {
			if (realpath($link) === $real) {
				$names[] = basename($link);
			}
		}
		$block = basename($real);
		$names[] = Util::read('/sys/block/' . $block . '/device/model') ?? '';
		$names[] = Util::read('/sys/block/' . $block . '/device/vendor') ?? '';
		$haystack = strtolower(implode(' ', $names));
		foreach ($exclude as $needle) {
			if ($needle !== '' && str_contains($haystack, $needle)) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Full SMART report of one drive (root only). Wakes the drive up: only run on request.
	 *
	 * @param string|null $type device type from the config, tried first
	 * @return array{type: string, json: array<string, mixed>} best answer, possibly without SMART data
	 */
	public static function read(string $drive, ?string $type): array {
		$device = '/dev/' . $drive;
		$types = self::TYPES;
		[$scan] = Util::run(['smartctl', '--scan', '--json'], 15);
		foreach (json_decode($scan, true)['devices'] ?? [] as $d) {
			if (($d['name'] ?? '') === $device && is_string($d['type'] ?? null)) {
				array_unshift($types, $d['type']);
			}
		}
		if ($type !== null && $type !== '') {
			array_unshift($types, $type);
		}
		$best = ['type' => 'auto', 'json' => []];
		foreach (array_unique($types) as $t) {
			[$out] = Util::run(['smartctl', '-j', '-a', '-d', $t, $device], 60);
			$json = json_decode($out, true);
			if (!is_array($json)) {
				continue;
			}
			if (self::readable($json)) {
				return ['type' => $t, 'json' => $json];
			}
			// Keep the answer that says the most about the drive, for the explanation
			if ($best['json'] === [] || (isset($json['model_name']) && !isset($best['json']['model_name']))) {
				$best = ['type' => $t, 'json' => $json];
			}
		}
		return $best;
	}

	/**
	 * @param array<string, mixed> $j
	 */
	private static function readable(array $j): bool {
		return isset($j['smart_status']) || isset($j['ata_smart_attributes']) || isset($j['nvme_smart_health_information_log']);
	}

	/**
	 * What the dialog shows, from a smartctl JSON answer.
	 *
	 * @param array<string, mixed> $j
	 * @return array<string, mixed>
	 */
	public static function summary(string $drive, string $type, array $j, bool $excluded): array {
		$attrs = [];
		$counters = [];
		foreach ($j['ata_smart_attributes']['table'] ?? [] as $a) {
			$raw = $a['raw']['value'] ?? null;
			$attrs[] = [
				'id'     => (int) ($a['id'] ?? 0),
				'name'   => (string) ($a['name'] ?? ''),
				'value'  => $a['value'] ?? null,
				'worst'  => $a['worst'] ?? null,
				'thresh' => $a['thresh'] ?? null,
				'raw'    => (string) ($a['raw']['string'] ?? $raw ?? ''),
				'failed' => ($a['when_failed'] ?? '') !== '',
			];
			$key = self::ATA_COUNTERS[(int) ($a['id'] ?? 0)] ?? null;
			if ($key !== null && is_int($raw)) {
				$counters[] = ['key' => $key, 'value' => $raw, 'bad' => $raw > 0];
			}
		}
		$nvme = $j['nvme_smart_health_information_log'] ?? null;
		if (is_array($nvme)) {
			foreach (['percentage_used' => 'wear', 'media_errors' => 'media_errors', 'available_spare' => 'spare'] as $field => $key) {
				if (isset($nvme[$field])) {
					$value = (int) $nvme[$field];
					$bad = $key === 'spare' ? $value <= (int) ($nvme['available_spare_threshold'] ?? 10) : ($key === 'media_errors' ? $value > 0 : $value >= 90);
					$counters[] = ['key' => $key, 'value' => $value, 'bad' => $bad];
				}
			}
		}
		$messages = [];
		foreach ($j['smartctl']['messages'] ?? [] as $m) {
			if (is_string($m['string'] ?? null)) {
				$messages[] = $m['string'];
			}
		}
		return [
			'drive'      => $drive,
			// What "auto" resolved to, as smartctl reports it
			'type'       => (string) ($j['device']['type'] ?? $type),
			'available'  => self::readable($j),
			'excluded'   => $excluded,
			'model'      => $j['model_name'] ?? $j['scsi_model_name'] ?? $j['product'] ?? null,
			'serial'     => $j['serial_number'] ?? null,
			'firmware'   => $j['firmware_version'] ?? $j['revision'] ?? null,
			'capacity'   => $j['user_capacity']['bytes'] ?? null,
			'protocol'   => $j['device']['protocol'] ?? null,
			'passed'     => $j['smart_status']['passed'] ?? null,
			'temp'       => $j['temperature']['current'] ?? null,
			'hours'      => $j['power_on_time']['hours'] ?? null,
			'cycles'     => $j['power_cycle_count'] ?? null,
			'counters'   => $counters,
			'test'       => self::selfTest($j),
			'attributes' => $attrs,
			'messages'   => array_slice($messages, 0, 5),
		];
	}

	/**
	 * Self-test state and last result, ATA or NVMe.
	 *
	 * @param array<string, mixed> $j
	 * @return array{supported: bool, running: bool, remaining: int|null, minutes: int|null, last: array<string, mixed>|null}
	 */
	private static function selfTest(array $j): array {
		$ata = $j['ata_smart_data'] ?? null;
		if (is_array($ata)) {
			$status = $ata['self_test']['status'] ?? [];
			$value = (int) ($status['value'] ?? 0);
			$last = $j['ata_smart_self_test_log']['standard']['table'][0] ?? null;
			return [
				'supported' => (bool) ($ata['capabilities']['self_tests_supported'] ?? false),
				// 0xF0-0xFF: a self-test is running, the low nibble counts tenths remaining
				'running'   => $value >= 240,
				'remaining' => $value >= 240 ? (int) ($status['remaining_percent'] ?? ($value - 240) * 10) : null,
				'minutes'   => isset($ata['self_test']['polling_minutes']['short']) ? (int) $ata['self_test']['polling_minutes']['short'] : null,
				'last'      => is_array($last) ? [
					'kind'   => (string) ($last['type']['string'] ?? ''),
					'result' => (string) ($last['status']['string'] ?? ''),
					'passed' => $last['status']['passed'] ?? null,
					'hours'  => $last['lifetime_hours'] ?? null,
				] : null,
			];
		}
		$log = $j['nvme_self_test_log'] ?? null;
		if (is_array($log)) {
			$current = (int) ($log['current_self_test_operation']['value'] ?? 0);
			$last = $log['table'][0] ?? null;
			return [
				'supported' => true,
				'running'   => $current !== 0,
				'remaining' => $current !== 0 && isset($log['current_self_test_completion_percent']) ? 100 - (int) $log['current_self_test_completion_percent'] : null,
				'minutes'   => null,
				'last'      => is_array($last) ? [
					'kind'   => (string) ($last['self_test_code']['string'] ?? ''),
					'result' => (string) ($last['self_test_result']['string'] ?? ''),
					'passed' => isset($last['self_test_result']['value']) ? (int) $last['self_test_result']['value'] === 0 : null,
					'hours'  => $last['power_on_hours'] ?? null,
				] : null,
			];
		}
		return ['supported' => false, 'running' => false, 'remaining' => null, 'minutes' => null, 'last' => null];
	}
}
