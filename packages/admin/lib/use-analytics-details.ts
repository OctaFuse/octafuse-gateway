'use client';

import { useEffect, useState } from 'react';
import type { GatewayTimeRangeValue } from './analytics-range';
import { readJson } from './api-json';
import type { ApiResponse } from './types';

type DetailQuery<Row> = {
	endpoint: 'models' | 'providers';
	key: (row: Row) => string;
	setFilter: (params: URLSearchParams, row: Row) => void;
};

export type AnalyticsDetail<T> = {
	expanded: boolean;
	status: 'loading' | 'ready' | 'error';
	rows: T[];
};

export function createAnalyticsDetails<Row, T>(
	query: DetailQuery<Row>,
	publish: (details: ReadonlyMap<string, AnalyticsDetail<T>>) => void
) {
	const entries = new Map<string, AnalyticsDetail<T>>();
	let controller = new AbortController();

	function update(key: string, detail: AnalyticsDetail<T>) {
		entries.set(key, detail);
		publish(new Map(entries));
	}

	async function load(row: Row, { start_date, end_date }: GatewayTimeRangeValue) {
		const key = query.key(row);
		const { signal } = controller;
		update(key, { expanded: true, status: 'loading', rows: [] });
		try {
			const params = new URLSearchParams({ start_date, end_date });
			query.setFilter(params, row);
			const response = await fetch(`/api/admin/analytics/${query.endpoint}?${params}`, { signal, cache: 'no-store' });
			const data = await readJson<ApiResponse<T[]>>(response);
			if (signal.aborted) return false;
			if (!response.ok || !data.success) throw new Error(data.message);
			update(key, { expanded: entries.get(key)!.expanded, status: 'ready', rows: data.data ?? [] });
			return true;
		} catch (error) {
			if (signal.aborted) return false;
			console.error('Fetch analytics detail error:', error);
			update(key, { expanded: entries.get(key)!.expanded, status: 'error', rows: [] });
			return false;
		}
	}

	async function toggle(row: Row, range: GatewayTimeRangeValue) {
		const key = query.key(row);
		const current = entries.get(key);
		if (!current || (!current.expanded && current.status === 'error')) {
			await load(row, range);
		} else {
			update(key, { ...current, expanded: !current.expanded });
		}
	}

	function resetDetails() {
		controller.abort();
		controller = new AbortController();
		entries.clear();
		publish(new Map());
	}

	async function refreshDetails(rows: Row[], range: GatewayTimeRangeValue) {
		// Read expansion when the new summary arrives: rows may have been toggled during the request.
		const expanded = rows.filter((row) => entries.get(query.key(row))?.expanded);
		resetDetails();
		const results = await Promise.all(expanded.map((row) => load(row, range)));
		return results.every(Boolean);
	}

	function cancel() {
		controller.abort();
		controller = new AbortController();
	}

	return { toggle, refreshDetails, resetDetails, cancel };
}

export function useAnalyticsDetails<Row, T>(query: DetailQuery<Row>) {
	const [details, setDetails] = useState<ReadonlyMap<string, AnalyticsDetail<T>>>(() => new Map());
	const [actions] = useState(() => createAnalyticsDetails<Row, T>(query, setDetails));
	useEffect(() => actions.cancel, [actions]);
	return { details, ...actions };
}
