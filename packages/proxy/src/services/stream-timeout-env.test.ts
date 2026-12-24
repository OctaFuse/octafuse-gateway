import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { DEFAULT_UPSTREAM_TIMEOUT_POLICY, UPSTREAM_TIMEOUT_POLICY_KEY } from '@octafuse/core/lib/upstream-timeout-policy';
import {
	DEFAULT_STREAM_FIRST_CHUNK_TIMEOUT_MS,
	DEFAULT_STREAM_HEADERS_TIMEOUT_MS,
	DEFAULT_STREAM_IDLE_TIMEOUT_MS,
	DEFAULT_USAGE_SAFETY_TIMEOUT_MS,
	parsePositiveTimeoutMs,
	resolveStreamTimeouts,
} from './stream-timeout-env';
import {
	DEFAULT_ASR_TIMEOUT_MS,
	DEFAULT_EMBEDDING_TIMEOUT_MS,
	DEFAULT_IMAGE_TIMEOUT_MS,
	DEFAULT_TTS_TIMEOUT_MS,
	refreshUpstreamTimeoutPolicy,
	resetUpstreamTimeoutPolicyForTests,
	resolveAsrTimeoutMs,
	resolveEmbeddingTimeoutMs,
	resolveImageTimeoutMs,
	resolveModelKindTimeouts,
	resolveTtsTimeoutMs,
	setCurrentUpstreamTimeoutPolicy,
} from './upstream-timeout-env';

afterEach(() => {
	resetUpstreamTimeoutPolicyForTests();
});

const ENV_KEYS = [
	'STREAM_FIRST_CHUNK_TIMEOUT_MS',
	'STREAM_IDLE_TIMEOUT_MS',
	'USAGE_SAFETY_TIMEOUT_MS',
	'STREAM_HEADERS_TIMEOUT_MS',
	'IMAGE_TIMEOUT_MS',
	'ASR_TIMEOUT_MS',
	'TTS_TIMEOUT_MS',
	'EMBEDDING_TIMEOUT_MS',
] as const;

function withProcessEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
	const saved: Record<string, string | undefined> = {};
	for (const key of ENV_KEYS) {
		saved[key] = process.env[key];
		delete process.env[key];
	}
	for (const [key, value] of Object.entries(overrides)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try {
		fn();
	} finally {
		for (const key of ENV_KEYS) {
			if (saved[key] === undefined) delete process.env[key];
			else process.env[key] = saved[key];
		}
	}
}

it('keeps proxy fallbacks aligned with the shared policy shown in Admin', () => {
	withProcessEnv({}, () => {
		const stream = resolveStreamTimeouts();
		const other = resolveModelKindTimeouts();
		assert.deepEqual({
			stream_headers_timeout_ms: stream.headersTimeoutMs,
			stream_first_chunk_timeout_ms: stream.firstChunkTimeoutMs,
			stream_idle_timeout_ms: stream.idleTimeoutMs,
			image_timeout_ms: other.imageTimeoutMs,
			asr_timeout_ms: other.asrTimeoutMs,
			tts_timeout_ms: other.ttsTimeoutMs,
			embedding_timeout_ms: other.embeddingTimeoutMs,
		}, DEFAULT_UPSTREAM_TIMEOUT_POLICY);
	});
});

describe('parsePositiveTimeoutMs', () => {
	it('falls back for empty, zero, negative, and garbage', () => {
		assert.equal(parsePositiveTimeoutMs(undefined, 9), 9);
		assert.equal(parsePositiveTimeoutMs('', 9), 9);
		assert.equal(parsePositiveTimeoutMs('  ', 9), 9);
		assert.equal(parsePositiveTimeoutMs('0', 9), 9);
		assert.equal(parsePositiveTimeoutMs('-1', 9), 9);
		assert.equal(parsePositiveTimeoutMs('abc', 9), 9);
	});

	it('accepts positive integers and truncates numbers', () => {
		assert.equal(parsePositiveTimeoutMs('80000', 9), 80_000);
		assert.equal(parsePositiveTimeoutMs(' 180000 ', 9), 180_000);
		assert.equal(parsePositiveTimeoutMs(12.9, 9), 12);
	});
});

describe('resolveStreamTimeouts', () => {
	it('uses code defaults when unset', () => {
		withProcessEnv({}, () => {
			assert.deepEqual(resolveStreamTimeouts(), {
				firstChunkTimeoutMs: DEFAULT_STREAM_FIRST_CHUNK_TIMEOUT_MS,
				idleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
				usageSafetyTimeoutMs: DEFAULT_USAGE_SAFETY_TIMEOUT_MS,
				headersTimeoutMs: DEFAULT_STREAM_HEADERS_TIMEOUT_MS,
			});
		});
	});

	it('reads process.env on Node', () => {
		withProcessEnv(
			{
				STREAM_FIRST_CHUNK_TIMEOUT_MS: '180000',
				STREAM_IDLE_TIMEOUT_MS: '80000',
				USAGE_SAFETY_TIMEOUT_MS: '900000',
				STREAM_HEADERS_TIMEOUT_MS: '45000',
			},
			() => {
				assert.deepEqual(resolveStreamTimeouts(), {
					firstChunkTimeoutMs: 180_000,
					idleTimeoutMs: 80_000,
					usageSafetyTimeoutMs: 900_000,
					headersTimeoutMs: 45_000,
				});
			}
		);
	});

	it('prefers Worker bindings over process.env', () => {
		withProcessEnv({ STREAM_IDLE_TIMEOUT_MS: '80000' }, () => {
			assert.deepEqual(
				resolveStreamTimeouts({ STREAM_IDLE_TIMEOUT_MS: '45000' }),
				{
					firstChunkTimeoutMs: DEFAULT_STREAM_FIRST_CHUNK_TIMEOUT_MS,
					idleTimeoutMs: 45_000,
					usageSafetyTimeoutMs: DEFAULT_USAGE_SAFETY_TIMEOUT_MS,
					headersTimeoutMs: DEFAULT_STREAM_HEADERS_TIMEOUT_MS,
				}
			);
		});
	});
});

describe('resolveModelKindTimeouts', () => {
	it('uses code defaults when unset', () => {
		withProcessEnv({}, () => {
			assert.deepEqual(resolveModelKindTimeouts(), {
				imageTimeoutMs: DEFAULT_IMAGE_TIMEOUT_MS,
				asrTimeoutMs: DEFAULT_ASR_TIMEOUT_MS,
				ttsTimeoutMs: DEFAULT_TTS_TIMEOUT_MS,
				embeddingTimeoutMs: DEFAULT_EMBEDDING_TIMEOUT_MS,
			});
			assert.equal(resolveImageTimeoutMs(), 600_000);
			assert.equal(resolveAsrTimeoutMs(), 120_000);
			assert.equal(resolveTtsTimeoutMs(), 120_000);
			assert.equal(resolveEmbeddingTimeoutMs(), 60_000);
		});
	});

	it('reads process.env on Node and falls back on invalid values', () => {
		withProcessEnv(
			{
				IMAGE_TIMEOUT_MS: '900000',
				ASR_TIMEOUT_MS: '0',
				TTS_TIMEOUT_MS: '-5',
				EMBEDDING_TIMEOUT_MS: '30000',
			},
			() => {
				assert.deepEqual(resolveModelKindTimeouts(), {
					imageTimeoutMs: 900_000,
					asrTimeoutMs: DEFAULT_ASR_TIMEOUT_MS,
					ttsTimeoutMs: DEFAULT_TTS_TIMEOUT_MS,
					embeddingTimeoutMs: 30_000,
				});
			}
		);
	});

	it('prefers Worker bindings over process.env', () => {
		withProcessEnv(
			{
				IMAGE_TIMEOUT_MS: '900000',
				TTS_TIMEOUT_MS: '180000',
			},
			() => {
				assert.deepEqual(
					resolveModelKindTimeouts({
						IMAGE_TIMEOUT_MS: '420000',
						ASR_TIMEOUT_MS: '90000',
						EMBEDDING_TIMEOUT_MS: 'invalid',
					}),
					{
						imageTimeoutMs: 420_000,
						asrTimeoutMs: 90_000,
						ttsTimeoutMs: 180_000,
						embeddingTimeoutMs: DEFAULT_EMBEDDING_TIMEOUT_MS,
					}
				);
			}
		);
	});
});

describe('system_config UPSTREAM_TIMEOUT_POLICY overrides', () => {
	it('overrides env and bindings while leaving usageSafetyTimeoutMs on env/default', async () => {
		await refreshUpstreamTimeoutPolicy({
			systemConfig: {
				getConfig: async (key: string) =>
					key === UPSTREAM_TIMEOUT_POLICY_KEY
						? JSON.stringify({
								stream_headers_timeout_ms: 45_000,
								stream_first_chunk_timeout_ms: 150_000,
								stream_idle_timeout_ms: 75_000,
								image_timeout_ms: 720_000,
								asr_timeout_ms: 95_000,
								tts_timeout_ms: 135_000,
								embedding_timeout_ms: 40_000,
							})
						: null,
			} as unknown as Parameters<typeof refreshUpstreamTimeoutPolicy>[0]['systemConfig'],
		});

		withProcessEnv(
			{
				STREAM_HEADERS_TIMEOUT_MS: '30000',
				USAGE_SAFETY_TIMEOUT_MS: '700000',
				IMAGE_TIMEOUT_MS: '300000',
			},
			() => {
				assert.deepEqual(resolveStreamTimeouts({ STREAM_IDLE_TIMEOUT_MS: '20000' }), {
					headersTimeoutMs: 45_000,
					firstChunkTimeoutMs: 150_000,
					idleTimeoutMs: 75_000,
					usageSafetyTimeoutMs: 700_000,
				});
				assert.deepEqual(resolveModelKindTimeouts({ IMAGE_TIMEOUT_MS: '200000' }), {
					imageTimeoutMs: 720_000,
					asrTimeoutMs: 95_000,
					ttsTimeoutMs: 135_000,
					embeddingTimeoutMs: 40_000,
				});
			}
		);

		setCurrentUpstreamTimeoutPolicy(null);
		withProcessEnv({ IMAGE_TIMEOUT_MS: '300000' }, () => {
			assert.equal(resolveImageTimeoutMs(), 300_000);
		});
	});
});

describe('client cancellation policy', () => {
	it('uses a separate key, deduplicates reads and preserves the last good policy on DB errors', async () => {
		const { getClientAbortPolicy, parseClientAbortPolicy } = await import('@octafuse/core/lib/client-abort-policy');
		assert.deepEqual(parseClientAbortPolicy('{"before_first_event":"bad"}'), { before_first_event: 'drain', drain_timeout_ms: 90000 });
		let calls = 0;
		const repos = { systemConfig: { getConfig: async (key: string) => {
			assert.equal(key, 'CLIENT_ABORT_POLICY');
			if (++calls > 1) throw new Error('offline');
			return '{"before_first_event":"cancel","drain_timeout_ms":5000}';
		} } } as unknown as Parameters<typeof getClientAbortPolicy>[0];
		const [policy] = await Promise.all([getClientAbortPolicy(repos, 1), getClientAbortPolicy(repos, 1)]);
		assert.equal(policy.before_first_event, 'cancel');
		assert.equal(calls, 1);
		assert.equal((await getClientAbortPolicy(repos, 31000)).drain_timeout_ms, 5000);
		assert.equal(calls, 2);
		await getClientAbortPolicy(repos, 35999);
		assert.equal(calls, 2, 'a failed refresh backs off for five seconds');
		await getClientAbortPolicy(repos, 36000);
		assert.equal(calls, 3, 'the next request retries as soon as backoff expires');
	});
});
