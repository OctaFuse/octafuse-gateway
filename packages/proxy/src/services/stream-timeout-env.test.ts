import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
	resolveAsrTimeoutMs,
	resolveEmbeddingTimeoutMs,
	resolveImageTimeoutMs,
	resolveModelKindTimeouts,
	resolveTtsTimeoutMs,
} from './upstream-timeout-env';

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
