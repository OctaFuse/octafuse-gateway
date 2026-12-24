import assert from 'node:assert/strict';
import { it } from 'node:test';
import { diffProviderAgainstPreset, type ProviderSyncReport } from '@/lib/provider-sync-diff';
import { buildSelection, syncSelectionKey } from './use-provider-sync';

function report(headers: Record<string, string>): ProviderSyncReport {
	const fields = diffProviderAgainstPreset(
		{ custom_params: JSON.stringify({ openai: { headers } }) },
		{
			endpoints: null,
			custom_params: { openai: { headers: { 'X-Session.Id': '{{session_id}}', 'X-Client': 'app' } } },
		},
	);
	return {
		groups: [{
			kind: 'demo',
			label_en: 'Demo', label_zh: 'Demo', label_ja: 'Demo', label_ko: 'Demo',
			vendor_key: 'demo', icon_key: 'demo',
			providers: [{
				provider_id: 'p', provider_name: 'Demo', status: 'active',
				routes_count: 0, active_routes_count: 0, fields,
			}],
		}],
		orphans: [],
		kind_choices: [],
		providers_with_diff: 1,
	};
}

it('keeps independent choices on recheck but never carries an add selection over to a header conflict', () => {
	const added = syncSelectionKey('p', 'headers.openai.added.x-session.id');
	const changed = syncSelectionKey('p', 'headers.openai.changed.x-session.id');
	const client = syncSelectionKey('p', 'headers.openai.added.x-client');
	const initial = buildSelection(report({}), {});
	assert.deepEqual(initial, { [added]: true, [client]: true });

	const conflict = report({ 'x-session.id': 'custom' });
	const refreshed = buildSelection(conflict, { ...initial, [client]: false });
	assert.deepEqual(refreshed, { [changed]: false, [client]: false });
	assert.deepEqual(buildSelection(conflict, {}), { [changed]: false, [client]: true });
});
