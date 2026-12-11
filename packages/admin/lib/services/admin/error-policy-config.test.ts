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
});
