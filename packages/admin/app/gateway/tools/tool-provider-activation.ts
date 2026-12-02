import type { ProviderCardStatusFlags } from './components/provider-card-state';

export function providerActivationBlock(item: {
	savedConfigured: boolean;
	status: ProviderCardStatusFlags;
}): 'unavailable' | 'unsaved' | 'missing' | null {
	if (!item.status.isImplemented) return 'unavailable';
	if (item.status.isDirty) return 'unsaved';
	return item.savedConfigured ? null : 'missing';
}

type WriteResult = { ok: true; message?: string } | { ok: false; message: string };
/** Existing catalogs only need an ACTIVE write. Legacy initialization uses saved snapshots, never editor drafts. */
export async function activateSavedToolProvider(input: {
	providerId: string;
	activeKey: string;
	catalogKey: string;
	hasSavedCatalog: boolean;
	savedCatalog: string | null;
	writeBatch: (changes: { key: string; value: string }[]) => Promise<WriteResult>;
}) {
	const changes: { key: string; value: string }[] = [];
	if (!input.hasSavedCatalog) {
		if (input.savedCatalog == null) return { ok: false as const, catalogInitialized: false, message: undefined };
		changes.push({ key: input.catalogKey, value: input.savedCatalog });
	}
	changes.push({ key: input.activeKey, value: input.providerId });
	try {
		const result = await input.writeBatch(changes);
		return { ...result, catalogInitialized: result.ok && !input.hasSavedCatalog };
	} catch {
		return { ok: false as const, catalogInitialized: false, message: undefined };
	}
}
