// Bundled by Dockerfile.proxy so the same Core driver and repository implementation is used.
import { createPostgresStorageContext, createMySqlStorageContext } from '../../packages/core/src/storage/context.ts';
import { resolveNodeDatabaseConfig } from '../../packages/core/src/storage/runtime-database-config.ts';

const timeout = setTimeout(() => { console.error('database:failed'); process.exit(1); }, 10_000);
let storage;
try {
	const config = resolveNodeDatabaseConfig(process.env);
	storage = config.driver === 'mysql'
		? await createMySqlStorageContext(config.connectionString, { connectionLimit: 1, connectTimeout: 5000 })
		: await createPostgresStorageContext(config.connectionString, { max: 1, connect_timeout: 5 });
	const raw = await storage.repositories.systemConfig.getConfig('MAINTENANCE_MODE');
	const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
	if (!value || typeof value.enabled !== 'boolean') throw new Error('Invalid maintenance config');
	console.log(`database:ok maintenance:${value.enabled}`);
} catch { console.error('database:failed'); process.exitCode = 1; }
finally {
	try {
		if (storage?.client.driver === 'postgres') await storage.client.raw.end({ timeout: 1 });
		if (storage?.client.driver === 'mysql') await storage.client.raw.end();
	} finally { clearTimeout(timeout); }
}
