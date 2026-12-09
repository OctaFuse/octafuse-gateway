import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attachUpstreamExtraFields } from '@octafuse/core/upstream-extra-fields';
import type { RouteResult } from '../model-router';
import {
	appendOpenaiEditImages,
	countValidImageResults,
	dispatchOpenAiImageEdits,
	dispatchOpenAiImageGenerations,
	isOpenaiEditImageFormKey,
	normalizeImageCommonParams,
	openaiEditImageFormField,
	redactImageRequestForLog,
	validateImageUpload,
	IMAGE_GENERATION_TIMEOUT_MS,
	IMAGE_MAX_PROMPT_CHARS,
} from './openai-images-driver';

describe('IMAGE_GENERATION_TIMEOUT_MS', () => {
	it('allows 10 minutes for high-resolution 4K/8K upstream generations', () => {
		assert.equal(IMAGE_GENERATION_TIMEOUT_MS, 600_000);
	});
});

describe('normalizeImageCommonParams', () => {
	it('requires prompt and forces n=1', () => {
		assert.equal(normalizeImageCommonParams({ prompt: '' }).ok, false);
		assert.equal(normalizeImageCommonParams({ prompt: 'hi', n: 2 }).ok, false);
		const ok = normalizeImageCommonParams({
			prompt: ' a cat ',
			n: 1,
			size: 'auto',
			quality: 'medium',
		});
		assert.equal(ok.ok, true);
		if (ok.ok) {
			assert.equal(ok.prompt, 'a cat');
			assert.equal(ok.n, 1);
			assert.equal(ok.size, 'auto');
			assert.equal(ok.quality, 'medium');
		}
	});

	it('accepts numeric string n from multipart', () => {
		const ok = normalizeImageCommonParams({ prompt: 'hi', n: '1' });
		assert.equal(ok.ok, true);
		if (ok.ok) assert.equal(ok.n, 1);
		assert.equal(normalizeImageCommonParams({ prompt: 'hi', n: '2' }).ok, false);
	});

	it('allows n up to options.maxN while defaulting to 1', () => {
		const allowed = normalizeImageCommonParams({ prompt: 'hi', n: 4 }, { maxN: 4 });
		assert.equal(allowed.ok, true);
		if (allowed.ok) assert.equal(allowed.n, 4);
		assert.equal(normalizeImageCommonParams({ prompt: 'hi', n: 5 }, { maxN: 4 }).ok, false);
		assert.equal(normalizeImageCommonParams({ prompt: 'hi', n: 2 }).ok, false);
	});

	it('allows up to 32,000 prompt characters and rejects oversized prompt', () => {
		assert.equal(IMAGE_MAX_PROMPT_CHARS, 32_000);
		assert.equal(normalizeImageCommonParams({ prompt: 'x'.repeat(32_000) }).ok, true);
		const r = normalizeImageCommonParams({ prompt: 'x'.repeat(IMAGE_MAX_PROMPT_CHARS + 1) });
		assert.equal(r.ok, false);
	});
});

describe('validateImageUpload / countValidImageResults', () => {
	it('validates mime and size', () => {
		assert.equal(
			validateImageUpload({ filename: 'a.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }),
			null
		);
		assert.match(
			validateImageUpload({
				filename: 'a.gif',
				mimeType: 'image/gif',
				bytes: new Uint8Array([1]),
			}) ?? '',
			/mime/
		);
		assert.match(
			validateImageUpload({ filename: 'a.png', mimeType: 'image/png', bytes: new Uint8Array() }) ?? '',
			/empty/
		);
	});

	it('counts b64_json and url entries', () => {
		assert.equal(countValidImageResults({ data: [{ b64_json: 'abc' }, { url: 'https://x' }] }), 2);
		assert.equal(countValidImageResults({ data: [{ b64_json: '' }, {}] }), 0);
		assert.equal(countValidImageResults(null), 0);
	});
});

describe('openaiEditImageFormField', () => {
	it('uses scalar image for one file and image[] for two or more', () => {
		assert.equal(openaiEditImageFormField(0), 'image');
		assert.equal(openaiEditImageFormField(1), 'image');
		assert.equal(openaiEditImageFormField(2), 'image[]');
		assert.equal(openaiEditImageFormField(5), 'image[]');
	});

	it('skips custom_params keys that would duplicate the image field', () => {
		assert.equal(isOpenaiEditImageFormKey('image'), true);
		assert.equal(isOpenaiEditImageFormKey('images'), true);
		assert.equal(isOpenaiEditImageFormKey('image[]'), true);
		assert.equal(isOpenaiEditImageFormKey('prompt'), false);
	});

	it('appends one file as image and many as image[]', () => {
		const png = { filename: 'a.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) };
		const one = new FormData();
		appendOpenaiEditImages(one, [png]);
		assert.equal(one.getAll('image').length, 1);
		assert.equal(one.getAll('image[]').length, 0);

		const many = new FormData();
		appendOpenaiEditImages(many, [png, { ...png, filename: 'b.png' }]);
		assert.equal(many.getAll('image').length, 0);
		assert.equal(many.getAll('image[]').length, 2);
	});
});

describe('dispatchOpenAiImageEdits', () => {
	it('forwards output_format, output_compression, moderation, response_format, user, and mask in multipart FormData', async () => {
		const route: RouteResult = {
			targetId: 'route-1',
			modelSurfaceId: 'surface-1',
			routePoolId: 'pool-1',
			providerId: 'openai',
			providerName: 'OpenAI',
			providerModelName: 'gpt-image-2.6-sunburst',
			upstreamProtocol: 'openai',
			upstreamOperation: 'images.edits',
			adapter: 'passthrough',
			providerEndpoints: { openai: { base: 'https://api.openai.com/v1' } },
			providerApiKey: 'sk-test',
			priceOverrideRaw: null,
			routeMeteredProfileJson: null,
			routeChargedProfileJson: null,
			customParams: null,
			routeGroup: 'default',
			routePriority: 0,
			routeWeight: 1,
		};
		let capturedForm: FormData | null = null;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (_url, init) => {
			capturedForm = init?.body as FormData;
			return new Response(JSON.stringify({ data: [{ b64_json: 'ok' }] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		}) as typeof fetch;
		try {
			const res = await dispatchOpenAiImageEdits(route, {
				prompt: 'replace sky',
				n: 1,
				size: '1024x1024',
				quality: 'high',
				background: 'transparent',
				output_format: 'webp',
				output_compression: 85,
				moderation: 'low',
				response_format: 'b64_json',
				user: 'user-123',
				images: [{ filename: 'base.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }],
				mask: { filename: 'mask.png', mimeType: 'image/png', bytes: new Uint8Array([4, 5, 6]) },
				extra: { area: '2K' },
			});
			assert.equal(res.response.status, 200);
			assert.ok(capturedForm instanceof FormData);
			assert.equal(capturedForm.get('model'), 'gpt-image-2.6-sunburst');
			assert.equal(capturedForm.get('output_format'), 'webp');
			assert.equal(capturedForm.get('output_compression'), '85');
			assert.equal(capturedForm.get('moderation'), 'low');
			assert.equal(capturedForm.get('response_format'), 'b64_json');
			assert.equal(capturedForm.get('user'), 'user-123');
			assert.equal(capturedForm.get('area'), '2K');
			assert.equal(capturedForm.getAll('image').length, 1);
			const maskFile = capturedForm.get('mask');
			assert.ok(maskFile instanceof File);
			assert.equal(maskFile.name, 'mask.png');
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it('forwards JSON payloadMode edits as application/json while preserving images, area, and aspect_ratio', async () => {
		const route: RouteResult = {
			targetId: 'route-h3',
			modelSurfaceId: 'surface-h3',
			routePoolId: 'pool-h3',
			providerId: 'minimax',
			providerName: 'MiniMax',
			providerModelName: 'MiniMax-H3-Image',
			upstreamProtocol: 'openai',
			upstreamOperation: 'images.edits',
			adapter: 'passthrough',
			providerEndpoints: {
				openai: {
					endpoints: {
						'images.edits': 'https://api.minimax.cn/v1/images/edits',
					},
				},
			},
			providerApiKey: 'sk-minimax',
			priceOverrideRaw: null,
			routeMeteredProfileJson: null,
			routeChargedProfileJson: null,
			customParams: null,
			routeGroup: 'default',
			routePriority: 0,
			routeWeight: 1,
		};
		let capturedContentType: string | null = null;
		let capturedBody: Record<string, unknown> | null = null;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (_url, init) => {
			capturedContentType = new Headers(init?.headers).get('Content-Type');
			capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
			return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/edited.jpg' }] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		}) as typeof fetch;
		try {
			const res = await dispatchOpenAiImageEdits(route, {
				payloadMode: 'json',
				jsonBody: {
					prompt: 'make sky sunset',
					n: 2,
					images: [{ image_url: 'https://example.com/ref.jpg' }],
					response_format: 'url',
				},
				referenceCount: 1,
				prompt: 'make sky sunset',
				n: 2,
				images: [],
				extra: { area: '2K', aspect_ratio: '16:9' },
			});
			assert.equal(res.response.status, 200);
			assert.equal(capturedContentType, 'application/json');
			assert.deepEqual(capturedBody, {
				model: 'MiniMax-H3-Image',
				prompt: 'make sky sunset',
				n: 2,
				images: [{ image_url: 'https://example.com/ref.jpg' }],
				response_format: 'url',
				area: '2K',
				aspect_ratio: '16:9',
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it('translates xai-image generations size to aspect_ratio and resolution while stripping unsupported OpenAI fields', async () => {
		const route: RouteResult = {
			targetId: 't-xai-gen',
			modelSurfaceId: 'ms-xai-gen',
			routePoolId: 'pool-xai-gen',
			providerId: 'xai',
			providerName: 'xAI',
			providerModelName: 'grok-imagine-image-2.0',
			upstreamProtocol: 'openai',
			upstreamOperation: 'images.generations',
			adapter: 'xai-image',
			providerEndpoints: {
				openai: {
					endpoints: {
						'images.generations': 'https://api.x.ai/v1/images/generations',
					},
				},
			},
			providerApiKey: 'sk-xai',
			priceOverrideRaw: null,
			routeMeteredProfileJson: null,
			routeChargedProfileJson: null,
			customParams: null,
			routeGroup: 'default',
			routePriority: 0,
			routeWeight: 1,
		};
		let capturedBody: Record<string, unknown> | null = null;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (_url, init) => {
			capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
			return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/xai.jpg' }] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		}) as typeof fetch;
		try {
			const res = await dispatchOpenAiImageGenerations(
				route,
				attachUpstreamExtraFields(
					{
						prompt: 'neon city',
						n: 1,
						size: '1792x1024',
						background: 'transparent',
						output_format: 'png',
						moderation: 'auto',
						quality: 'medium',
					},
					{ aspect_ratio: '21:9' },
				),
			);
			assert.equal(res.response.status, 200);
			assert.deepEqual(capturedBody, {
				model: 'grok-imagine-image-2.0',
				prompt: 'neon city',
				n: 1,
				quality: 'medium',
				aspect_ratio: '21:9',
				resolution: '1k',
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it('converts xai-image-edit multipart uploads to JSON data URLs', async () => {
		const route: RouteResult = {
			targetId: 't-xai-edit',
			modelSurfaceId: 'ms-xai-edit',
			routePoolId: 'pool-xai-edit',
			providerId: 'xai',
			providerName: 'xAI',
			providerModelName: 'grok-imagine-image-2.0',
			upstreamProtocol: 'openai',
			upstreamOperation: 'images.edits',
			adapter: 'xai-image-edit',
			providerEndpoints: {
				openai: {
					endpoints: {
						'images.edits': 'https://api.x.ai/v1/images/edits',
					},
				},
			},
			providerApiKey: 'sk-xai',
			priceOverrideRaw: null,
			routeMeteredProfileJson: null,
			routeChargedProfileJson: null,
			customParams: null,
			routeGroup: 'default',
			routePriority: 0,
			routeWeight: 1,
		};
		let capturedContentType: string | null = null;
		let capturedBody: Record<string, unknown> | null = null;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (_url, init) => {
			capturedContentType = new Headers(init?.headers).get('Content-Type');
			capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
			return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/xai-edit.jpg' }] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		}) as typeof fetch;
		try {
			const res = await dispatchOpenAiImageEdits(route, {
				prompt: 'turn dusk',
				n: 1,
				size: '2048x1152',
				background: 'opaque',
				images: [{ filename: 'a.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }],
			});
			assert.equal(res.response.status, 200);
			assert.equal(capturedContentType, 'application/json');
			assert.deepEqual(capturedBody, {
				model: 'grok-imagine-image-2.0',
				prompt: 'turn dusk',
				n: 1,
				aspect_ratio: '16:9',
				resolution: '2k',
				image: { url: 'data:image/png;base64,AQID', type: 'image_url' },
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it('strips quality/background and drops conflicting size for minimax-h3-image generations and edits', async () => {
		const genRoute: RouteResult = {
			targetId: 't-h3-gen',
			modelSurfaceId: 'ms-h3-gen',
			routePoolId: 'pool-h3-gen',
			providerId: 'minimax',
			providerName: 'MiniMax',
			providerModelName: 'MiniMax-H3-Image',
			upstreamProtocol: 'openai',
			upstreamOperation: 'images.generations',
			adapter: 'minimax-h3-image',
			providerEndpoints: {
				openai: {
					endpoints: {
						'images.generations': 'https://api.minimax.cn/v1/images/generations',
						'images.edits': 'https://api.minimax.cn/v1/images/edits',
					},
				},
			},
			providerApiKey: 'sk-mm',
			priceOverrideRaw: null,
			routeMeteredProfileJson: null,
			routeChargedProfileJson: null,
			customParams: null,
			routeGroup: 'default',
			routePriority: 0,
			routeWeight: 1,
		};
		let capturedGen: Record<string, unknown> | null = null;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (_url, init) => {
			capturedGen = JSON.parse(String(init?.body)) as Record<string, unknown>;
			return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/h3.jpg' }] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		}) as typeof fetch;
		try {
			const res = await dispatchOpenAiImageGenerations(
				genRoute,
				attachUpstreamExtraFields(
					{
						prompt: 'lanterns',
						n: 1,
						size: '1024x1024',
						quality: 'high',
						background: 'transparent',
						output_format: 'jpeg',
					},
					{ area: '2K', aspect_ratio: '16:9' },
				),
			);
			assert.equal(res.response.status, 200);
			assert.deepEqual(capturedGen, {
				model: 'MiniMax-H3-Image',
				prompt: 'lanterns',
				n: 1,
				output_format: 'jpeg',
				area: '2K',
				aspect_ratio: '16:9',
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});

describe('redactImageRequestForLog', () => {
	it('never includes prompt text or b64', () => {
		const out = redactImageRequestForLog({
			operation: 'generations',
			model: 'gpt-image-2',
			prompt: 'secret prompt about a novel cover',
			n: 1,
			quality: 'auto',
		});
		const s = JSON.stringify(out);
		assert.equal(s.includes('secret prompt'), false);
		assert.equal(out.prompt_chars, 'secret prompt about a novel cover'.length);
		assert.deepEqual(out._redacted, ['prompt', 'image', 'images', 'b64_json']);
	});
});
