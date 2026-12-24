import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attachUpstreamExtraFields } from '@octafuse/core/upstream-extra-fields';
import type { RouteResult } from '../model-router';
import {
	dispatchMiniMaxImageEditOpenAi,
	dispatchMiniMaxImageEditsPassthrough,
	dispatchMiniMaxImageGenerationOpenAi,
	dispatchMiniMaxImageGenerationsPassthrough,
} from './minimax-images-driver';

function miniMaxRoute(
	adapter: 'passthrough' | 'minimax-image-generation' | 'minimax-image-edit',
	upstreamOperation: 'images.generations' | 'images.edits',
	providerModelName = 'MiniMax-H3-Image',
): RouteResult {
	return {
		targetId: 't-mm-img',
		modelSurfaceId: 'ms-mm-img',
		routePoolId: 'pool-mm-img',
		providerId: 'minimax',
		providerName: 'MiniMax',
		providerModelName,
		upstreamProtocol: 'minimax',
		upstreamOperation,
		adapter,
		providerEndpoints: {
			minimax: { base: 'https://api.minimax.cn/v1' },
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
}

describe('MiniMax H3 images driver', () => {
	it('converts OpenAI generations to MiniMax /v1/images/generations, forwards output_compression, and parses token usage', async () => {
		let capturedUrl = '';
		let capturedBody: Record<string, unknown> | null = null;
		const res = await dispatchMiniMaxImageGenerationOpenAi(
			miniMaxRoute('minimax-image-generation', 'images.generations'),
			attachUpstreamExtraFields(
				{
					prompt: 'lanterns',
					n: 1,
					size: '1024x1024',
					quality: 'high',
					background: 'transparent',
					output_format: 'jpeg',
					output_compression: 90,
				},
				{ area: '2K', aspect_ratio: '16:9', disable_prompt_enhanced: true },
			),
			undefined,
			null,
			undefined,
			{
				fetchImpl: async (url, init) => {
					capturedUrl = String(url);
					capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
					return new Response(
						JSON.stringify({
							data: [{ url: 'https://cdn.example/h3.jpg' }],
							usage: {
								input_tokens: 120,
								input_tokens_details: { text_tokens: 120, image_tokens: 0 },
								output_tokens: 4080,
								total_tokens: 4200,
							},
							request_id: 'req-gen-1',
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } },
					);
				},
			},
		);
		assert.equal(res.response.status, 200);
		assert.equal(capturedUrl, 'https://api.minimax.cn/v1/images/generations');
		assert.deepEqual(capturedBody, {
			model: 'MiniMax-H3-Image',
			prompt: 'lanterns',
			n: 1,
			output_format: 'jpeg',
			output_compression: 90,
			area: '2K',
			aspect_ratio: '16:9',
			disable_prompt_enhanced: true,
		});
		assert.equal(res.upstreamRequestId, 'req-gen-1');
		assert.equal(res.meta?.imageUsage?.image_output_tokens, 4080);
		assert.equal((await res.usagePromise).total_tokens, 4200);
	});

	it('converts OpenAI multipart edits to MiniMax /v1/images/edits with output_compression and extra fields', async () => {
		let capturedUrl = '';
		let capturedForm: FormData | null = null;
		const res = await dispatchMiniMaxImageEditOpenAi(
			miniMaxRoute('minimax-image-edit', 'images.edits'),
			{
				prompt: 'turn sky dusk',
				n: 1,
				size: '1024x1024',
				quality: 'high',
				background: 'transparent',
				output_format: 'webp',
				output_compression: 85,
				response_format: 'url',
				images: [{ filename: 'ref.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }],
				extra: { area: '2K', aspect_ratio: '16:9' },
			},
			undefined,
			null,
			undefined,
			{
				fetchImpl: async (url, init) => {
					capturedUrl = String(url);
					capturedForm = init?.body as FormData;
					return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/edit.webp' }] }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' },
					});
				},
			},
		);
		assert.equal(res.response.status, 200);
		assert.equal(capturedUrl, 'https://api.minimax.cn/v1/images/edits');
		assert.ok(capturedForm instanceof FormData);
		assert.equal(capturedForm.get('model'), 'MiniMax-H3-Image');
		assert.equal(capturedForm.get('output_format'), 'webp');
		assert.equal(capturedForm.get('output_compression'), '85');
		assert.equal(capturedForm.get('area'), '2K');
		assert.equal(capturedForm.get('aspect_ratio'), '16:9');
		assert.equal(capturedForm.get('size'), null);
		assert.equal(capturedForm.get('quality'), null);
		assert.equal(capturedForm.getAll('image').length, 1);
	});

	it('passes through native /minimax/v1/images/generations SSE and extracts token usage', async () => {
		let capturedUrl = '';
		let capturedBody: Record<string, unknown> | null = null;
		const res = await dispatchMiniMaxImageGenerationsPassthrough(
			miniMaxRoute('passthrough', 'images.generations', 'MiniMax-H3-Image-Highspeed'),
			{
				model: 'client-alias',
				prompt: 'a city skyline',
				area: '4K',
				stream: true,
			},
			undefined,
			null,
			undefined,
			{
				fetchImpl: async (url, init) => {
					capturedUrl = String(url);
					capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
					const encoder = new TextEncoder();
					const stream = new ReadableStream({
						start(controller) {
							controller.enqueue(encoder.encode(': keepalive\n\n'));
							controller.enqueue(
								encoder.encode(
									'event: image_generation.partial_succeeded\ndata: {"type":"image_generation.partial_succeeded","image_index":0,"url":"https://cdn.example/1.jpg"}\n\n',
								),
							);
							controller.enqueue(
								encoder.encode(
									'event: image_generation.completed\ndata: {"type":"image_generation.completed","usage":{"generated_images":1,"input_tokens":500,"output_tokens":4080,"total_tokens":4580},"request_id":"req_sse_1"}\n\n',
								),
							);
							controller.close();
						},
					});
					return new Response(stream, {
						status: 200,
						headers: { 'Content-Type': 'text/event-stream', 'Content-Length': '999' },
					});
				},
			},
		);
		assert.equal(capturedUrl, 'https://api.minimax.cn/v1/images/generations');
		assert.equal(capturedBody?.model, 'MiniMax-H3-Image-Highspeed');
		assert.equal(capturedBody?.area, '4K');
		assert.equal(res.response.headers.get('content-length'), null);
		const text = await res.response.text();
		assert.match(text, /image_generation\.completed/);
		const usage = await res.usagePromise;
		assert.equal(usage.input_tokens, 500);
		assert.equal(usage.output_tokens, 4080);
		assert.equal(usage.upstreamBodyRequestId, 'req_sse_1');
		assert.equal(res.meta?.imageCount, 1);
		assert.equal(res.meta?.imageUsage?.total_tokens, 4580);
	});

	it('passes through native /minimax/v1/images/edits JSON and multipart requests', async () => {
		let capturedUrl = '';
		let capturedBody: Record<string, unknown> | null = null;
		const jsonRes = await dispatchMiniMaxImageEditsPassthrough(
			miniMaxRoute('passthrough', 'images.edits'),
			{
				mode: 'json',
				body: {
					model: 'client-alias',
					prompt: 'relight',
					images: [{ image_url: 'https://example.com/a.jpg' }],
					aigc_watermark: true,
				},
			},
			undefined,
			null,
			undefined,
			{
				fetchImpl: async (url, init) => {
					capturedUrl = String(url);
					capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
					return new Response(
						JSON.stringify({
							data: [{ url: 'https://cdn.example/e.jpg' }],
							usage: {
								input_tokens: 1500,
								input_tokens_details: { text_tokens: 500, image_tokens: 1000 },
								output_tokens: 4080,
								total_tokens: 5580,
							},
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } },
					);
				},
			},
		);
		assert.equal(capturedUrl, 'https://api.minimax.cn/v1/images/edits');
		assert.equal(capturedBody?.model, 'MiniMax-H3-Image');
		assert.equal(capturedBody?.aigc_watermark, true);
		assert.equal(jsonRes.meta?.imageUsage?.image_input_tokens, 1000);
		assert.equal(jsonRes.meta?.imageCount, 1);

		let capturedForm: FormData | null = null;
		const mpRes = await dispatchMiniMaxImageEditsPassthrough(
			miniMaxRoute('passthrough', 'images.edits'),
			{
				mode: 'multipart',
				fields: [
					['prompt', 'relight'],
					['area', '1K'],
				],
				files: [
					{
						fieldName: 'image',
						file: { filename: 'a.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2]) },
					},
				],
				stream: false,
			},
			undefined,
			null,
			undefined,
			{
				fetchImpl: async (_url, init) => {
					capturedForm = init?.body as FormData;
					return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/e2.jpg' }] }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' },
					});
				},
			},
		);
		assert.equal(mpRes.response.status, 200);
		assert.ok(capturedForm instanceof FormData);
		assert.equal(capturedForm.get('model'), 'MiniMax-H3-Image');
		assert.equal(capturedForm.get('area'), '1K');
		assert.equal(capturedForm.getAll('image').length, 1);
	});
});
