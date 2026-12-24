import { createContext } from 'react';
import { readApiJson } from './api-json';
import type { MaintenanceStatus } from './services/admin/maintenance-service';

async function readStatus() {
	const response = await fetch('/api/admin/maintenance', { cache: 'no-store' });
	const result = await readApiJson<MaintenanceStatus>(response);
	if (!response.ok || !result.success || !result.data) throw new Error(result.message);
	return result.data;
}

/** Share only an in-flight read between the banner and panel in the same admin shell. */
export function createMaintenanceQuery() {
	let pending: Promise<MaintenanceStatus> | undefined;
	return () => {
		pending ??= readStatus().finally(() => {
			pending = undefined;
		});
		return pending;
	};
}

export const MaintenanceQueryContext = createContext(readStatus);
