'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { readApiJson } from '@/lib/api-json';
import { consumeUpstreamOAuth } from '../../mcp-upstream-oauth';

export default function McpUpstreamOAuthFinish() {
	const t = useTranslations('mcp.upstreamOAuth');
	const started = useRef(false);
	const [failure, setFailure] = useState<{ back: string; reason: 'failed' | 'denied' | 'invalidState' } | null>(null);

	useEffect(() => {
		if (started.current) return;
		started.current = true;
		const params = new URLSearchParams(window.location.hash.slice(1));
		window.history.replaceState(null, '', window.location.pathname);
		async function complete() {
			let back = '/gateway/mcp';
			let reason: 'denied' | 'failed' = 'failed';
			try {
				const flow = consumeUpstreamOAuth(window.sessionStorage, params);
				if (!flow) return setFailure({ back, reason: 'invalidState' });
				back = flow.back;
				if (flow.error) return setFailure({ back, reason: flow.error });
				if ('cancelled' in flow.body) reason = 'denied';
				const result = await readApiJson(await fetch(flow.endpoint, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(flow.body),
					redirect: 'error',
					referrerPolicy: 'origin',
				}));
				if (result.success && reason !== 'denied') return window.location.replace(back);
			} catch {
				// Never surface upstream parameters, authorization codes or error descriptions.
			}
			setFailure({ back, reason });
		}
		void complete();
	}, []);

	return (
		<div className="mx-auto mt-12 max-w-md rounded-xl border border-gray-200 bg-white p-6">
			<h1 className="ui-section-title">{t('title')}</h1>
			{failure ? (
				<>
					<p role="alert" className="mt-3 text-sm text-red-700">{t(failure.reason)}</p>
					<a className="ui-focus mt-4 inline-block text-sm font-medium underline" href={failure.back}>{t('back')}</a>
				</>
			) : <p role="status" className="mt-3 text-sm text-gray-600">{t('completing')}</p>}
		</div>
	);
}
