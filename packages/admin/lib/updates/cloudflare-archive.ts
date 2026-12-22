import { verifyUpdateRequest } from '@octafuse/core/lib/update-control';
import type { AdminBindings } from '../admin-env';
import { cloudflareConfig } from './cloudflare-config';
import { CloudflareUpdateStore } from './cloudflare-update-store';
import { UpdateError } from './types';
import { HASH } from './cloudflare-gradual-types';
import { updateErrorResponse } from './error-response';

/** Fixed-purpose immutable static upload, available only to the claimed preparation executor. */
export async function handleArchiveUpload(request: Request, env: AdminBindings): Promise<Response> {
	try {
		const cfg = cloudflareConfig(env);
		if (request.method !== 'POST') return new Response(null, { status: 405 });
		if (Number(request.headers.get('Content-Length') || 0) > 12_000_000)
			throw new UpdateError(413, 'UPDATE_INVALID_REQUEST', 'Asset too large.');
		const body = await request.text();
		if (
			body.length > 12_000_000 ||
			!(await verifyUpdateRequest(env.OCTAFUSE_UPDATE_CONTROL_SECRET, request, cfg.instance, body))
		)
			throw new UpdateError(403, 'UPDATE_RUNNER_DENIED', 'Invalid archive signature or size.');
		const b = JSON.parse(body);
		const task = (await new CloudflareUpdateStore(env.DB!, cfg.instance).load()).value;
		const t = task.tasks[b.updateId];
		if (
			!t?.execution ||
			task.active?.id !== b.updateId ||
			t.record.mode !== 'prepare' ||
			t.execution.executorId !== cfg.executorId ||
			t.execution.executionId !== b.executionId ||
			t.execution.epoch !== b.epoch ||
			t.phaseRevision !== b.phaseRevision
		)
			throw new UpdateError(409, 'UPDATE_RUNNER_DENIED', 'Archive upload no longer owns preparation.');
		if (
			typeof b.key !== 'string' ||
			!b.key.startsWith('_next/static/') ||
			b.key.includes('\\') ||
			b.key.includes('%') ||
			b.key.split('/').some((p: string) => !p || p === '.' || p === '..') ||
			!HASH.test(b.sha256) ||
			typeof b.base64 !== 'string'
		)
			throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid immutable resource.');
		const content = Uint8Array.from(atob(b.base64), (c) => c.charCodeAt(0));
		const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', content)), (n) =>
			n.toString(16).padStart(2, '0')
		).join('');
		if (digest !== b.sha256) throw new UpdateError(400, 'UPDATE_INVALID_EVIDENCE', 'Resource hash differs.');
		const bucket = env.UPDATE_STATIC_ARCHIVE!;
		const previous = await bucket.head(b.key);
		if (previous && previous.customMetadata?.sha256 !== digest)
			throw new UpdateError(
				409,
				'UPDATE_RESOURCE_CONFLICT',
				'Immutable resource path has different content.'
			);
		if (!previous) {
			const type = /\.css$/.test(b.key)
				? 'text/css'
				: /\.(js|mjs)$/.test(b.key)
				? 'application/javascript'
				: /\.woff2$/.test(b.key)
				? 'font/woff2'
				: 'application/octet-stream';
			const result = await bucket.put(b.key, content, {
				onlyIf: { etagDoesNotMatch: '*' },
				customMetadata: { sha256: digest },
				httpMetadata: { contentType: type },
			});
			if (!result && (await bucket.head(b.key))?.customMetadata?.sha256 !== digest)
				throw new UpdateError(409, 'UPDATE_RESOURCE_CONFLICT', 'Concurrent resource conflict.');
		}
		return Response.json(
			{ success: true, data: { sha256: digest } },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (e) {
		return updateErrorResponse(e);
	}
}
