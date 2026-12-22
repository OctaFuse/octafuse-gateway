import type { D1Database } from '@cloudflare/workers-types';
import { UPDATE_CONTROL_KEY, UPDATE_CONTROL_V2_KEY, verifyUpdateRequest } from './update-control';

export async function handleUpdateHealth(request: Request, options: { db?: D1Database; instance?: string; secret?: string; version: string; commit?: string; versionId?: string }) {
	if (!options.db || request.method !== 'POST') return new Response(null, { status: 404 });
	try {
		const raw = await request.text();
		if (raw.length > 2048 || !await verifyUpdateRequest(options.secret, request, options.instance, raw)) return new Response(null, { status: 403 });
		const { updateId } = JSON.parse(raw);
		if (typeof updateId !== 'string' || !/^[a-f0-9-]{36}$/i.test(updateId)) return new Response(null, { status: 400 });
		const db = options.db.withSession ? options.db.withSession('first-primary') : options.db;
		const current = await db.prepare('SELECT value FROM system_config WHERE key=?').bind(UPDATE_CONTROL_V2_KEY).first<{ value: string }>();
		const row = current ?? await db.prepare('SELECT value FROM system_config WHERE key=?').bind(UPDATE_CONTROL_KEY).first<{ value: string }>();
		const control = JSON.parse(row?.value || 'null');
		const challenge = control?.tasks?.[updateId]?.challenge;
		if (control?.instance !== options.instance || typeof challenge !== 'string') throw new Error('Instance evidence missing');
		const maintenanceRow = await db.prepare("SELECT value FROM system_config WHERE key='MAINTENANCE_MODE'").first<{ value: string }>();
		const maintenance = JSON.parse(maintenanceRow?.value || 'null');
		if (typeof maintenance?.enabled !== 'boolean') throw new Error('Maintenance unreadable');
		const history = await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>();
		return Response.json({ protocol: control.protocol, instance: options.instance, version: options.version, commit: options.commit, versionId: options.versionId,
			challenge, maintenance: maintenance.enabled, migrations: history.results.map(r => r.name) }, { headers: { 'Cache-Control': 'no-store' } });
	} catch { return Response.json({ error: 'Update database verification failed' }, { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
}
