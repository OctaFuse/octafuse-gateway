'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { sha256 } from '@octafuse/core/lib/update-control';
import { readApiJson } from '@/lib/api-json';
import { newUpdateId, type UpdateRecord } from '@/lib/updates/types';

/** The console authorizes; only the independent CLI can perform platform operations. */
export function CloudflareUpdateRecovery({ update }: { update: UpdateRecord }) {
	const t = useTranslations('updates');
	const [report, setReport] = useState('');
	const [action, setAction] = useState('observe');
	const [confirmed, setConfirmed] = useState(false);
	const [waiver, setWaiver] = useState(false);
	const [posting, setPosting] = useState(false);
	const [result, setResult] = useState('');
	const authorize = async () => {
		setPosting(true);
		setResult('');
		try {
			const evidence = JSON.parse(report);
			if (evidence.updateId !== update.updateId || evidence.phaseRevision !== update.phaseRevision)
				throw Error(t('recoveryStale'));
			const authorizationId = newUpdateId();
			const response = await fetch(`/api/admin/updates/${update.updateId}/recovery-authorizations`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				signal: AbortSignal.timeout(10000),
				body: JSON.stringify({
					authorizationId,
					action,
					recoveryMode: evidence.recoveryMode==='same-execution'?'same-execution':'transfer',
					executionId: evidence.executionId,
					phaseRevision: evidence.phaseRevision,
					evidenceDigest: await sha256(JSON.stringify(evidence)),
					reconciliations: evidence.reconciliations,
					deployments: evidence.deployments,
					previousExecutionStopped: true,
					platformOperationsReconciled: true,
					sampleWaiver: waiver,
				}),
			});
			const payload = await readApiJson(response);
			if (!response.ok || !payload.success) throw Error(payload.message || t('unknown'));
			setResult(
				`recover ${update.updateId} --action ${action} --authorization ${authorizationId} --report <report.json> --config <instance.json>`
			);
		} catch (error) {
			setResult(error instanceof Error ? error.message : t('unknown'));
		} finally {
			setPosting(false);
		}
	};
	return (
		<details className="space-y-3 rounded-lg border p-3 text-sm">
			<summary>{t('recoveryTitle')}</summary>
			<p>{t('recoveryInstructions')}</p>
			<label className="block">
				{t('recoveryReport')}
				<textarea
					className="mt-1 w-full rounded border p-2 font-mono"
					rows={4}
					maxLength={20000}
					value={report}
					onChange={(e) => setReport(e.target.value)}
				/>
			</label>
			<select
				aria-label={t('recoveryTitle')}
				className="rounded border p-2"
				value={action}
				onChange={(e) => {
					setAction(e.target.value);
					setWaiver(false);
				}}
			>
				{['observe', 'resume', 'rollback', 'finalize'].map((value) => (
					<option key={value} value={value}>
						{t(`recoveryActions.${value}`)}
					</option>
				))}
			</select>
			<label className="flex items-start gap-2">
				<input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
				{t('recoveryConfirm')}
			</label>
			{update.pauseReason === 'INSUFFICIENT_TRAFFIC' && ['observe', 'resume'].includes(action) && (
				<label className="flex items-start gap-2">
					<input type="checkbox" checked={waiver} onChange={(e) => setWaiver(e.target.checked)} />
					{t('sampleWaiver')}
				</label>
			)}
			<button
				type="button"
				disabled={!confirmed || !report || posting}
				className="rounded border px-3 py-2 disabled:opacity-40"
				onClick={() => void authorize()}
			>
				{t('recoveryAuthorize')}
			</button>
			{result && (
				<pre role="status" className="whitespace-pre-wrap break-all text-xs">
					{result}
				</pre>
			)}
		</details>
	);
}
