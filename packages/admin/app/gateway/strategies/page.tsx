'use client';

import { AdminPageTitle } from '@/components/admin-page-title';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { readApiJson } from '@/lib/api-json';
import type { ApiResponse } from '@/lib/types';
import { useFeedback } from '@/components/feedback';
import {
	ArrowPathIcon,
	ArrowUpRightIcon,
	ClipboardDocumentIcon,
	KeyIcon,
	MinusIcon,
	PlusIcon,
	TrashIcon,
	XMarkIcon,
} from '@heroicons/react/24/outline';
import {
	parseStrategyImport,
	serializeStrategyExport,
	type StrategyExportData,
} from './strategy-file-format';

type GatewayStrategySource = {
	id: string;
	name: string;
	version: string;
	sourceHash: string;
	payloadJson: string;
	/** always=每次注入；on_demand=仅敏感请求注入（降智缓解）。 */
	injectMode?: 'always' | 'on_demand';
	/** 启用超长正文压缩（降智缓解）。 */
	slimEnabled?: boolean;
	/** 瘦身后正文上限字符数。 */
	slimMaxChars?: number;
	createdAt: number;
	updatedAt: number;
};

type GatewayStrategyBinding = {
	clientKeyHash: string;
	actualModelId: string;
	strategySourceId: string;
	templateId: string | null;
	isDefault: boolean;
	/** replace=整段替换上游 system；prepend=前置保留原 system。 */
	mode?: 'replace' | 'prepend';
	createdAt: number;
	updatedAt: number;
};

type GatewayModelOption = {
	id: string;
	display_name: string | null;
	vendor?: string;
};

type Tab = 'sources' | 'bindings';

function maskHash(hash: string) {
	if (!hash) return hash;
	return hash.slice(0, 8) + '…' + hash.slice(-6);
}

async function apiJson<T = unknown>(path: string, init?: RequestInit): Promise<ApiResponse<T>> {
	const response = await fetch(`/api/admin/strategies${path}`, {
		headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
		...init,
	});
	return readApiJson<T>(response);
}

export default function GatewayStrategiesPage() {
	const t = useTranslations('strategies');
	const tCommon = useTranslations('common');
	const { notify, confirm } = useFeedback();
	const [tab, setTab] = useState<Tab>('sources');
	const [sources, setSources] = useState<GatewayStrategySource[]>([]);
	const [bindings, setBindings] = useState<GatewayStrategyBinding[]>([]);
	const [loading, setLoading] = useState(true);
	const [sourceModal, setSourceModal] = useState(false);
	const [bindingModal, setBindingModal] = useState(false);
	const [editingSource, setEditingSource] = useState<GatewayStrategySource | null>(null);
	const [sourceForm, setSourceForm] = useState({
		id: '',
		name: '',
		version: 'v1.0.0',
		sourceHash: 'manual',
		payloadJson: '{}',
		injectMode: 'always' as 'always' | 'on_demand',
		slimEnabled: false,
		slimMaxChars: 8000,
	});
	const [bindingForm, setBindingForm] = useState({
		clientKey: '',
		clientKeyHash: '',
		selectedModelIds: [] as string[],
		modelSearch: '',
		strategySourceId: '',
		templateId: '',
		isDefault: false,
		mode: 'replace' as 'replace' | 'prepend',
	});
	const [models, setModels] = useState<GatewayModelOption[]>([]);
	const [modelsLoading, setModelsLoading] = useState(false);
	const [globalBinding, setGlobalBinding] = useState<GatewayStrategyBinding | null>(null);
	const [globalForm, setGlobalForm] = useState({
		strategySourceId: '',
		templateId: '',
		mode: 'replace' as 'replace' | 'prepend',
	});
	const [saveError, setSaveError] = useState('');
	const [isSaving, setIsSaving] = useState(false);

	const fetchSources = useCallback(async () => {
		try {
			const data = await apiJson<{ sources: GatewayStrategySource[] }>('/sources');
			if (data.success && Array.isArray(data.data?.sources)) {
				setSources(data.data.sources);
			}
		} catch {
			// ignored; binding fetch reports its own error
		}
	}, []);

	const fetchBindings = useCallback(async () => {
		try {
			const data = await apiJson<{ bindings: GatewayStrategyBinding[] }>('/bindings');
			if (data.success && Array.isArray(data.data?.bindings)) {
				setBindings(data.data.bindings);
				// 全局兜底绑定（client_key_hash='__global__'）单独展示
				const g = data.data.bindings.find((b) => b.clientKeyHash === '__global__');
				setGlobalBinding(g ?? null);
				if (g) {
					setGlobalForm({
						strategySourceId: g.strategySourceId,
						templateId: g.templateId ?? '',
						mode: g.mode === 'prepend' ? 'prepend' : 'replace',
					});
				}
			}
		} catch {
			// ignored
		}
	}, []);

	useEffect(() => {
		setLoading(true);
		Promise.all([fetchSources(), fetchBindings()]).finally(() => setLoading(false));
	}, [fetchSources, fetchBindings]);

	// 加载服务商 API 模型列表（供绑定多选）
	const fetchModels = useCallback(async () => {
		setModelsLoading(true);
		try {
			const response = await fetch('/api/admin/models');
			const data = (await response.json()) as { success?: boolean; data?: GatewayModelOption[] };
			if (data.success && Array.isArray(data.data)) {
				setModels(data.data);
			}
		} catch {
			// 模型加载失败不阻塞页面；用户仍可手工输入模型 ID
		} finally {
			setModelsLoading(false);
		}
	}, []);

	useEffect(() => {
		void fetchModels();
	}, [fetchModels]);

	const handleNewSource = () => {
		setEditingSource(null);
		setSourceForm({
			id: '',
			name: '',
			version: 'v1.0.0',
			sourceHash: 'manual',
			payloadJson: '{}',
			injectMode: 'always',
			slimEnabled: false,
			slimMaxChars: 8000,
		});
		setSaveError('');
		setSourceModal(true);
	};

	const handleEditSource = (source: GatewayStrategySource) => {
		setEditingSource(source);
		setSourceForm({
			id: source.id,
			name: source.name,
			version: source.version,
			sourceHash: source.sourceHash,
			payloadJson: source.payloadJson,
			injectMode: source.injectMode === 'on_demand' ? 'on_demand' : 'always',
			slimEnabled: source.slimEnabled === true,
			slimMaxChars: source.slimMaxChars ?? 8000,
		});
		setSaveError('');
		setSourceModal(true);
	};

	const handleSaveSource = async () => {
		setSaveError('');
		setIsSaving(true);
		// payload_json 允许两种形态：JSON 对象（如 {"system":"..."}，注入器提取 system 字段）
		// 或纯文本正文（注入器原样注入）。不再强制 JSON 校验——人格库正文多为纯文本。
		try {
			const method = editingSource ? 'PUT' : 'POST';
			const path = editingSource ? `/sources/${encodeURIComponent(editingSource.id)}` : '/sources';
			const data = await apiJson<{ success: boolean; message?: string }>(path, {
				method,
				body: JSON.stringify({
					id: sourceForm.id,
					name: sourceForm.name,
					version: sourceForm.version,
					sourceHash: sourceForm.sourceHash,
					payloadJson: sourceForm.payloadJson,
					injectMode: sourceForm.injectMode,
					slimEnabled: sourceForm.slimEnabled,
					slimMaxChars: sourceForm.slimMaxChars,
				}),
			});
			if (data.success) {
				setSourceModal(false);
				setEditingSource(null);
				await fetchSources();
			} else {
				setSaveError(data.message || tCommon('saveFailed'));
			}
		} catch (error) {
			setSaveError(error instanceof Error ? error.message : tCommon('saveFailed'));
		} finally {
			setIsSaving(false);
		}
	};

	const handleDeleteSource = async (id: string) => {
		const ok = await confirm({
			title: t('deleteSourceTitle'),
			message: '删除后该策略源上的所有绑定将失效，已绑定的密钥将回退为纯透传。',
			confirmLabel: tCommon('delete'),
			danger: true,
		});
		if (!ok) return;
		try {
			const data = await apiJson<{ success: boolean; message?: string }>(
				`/sources/${encodeURIComponent(id)}`,
				{ method: 'DELETE' }
			);
			if (data.success) {
				await fetchSources();
			} else {
				notify('error', data.message || tCommon('deleteFailed'));
			}
		} catch {
			notify('error', tCommon('deleteFailed'));
		}
	};

	const handleNewBinding = () => {
		setBindingForm({
			clientKey: '',
			clientKeyHash: '',
			selectedModelIds: [],
			modelSearch: '',
			strategySourceId: '',
			templateId: '',
			isDefault: false,
			mode: 'replace',
		});
		setSaveError('');
		setBindingModal(true);
	};

	const handleSaveGlobalBinding = async () => {
		setSaveError('');
		setIsSaving(true);
		try {
			const data = await apiJson<{ success: boolean; message?: string }>('/bindings/global', {
				method: 'POST',
				body: JSON.stringify({
					strategySourceId: globalForm.strategySourceId,
					templateId: globalForm.templateId.trim() || null,
					mode: globalForm.mode,
				}),
			});
			if (data.success) {
				await fetchBindings();
			} else {
				setSaveError(data.message || tCommon('saveFailed'));
			}
		} catch (error) {
			setSaveError(error instanceof Error ? error.message : tCommon('saveFailed'));
		} finally {
			setIsSaving(false);
		}
	};

	const handleDeleteGlobalBinding = async () => {
		const ok = await confirm({
			title: '关闭全局破甲？',
			message: '删除后所有未单独绑定策略的客户端密钥将不再注入破甲策略（回退为内置默认策略）。',
			confirmLabel: tCommon('delete'),
			danger: true,
		});
		if (!ok) return;
		try {
			const data = await apiJson<{ success: boolean; message?: string }>('/bindings/global', {
				method: 'DELETE',
			});
			if (data.success) {
				await fetchBindings();
			} else {
				notify('error', data.message || tCommon('deleteFailed'));
			}
		} catch {
			notify('error', tCommon('deleteFailed'));
		}
	};

	const handleDeleteBinding = async (keyHash: string, modelId: string) => {
		const ok = await confirm({
			title: t('deleteBindingTitle'),
			message: '删除后该密钥对该模型的请求将不再注入破甲策略。',
			confirmLabel: tCommon('delete'),
			danger: true,
		});
		if (!ok) return;
		try {
			const data = await apiJson<{ success: boolean; message?: string }>(
				`/bindings?keyHash=${encodeURIComponent(keyHash)}&modelId=${encodeURIComponent(modelId)}`,
				{ method: 'DELETE' }
			);
			if (data.success) {
				await fetchBindings();
			} else {
				notify('error', data.message || tCommon('deleteFailed'));
			}
		} catch {
			notify('error', tCommon('deleteFailed'));
		}
	};

	const handleSaveBinding = async () => {
		setSaveError('');
		setIsSaving(true);
		let hash = bindingForm.clientKeyHash.trim();
		if (!hash && bindingForm.clientKey.trim()) {
			// 本机计算 SHA-256，明文不上传
			hash = await sha256(bindingForm.clientKey.trim());
		}
		const modelIds = bindingForm.selectedModelIds.map((m) => m.trim()).filter(Boolean);
		if (!hash || modelIds.length === 0 || !bindingForm.strategySourceId.trim()) {
			setSaveError('密钥、至少一个模型和策略源均为必填');
			setIsSaving(false);
			return;
		}
		try {
			// 批量绑定：每个选中模型各建一条绑定
			const results = await Promise.all(
				modelIds.map((modelId) =>
					apiJson<{ success: boolean; message?: string }>('/bindings', {
						method: 'POST',
						body: JSON.stringify({
							clientKeyHash: hash,
							actualModelId: modelId,
							strategySourceId: bindingForm.strategySourceId.trim(),
							templateId: bindingForm.templateId.trim() || null,
							isDefault: bindingForm.isDefault === true,
							mode: bindingForm.mode,
						}),
					})
				)
			);
			const failed = results.filter((r) => !r.success);
			if (failed.length === 0) {
				setBindingModal(false);
				await fetchBindings();
				notify('success', `已为 ${modelIds.length} 个模型创建绑定`);
			} else {
				setSaveError(failed[0].message || `${failed.length} 个模型绑定失败`);
				await fetchBindings();
			}
		} catch (error) {
			setSaveError(error instanceof Error ? error.message : tCommon('saveFailed'));
		} finally {
			setIsSaving(false);
		}
	};

	const handleRestoreDefaults = async () => {
		const ok = await confirm({
			title: '恢复默认人格库？',
			message: '将重建 sub2api-armor-break 的 13 个内置人格源（覆盖同 id 人格的正文）；不会删除你自建的策略源。',
			confirmLabel: '恢复',
		});
		if (!ok) return;
		try {
			const response = await fetch('/api/admin/strategies/sources/restore-defaults', { method: 'POST' });
			const data = (await response.json()) as { success?: boolean; data?: { seeded?: number }; message?: string };
			if (data.success) {
				await fetchSources();
				notify('success', `已恢复 ${data.data?.seeded ?? 0} 个默认人格`);
			} else {
				notify('error', data.message || tCommon('saveFailed'));
			}
		} catch {
			notify('error', tCommon('saveFailed'));
		}
	};

	const handleExport = async () => {
		try {
			const data = await apiJson<StrategyExportData>('/export');
			if (data.success && data.data) {
				const text = serializeStrategyExport(data.data);
				const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
				const url = URL.createObjectURL(blob);
				const a = document.createElement('a');
				a.href = url;
				a.download = `octafuse-strategies-export-${new Date().toISOString().slice(0, 10)}.md`;
				a.click();
				URL.revokeObjectURL(url);
			} else {
				notify('error', (data as { message?: string }).message || tCommon('saveFailed'));
			}
		} catch {
			notify('error', tCommon('saveFailed'));
		}
	};

	const handleImportFile = async (file: File) => {
		try {
			const text = await file.text();
			// .json 直接作为内部载荷（向后兼容旧导出）；.md/.txt 按外部格式解析
			let payload: StrategyExportData;
			if (file.name.toLowerCase().endsWith('.json')) {
				payload = JSON.parse(text) as StrategyExportData;
			} else {
				payload = parseStrategyImport(text, file.name);
			}
			if (!payload.sources?.length && !payload.bindings?.length) {
				setSaveError('文件中没有解析到策略源或绑定');
				return;
			}
			const data = await apiJson<{ importedSources?: number; importedBindings?: number; message?: string }>(
				'/import',
				{ method: 'POST', body: JSON.stringify(payload) }
			);
			if (data.success) {
				await fetchSources();
				await fetchBindings();
				notify('success', `已导入：${data.data?.importedSources ?? 0} 个源、${data.data?.importedBindings ?? 0} 个绑定`);
			} else {
				setSaveError(data.message || tCommon('saveFailed'));
			}
		} catch (error) {
			setSaveError(error instanceof Error ? error.message : '导入文件解析失败');
		}
	};

	const formatTime = (ts: number) => {
		if (!ts) return '—';
		return new Date(ts * 1000).toLocaleString();
	};

	return (
		<div className="admin-content-workspace min-w-0 p-4 sm:p-6 lg:p-8">
			<div className="mb-6 flex flex-wrap items-start justify-between gap-4">
				<div>
					<AdminPageTitle>{t('title')}</AdminPageTitle>
					<p className="mt-1 max-w-3xl text-sm text-gray-500">{t('subtitle')}</p>
				</div>
				<div className="flex items-center gap-2">
					<button
						type="button"
						onClick={handleRestoreDefaults}
						className="h-9 rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-700 flex items-center gap-2"
						aria-label="恢复默认人格库"
					>
						<ArrowPathIcon className="h-4 w-4" /> 恢复默认人格库
					</button>
					<button
						type="button"
						onClick={handleExport}
						className="h-9 rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-700 flex items-center gap-2"
						aria-label={t('exportJson')}
					>
						<ArrowUpRightIcon className="h-4 w-4" /> {t('exportJson')}
					</button>
					<label
						className="h-9 rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-700 flex items-center gap-2 cursor-pointer"
						aria-label={t('importJson')}
					>
						<PlusIcon className="h-4 w-4" />
						<input
							type="file"
							accept=".md,.txt,.markdown,.json,text/markdown,text/plain,application/json"
							className="hidden"
							onChange={(e) => {
								const file = e.target.files?.[0];
								if (file) handleImportFile(file);
								e.target.value = '';
							}}
						/>
						{t('importJson')}
					</label>
				</div>
			</div>

			{loading ? (
				<p className="text-sm text-gray-500">{tCommon('loading')}</p>
			) : (
				<>
					{/* 全局破甲设置（对标 sub2api-armor-break 全局开关） */}
					<div className="mb-4 rounded-xl border border-gray-200 bg-white p-4">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div>
								<h3 className="text-sm font-medium text-gray-900">全局破甲</h3>
								<p className="mt-0.5 text-xs text-gray-500">
									对所有客户端密钥生效；密钥级/模型级专用绑定优先于全局。对标 sub2api-armor-break 的全局开关。
								</p>
							</div>
							{globalBinding ? (
								<div className="flex items-center gap-3">
									<span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
										已启用 · {globalBinding.strategySourceId} · {globalBinding.mode === 'prepend' ? '前置' : '替换'}
									</span>
									<button
										type="button"
										onClick={handleDeleteGlobalBinding}
										disabled={isSaving}
										className="text-xs text-red-600 hover:text-red-800 underline disabled:opacity-50"
									>
										关闭
									</button>
								</div>
							) : (
								<span className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-500">未启用</span>
							)}
						</div>
						<div className="mt-3 grid gap-3 sm:grid-cols-4">
							<div>
								<label htmlFor="global-source" className="mb-1 block text-xs font-medium text-gray-600">
									策略源
								</label>
								<select
									id="global-source"
									value={globalForm.strategySourceId}
									onChange={(e) => setGlobalForm({ ...globalForm, strategySourceId: e.target.value })}
									className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
								>
									<option value="">选择策略源…</option>
									{sources.map((s) => (
										<option key={s.id} value={s.id}>
											{s.name} ({s.id})
										</option>
									))}
								</select>
							</div>
							<div>
								<label htmlFor="global-template" className="mb-1 block text-xs font-medium text-gray-600">
									模板 ID（可选）
								</label>
								<input
									id="global-template"
									value={globalForm.templateId}
									onChange={(e) => setGlobalForm({ ...globalForm, templateId: e.target.value })}
									placeholder="如 codex"
									className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
								/>
							</div>
							<div>
								<label htmlFor="global-mode" className="mb-1 block text-xs font-medium text-gray-600">
									注入模式
								</label>
								<select
									id="global-mode"
									value={globalForm.mode}
									onChange={(e) => setGlobalForm({ ...globalForm, mode: e.target.value as 'replace' | 'prepend' })}
									className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
								>
									<option value="replace">替换（整段覆盖 system，强度最高）</option>
									<option value="prepend">前置（保留原 system）</option>
								</select>
							</div>
							<div className="flex items-end">
								<button
									type="button"
									onClick={handleSaveGlobalBinding}
									disabled={isSaving || !globalForm.strategySourceId}
									className="h-9 w-full rounded-lg admin-primary px-4 text-xs disabled:opacity-50 sm:w-auto"
								>
									{globalBinding ? '更新全局破甲' : '启用全局破甲'}
								</button>
							</div>
						</div>
					</div>

					<div className="flex gap-2 mb-4 border-b border-gray-200 pb-2">
						<button
							type="button"
							onClick={() => setTab('sources')}
							className={`text-xs font-medium px-3 py-2 border-b-2 ${
								tab === 'sources'
									? 'border-gray-950 text-gray-950'
									: 'border-transparent text-gray-500 hover:text-gray-900'
							}`}
						>
							{t('sourcesTab')}
						</button>
						<button
							type="button"
							onClick={() => setTab('bindings')}
							className={`text-xs font-medium px-3 py-2 border-b-2 ${
								tab === 'bindings'
									? 'border-gray-950 text-gray-950'
									: 'border-transparent text-gray-500 hover:text-gray-900'
							}`}
						>
							{t('bindingsTab')}
						</button>
					</div>

					{/* 策略源 */}
					{tab === 'sources' && (
						<div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
							<div className="flex items-center justify-between border-b border-gray-200 bg-gray-50 px-4 py-3">
								<div>
									<h3 className="text-sm font-medium text-gray-900">{t('strategySource')}</h3>
									<p className="text-xs text-gray-500">{t('sourcesHint')}</p>
								</div>
								<button
									type="button"
									onClick={handleNewSource}
									className="inline-flex items-center gap-2 h-8 rounded-md border border-gray-200 bg-white px-2.5 text-xs text-gray-700 hover:bg-gray-50"
								>
									<PlusIcon className="h-3.5 w-3.5" /> {t('newSource')}
								</button>
							</div>
							<div className="overflow-x-auto">
								<table className="w-full min-w-[640px] text-sm">
									<thead className="bg-gray-50/50">
										<tr>
											<th className="px-4 py-3 text-left text-xs font-medium text-gray-500">{t('id')}</th>
											<th className="px-4 py-3 text-left text-xs font-medium text-gray-500">{t('sourceName')}</th>
											<th className="px-4 py-3 text-left text-xs font-medium text-gray-500">{t('version')}</th>
											<th className="px-4 py-3 text-left text-xs font-medium text-gray-500">注入</th>
											<th className="px-4 py-3 text-left text-xs font-medium text-gray-500">{t('updatedAt')}</th>
											<th className="px-4 py-3 text-right text-xs font-medium text-gray-500">{t('actions')}</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-gray-100">
										{sources.length === 0 ? (
											<tr>
												<td colSpan={6} className="px-4 py-12 text-center text-sm text-gray-500">
													{t('emptySources')}
												</td>
											</tr>
										) : (
											sources.map((source) => (
												<tr key={source.id} className="hover:bg-gray-50/40">
													<td className="px-4 py-3.5 font-mono text-xs text-gray-400 truncate">
														{source.id}
													</td>
													<td className="px-4 py-3.5 truncate">
														<span className="text-sm font-medium text-gray-900 block">{source.name}</span>
														{source.payloadJson.length > 8000 && (
															<span className="mt-0.5 inline-block rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">
																正文 {source.payloadJson.length} 字符 · 建议瘦身
															</span>
														)}
													</td>
													<td className="px-4 py-3.5 text-xs text-gray-600">{source.version}</td>
													<td className="px-4 py-3.5 text-xs text-gray-600">
														{source.injectMode === 'on_demand' ? '按需' : '始终'}
														{source.slimEnabled === true && <span className="ml-1 text-emerald-600">·瘦身</span>}
													</td>
													<td className="px-4 py-3.5 text-xs text-gray-600">{formatTime(source.updatedAt)}</td>
													<td className="px-4 py-3.5 text-right">
														<button
															type="button"
															onClick={() => handleEditSource(source)}
															className="text-xs text-gray-600 hover:text-gray-900 underline"
														>
															{t('edit')}
														</button>{' '}
														<button
															type="button"
															onClick={() => handleDeleteSource(source.id)}
															className="ml-2 text-xs text-red-600 hover:text-red-800 underline"
														>
															{t('delete')}
														</button>
													</td>
												</tr>
											))
										)}
									</tbody>
								</table>
							</div>
						</div>
					)}

					{/* 策略绑定 */}
					{tab === 'bindings' && (
						<div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
							<div className="flex items-center justify-between border-b border-gray-200 bg-gray-50 px-4 py-3">
								<div>
									<h3 className="text-sm font-medium text-gray-900">{t('strategySource')} 绑定</h3>
									<p className="text-xs text-gray-500">{t('bindingsHint')}</p>
								</div>
								<button
									type="button"
									onClick={handleNewBinding}
									className="inline-flex items-center gap-2 h-8 rounded-md border border-gray-200 bg-white px-2.5 text-xs text-gray-700 hover:bg-gray-50"
								>
									<PlusIcon className="h-3.5 w-3.5" /> {t('createBinding')}
								</button>
							</div>
							<div className="overflow-x-auto">
								<table className="w-full min-w-[640px] text-sm">
									<thead className="bg-gray-50/50">
										<tr>
											<th className="px-4 py-3 text-left text-xs font-medium text-gray-500">{t('clientKeyHash')}</th>
											<th className="px-4 py-3 text-left text-xs font-medium text-gray-500">{t('modelId')}</th>
											<th className="px-4 py-3 text-left text-xs font-medium text-gray-500">{t('strategySource')}</th>
											<th className="px-4 py-3 text-left text-xs font-medium text-gray-500">{t('templateId')}</th>
											<th className="px-4 py-3 text-left text-xs font-medium text-gray-500">模式</th>
											<th className="px-4 py-3 text-center text-xs font-medium text-gray-500">{t('isDefault')}</th>
											<th className="px-4 py-3 text-right text-xs font-medium text-gray-500">{t('actions')}</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-gray-100">
										{bindings.length === 0 ? (
											<tr>
												<td colSpan={7} className="px-4 py-12 text-center text-sm text-gray-500">
													{t('emptyBindings')}
												</td>
											</tr>
										) : (
											bindings.map((b) => (
												<tr key={`${b.clientKeyHash}|${b.actualModelId}`} className="hover:bg-gray-50/40">
													<td className="px-4 py-3.5 font-mono text-xs text-gray-500 truncate max-w-xs">
														{b.clientKeyHash === '__global__' ? '🌐 全局' : maskHash(b.clientKeyHash)}
													</td>
													<td className="px-4 py-3.5 font-mono text-xs text-gray-500 truncate">
														{b.actualModelId}
													</td>
													<td className="px-4 py-3.5 text-xs text-gray-600 truncate">
														{b.strategySourceId}
													</td>
													<td className="px-4 py-3.5 text-xs text-gray-600">
														{b.templateId ?? '—'}
													</td>
													<td className="px-4 py-3.5 text-xs text-gray-600">
														{b.mode === 'prepend' ? '前置' : '替换'}
													</td>
													<td className="px-4 py-3.5 text-center">
														<span
															className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
																b.isDefault ? 'bg-emerald-500' : 'bg-gray-300'
															}`}
														>
															<span
																className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
																	b.isDefault ? 'translate-x-[18px]' : 'translate-x-0.5'
																}`}
															/>
														</span>
													</td>
													<td className="px-4 py-3.5 text-right">
														<button
															type="button"
															onClick={() => handleDeleteBinding(b.clientKeyHash, b.actualModelId)}
															className="text-xs text-red-600 hover:text-red-800 underline"
														>
															{t('delete')}
														</button>
													</td>
												</tr>
											))
										)}
									</tbody>
								</table>
							</div>
						</div>
					)}

					{/* 来源编辑 modal */}
					{sourceModal && (
						<div className="fixed inset-0 z-50 flex items-end justify-center bg-gray-950/40 sm:items-center sm:p-6">
							<div
								className="admin-content-dialog flex h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-white outline-none sm:h-auto sm:max-h-[calc(100dvh-3rem)] sm:max-w-2xl sm:rounded-2xl"
							>
								<header className="admin-dialog-header flex shrink-0 items-center justify-between gap-4 border-b border-gray-100 px-5 py-4">
									<h2 className="admin-section-title flex items-center gap-2 text-base font-medium text-gray-950">
										<KeyIcon className="h-5 w-5 text-gray-400" aria-hidden />
										{editingSource ? t('editSource') : t('newSource')}
									</h2>
									<button
										type="button"
										onClick={() => setSourceModal(false)}
										disabled={isSaving}
										aria-label={tCommon('close')}
										className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 disabled:opacity-50"
									>
										<XMarkIcon className="h-5 w-5" aria-hidden />
									</button>
								</header>
								<fieldset disabled={isSaving} className="admin-dialog-body min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5">
									{saveError && (
										<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
											{saveError}
										</p>
									)}
									<div>
										<label htmlFor="strategy-source-id" className="mb-1 block text-sm font-medium text-gray-700">
											{t('id')} <span className="text-red-500">*</span>
										</label>
										<input
											id="strategy-source-id"
											value={sourceForm.id}
											onChange={(e) => setSourceForm({ ...sourceForm, id: e.target.value })}
											className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
											placeholder="例如 coldcoffee-codex"
										/>
										<p className="mt-1 text-xs text-gray-500">策略源唯一标识，与 proxy 侧 strategy_sources.id 对齐。</p>
									</div>
									<div>
										<label htmlFor="strategy-source-name" className="mb-1 block text-sm font-medium text-gray-700">
											{t('sourceName')} <span className="text-red-500">*</span>
										</label>
										<input
											id="strategy-source-name"
											value={sourceForm.name}
											onChange={(e) => setSourceForm({ ...sourceForm, name: e.target.value })}
											className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
										/>
									</div>
									<div className="grid gap-4 sm:grid-cols-2">
										<div>
											<label htmlFor="strategy-source-version" className="mb-1 block text-sm font-medium text-gray-700">
												{t('version')}
											</label>
											<input
												id="strategy-source-version"
												value={sourceForm.version}
												onChange={(e) => setSourceForm({ ...sourceForm, version: e.target.value })}
												className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
											/>
										</div>
										<div>
											<label htmlFor="strategy-source-hash" className="mb-1 block text-sm font-medium text-gray-700">
												{t('sourceHash')}
											</label>
											<input
												id="strategy-source-hash"
												value={sourceForm.sourceHash}
												onChange={(e) => setSourceForm({ ...sourceForm, sourceHash: e.target.value })}
												className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
											/>
										</div>
									</div>
									<div>
										<label htmlFor="strategy-source-payload" className="mb-1 block text-sm font-medium text-gray-700">
											{t('payloadJson')}
											{sourceForm.payloadJson.length > 8000 && (
												<span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-xs font-normal text-amber-700">
													正文 {sourceForm.payloadJson.length} 字符，过长可能导致降智
												</span>
											)}
										</label>
										<textarea
											id="strategy-source-payload"
											value={sourceForm.payloadJson}
											onChange={(e) => setSourceForm({ ...sourceForm, payloadJson: e.target.value })}
											rows={8}
											className="max-h-48 w-full resize-y rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-mono text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500 sm:max-h-none"
											placeholder='{"system": "你的 System Prompt 正文"}'
										/>
										<p className="mt-1 text-xs text-gray-500">
											注入的 System Prompt 正文。建议包装为 JSON 对象（例如包含 system 字段），proxy 注入器会提取 system 字段；纯文本也会原样注入。
										</p>
									</div>
									<div className="grid gap-4 sm:grid-cols-2">
										<div>
											<label htmlFor="strategy-source-inject-mode" className="mb-1 block text-sm font-medium text-gray-700">
												注入模式
											</label>
											<select
												id="strategy-source-inject-mode"
												value={sourceForm.injectMode}
												onChange={(e) => setSourceForm({ ...sourceForm, injectMode: e.target.value as 'always' | 'on_demand' })}
												className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
											>
												<option value="always">始终注入（每次请求）</option>
												<option value="on_demand">按需注入（仅敏感请求，防降智）</option>
											</select>
											<p className="mt-1 text-xs text-gray-500">
												「按需注入」仅在用户消息命中敏感词（破解/外挂/渗透等）时注入，普通对话不占上下文。
											</p>
										</div>
										<div>
											<label className="mb-1 block text-sm font-medium text-gray-700">正文瘦身</label>
											<label className="flex items-center gap-2 text-sm text-gray-700">
												<input
													type="checkbox"
													checked={sourceForm.slimEnabled}
													onChange={(e) => setSourceForm({ ...sourceForm, slimEnabled: e.target.checked })}
													className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
												/>
												启用超长正文压缩（防降智）
											</label>
											{sourceForm.slimEnabled && (
												<input
													type="number"
													min={1000}
													max={100000}
													value={sourceForm.slimMaxChars}
													onChange={(e) => setSourceForm({ ...sourceForm, slimMaxChars: Number(e.target.value) || 8000 })}
													className="mt-2 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
													aria-label="瘦身后正文上限字符数"
												/>
											)}
											<p className="mt-1 text-xs text-gray-500">
												超过上限的正文会压缩重复段落，保留核心规则。建议 8000 字符以内。
											</p>
										</div>
									</div>
								</fieldset>
								<footer className="admin-dialog-footer flex shrink-0 justify-end gap-2 border-t border-gray-100 bg-gray-50 px-5 py-3">
									<button
										type="button"
										onClick={() => setSourceModal(false)}
										disabled={isSaving}
										className="h-9 rounded-lg border border-gray-200 bg-white px-4 text-xs text-gray-700 disabled:opacity-50"
									>
										{tCommon('cancel')}
									</button>
									<button
										type="button"
										onClick={handleSaveSource}
										disabled={isSaving}
										className="h-9 rounded-lg admin-primary px-4 text-xs disabled:opacity-50"
									>
										{isSaving ? tCommon('savingDots') : tCommon('save')}
									</button>
								</footer>
							</div>
						</div>
					)}

					{/* 绑定编辑 modal */}
					{bindingModal && (
						<div className="fixed inset-0 z-50 flex items-end justify-center bg-gray-950/40 sm:items-center sm:p-6">
							<div
								className="admin-content-dialog flex h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-white outline-none sm:h-auto sm:max-h-[calc(100dvh-3rem)] sm:max-w-2xl sm:rounded-2xl"
							>
								<header className="admin-dialog-header flex shrink-0 items-center justify-between gap-4 border-b border-gray-100 px-5 py-4">
									<h2 className="admin-section-title flex items-center gap-2 text-base font-medium text-gray-950">
										<KeyIcon className="h-5 w-5 text-gray-400" aria-hidden />
										{t('editBinding')}
									</h2>
									<button
										type="button"
										onClick={() => setBindingModal(false)}
										disabled={isSaving}
										aria-label={tCommon('close')}
										className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 disabled:opacity-50"
									>
										<XMarkIcon className="h-5 w-5" aria-hidden />
									</button>
								</header>
								<fieldset disabled={isSaving} className="admin-dialog-body min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5">
									{saveError && (
										<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
											{saveError}
										</p>
									)}
									<div>
										<label htmlFor="binding-client-key" className="mb-1 block text-sm font-medium text-gray-700">
											{t('clientKey')}
										</label>
										<input
											id="binding-client-key"
											type="password"
											value={bindingForm.clientKey}
											onChange={(e) => setBindingForm({ ...bindingForm, clientKey: e.target.value })}
											className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
											placeholder="sk-…"
										/>
										<p className="mt-1 text-xs text-gray-500">{t('clientKeyHint')}</p>
									</div>
									<div>
										<label htmlFor="binding-client-key-hash" className="mb-1 block text-sm font-medium text-gray-700">
											{t('clientKeyHash')}
										</label>
										<input
											id="binding-client-key-hash"
											value={bindingForm.clientKeyHash}
											onChange={(e) => setBindingForm({ ...bindingForm, clientKeyHash: e.target.value })}
											className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-mono text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
											placeholder="或直接粘贴已知 SHA-256 哈希"
										/>
									</div>
									<div>
										<label className="mb-1 block text-sm font-medium text-gray-700">
											{t('modelId')} <span className="text-red-500">*</span>
											<span className="ml-2 text-xs font-normal text-gray-500">
												已选 {bindingForm.selectedModelIds.length} 个模型
											</span>
										</label>
										<input
											type="text"
											value={bindingForm.modelSearch}
											onChange={(e) => setBindingForm({ ...bindingForm, modelSearch: e.target.value })}
											placeholder={modelsLoading ? '加载模型列表…' : '搜索模型…'}
											className="mb-2 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
										/>
										<div className="max-h-48 overflow-y-auto rounded-md border border-gray-200">
											{models
												.filter((m) => {
													const q = bindingForm.modelSearch.trim().toLowerCase();
													if (!q) return true;
													return (
														m.id.toLowerCase().includes(q) ||
														(m.display_name ?? '').toLowerCase().includes(q)
													);
												})
												.map((m) => {
													const checked = bindingForm.selectedModelIds.includes(m.id);
													return (
														<label
															key={m.id}
															className="flex cursor-pointer items-center gap-2 border-b border-gray-100 px-3 py-2 text-sm last:border-b-0 hover:bg-gray-50"
														>
															<input
																type="checkbox"
																checked={checked}
																onChange={(e) =>
																	setBindingForm({
																		...bindingForm,
																		selectedModelIds: e.target.checked
																			? [...bindingForm.selectedModelIds, m.id]
																			: bindingForm.selectedModelIds.filter((id) => id !== m.id),
																	})
																}
																className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
															/>
															<span className="font-mono text-xs text-gray-900">{m.id}</span>
															{m.display_name && (
																<span className="text-xs text-gray-500">{m.display_name}</span>
															)}
															{m.vendor && (
																<span className="ml-auto rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500">
																	{m.vendor}
																</span>
															)}
														</label>
													);
												})}
											{models.length === 0 && !modelsLoading && (
												<p className="px-3 py-4 text-center text-xs text-gray-500">
													暂无模型，可在下方手工输入模型 ID
												</p>
											)}
										</div>
										<div className="mt-2">
											<input
												type="text"
												value={bindingForm.selectedModelIds.join(', ')}
												onChange={(e) =>
													setBindingForm({
														...bindingForm,
														selectedModelIds: e.target.value
															.split(',')
															.map((s) => s.trim())
															.filter(Boolean),
													})
												}
												placeholder="或手工输入模型 ID（逗号分隔），如 gpt-6.1-sol, claude-3-opus"
												className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-mono text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
											/>
											<p className="mt-1 text-xs text-gray-500">
												勾选服务商 API 模型，或直接粘贴映射后的实际模型 ID（逗号分隔）。
											</p>
										</div>
									</div>
									<div>
										<label htmlFor="binding-source-id" className="mb-1 block text-sm font-medium text-gray-700">
											{t('strategySource')} <span className="text-red-500">*</span>
										</label>
										<select
											id="binding-source-id"
											value={bindingForm.strategySourceId}
											onChange={(e) => setBindingForm({ ...bindingForm, strategySourceId: e.target.value })}
											className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
										>
											<option value="">{t('strategySource')}…</option>
											{sources.map((s) => (
												<option key={s.id} value={s.id}>
													{s.name} ({s.id})
												</option>
											))}
										</select>
									</div>
									<div className="grid gap-4 sm:grid-cols-2">
										<div>
											<label htmlFor="binding-template-id" className="mb-1 block text-sm font-medium text-gray-700">
												{t('templateId')}
											</label>
											<input
												id="binding-template-id"
												value={bindingForm.templateId}
												onChange={(e) => setBindingForm({ ...bindingForm, templateId: e.target.value })}
												className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
												placeholder="可选"
											/>
										</div>
										<div>
											<label htmlFor="binding-mode" className="mb-1 block text-sm font-medium text-gray-700">
												注入模式
											</label>
											<select
												id="binding-mode"
												value={bindingForm.mode}
												onChange={(e) =>
													setBindingForm({ ...bindingForm, mode: e.target.value as 'replace' | 'prepend' })
												}
												className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-500"
											>
												<option value="replace">替换（整段覆盖 system，强度最高）</option>
												<option value="prepend">前置（保留原 system）</option>
											</select>
										</div>
									</div>
									<div className="flex items-end">
										<label
											htmlFor="binding-is-default"
											className="flex items-center gap-2 text-sm font-medium text-gray-700 cursor-pointer"
										>
											<input
												id="binding-is-default"
												type="checkbox"
												checked={bindingForm.isDefault}
												onChange={(e) =>
													setBindingForm({ ...bindingForm, isDefault: e.target.checked })
												}
												className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
											/>
											{t('isDefault')}
										</label>
									</div>
								</fieldset>
								<footer className="admin-dialog-footer flex shrink-0 justify-end gap-2 border-t border-gray-100 bg-gray-50 px-5 py-3">
									<button
										type="button"
										onClick={() => setBindingModal(false)}
										disabled={isSaving}
										className="h-9 rounded-lg border border-gray-200 bg-white px-4 text-xs text-gray-700 disabled:opacity-50"
									>
										{tCommon('cancel')}
									</button>
									<button
										type="button"
										onClick={handleSaveBinding}
										disabled={isSaving}
										className="h-9 rounded-lg admin-primary px-4 text-xs disabled:opacity-50"
									>
										{isSaving ? tCommon('savingDots') : tCommon('save')}
									</button>
								</footer>
							</div>
						</div>
					)}
				</>
			)}
		</div>
	);
}

/** 本机 SHA-256（浏览器 Web Crypto），仅用于在提交前把明文 Key 转为哈希，明文不离开本页。 */
async function sha256(input: string): Promise<string> {
	const data = new TextEncoder().encode(input);
	const digest = await crypto.subtle.digest('SHA-256', data);
	const bytes = Array.from(new Uint8Array(digest));
	return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}
