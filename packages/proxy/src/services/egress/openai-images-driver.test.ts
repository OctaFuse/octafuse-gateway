import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attachUpstreamExtraFields } from '@octafuse/core/upstream-extra-fields';
import { makeRoute } from '../../testing/route-fixture';
import { dispatchImageEdits, dispatchImageGenerations } from './dispatch-table';
import {
	appendOpenaiEditImages,
	countValidImageResults,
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

describe('OpenAI image dispatch', () => {
	it('forwards output_format, output_compression, moderation, response_format, user, and mask in multipart FormData', async (t) => {
		const route = makeRoute('openai', {
			providerModelName: 'gpt-image-2.6-sunburst',
			upstreamOperation: 'images.edits',
			adapter: 'passthrough',
			providerEndpoints: { openai: { base: 'https://openai.example/v1' } },
		});
		const upstream = t.mock.method(globalThis, 'fetch', async () =>
			Response.json({ data: [{ b64_json: 'ok' }] })
		);
		const res = await dispatchImageEdits(route, {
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
		assert.equal(upstream.mock.callCount(), 1);
		const [url, init] = upstream.mock.calls[0]!.arguments;
		assert.equal(String(url), 'https://openai.example/v1/images/edits');
		const capturedForm = init?.body;
		assert.ok(capturedForm instanceof FormData);
		assert.equal(capturedForm.get('model'), 'gpt-image-2.6-sunburst');
		assert.equal(capturedForm.get('output_format'), 'webp');
		assert.equal(capturedForm.get('output_compression'), '85');
		assert.equal(capturedForm.get('moderation'), 'low');
		assert.equal(capturedForm.get('response_format'), 'b64_json');
		assert.equal(capturedForm.get('user'), 'user-123');
		assert.equal(capturedForm.get('area'), '2K');
		assert.equal(capturedForm.getAll('image').length, 1);
		const maskFile: unknown = capturedForm.get('mask');
		assert.ok(maskFile instanceof File);
		assert.equal(maskFile.name, 'mask.png');
	});

	it('preserves JSON edits on an existing OpenAI-compatible passthrough route', async (t) => {
		const route = makeRoute('minimax', {
			providerModelName: 'MiniMax-H3-Image',
			upstreamOperation: 'images.edits',
			adapter: 'passthrough',
			providerEndpoints: {
				openai: { endpoints: { 'images.edits': 'https://minimax.example/v1/images/edits' } },
			},
		});
		const upstream = t.mock.method(globalThis, 'fetch', async () =>
			Response.json({ data: [{ url: 'https://cdn.example/result.jpg' }] })
		);
		const res = await dispatchImageEdits(route, {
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
		assert.equal(upstream.mock.callCount(), 1);
		const [url, init] = upstream.mock.calls[0]!.arguments;
		assert.equal(String(url), 'https://minimax.example/v1/images/edits');
		const capturedBody = JSON.parse(String(init?.body));
		assert.equal(new Headers(init?.headers).get('Content-Type'), 'application/json');
		assert.deepEqual(capturedBody, {
			model: 'MiniMax-H3-Image',
			prompt: 'make sky sunset',
			n: 2,
			images: [{ image_url: 'https://example.com/ref.jpg' }],
			response_format: 'url',
			area: '2K',
			aspect_ratio: '16:9',
		});
	});

	it('keeps xAI resolution from size and lets an explicit aspect_ratio override the derived ratio', async (t) => {
		const route = makeRoute('xai', {
			providerModelName: 'grok-imagine-image-2.0',
			upstreamOperation: 'images.generations',
			adapter: 'xai-image',
			providerEndpoints: {
				openai: { endpoints: { 'images.generations': 'https://xai.example/v1/images/generations' } },
			},
		});
		const upstream = t.mock.method(globalThis, 'fetch', async () =>
			Response.json({ data: [{ url: 'https://cdn.example/result.jpg' }] })
		);
		const res = await dispatchImageGenerations(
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
		assert.equal(upstream.mock.callCount(), 1);
		const [url, init] = upstream.mock.calls[0]!.arguments;
		assert.equal(String(url), 'https://xai.example/v1/images/generations');
		const capturedBody = JSON.parse(String(init?.body));
		assert.deepEqual(capturedBody, {
			model: 'grok-imagine-image-2.0',
			prompt: 'neon city',
			n: 1,
			quality: 'medium',
			aspect_ratio: '21:9',
			resolution: '1k',
		});
	});

	it('converts xai-image-edit multipart uploads to JSON data URLs', async (t) => {
		const route = makeRoute('xai', {
			providerModelName: 'grok-imagine-image-2.0',
			upstreamOperation: 'images.edits',
			adapter: 'xai-image-edit',
			providerEndpoints: {
				openai: { endpoints: { 'images.edits': 'https://xai.example/v1/images/edits' } },
			},
		});
		const upstream = t.mock.method(globalThis, 'fetch', async () =>
			Response.json({ data: [{ url: 'https://cdn.example/result.jpg' }] })
		);
		const res = await dispatchImageEdits(route, {
			prompt: 'turn dusk',
			n: 1,
			size: '2048x1152',
			background: 'opaque',
			images: [{ filename: 'a.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }],
		});
		assert.equal(res.response.status, 200);
		assert.equal(upstream.mock.callCount(), 1);
		const [url, init] = upstream.mock.calls[0]!.arguments;
		assert.equal(String(url), 'https://xai.example/v1/images/edits');
		const capturedBody = JSON.parse(String(init?.body));
		assert.equal(new Headers(init?.headers).get('Content-Type'), 'application/json');
		assert.deepEqual(capturedBody, {
			model: 'grok-imagine-image-2.0',
			prompt: 'turn dusk',
			n: 1,
			aspect_ratio: '16:9',
			resolution: '2k',
			image: { url: 'data:image/png;base64,AQID', type: 'image_url' },
		});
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
