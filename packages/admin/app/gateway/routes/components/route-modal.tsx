'use client';

import { useEffect, useRef, useState } from 'react';
import {
	ArrowsRightLeftIcon,
	BanknotesIcon,
	BeakerIcon,
	CodeBracketIcon,
	DocumentDuplicateIcon,
	TrashIcon,
	XMarkIcon,
} from '@heroicons/react/24/outline';
import { useTranslations, useLocale } from 'next-intl';
import { liveProviderPickerLabel } from '@/lib/provider-kind';
import {
	alignRouteScheduleWindowsToCatalog,
	buildRoutePriceOverride,
	catalogScheduleWindowsFromModel,
	composeCustomParamsJson,
	customHeaderRowsHaveValues,
} from '../route-utils';
import { RouteMappingFields } from './route-mapping-fields';
import { RouteRequestFields } from './route-request-fields';
import { RouteQuickTest } from './route-quick-test';
import { RoutePricingFields } from './route-pricing-fields';
import type { RouteModalProps } from './route-modal-types';
import type { RouteEditorTab } from '../types';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';

const TABS = [
	{ id: 'mapping', icon: ArrowsRightLeftIcon },
	{ id: 'request', icon: CodeBracketIcon },
	{ id: 'pricing', icon: BanknotesIcon },
	{ id: 'test', icon: BeakerIcon },
] as const;

export function RouteModal(props: RouteModalProps) {
	if (!props.open) return null;
	return (
		<RouteModalContent
			key={`${props.editingRoute?.id ?? 'new'}:${props.duplicateSourceRouteId ?? ''}`}
			{...props}
		/>
	);
}

function RouteModalContent(props: RouteModalProps) {
	const {
		initialTab = 'mapping',
		editingRoute,
		duplicateSourceRouteId,
		formData,
		selectedModel,
		selectedProvider,
		saveError,
		isSaving,
		isDeleting,
		onClose,
		onSave,
		onDelete,
		onDuplicate,
	} = props;
	const t = useTranslations('routes.modal');
	const tCommon = useTranslations('common');
	const tKind = useTranslations('providers.kind');
	const locale = useLocale();
	const canTest = useAdminPagePermissions().includes('routes.write');
	const tabs = canTest ? TABS : TABS.filter((tab) => tab.id !== 'test');
	const [selectedTab, setActiveTab] = useState<RouteEditorTab>(initialTab);
	const activeTab = !canTest && selectedTab === 'test' ? 'mapping' : selectedTab;
	const [validationError, setValidationError] = useState('');
	const dialogRef = useRef<HTMLDivElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const tabRefs = useRef<Partial<Record<RouteEditorTab, HTMLButtonElement | null>>>({});
	const busy = isSaving || isDeleting;
	const editorProps = {
		...props,
		onFormChange: (form: RouteModalProps['formData']) => {
			setValidationError('');
			props.onFormChange(form);
		},
	};
	const hasCustomParams =
		customHeaderRowsHaveValues(formData.custom_headers) ||
		Boolean(formData.custom_params_json.trim()) ||
		formData.custom_params_force_override_headers ||
		formData.custom_params_force_override_body;
	const scheduleCount =
		catalogScheduleWindowsFromModel(selectedModel).length || formData.schedule_windows.length;
	const providerLabel = selectedProvider
		? liveProviderPickerLabel(selectedProvider, locale, tKind('custom'), selectedProvider.id)
		: t('selectProvider');
	const modelLabel = selectedModel?.display_name || formData.model_id;
	const routeContext = `${providerLabel}\n${t('routeGroup')}: ${formData.route_group.trim() || 'default'}`;

	useEffect(() => {
		const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const previousOverflow = document.body.style.overflow;
		document.body.style.overflow = 'hidden';
		tabRefs.current[initialTab]?.focus();
		return () => {
			document.body.style.overflow = previousOverflow;
			if (previousFocus?.isConnected) previousFocus.focus();
		};
	}, [initialTab]);

	function selectTab(id: RouteEditorTab, focus = false) {
		setActiveTab(id);
		scrollRef.current?.scrollTo({ top: 0 });
		if (focus) tabRefs.current[id]?.focus();
	}

	function handleSave() {
		setValidationError('');
		if (!formData.model_id || !formData.provider_id || !formData.provider_model_name.trim()) {
			selectTab('mapping', true);
			setValidationError(t('editor.requiredFields'));
			return;
		}
		// Reuse the save validators to reveal an invalid field even when its tab is hidden.
		try {
			buildRoutePriceOverride({
				...formData,
				schedule_windows: alignRouteScheduleWindowsToCatalog(
					catalogScheduleWindowsFromModel(selectedModel),
					formData.schedule_windows
				),
			});
		} catch (error) {
			selectTab('pricing', true);
			setValidationError(error instanceof Error ? error.message : tCommon('saveFailed'));
			return;
		}
		try {
			composeCustomParamsJson(formData.custom_params_json, formData.custom_headers, {
				headers: formData.custom_params_force_override_headers,
				body: formData.custom_params_force_override_body,
			});
		} catch (error) {
			selectTab('request', true);
			setValidationError(error instanceof Error ? error.message : tCommon('saveFailed'));
			return;
		}
		onSave();
	}

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/40 p-3 sm:p-6"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget && !busy) onClose();
			}}
		>
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="route-modal-title"
				aria-describedby={modelLabel ? 'route-modal-context' : undefined}
				className="route-design-dialog route-editor-dialog flex h-[min(820px,94dvh)] w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-white shadow-panel ring-1 ring-black/5"
				onKeyDown={(event) => {
					if (event.key === 'Escape' && !busy) {
						event.stopPropagation();
						onClose();
					}
					if (event.key !== 'Tab') return;
					const focusable = Array.from(
						dialogRef.current?.querySelectorAll<HTMLElement>(
							'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]'
						) ?? []
					).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
					const first = focusable[0];
					const last = focusable[focusable.length - 1];
					if (event.shiftKey && document.activeElement === first) {
						event.preventDefault();
						last?.focus();
					}
					if (!event.shiftKey && document.activeElement === last) {
						event.preventDefault();
						first?.focus();
					}
				}}
			>
				<header className="shrink-0 px-5 pt-5 sm:px-6">
					<div className="flex items-start justify-between gap-3">
						<div className="min-w-0 flex-1">
							<h2
								id="route-modal-title"
								className="flex min-w-0 items-baseline gap-3 text-lg font-medium text-gray-900"
							>
								<span className="route-dialog-symbol" aria-hidden><ArrowsRightLeftIcon className="h-5 w-5" /></span><span className="shrink-0">{editingRoute ? t('editTitle') : t('newTitle')}</span>
								{modelLabel ? (
									<span
										className="min-w-0 truncate border-l border-gray-200 pl-3 text-sm font-normal text-gray-500"
										title={`${modelLabel}\n${routeContext}`}
									>
										{modelLabel}
									</span>
								) : null}
							</h2>
							{modelLabel ? (
								<p id="route-modal-context" className="sr-only">
									{routeContext}
								</p>
							) : null}
							{!editingRoute && duplicateSourceRouteId ? (
								<p className="truncate text-xs text-gray-400">
									{t('prefilledFrom', { id: duplicateSourceRouteId })}
								</p>
							) : null}
						</div>
						<button
							type="button"
							onClick={onClose}
							disabled={busy}
							aria-label={tCommon('close')}
							className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-500"
						>
							<XMarkIcon className="h-5 w-5" aria-hidden />
						</button>
					</div>
					<div
						role="tablist"
						aria-label={t('editor.sections')}
						className="mt-4 flex gap-4 overflow-x-auto sm:gap-7"
					>
						{tabs.map(({ id, icon: Icon }, index) => (
							<button
								key={id}
								ref={(el) => {
									tabRefs.current[id] = el;
								}}
								type="button"
								role="tab"
								id={`route-tab-${id}`}
								aria-controls={`route-panel-${id}`}
								aria-selected={activeTab === id}
								tabIndex={activeTab === id ? 0 : -1}
								onClick={() => selectTab(id)}
								onKeyDown={(event) => {
									let next = index;
									if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
									else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
									else if (event.key === 'Home') next = 0;
									else if (event.key === 'End') next = tabs.length - 1;
									else return;
									event.preventDefault();
									selectTab(tabs[next].id, true);
								}}
								className={`flex items-center gap-2 whitespace-nowrap border-b-2 pb-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-500 ${
									activeTab === id
										? 'border-gray-600 text-gray-800'
										: 'border-transparent text-gray-500 hover:text-gray-800'
								}`}
							>
								<Icon className="hidden h-4 w-4 sm:block" aria-hidden />
								{t(`editor.tabs.${id}`)}
								{id === 'request' && hasCustomParams ? (
									<span
										className="h-1.5 w-1.5 rounded-full bg-gray-700"
										aria-label={t('editor.configured')}
									/>
								) : null}
								{id === 'pricing' && scheduleCount > 0 ? (
									<span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs tabular-nums text-gray-600">
										{scheduleCount}
									</span>
								) : null}
							</button>
						))}
					</div>
				</header>
				{saveError || validationError ? (
					<div
						role="alert"
						className="shrink-0 border-t border-red-200 bg-red-50 px-6 py-2.5 text-sm text-red-700"
					>
						{validationError || saveError}
					</div>
				) : null}
				<div
					ref={scrollRef}
					className={`min-h-0 flex-1 overscroll-contain border-t border-gray-200 bg-gray-50 px-5 py-4 sm:px-6 ${
						activeTab === 'test' ? 'overflow-hidden' : 'overflow-y-auto [scrollbar-gutter:stable]'
					}`}
				>
					<fieldset disabled={busy} className={`min-w-0 ${activeTab === 'test' || activeTab === 'request' ? 'h-full min-h-0' : ''}`}>
						<div
							role="tabpanel"
							id="route-panel-mapping"
							aria-labelledby="route-tab-mapping"
							hidden={activeTab !== 'mapping'}
							tabIndex={0}
							className="outline-none focus-visible:ring-2 focus-visible:ring-gray-500"
						>
							<RouteMappingFields {...editorProps} onOpenRequestTab={() => selectTab('request', true)} />
						</div>
						<div
							role="tabpanel"
							id="route-panel-request"
							aria-labelledby="route-tab-request"
							hidden={activeTab !== 'request'}
							tabIndex={0}
							className="h-full min-h-0 outline-none focus-visible:ring-2 focus-visible:ring-gray-500"
						>
							<RouteRequestFields {...editorProps} />
						</div>
						<div
							role="tabpanel"
							id="route-panel-pricing"
							aria-labelledby="route-tab-pricing"
							hidden={activeTab !== 'pricing'}
							tabIndex={0}
							className="outline-none focus-visible:ring-2 focus-visible:ring-gray-500"
						>
							<RoutePricingFields {...editorProps} />
						</div>
						{canTest && <div
							role="tabpanel"
							id="route-panel-test"
							aria-labelledby="route-tab-test"
							hidden={activeTab !== 'test'}
							tabIndex={0}
							className="h-full min-h-0 outline-none focus-visible:ring-2 focus-visible:ring-gray-500"
						>
							<RouteQuickTest {...editorProps} />
						</div>}
					</fieldset>
				</div>

				<div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-gray-200 bg-white px-5 py-4 sm:px-6">
					<div className="flex flex-wrap items-center gap-2">
						{editingRoute && (
							<>
								<button
									type="button"
									onClick={onDelete}
									disabled={isSaving || isDeleting}
									className="inline-flex items-center gap-1.5 rounded-md border border-transparent bg-transparent px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
								>
									<TrashIcon className="h-4 w-4" aria-hidden />
									{isDeleting ? tCommon('deleting') : t('deleteRoute')}
								</button>
							</>
						)}
					</div>
					<div className="ml-auto flex gap-2 sm:gap-3">
						<button
							type="button"
							onClick={onClose}
							className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
							disabled={isSaving || isDeleting}
						>
							{tCommon('cancel')}
						</button>
						{editingRoute && (
							<button
								type="button"
								onClick={onDuplicate}
								disabled={isSaving || isDeleting}
								className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
							>
								<DocumentDuplicateIcon className="h-4 w-4" aria-hidden />
								{tCommon('duplicate')}
							</button>
						)}
						<button
							type="button"
							onClick={handleSave}
							disabled={isSaving || isDeleting}
							className="rounded-lg admin-primary px-5 py-2 text-sm font-medium text-white shadow-sm hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
						>
							{isSaving ? tCommon('savingDots') : tCommon('save')}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
