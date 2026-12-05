import { readApiJson } from './api-json';

export async function readBusinessKeySecret(id: string): Promise<string> {
	const response = await fetch(`/api/admin/keys/${encodeURIComponent(id)}/secret`, { cache: 'no-store' });
	const result = await readApiJson<{ key: string }>(response);
	if (!response.ok || !result.success || !result.data?.key) throw new Error(result.message || 'Unable to read the API key');
	return result.data.key;
}
