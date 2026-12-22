/** Read-only preflight for the normal manual redeploy entry point. Direct Wrangler remains an operator recovery tool. */
import { runNpmWithEnv, runWrangler } from './cf-deploy-lib.mjs';
function queryRows(result) {
	if (!Array.isArray(result) || result.some(row => row.success !== true || !Array.isArray(row.results))) throw Error('Update occupancy cannot be verified; manual deploy stopped');
	if (result.length !== 1) throw Error('Update occupancy cannot be verified; manual deploy stopped');
	return result[0].results;
}
export function assertNoActiveCloudflareUpdate(result) {
	for (const row of queryRows(result)) {
		if (row.key === '__OCTAFUSE_UPDATE_BUSINESS_V1')
			throw Error('Manual redeploy is disabled for an enrolled business baseline; use the Cloudflare update CLI.');
		let control; try { control = JSON.parse(row.value); } catch { throw Error('Update control record is corrupt; manual deploy stopped'); }
		if (![1, 2].includes(control.protocol) || !('active' in control)) throw Error('Unknown update control protocol; manual deploy stopped');
		if (control.active) throw Error('An in-app update or unresolved occupancy exists. Inspect its CLI task and database before manual deployment.');
	}
}
export function checkCloudflareUpdateOccupancy(vars, commands = { runNpmWithEnv, runWrangler }) {
	if ((vars.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL ?? process.env.OCTAFUSE_UPDATE_BUSINESS_PROTOCOL) === 'counter-v1') {
		throw Error('Manual redeploy is disabled when counter-v1 is enabled; use the Cloudflare update CLI so the new Worker version is enrolled before serving traffic.');
	}
	commands.runNpmWithEnv(vars, ['gen:wrangler', '--', '--remote']);
	const query = sql => {
		const result = commands.runWrangler(['d1','execute',vars.D1_DATABASE_NAME,'--remote','--config','packages/core/wrangler.d1.jsonc','--command', sql, '--json'], { capture: true, env: vars });
		try { return JSON.parse(result.stdout); } catch { throw Error('Update occupancy query failed; manual deploy stopped'); }
	};
	// An empty database cannot contain update occupancy. Do not block its first migration.
	const tables = queryRows(query("SELECT name FROM sqlite_master WHERE type='table' AND name='system_config'"));
	if (!tables.length) return;
	if (tables.length !== 1 || tables[0].name !== 'system_config') throw Error('Update occupancy cannot be verified; manual deploy stopped');
	assertNoActiveCloudflareUpdate(query("SELECT key,value FROM system_config WHERE key IN ('__OCTAFUSE_UPDATE_CONTROL_V1','__OCTAFUSE_UPDATE_CONTROL_V2','__OCTAFUSE_UPDATE_BUSINESS_V1')"));
}
