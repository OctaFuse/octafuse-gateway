/** Fixed update protocol shared by Workers and the Node runner. No Node-only dependencies. */
export const UPDATE_CONTROL_KEY = '__OCTAFUSE_UPDATE_CONTROL_V1';
export const UPDATE_CONTROL_V2_KEY = '__OCTAFUSE_UPDATE_CONTROL_V2';
export const UPDATE_HEARTBEAT_KEY = '__OCTAFUSE_UPDATE_HEARTBEAT_V2';
export const UPDATE_CACHE_KEY = '__OCTAFUSE_UPDATE_RELEASE_CACHE_V1';
export const UPDATE_INTERNAL_PREFIX = '__OCTAFUSE_UPDATE_';
export const UPDATE_RUNTIME_KEYS = ['OCTAFUSE_UPDATE_PROVIDER', 'OCTAFUSE_UPDATE_ENABLED', 'OCTAFUSE_UPDATE_INSTANCE',
	'OCTAFUSE_UPDATE_BUSINESS_PROTOCOL',
	'OCTAFUSE_UPDATE_CONFIG_REVISION',
	'OCTAFUSE_UPDATE_CONTROL_SECRET', 'OCTAFUSE_UPDATE_PROBE_SECRET', 'OCTAFUSE_BUILD_COMMIT', 'VERSION_METADATA',
	'OCTAFUSE_UPDATE_STRATEGY', 'OCTAFUSE_UPDATE_CONTROL_PROTOCOL', 'OCTAFUSE_UPDATE_EXECUTOR_ID', 'UPDATE_STATIC_ARCHIVE'] as const;
export interface UpdateRuntimeBindings {
	OCTAFUSE_UPDATE_BUSINESS_PROTOCOL?: string;
	OCTAFUSE_UPDATE_STRATEGY?: string;
	OCTAFUSE_UPDATE_CONTROL_PROTOCOL?: string;
	OCTAFUSE_UPDATE_EXECUTOR_ID?: string;
	UPDATE_STATIC_ARCHIVE?: import('@cloudflare/workers-types').R2Bucket;
	OCTAFUSE_UPDATE_PROVIDER?: string;
	OCTAFUSE_UPDATE_ENABLED?: string;
	OCTAFUSE_UPDATE_INSTANCE?: string;
	OCTAFUSE_UPDATE_CONFIG_REVISION?: string;
	OCTAFUSE_UPDATE_CONTROL_SECRET?: string;
	OCTAFUSE_UPDATE_PROBE_SECRET?: string;
	OCTAFUSE_BUILD_COMMIT?: string;
	VERSION_METADATA?: { id: string };
}
const encoder = new TextEncoder();
export async function sha256(value: string) {
	return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), b => b.toString(16).padStart(2, '0')).join('');
}
async function signingKey(secret: string, usage: Array<'sign' | 'verify'>) {
	return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, usage);
}
export async function signUpdateRequest(secret: string, method: string, pathname: string, instance: string, body: string, time = String(Date.now()), nonce = crypto.randomUUID()) {
	const content = [method, pathname, instance, time, nonce, await sha256(body)].join('\n');
	const signature = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(secret, ['sign']), encoder.encode(content))), b => b.toString(16).padStart(2, '0')).join('');
	return { 'X-Octafuse-Instance': instance, 'X-Octafuse-Time': time, 'X-Octafuse-Nonce': nonce, 'X-Octafuse-Signature': signature };
}
export async function verifyUpdateRequest(secret: string | undefined, request: Request, instance: string | undefined, body: string) {
	if (!secret || secret.length < 32 || !instance || request.headers.get('X-Octafuse-Instance') !== instance) return false;
	const time = request.headers.get('X-Octafuse-Time') || '';
	const nonce = request.headers.get('X-Octafuse-Nonce') || '';
	const signature = request.headers.get('X-Octafuse-Signature') || '';
	if (!/^\d{13}$/.test(time) || Math.abs(Date.now() - Number(time)) > 120_000 || !/^[a-f0-9-]{36}$/i.test(nonce) || !/^[a-f0-9]{64}$/.test(signature)) return false;
	const bytes = Uint8Array.from(signature.match(/../g)!, b => parseInt(b, 16));
	const content = [request.method, new URL(request.url).pathname, instance, time, nonce, await sha256(body)].join('\n');
	return crypto.subtle.verify('HMAC', await signingKey(secret, ['verify']), bytes, encoder.encode(content));
}
