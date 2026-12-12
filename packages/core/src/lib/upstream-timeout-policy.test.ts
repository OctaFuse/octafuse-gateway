import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
	DEFAULT_UPSTREAM_TIMEOUT_POLICY,
	MAX_UPSTREAM_TIMEOUT_MS,
	MIN_UPSTREAM_TIMEOUT_MS,
	getUpstreamTimeoutPolicy,
	parseUpstreamTimeoutPolicy,
	resetUpstreamTimeoutPolicyCacheForTests,
	resolveUpstreamTimeoutPolicyWithDefaults,
	validateUpstreamTimeoutPolicyInput,
} from './upstream-timeout-policy';

beforeEach(() => {
	resetUpstreamTimeoutPolicyCacheForTests();
});

test('parseUpstreamTimeoutPolicy returns empty override on empty or malformed input', () => {
	assert.deepEqual(parseUpstreamTimeoutPolicy(null), {});
	assert.deepEqual(parseUpstreamTimeoutPolicy(''), {});
	assert.deepEqual(parseUpstreamTimeoutPolicy('{bad-json'), {});
	assert.deepEqual(parseUpstreamTimeoutPolicy('[]'), {});
});

test('parseUpstreamTimeoutPolicy extracts valid partial fields and ignores invalid or legacy ones', () => {
	const parsed = parseUpstreamTimeoutPolicy(
		JSON.stringify({
			stream_first_event_timeout_ms: 0,
			stream_first_event_route_groups: 'ALL',
			stream_headers_timeout_ms: 45_000,
			stream_first_chunk_timeout_ms: 500, // below min -> ignored
			image_timeout_ms: 720_000,
			asr_timeout_ms: '120000', // wrong type -> ignored
		})
	);
	assert.deepEqual(parsed, {
		stream_headers_timeout_ms: 45_000,
		image_timeout_ms: 720_000,
	});
});

test('resolveUpstreamTimeoutPolicyWithDefaults fills omitted fields', () => {
	const merged = resolveUpstreamTimeoutPolicyWithDefaults({
		stream_first_chunk_timeout_ms: 90_000,
		image_timeout_ms: 900_000,
	});
	assert.equal(merged.stream_first_chunk_timeout_ms, 90_000);
	assert.equal(merged.image_timeout_ms, 900_000);
	assert.equal(merged.stream_idle_timeout_ms, DEFAULT_UPSTREAM_TIMEOUT_POLICY.stream_idle_timeout_ms);
	assert.equal(merged.asr_timeout_ms, DEFAULT_UPSTREAM_TIMEOUT_POLICY.asr_timeout_ms);
});

test('validateUpstreamTimeoutPolicyInput normalizes valid payloads, strips legacy fields, and rejects invalid values', () => {
	assert.equal(validateUpstreamTimeoutPolicyInput('   '), '');
	assert.equal(validateUpstreamTimeoutPolicyInput('{}'), '');

	const valid = validateUpstreamTimeoutPolicyInput(
		JSON.stringify({
			stream_first_event_timeout_ms: 0,
			stream_first_event_route_groups: 'default, vip',
			stream_first_chunk_timeout_ms: 90_000,
			image_timeout_ms: 900_000,
		})
	);
	assert.deepEqual(JSON.parse(valid), {
		stream_first_chunk_timeout_ms: 90_000,
		image_timeout_ms: 900_000,
	});

	assert.throws(() => validateUpstreamTimeoutPolicyInput('{'), /valid JSON/);
	assert.throws(() => validateUpstreamTimeoutPolicyInput('[]'), /JSON object/);
	assert.throws(
		() => validateUpstreamTimeoutPolicyInput(JSON.stringify({ image_timeout_ms: 0 })),
		new RegExp(`between ${MIN_UPSTREAM_TIMEOUT_MS} and ${MAX_UPSTREAM_TIMEOUT_MS}`)
	);
	assert.throws(
		() => validateUpstreamTimeoutPolicyInput(JSON.stringify({ asr_timeout_ms: MAX_UPSTREAM_TIMEOUT_MS + 1 })),
		/asr_timeout_ms/
	);
});

test('upstream timeouts do not store cancellation policy', () => {
	assert.equal(validateUpstreamTimeoutPolicyInput('{"client_abort_policy":"cancel"}'), '');
});

test('getUpstreamTimeoutPolicy caches 30s, deduplicates concurrent reads, and backs off on DB error', async () => {
	let calls = 0;
	const repos = {
		systemConfig: {
			getConfig: async () => {
				calls += 1;
				return JSON.stringify({ image_timeout_ms: 480_000 });
			},
		},
	} as unknown as Parameters<typeof getUpstreamTimeoutPolicy>[0];

	const [p1, p2] = await Promise.all([getUpstreamTimeoutPolicy(repos, 1000), getUpstreamTimeoutPolicy(repos, 1000)]);
	assert.equal(p1.image_timeout_ms, 480_000);
	assert.equal(p2.image_timeout_ms, 480_000);
	assert.equal(calls, 1);

	const p3 = await getUpstreamTimeoutPolicy(repos, 20_000);
	assert.equal(p3.image_timeout_ms, 480_000);
	assert.equal(calls, 1);

	let failCalls = 0;
	const failingRepos = {
		systemConfig: {
			getConfig: async () => {
				failCalls += 1;
				throw new Error('db down');
			},
		},
	} as unknown as Parameters<typeof getUpstreamTimeoutPolicy>[0];
	const p4 = await getUpstreamTimeoutPolicy(failingRepos, 35_000);
	assert.equal(p4.image_timeout_ms, 480_000);
	assert.equal(failCalls, 1);

	const p5 = await getUpstreamTimeoutPolicy(failingRepos, 37_000);
	assert.equal(p5.image_timeout_ms, 480_000);
	assert.equal(failCalls, 1);

	const recoveryRepos = {
		systemConfig: {
			getConfig: async () => {
				calls += 1;
				return JSON.stringify({ image_timeout_ms: 720_000 });
			},
		},
	} as unknown as Parameters<typeof getUpstreamTimeoutPolicy>[0];
	const p6 = await getUpstreamTimeoutPolicy(recoveryRepos, 41_000);
	assert.equal(p6.image_timeout_ms, 720_000);
	assert.equal(calls, 2);
});
