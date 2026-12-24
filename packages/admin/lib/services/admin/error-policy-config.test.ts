import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GatewayRepositories } from '@octafuse/core';
import {
	CIRCUIT_BREAKER_POLICY_KEY,
	DEFAULT_CIRCUIT_BREAKER_POLICY,
} from '@octafuse/core/lib/circuit-breaker-policy';
import {
	ALERT_WEBHOOK_POLICY_KEY,
	DEFAULT_ALERT_WEBHOOK_POLICY,
} from '@octafuse/core/lib/alert-webhook-policy';
import {
	DEFAULT_UPSTREAM_TIMEOUT_POLICY,
	UPSTREAM_TIMEOUT_POLICY_KEY,
} from '@octafuse/core/lib/upstream-timeout-policy';
import { updateAdminSystemConfigService } from './dashboard-service';

function makeRepos() {
	const store = new Map<string, string>();
	const repos = {
		systemConfig: {
			getConfig: async (key: string) => store.get(key) ?? null,
			upsertSystemConfigValue: async (key: string, value: string) => {
				store.set(key, value);
			},
		},
	} as unknown as { systemConfig: Pick<GatewayRepositories['systemConfig'], 'getConfig' | 'upsertSystemConfigValue'> };
	return { store, repos };
}

describe('updateAdminSystemConfigService — error & circuit policies', () => {
	it('accepts valid CIRCUIT_BREAKER_POLICY and allows empty reset', async () => {
		const { store, repos } = makeRepos();
		await updateAdminSystemConfigService(repos, {
			key: CIRCUIT_BREAKER_POLICY_KEY,
			value: JSON.stringify({ ...DEFAULT_CIRCUIT_BREAKER_POLICY, reset_epoch: 12345 }),
		});
		const saved = JSON.parse(store.get(CIRCUIT_BREAKER_POLICY_KEY)!);
		assert.equal(saved.reset_epoch, 12345);

		await updateAdminSystemConfigService(repos, {
			key: CIRCUIT_BREAKER_POLICY_KEY,
			value: '   ',
		});
		assert.equal(store.get(CIRCUIT_BREAKER_POLICY_KEY), '');
	});

	it('rejects malformed CIRCUIT_BREAKER_POLICY with 400', async () => {
		const { repos } = makeRepos();
		await assert.rejects(
			() =>
				updateAdminSystemConfigService(repos, {
					key: CIRCUIT_BREAKER_POLICY_KEY,
					value: '{"user_model":{"enabled":"bad"}}',
				}),
			(err: unknown) => typeof err === 'object' && err !== null && (err as { status?: number }).status === 400
		);
		await assert.rejects(
			() =>
				updateAdminSystemConfigService(repos, {
					key: CIRCUIT_BREAKER_POLICY_KEY,
					value: JSON.stringify({
						...DEFAULT_CIRCUIT_BREAKER_POLICY,
						failover: {
							...DEFAULT_CIRCUIT_BREAKER_POLICY.failover,
							rules: {
								...DEFAULT_CIRCUIT_BREAKER_POLICY.failover.rules,
								'upstream.timeout': { enabled: true, max_switches: 99 },
							},
						},
					}),
				}),
			(err: unknown) => typeof err === 'object' && err !== null && (err as { status?: number }).status === 400
		);
		await assert.rejects(
			() =>
				updateAdminSystemConfigService(repos, {
					key: CIRCUIT_BREAKER_POLICY_KEY,
					value: JSON.stringify({
						...DEFAULT_CIRCUIT_BREAKER_POLICY,
						failover: {
							...DEFAULT_CIRCUIT_BREAKER_POLICY.failover,
							rules: {
								...DEFAULT_CIRCUIT_BREAKER_POLICY.failover.rules,
								'upstream.timeout': 'yes',
							},
						},
					}),
				}),
			(err: unknown) => typeof err === 'object' && err !== null && (err as { status?: number }).status === 400
		);
	});

	it('normalizes legacy CIRCUIT_BREAKER_POLICY and persists custom per-rule max_switches', async () => {
		const { store, repos } = makeRepos();
		await updateAdminSystemConfigService(repos, {
			key: CIRCUIT_BREAKER_POLICY_KEY,
			value: JSON.stringify({
				user_model: DEFAULT_CIRCUIT_BREAKER_POLICY.user_model,
				provider: DEFAULT_CIRCUIT_BREAKER_POLICY.provider,
			}),
		});
		const legacySaved = JSON.parse(store.get(CIRCUIT_BREAKER_POLICY_KEY)!);
		assert.deepEqual(legacySaved.failover, DEFAULT_CIRCUIT_BREAKER_POLICY.failover);

		// Legacy boolean rule map still works and normalizes to max_switches: 0
		await updateAdminSystemConfigService(repos, {
			key: CIRCUIT_BREAKER_POLICY_KEY,
			value: JSON.stringify({
				...DEFAULT_CIRCUIT_BREAKER_POLICY,
				failover: {
					enabled: true,
					rules: {
						'upstream.not_found': true,
					},
				},
			}),
		});
		const legacyBoolSaved = JSON.parse(store.get(CIRCUIT_BREAKER_POLICY_KEY)!);
		assert.deepEqual(legacyBoolSaved.failover.rules['upstream.not_found'], {
			enabled: true,
			max_switches: 0,
		});

		await updateAdminSystemConfigService(repos, {
			key: CIRCUIT_BREAKER_POLICY_KEY,
			value: JSON.stringify({
				...DEFAULT_CIRCUIT_BREAKER_POLICY,
				failover: {
					enabled: false,
					rules: {
						...DEFAULT_CIRCUIT_BREAKER_POLICY.failover.rules,
						'upstream.not_found': { enabled: true, max_switches: 2 },
					},
				},
			}),
		});
		const customSaved = JSON.parse(store.get(CIRCUIT_BREAKER_POLICY_KEY)!);
		assert.equal(customSaved.failover.enabled, false);
		assert.deepEqual(customSaved.failover.rules['upstream.not_found'], {
			enabled: true,
			max_switches: 2,
		});
	});

	it('accepts valid ALERT_WEBHOOK_POLICY and rejects invalid priority', async () => {
		const { store, repos } = makeRepos();
		await updateAdminSystemConfigService(repos, {
			key: ALERT_WEBHOOK_POLICY_KEY,
			value: JSON.stringify({ ...DEFAULT_ALERT_WEBHOOK_POLICY, dedup_window_seconds: 120 }),
		});
		const saved = JSON.parse(store.get(ALERT_WEBHOOK_POLICY_KEY)!);
		assert.equal(saved.dedup_window_seconds, 120);

		await assert.rejects(
			() =>
				updateAdminSystemConfigService(repos, {
					key: ALERT_WEBHOOK_POLICY_KEY,
					value: JSON.stringify({
						...DEFAULT_ALERT_WEBHOOK_POLICY,
						rules: {
							...DEFAULT_ALERT_WEBHOOK_POLICY.rules,
							'upstream.auth_failed': { enabled: true, priority: 'P9' },
						},
					}),
				}),
			(err: unknown) => typeof err === 'object' && err !== null && (err as { status?: number }).status === 400
		);
	});

	it('stores client cancellation independently and rejects unsupported billing and invalid deadlines', async () => {
		const { store, repos } = makeRepos();
		const key = 'CLIENT_ABORT_POLICY';
		await updateAdminSystemConfigService(repos, { key, value: '{"before_first_event":"cancel"}' });
		await updateAdminSystemConfigService(repos, { key: UPSTREAM_TIMEOUT_POLICY_KEY, value: '{"image_timeout_ms":5000}' });
		assert.deepEqual(JSON.parse(store.get(key)!), { before_first_event: 'cancel', drain_timeout_ms: 90000 });
		for (const value of ['{', '[]', '{"before_first_event":"ignore"}', '{"drain_timeout_ms":0}', '{"drain_timeout_ms":601000}', '{"billing":"free"}']) {
			await assert.rejects(() => updateAdminSystemConfigService(repos, { key, value }), { status: 400 });
		}
		await updateAdminSystemConfigService(repos, { key, value: '' });
		assert.equal(store.get(key), '');
	});

	it('accepts valid UPSTREAM_TIMEOUT_POLICY, allows empty reset, and rejects out-of-range values', async () => {
		const { store, repos } = makeRepos();
		await updateAdminSystemConfigService(repos, {
			key: UPSTREAM_TIMEOUT_POLICY_KEY,
			value: JSON.stringify({
				...DEFAULT_UPSTREAM_TIMEOUT_POLICY,
				stream_first_chunk_timeout_ms: 90_000,
				image_timeout_ms: 900_000,
			}),
		});
		const saved = JSON.parse(store.get(UPSTREAM_TIMEOUT_POLICY_KEY)!);
		assert.equal(saved.stream_first_chunk_timeout_ms, 90_000);
		assert.equal(saved.image_timeout_ms, 900_000);

		await updateAdminSystemConfigService(repos, {
			key: UPSTREAM_TIMEOUT_POLICY_KEY,
			value: '   ',
		});
		assert.equal(store.get(UPSTREAM_TIMEOUT_POLICY_KEY), '');

		await assert.rejects(
			() =>
				updateAdminSystemConfigService(repos, {
					key: UPSTREAM_TIMEOUT_POLICY_KEY,
					value: JSON.stringify({ image_timeout_ms: 0 }),
				}),
			(err: unknown) => typeof err === 'object' && err !== null && (err as { status?: number }).status === 400
		);
	});
});
