/** Normalize only the query expression; persisted UTC/ISO text stays untouched. */
export function sqliteUtcTimestamp(column = 'created_at'): string {
	if (!/^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?$/.test(column)) throw new Error('Invalid timestamp column');
	return `strftime('%Y-%m-%dT%H:%M:%fZ', ${column})`;
}
