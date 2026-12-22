import type { SystemConfigRow } from '@octafuse/core';
import { UPDATE_INTERNAL_PREFIX } from '@octafuse/core/lib/update-control';

export const LEGACY_MASTER_KEY_CONFIG = 'MASTER_KEY';
export const MASKED_ADMIN_SECRET = '••••••••';

const SENSITIVE_CONFIG_KEY = /(KEY|SECRET|TOKEN|PASSWORD|WEBHOOK)/i;
const SENSITIVE_JSON_FIELD = /^(apiKey|secretKey|secretId|token|password|authorization)$/i;

/** 判断保存时是否需读取旧值以还原掩码。接口写权限由 admin-permissions.ts 单独控制。 */
export function requiresConfigSecretWrite(key: string): boolean {
	const normalized = key.trim().toUpperCase();
	return SENSITIVE_CONFIG_KEY.test(normalized) || normalized.endsWith('_CATALOG');
}

export function prepareConfigWrite(key: string, previous: string | null, next: string | null | undefined) {
	if (!requiresConfigSecretWrite(key)) return { value: next, changesSecret: false };
	if (!key.toUpperCase().endsWith('_CATALOG')) {
		return { value: next === MASKED_ADMIN_SECRET ? previous : next, changesSecret: next !== MASKED_ADMIN_SECRET && (next ?? '') !== (previous ?? '') };
	}

	type SecretValue = Record<string, unknown> | unknown[];
	const parse = (value: string | null | undefined): SecretValue => {
		if (!value) return {};
		const parsed: unknown = JSON.parse(value);
		if (!parsed || typeof parsed !== 'object') throw new Error('Invalid catalog');
		return parsed as SecretValue;
	};
	try {
		const oldCatalog = parse(previous);
		const newCatalog = parse(next);
		const oldSecrets = new Map<string, unknown>();
		const newSecrets = new Map<string, unknown>();
		function collect(value: SecretValue, path: string[], secrets: Map<string, unknown>, restore: boolean) {
			for (const [field, item] of Object.entries(value)) {
				const position = [...path, field];
				const id = JSON.stringify(position);
				if (SENSITIVE_JSON_FIELD.test(field)) {
					if (restore && item === MASKED_ADMIN_SECRET) {
						if (oldSecrets.has(id)) Reflect.set(value, field, oldSecrets.get(id));
						else Reflect.deleteProperty(value, field);
					}
					const current: unknown = Reflect.get(value, field);
					if (current !== undefined && current !== null && current !== '') secrets.set(id, current);
				} else if (item && typeof item === 'object') {
					collect(item as SecretValue, position, secrets, restore);
				}
			}
			// 只为仍存在的目录对象补回省略的凭据，不能把已删除的供应商重新加回来。
			if (restore && !Array.isArray(value)) {
				for (const [id, item] of oldSecrets) {
					const position = JSON.parse(id) as string[];
					const field = position.at(-1)!;
					if (position.length === path.length + 1 && path.every((segment, index) => segment === position[index]) &&
						!Object.hasOwn(value, field)) {
						Object.defineProperty(value, field, { value: item, enumerable: true, configurable: true, writable: true });
						secrets.set(id, item);
					}
				}
			}
		}
		collect(oldCatalog, [], oldSecrets, false);
		collect(newCatalog, [], newSecrets, true);
		const changesSecret = oldSecrets.size !== newSecrets.size ||
			[...newSecrets].some(([id, value]) => JSON.stringify(oldSecrets.get(id)) !== JSON.stringify(value));
		return { value: next ? JSON.stringify(newCatalog) : next, changesSecret };
	} catch {
		return { value: next, changesSecret: true };
	}
}

function maskNestedSecrets(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(maskNestedSecrets);
	if (value == null || typeof value !== 'object') return value;
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>).map(([key, nested]) => [
			key,
			SENSITIVE_JSON_FIELD.test(key) && nested ? MASKED_ADMIN_SECRET : maskNestedSecrets(nested),
		])
	);
}

function maskConfigValue(key: string, value: string): string {
	const normalized = key.trim().toUpperCase();
	if (SENSITIVE_CONFIG_KEY.test(normalized) && !normalized.endsWith('_CATALOG')) return value ? MASKED_ADMIN_SECRET : '';
	if (!normalized.endsWith('_CATALOG') || !value) return value;
	try {
		const parsed: unknown = JSON.parse(value);
		return parsed && typeof parsed === 'object' ? JSON.stringify(maskNestedSecrets(parsed)) : MASKED_ADMIN_SECRET;
	} catch {
		return MASKED_ADMIN_SECRET;
	}
}

export function prepareAdminConfigRows(
	rows: SystemConfigRow[],
	canReadSecrets: boolean | ((key: string) => boolean)
): SystemConfigRow[] {
	const allowed = typeof canReadSecrets === 'function' ? canReadSecrets : () => canReadSecrets;
	return rows
		.filter((row) => row.key.trim().toUpperCase() !== LEGACY_MASTER_KEY_CONFIG && !row.key.trim().toUpperCase().startsWith(UPDATE_INTERNAL_PREFIX))
		.map((row) => allowed(row.key) ? row : { ...row, value: maskConfigValue(row.key, row.value ?? '') });
}
