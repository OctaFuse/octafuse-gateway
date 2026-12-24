import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GeminiUpstreamAuthScheme } from '@octafuse/core/gemini-upstream-url';
import { testProviderCatalog } from '@/lib/catalog/test-catalog-fixtures';
const listStaticProviderImportPresets = testProviderCatalog.listStaticProviderImportPresets;
import { buildProviderSyncPatch, diffProviderAgainstPreset } from '@/lib/provider-sync-diff';

const preset = {
	endpoints: {
		openai: { endpoints: { chat: 'https://api.example.com/v1/chat/completions' } },
		anthropic: { base: 'https://api.example.com/anthropic' },
	},
};

describe('diffProviderAgainstPreset', () => {
	it('returns no fields when provider matches the preset', () => {
		const fields = diffProviderAgainstPreset(
			{ endpoints: JSON.stringify(preset.endpoints) },
			preset
		);
		assert.deepEqual(fields, []);
	});

	it('reports per-protocol endpoint rows for changed URLs', () => {
		const fields = diffProviderAgainstPreset(
			{
				endpoints: {
					openai: { endpoints: { chat: 'https://proxy.local/v1/chat/completions' } },
					anthropic: preset.endpoints.anthropic,
				},
			},
			preset
		);
		assert.equal(fields.length, 1);
		const [field] = fields;
		assert.equal(field.key, 'endpoints.openai');
		assert.equal(field.status, 'changed');
		assert.deepEqual(
			field.key === 'endpoints.openai' ? field.rows : [],
			[
				{
					slot: 'chat',
					status: 'changed',
					current: 'https://proxy.local/v1/chat/completions',
					official: 'https://api.example.com/v1/chat/completions',
				},
			]
		);
	});

	it('reports a protocol added by the official template', () => {
		const [field] = diffProviderAgainstPreset(
			{ endpoints: { openai: preset.endpoints.openai } },
			preset
		);
		assert.equal(field.key, 'endpoints.anthropic');
		assert.equal(field.status, 'added');
		assert.equal(field.default_apply, true);
	});

	it('reports a protocol that only exists locally and keeps it by default', () => {
		const [field] = diffProviderAgainstPreset(
			{
				endpoints: {
					...preset.endpoints,
					gemini: { base: 'https://gemini.local' },
				},
			},
			preset
		);
		assert.equal(field.key, 'endpoints.gemini');
		assert.equal(field.status, 'removed');
		assert.equal(field.default_apply, false);
	});

	it('detects base vs per-capability differences and gemini auth changes', () => {
		const [field] = diffProviderAgainstPreset(
			{ endpoints: { gemini: { base: 'https://g.example.com', auth: 'bearer' } } },
			{ endpoints: { gemini: { base: 'https://g.example.com' } } }
		);
		assert.equal(field.key, 'endpoints.gemini');
		assert.deepEqual(
			field.key === 'endpoints.gemini' ? field.rows.map((r) => [r.slot, r.status]) : [],
			[['auth', 'removed']]
		);
	});

	it('treats filled Vertex and Azure deployment slots as already matching the template', () => {
		const presets = listStaticProviderImportPresets();
		const vertex = presets.find((row) => row.name === 'Google Vertex AI');
		const azure = presets.find((row) => row.name === 'Azure OpenAI');
		assert.ok(vertex);
		assert.ok(azure);

		const vertexFilled = JSON.parse(
			JSON.stringify(vertex.endpoints).replaceAll('YOUR_PROJECT_ID', 'p-mhjphev1')
		) as typeof vertex.endpoints;
		assert.deepEqual(
			diffProviderAgainstPreset(
				{ endpoints: vertexFilled },
				vertex
			),
			[]
		);

		const vertexRegional = JSON.parse(
			JSON.stringify(vertexFilled).replaceAll('/locations/global/', '/locations/us-central1/')
		) as typeof vertex.endpoints;
		assert.deepEqual(
			diffProviderAgainstPreset(
				{ endpoints: vertexRegional },
				vertex
			),
			[]
		);

		const azureFilled = JSON.parse(
			JSON.stringify(azure.endpoints).replaceAll('YOUR_RESOURCE_NAME', 'contoso')
		) as typeof azure.endpoints;
		assert.deepEqual(
			diffProviderAgainstPreset({ endpoints: azureFilled }, azure),
			[]
		);

		const foundryFilled = JSON.parse(
			JSON.stringify(azure.endpoints).replaceAll(
				'YOUR_RESOURCE_NAME.openai.azure.com',
				'soloent-east-us-2-resource.services.ai.azure.com'
			)
		) as typeof azure.endpoints;
		assert.deepEqual(
			diffProviderAgainstPreset({ endpoints: foundryFilled }, azure),
			[]
		);
	});

	it('still flags an Azure base that is missing the OpenAI v1 path', () => {
		const azure = listStaticProviderImportPresets().find((row) => row.name === 'Azure OpenAI');
		assert.ok(azure);
		const legacy = JSON.parse(
			JSON.stringify(azure.endpoints).replaceAll('/openai/v1', '/openai').replaceAll('YOUR_RESOURCE_NAME', 'contoso')
		) as typeof azure.endpoints;
		const fields = diffProviderAgainstPreset(
			{ endpoints: legacy },
			azure
		);
		assert.deepEqual(
			fields.map((field) => field.key),
			['endpoints.openai']
		);
		assert.equal(fields[0]?.key === 'endpoints.openai' && fields[0].rows[0]?.slot, 'base');
	});

	it('still flags a deployment URL whose path no longer matches the template', () => {
		const vertex = listStaticProviderImportPresets().find((row) => row.name === 'Google Vertex AI');
		assert.ok(vertex);
		const endpoints = JSON.parse(
			JSON.stringify(vertex.endpoints).replaceAll('YOUR_PROJECT_ID', 'p-mhjphev1')
		) as {
			openai: { endpoints: { chat: string } };
			gemini: { base: string; auth?: GeminiUpstreamAuthScheme };
		};
		endpoints.openai.endpoints.chat = endpoints.openai.endpoints.chat.replace(
			'/endpoints/openapi/chat/completions',
			'/endpoints/openapi/v2/chat/completions'
		);
		const fields = diffProviderAgainstPreset(
			{ endpoints },
			vertex
		);
		assert.deepEqual(
			fields.map((field) => field.key),
			['endpoints.openai']
		);
		assert.equal(fields[0]?.key === 'endpoints.openai' && fields[0].rows[0]?.slot, 'chat');
	});

	it('is a no-op for every bundled preset compared with itself', () => {
		for (const row of listStaticProviderImportPresets()) {
			assert.deepEqual(diffProviderAgainstPreset(row, row), [], row.name);
		}
	});
});

describe('provider header presets', () => {
	const template = {
		...preset,
		custom_params: {
			openai: { headers: { 'X-Session.Id': '{{session_id}}', 'X-Mode': 'default' } },
			anthropic: { headers: { 'X-Mode': 'stable' } },
		},
	};
	const current = {
		openai: { headers: { 'x-mode': 'manual', 'X-Other': 'private' }, body: { temperature: 0 } },
		anthropic: { headers: { 'x-mode': 'stable' } },
		gemini: { body: { untouched: true } },
	};
	const provider = { ...preset, custom_params: JSON.stringify(current) };
	const added = 'headers.openai.added.x-session.id';
	const changed = 'headers.openai.changed.x-mode';

	it('compares names case-insensitively, masks conflicts and selects only missing headers by default', () => {
		const fields = diffProviderAgainstPreset(provider, template);
		assert.deepEqual(fields.map(f => [f.key, f.default_apply]), [[added, true], [changed, false]]);
		assert.deepEqual(fields.map(f => f.rows[0]), [
			{ slot: 'X-Session.Id', status: 'added', current: null, official: '{{session_id}}' },
			{ slot: 'X-Mode', status: 'changed', current: '••••••', official: 'default' },
		]);
		assert.deepEqual(diffProviderAgainstPreset(provider, preset), []);
	});

	it('applies selected headers independently of endpoints and preserves local data', () => {
		const missing = buildProviderSyncPatch({ ...provider, endpoints: null }, template, [added]);
		assert.deepEqual(missing, { custom_params: {
			...current, openai: { ...current.openai, headers: { ...current.openai.headers, 'X-Session.Id': '{{session_id}}' } },
		} });
		const next = { ...preset, ...missing };
		assert.deepEqual(buildProviderSyncPatch(next, template, [added, 'headers.openai.changed.x-other']), {});
		const replacement = buildProviderSyncPatch(next, template, [changed]);
		assert.deepEqual(replacement.custom_params?.openai?.headers, {
			'X-Mode': 'default', 'X-Other': 'private', 'X-Session.Id': '{{session_id}}',
		});
		assert.equal(next.custom_params?.openai?.headers?.['x-mode'], 'manual');
		assert.deepEqual(diffProviderAgainstPreset({ ...next, ...replacement }, template), []);
	});

	it('does not overwrite a newly supplied value using a stale addition or reset malformed settings', () => {
		assert.deepEqual(buildProviderSyncPatch(provider, template, ['headers.openai.added.x-mode']), {});
		const broken = { endpoints: null, custom_params: '{bad' };
		assert.deepEqual(buildProviderSyncPatch(broken, template, [added, 'endpoints.openai']), {
			endpoints: { openai: preset.endpoints.openai },
		});
	});
});

describe('buildProviderSyncPatch', () => {
	const provider = {
		endpoints: JSON.stringify({
			openai: { endpoints: { chat: 'https://proxy.local/chat' } },
			gemini: { base: 'https://gemini.local' },
		}),
	};

	it('replaces selected protocols and keeps the others untouched', () => {
		const patch = buildProviderSyncPatch(provider, preset, ['endpoints.openai', 'endpoints.anthropic']);
		assert.deepEqual(patch.endpoints, {
			openai: { endpoints: { chat: 'https://api.example.com/v1/chat/completions' } },
			anthropic: { base: 'https://api.example.com/anthropic' },
			gemini: { base: 'https://gemini.local' },
		});
	});

	it('removes a local-only protocol when it is selected', () => {
		const patch = buildProviderSyncPatch(provider, preset, ['endpoints.gemini']);
		assert.deepEqual(Object.keys(patch.endpoints ?? {}).sort(), ['openai']);
	});

	it('ignores unknown keys and keys that no longer differ', () => {
		const synced = { endpoints: preset.endpoints };
		assert.deepEqual(buildProviderSyncPatch(synced, preset, ['note', 'endpoints.openai']), {});
		assert.deepEqual(buildProviderSyncPatch(provider, preset, ['name', 'api_key', 'note', 'endpoints.nope']), {});
	});

	it('keeps a filled Vertex project and region when applying a real path change', () => {
		const vertex = listStaticProviderImportPresets().find((row) => row.name === 'Google Vertex AI');
		assert.ok(vertex);
		const current = JSON.parse(
			JSON.stringify(vertex.endpoints)
				.replaceAll('YOUR_PROJECT_ID', 'p-mhjphev1')
				.replaceAll('/locations/global/', '/locations/us-central1/')
		) as {
			openai: { endpoints: { chat: string } };
			gemini: { base: string; auth: GeminiUpstreamAuthScheme };
		};
		const official = JSON.parse(JSON.stringify(vertex.endpoints)) as typeof vertex.endpoints;
		const officialOpenAi = official.openai?.endpoints;
		assert.ok(officialOpenAi?.chat);
		officialOpenAi.chat = officialOpenAi.chat.replace(
			'/endpoints/openapi/chat/completions',
			'/endpoints/openapi/v2/chat/completions'
		);
		officialOpenAi.responses =
			'https://aiplatform.googleapis.com/v1/projects/YOUR_PROJECT_ID/locations/global/endpoints/openapi/v2/responses';

		const patch = buildProviderSyncPatch(
			{ endpoints: current },
			{ endpoints: official },
			['endpoints.openai']
		);
		assert.equal(
			patch.endpoints?.openai?.endpoints?.chat,
			'https://aiplatform.googleapis.com/v1/projects/p-mhjphev1/locations/us-central1/endpoints/openapi/v2/chat/completions'
		);
		assert.equal(
			patch.endpoints?.openai?.endpoints?.responses,
			'https://aiplatform.googleapis.com/v1/projects/p-mhjphev1/locations/us-central1/endpoints/openapi/v2/responses'
		);
		assert.equal(patch.endpoints?.gemini?.base, current.gemini.base);
	});

	it('keeps the Foundry host when applying the OpenAI v1 path', () => {
		const azure = listStaticProviderImportPresets().find((row) => row.name === 'Azure OpenAI');
		assert.ok(azure);
		const patch = buildProviderSyncPatch(
			{
				endpoints: {
					openai: { base: 'https://soloent-east-us-2-resource.services.ai.azure.com/openai' },
				},
			},
			azure,
			['endpoints.openai']
		);
		assert.equal(
			patch.endpoints?.openai?.base,
			'https://soloent-east-us-2-resource.services.ai.azure.com/openai/v1'
		);
	});

});
