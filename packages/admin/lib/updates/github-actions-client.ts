import type { AdminBindings } from '../admin-env';
import { cloudflareConfig, UPDATE_WORKFLOW } from './cloudflare-config';
import { UpdateError, STABLE_VERSION } from './types';

export async function githubJson<T = Record<string, unknown>>(env: AdminBindings, path: string, options: RequestInit = {}): Promise<T> {
	const response = await fetch(`https://api.github.com${path}`, { ...options, redirect: 'error', signal: AbortSignal.timeout(8000), headers: {
		Accept: 'application/vnd.github+json', 'User-Agent': 'Octafuse-Update', 'X-GitHub-Api-Version': '2022-11-28',
		Authorization: `Bearer ${env.OCTAFUSE_UPDATE_GITHUB_TOKEN}`, 'Content-Type': 'application/json', ...options.headers,
	} });
	if (!response.ok) throw new UpdateError(503, 'UPDATE_PROVIDER_UNAVAILABLE', 'GitHub update provider is unavailable.');
	return (response.status === 204 ? null : await response.json()) as T;
}
export async function resolveOfficialRelease(env: AdminBindings, version: string): Promise<string> {
	if (!STABLE_VERSION.test(version)) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Stable release required.');
	const release = await githubJson<{ draft: boolean; prerelease: boolean; tag_name: string }>(env, `/repos/OctaFuse/octafuse-gateway/releases/tags/${version}`);
	if (release.draft || release.prerelease || release.tag_name !== version) throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Official stable release required.');
	const commit = await githubJson<{ sha: string }>(env, `/repos/OctaFuse/octafuse-gateway/commits/${version}`);
	if (!/^[a-f0-9]{40}$/.test(commit.sha)) throw new UpdateError(409, 'UPDATE_SOURCE_CHANGED', 'Release commit cannot be verified.');
	return commit.sha;
}
export async function dispatchUpdate(env: AdminBindings, id: string, mode: 'prepare' | 'install') {
	const config = cloudflareConfig(env);
	await githubJson(env, `/repos/${config.repository}/actions/workflows/${UPDATE_WORKFLOW}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: config.ref, inputs: { instance: config.instance, updateId: id, mode } }) });
}
export async function verifyRunner(env: AdminBindings, id: string, attempt: string, controllerSha: string) {
	const config = cloudflareConfig(env);
	if (!/^[1-9]\d{0,19}$/.test(id) || !/^[1-9]\d{0,5}$/.test(attempt)) throw new UpdateError(403, 'UPDATE_RUNNER_DENIED', 'Invalid runner identity.');
	const run = await githubJson<{ repository?: { full_name: string }; workflow_id: number; head_sha: string; head_branch: string; event: string; status: string; run_attempt: number }>(env, `/repos/${config.repository}/actions/runs/${id}`);
	const workflow = await githubJson<{ id: number }>(env, `/repos/${config.repository}/actions/workflows/${UPDATE_WORKFLOW}`);
	if (run.repository?.full_name?.toLowerCase() !== config.repository.toLowerCase() || run.workflow_id !== workflow.id || run.head_sha !== controllerSha || run.head_branch !== config.ref ||
		run.event !== 'workflow_dispatch' || run.status !== 'in_progress' || String(run.run_attempt) !== attempt) throw new UpdateError(403, 'UPDATE_RUNNER_DENIED', 'Runner does not match the fixed workflow.');
}
