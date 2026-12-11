'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ConfigCardShell } from '@/components/ConfigCardShell';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { readApiJson } from '@/lib/api-json';
import {
	DEFAULT_UPSTREAM_TIMEOUT_POLICY,
	MAX_UPSTREAM_TIMEOUT_MS,
	MIN_UPSTREAM_TIMEOUT_MS,
	UPSTREAM_TIMEOUT_POLICY_KEY,
	parseUpstreamTimeoutPolicy,
	type UpstreamTimeoutPolicy,
} from '@octafuse/core/lib/upstream-timeout-policy';

type Props = {
	rawValue: string | undefined;
	onSaved: (nextValue: string, message?: string) => void;
	onError: (message: string) => void;
	onClearStatus: () => void;
	onDirtyChange?: (dirty: boolean) => void;
};

type TimeoutFieldKey = keyof UpstreamTimeoutPolicy;
type DraftStrings = Record<TimeoutFieldKey, string>;

const MIN_SEC = Math.trunc(MIN_UPSTREAM_TIMEOUT_MS / 1000);
const MAX_SEC = Math.trunc(MAX_UPSTREAM_TIMEOUT_MS / 1000);

const LLM_TIMEOUT_FIELDS: readonly TimeoutFieldKey[] = [
	'stream_headers_timeout_ms',
	'stream_first_chunk_timeout_ms',
	'stream_idle_timeout_ms',
];

const NON_LLM_TIMEOUT_FIELDS: readonly TimeoutFieldKey[] = [
	'image_timeout_ms',
	'asr_timeout_ms',
	'tts_timeout_ms',
	'embedding_timeout_ms',
];

function resolveInitialPolicy(rawValue: string | undefined): Required<UpstreamTimeoutPolicy> {
	const override = parseUpstreamTimeoutPolicy(rawValue);
	return {
		stream_headers_timeout_ms:
			override.stream_headers_timeout_ms ?? DEFAULT_UPSTREAM_TIMEOUT_POLICY.stream_headers_timeout_ms,
		stream_first_chunk_timeout_ms:
			override.stream_first_chunk_timeout_ms ??
			DEFAULT_UPSTREAM_TIMEOUT_POLICY.stream_first_chunk_timeout_ms,
		stream_idle_timeout_ms:
			override.stream_idle_timeout_ms ?? DEFAULT_UPSTREAM_TIMEOUT_POLICY.stream_idle_timeout_ms,
		image_timeout_ms: override.image_timeout_ms ?? DEFAULT_UPSTREAM_TIMEOUT_POLICY.image_timeout_ms,
		asr_timeout_ms: override.asr_timeout_ms ?? DEFAULT_UPSTREAM_TIMEOUT_POLICY.asr_timeout_ms,
		tts_timeout_ms: override.tts_timeout_ms ?? DEFAULT_UPSTREAM_TIMEOUT_POLICY.tts_timeout_ms,
		embedding_timeout_ms:
			override.embedding_timeout_ms ?? DEFAULT_UPSTREAM_TIMEOUT_POLICY.embedding_timeout_ms,
	};
}

function toDraftStrings(policy: Required<UpstreamTimeoutPolicy>): DraftStrings {
	return {
		stream_headers_timeout_ms: String(Math.round(policy.stream_headers_timeout_ms / 1000)),
		stream_first_chunk_timeout_ms: String(Math.round(policy.stream_first_chunk_timeout_ms / 1000)),
		stream_idle_timeout_ms: String(Math.round(policy.stream_idle_timeout_ms / 1000)),
		image_timeout_ms: String(Math.round(policy.image_timeout_ms / 1000)),
		asr_timeout_ms: String(Math.round(policy.asr_timeout_ms / 1000)),
		tts_timeout_ms: String(Math.round(policy.tts_timeout_ms / 1000)),
		embedding_timeout_ms: String(Math.round(policy.embedding_timeout_ms / 1000)),
	};
}

function parseSecondsInput(text: string): number | null {
	const s = text.trim();
	if (!/^\d+$/.test(s)) return null;
	const sec = Number.parseInt(s, 10);
	if (sec < MIN_SEC || sec > MAX_SEC) return null;
	return sec * 1000;
}

export function UpstreamTimeoutSettings({
	rawValue,
	onSaved,
	onError,
	onClearStatus,
	onDirtyChange,
}: Props) {
	const t = useTranslations('config.upstreamTimeouts');
	const tUx = useTranslations('config.ux');
	const tCommon = useTranslations('common');
	const canWrite = useAdminPagePermissions().includes('config.write');

	const savedResolved = useMemo(() => resolveInitialPolicy(rawValue), [rawValue]);
	const [draft, setDraft] = useState<DraftStrings>(() => toDraftStrings(savedResolved));
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		setDraft(toDraftStrings(savedResolved));
	}, [savedResolved]);

	const { assembledPolicy, validationError } = useMemo(() => {
		const headersMs = parseSecondsInput(draft.stream_headers_timeout_ms);
		const firstChunkMs = parseSecondsInput(draft.stream_first_chunk_timeout_ms);
		const idleMs = parseSecondsInput(draft.stream_idle_timeout_ms);
		const imageMs = parseSecondsInput(draft.image_timeout_ms);
		const asrMs = parseSecondsInput(draft.asr_timeout_ms);
		const ttsMs = parseSecondsInput(draft.tts_timeout_ms);
		const embeddingMs = parseSecondsInput(draft.embedding_timeout_ms);
		if (
			headersMs === null ||
			firstChunkMs === null ||
			idleMs === null ||
			imageMs === null ||
			asrMs === null ||
			ttsMs === null ||
			embeddingMs === null
		) {
			return {
				assembledPolicy: null,
				validationError: t('invalidSeconds', { min: MIN_SEC, max: MAX_SEC }),
			};
		}

		const candidate: Required<UpstreamTimeoutPolicy> = {
			stream_headers_timeout_ms: headersMs,
			stream_first_chunk_timeout_ms: firstChunkMs,
			stream_idle_timeout_ms: idleMs,
			image_timeout_ms: imageMs,
			asr_timeout_ms: asrMs,
			tts_timeout_ms: ttsMs,
			embedding_timeout_ms: embeddingMs,
		};
		return { assembledPolicy: candidate, validationError: '' };
	}, [draft, t]);

	const dirty = useMemo(() => {
		if (!assembledPolicy) return true;
		return JSON.stringify(assembledPolicy) !== JSON.stringify(savedResolved);
	}, [assembledPolicy, savedResolved]);

	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);

	const handleSave = async () => {
		if (!canWrite || saving || !dirty || !assembledPolicy) return;
		onClearStatus();
		setSaving(true);
		try {
			const serialized = JSON.stringify(assembledPolicy);
			const response = await fetch('/api/admin/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ key: UPSTREAM_TIMEOUT_POLICY_KEY, value: serialized }),
			});
			const data = await readApiJson(response);
			if (data.success) {
				onSaved(serialized, data.message);
			} else {
				onError(data.message || tCommon('saveFailed'));
			}
		} catch {
			onError(tCommon('requestFailed'));
		} finally {
			setSaving(false);
		}
	};

	const renderSecondsInput = (field: TimeoutFieldKey, widthClass = 'w-28') => (
		<div
			className={`inline-flex h-8 shrink-0 items-stretch overflow-hidden rounded-md border border-gray-200 bg-white focus-within:border-gray-400 ${widthClass} ${
				!canWrite || saving ? 'bg-gray-100' : ''
			}`}
		>
			<input
				id={`timeout-${field}`}
				type="number"
				min={MIN_SEC}
				max={MAX_SEC}
				value={draft[field]}
				disabled={!canWrite || saving}
				onChange={(e) =>
					setDraft((prev) => ({
						...prev,
						[field]: e.target.value,
					}))
				}
				className="min-h-0 h-full min-w-0 flex-1 bg-transparent px-2.5 text-right font-mono text-xs font-medium text-gray-900 focus:outline-none disabled:cursor-not-allowed disabled:text-gray-500"
			/>
			<span className="inline-flex shrink-0 items-center border-l border-gray-200 bg-gray-50 px-2 text-xs text-gray-500">
				{t('secondsUnit')}
			</span>
		</div>
	);

	return (
		<div className="min-w-0">
			<ConfigCardShell
				id="config-timeouts"
				title={t('title')}
				description={t('description')}
				hint={<p>{t('hint')}</p>}
				headerActions={
					<>
						<span className={`text-xs ${dirty ? 'text-amber-700' : 'text-gray-400'}`} role="status">
							{dirty ? tUx('unsaved') : tUx('saved')}
						</span>
						{canWrite && (
							<button
								type="button"
								disabled={saving}
								onClick={() => setDraft(toDraftStrings(DEFAULT_UPSTREAM_TIMEOUT_POLICY))}
								className="h-8 rounded-lg border border-gray-200 bg-white px-3 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
							>
								{t('restoreDefaults')}
							</button>
						)}
						{canWrite && dirty && (
							<button
								type="button"
								disabled={saving}
								onClick={() => setDraft(toDraftStrings(savedResolved))}
								className="h-8 rounded-lg border border-gray-200 bg-white px-3 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
							>
								{tUx('discard')}
							</button>
						)}
						<button
							type="button"
							disabled={!canWrite || saving || !dirty || !assembledPolicy}
							onClick={() => void handleSave()}
							className="h-8 rounded-lg bg-gray-900 px-3.5 text-xs font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
						>
							{saving ? tCommon('saving') : tCommon('save')}
						</button>
					</>
				}
			>
				<div className="space-y-5">
					{validationError && (
						<p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
							{validationError}
						</p>
					)}

					{/* Section 1: LLM Streaming (lifecycle order 1 -> 3) */}
					<section aria-labelledby="timeout-group-llm">
						<div className="flex flex-wrap items-baseline gap-2 border-b border-gray-100 pb-2.5">
							<span className="h-3.5 w-1 self-center rounded-full bg-sky-500" aria-hidden="true" />
							<h3 id="timeout-group-llm" className="text-sm font-semibold text-gray-900">
								{t('groupLlmTitle')}
							</h3>
							<span className="text-xs text-gray-500">{t('groupLlmDesc')}</span>
						</div>

						<div className="divide-y divide-gray-100">
							{LLM_TIMEOUT_FIELDS.map((field, index) => (
								<div key={field} className="py-3 first:pt-2.5 last:pb-1">
									<div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
										<div className="min-w-0 flex-1">
											<div className="flex items-center gap-2">
												<span
													className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gray-100 font-mono text-[11px] font-medium text-gray-600"
													aria-hidden="true"
												>
													{index + 1}
												</span>
												<label htmlFor={`timeout-${field}`} className="text-sm font-medium text-gray-900">
													{t(`fields.${field}.label`)}
												</label>
											</div>
											<p className="mt-0.5 pl-7 text-xs leading-relaxed text-gray-500">
												{t(`fields.${field}.desc`)}
											</p>
										</div>
										<div className="pl-7 sm:pl-0">{renderSecondsInput(field)}</div>
									</div>
								</div>
							))}
						</div>
					</section>

					{/* Section 2: Multimodal & Non-LLM */}
					<section aria-labelledby="timeout-group-media" className="border-t border-gray-200/80 pt-5">
						<div className="flex flex-wrap items-baseline gap-2 pb-3.5">
							<span className="h-3.5 w-1 self-center rounded-full bg-amber-500" aria-hidden="true" />
							<h3 id="timeout-group-media" className="text-sm font-semibold text-gray-900">
								{t('groupMediaTitle')}
							</h3>
							<span className="text-xs text-gray-500">{t('groupMediaDesc')}</span>
						</div>

						<div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
							{NON_LLM_TIMEOUT_FIELDS.map((field) => (
								<div key={field} className="flex flex-col justify-between">
									<div>
										<label htmlFor={`timeout-${field}`} className="text-sm font-medium text-gray-900">
											{t(`fields.${field}.label`)}
										</label>
										<p className="mt-0.5 text-xs leading-relaxed text-gray-500">
											{t(`fields.${field}.desc`)}
										</p>
									</div>
									<div className="mt-2">{renderSecondsInput(field, 'w-full max-w-[140px]')}</div>
								</div>
							))}
						</div>
					</section>

					<p className="border-t border-gray-100 pt-3 text-xs leading-relaxed text-gray-400">
						{t('proxyLimitNote')}
					</p>
				</div>
			</ConfigCardShell>
		</div>
	);
}
