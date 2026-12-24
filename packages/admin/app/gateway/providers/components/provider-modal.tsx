"use client";

import { isComposing } from '@/components/ui/use-dropdown';
import { Button, Checkbox, IconButton, Input, NativeSelect, Radio, Textarea } from '@/components/ui/controls';
import { JsonEditor } from '@/components/json-editor';
import { useAdminPagePermissions } from "@/lib/admin-page-permissions";

import {
	ArrowPathIcon,
	ClipboardDocumentIcon,
	CodeBracketIcon,
	DocumentDuplicateIcon,
	EyeIcon,
	EyeSlashIcon,
	TrashIcon,
	XMarkIcon,
	InformationCircleIcon,
	AdjustmentsHorizontalIcon,
	Cog6ToothIcon,
	PlusIcon,
	ShareIcon,
	KeyIcon,
	ServerStackIcon,
	ChatBubbleLeftEllipsisIcon,
} from "@heroicons/react/24/outline";
import { CheckIcon } from "@heroicons/react/24/solid";
import { useTranslations, useLocale } from "next-intl";
import { providerImportCatalogCopy } from "@/lib/provider-catalog-pure";
import {
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	type KeyboardEvent,
} from "react";
import {
	providerApiKeyPreview,
	getProtocolEndpointMode,
	getSelectedProtocolCapabilities,
	toggleProtocolCapability,
	suggestProtocolEndpointUrl,
	protocolFormHasOverrides,
	switchProtocolEndpointMode,
	protocolCustomParamsHasValues,
	protocolFormIsConfigured,
} from "../provider-utils";
import {
	CUSTOM_PROVIDER_KIND,
	pickProviderCatalogText,
	pickProviderKindLabel,
} from "@/lib/provider-kind";
import { InfoHintPopover } from "@/components/InfoHintPopover";
import { VendorIcon } from "@/components/model-vendor-icon";
import { generateCustomProviderId, rerollCustomProviderId } from "@/lib/custom-provider-icon";
import type { UpstreamProtocol } from "@octafuse/core/upstream-protocol";
import type {
	GatewayProvider,
	ProtocolCustomParamsForm,
	ProtocolEndpointForm,
	ProviderFormData,
	ProviderImportCatalogRow,
} from "../types";
import { EMPTY_PROTOCOL_CUSTOM_PARAMS_FORM } from "../types";
import { ProviderCatalogOutboundLink } from "./provider-catalog-outbound-link";
import { useProviderRoutes } from "../use-provider-routes";
import { ProviderEndpointsJsonPreview } from "./provider-endpoints-json-preview";
import { ProviderRelatedRoutes } from "./provider-related-routes";
import { ProviderProtocolIcon } from "./provider-protocol-icon";
import { PROVIDER_ENDPOINT_FIELDS } from "../provider-endpoint-fields";

type ProviderModalProps = {
	open: boolean;
	catalogRows: ProviderImportCatalogRow[];
	catalogLoading: boolean;
	catalogError: string;
	initialTab?: "basic" | "endpoints" | "params" | "routes";
	editingProvider: GatewayProvider | null;
	duplicateSourceId: string | null;
	formData: ProviderFormData;
	saveError: string;
	isSaving: boolean;
	isApiKeyLoading: boolean;
	isDeleting: boolean;
	onClose: () => void;
	onFormChange: (form: ProviderFormData) => void;
	onSave: () => void;
	onDelete: (id: string) => void;
	onDuplicate: (provider: GatewayProvider) => void;
	onRoutesChanged: () => Promise<void>;
};


const PROTOCOL_TABS: Array<{
	key: UpstreamProtocol;
	labelKey:
		| "openaiOptional"
		| "anthropicOptional"
		| "geminiOptional"
		| "dashscopeOptional"
		| "minimaxOptional"
		| "volcengineOptional"
		| "elevenlabsOptional";
}> = [
	{ key: "openai", labelKey: "openaiOptional" },
	{ key: "anthropic", labelKey: "anthropicOptional" },
	{ key: "gemini", labelKey: "geminiOptional" },
	{ key: "dashscope", labelKey: "dashscopeOptional" },
	{ key: "minimax", labelKey: "minimaxOptional" },
	{ key: "volcengine", labelKey: "volcengineOptional" },
	{ key: "elevenlabs", labelKey: "elevenlabsOptional" },
];

/** Arrow/Home/End navigation for both levels of tabs. */
function navigateTabs(event: KeyboardEvent<HTMLButtonElement>) {
	if (
		![
			"ArrowLeft",
			"ArrowRight",
			"ArrowUp",
			"ArrowDown",
			"Home",
			"End",
		].includes(event.key)
	)
		return;
	const tabs = Array.from(
		event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
			'[role="tab"]'
		) ?? []
	);
	if (!tabs.length) return;
	const index = tabs.indexOf(event.currentTarget);
	const next =
		event.key === "Home"
			? 0
			: event.key === "End"
			? tabs.length - 1
			: (index +
					(event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1) +
					tabs.length) %
			  tabs.length;
	event.preventDefault();
	tabs[next].focus();
	tabs[next].click();
}

function EndpointUrlField({
	id,
	name,
	path,
	description,
	value,
	placeholder,
	websocket,
	suggestedUrl,
	onChange,
}: {
	id: string;
	name: string;
	path: string;
	description: string;
	value: string;
	placeholder: string;
	websocket?: boolean;
	suggestedUrl?: string | null;
	onChange: (value: string) => void;
}) {
	const t = useTranslations("providers.modal");
	const filled = Boolean(value.trim());
	return (
		<div className="min-w-0 px-4 py-4">
			<div className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
				<label htmlFor={id} className="text-sm font-medium text-gray-800">
					{name}
				</label>
				<InfoHintPopover
					label={t("capabilityHelp", { name })}
					openOnHover
					openOnFocus
					portal
					align="start"
				>
					<p className="leading-5">{description}</p>
				</InfoHintPopover>
				<code
					id={`${id}-path`}
					className={`ml-auto break-all rounded px-1.5 py-0.5 text-xs font-medium leading-5 ${
						filled ? "bg-gray-50 text-gray-800" : "bg-gray-100 text-gray-600"
					}`}
				>
					{websocket ? "WSS " : ""}
					{path}
				</code>
			</div>
			<Input
				className="font-mono"
				id={id}
				aria-describedby={`${id}-path`}
				type="url"
				value={value}
				onChange={(event) => onChange(event.target.value)}
				autoComplete="off"
				spellCheck={false}
				placeholder={placeholder}
			/>
			{!filled && suggestedUrl ? (
				<button
					type="button"
					onClick={() => onChange(suggestedUrl)}
					title={suggestedUrl}
					className="mt-2 rounded text-xs font-medium text-gray-800 hover:text-gray-900 ui-focus"
				>
					{t("useBaseUrlEndpoint")}
				</button>
			) : null}
		</div>
	);
}

function ProtocolFields({
	form,
	protocol,
	onChange,
}: {
	form: ProtocolEndpointForm;
	protocol: UpstreamProtocol;
	onChange: (next: ProtocolEndpointForm) => void;
}) {
	const t = useTranslations("providers.modal");
	const mode = getProtocolEndpointMode(protocol, form);
	const hasMixedConfig =
		!form.mode &&
		Boolean(form.base.trim()) &&
		protocolFormHasOverrides(protocol, form);
	const selectedCapabilities = getSelectedProtocolCapabilities(protocol, form);
	const updatePartial = (next: ProtocolEndpointForm) =>
		onChange({
			...next,
			mode: "partial",
			selectedCapabilities,
		});
	const panelId = useId();
	const baseNote =
		protocol === "gemini"
			? t("geminiHint")
			: protocol === "dashscope"
			? t("dashscopeHint")
			: protocol === "elevenlabs"
			? t("elevenlabsHint")
			: null;

	return (
		<div className="provider-endpoint-fields overflow-hidden rounded-xl border border-gray-200 bg-white">
			<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-gray-200 bg-gray-50/70 px-4 py-3">
				<fieldset className="shrink-0">
					<legend className="sr-only">{t("endpointMode")}</legend>
					<div className="inline-flex gap-1 rounded-lg bg-gray-100 p-1">
						{(["all", "partial"] as const).map((value) => (
							<label
								key={value}
								className={`relative cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
									mode === value
										? "bg-white text-gray-800 shadow-sm ring-1 ring-gray-200/80"
										: "text-gray-500 hover:text-gray-800"
								}`}
							>
								<Radio
									className="sr-only"
									name={`${panelId}-mode`}
									value={value}
									checked={mode === value}
									onChange={() =>
										onChange(switchProtocolEndpointMode(protocol, form, value))
									}
									aria-describedby={`${panelId}-mode-hint`}
								/>
								{t(value === "all" ? "allCapabilities" : "partialCapabilities")}
							</label>
						))}
					</div>
				</fieldset>
				<p
					id={`${panelId}-mode-hint`}
					className="text-xs leading-5 text-gray-500"
				>
					{t(mode === "all" ? "baseUrlHint" : "partialCapabilitiesHint")}
				</p>
			</div>
			{hasMixedConfig ? (
				<p className="border-b border-amber-100 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900">
					{t("mixedEndpointConfigHint")}
				</p>
			) : null}
			{mode === "all" ? (
				<div className="px-4 py-5">
					<label
						htmlFor={`${panelId}-base`}
						className="mb-2.5 block text-sm font-medium text-gray-800"
					>
						{t("baseUrl")}
					</label>
					<Input
						className="font-mono leading-5"
						id={`${panelId}-base`}
						type="url"
						value={form.base}
						onChange={(event) =>
							onChange({ ...form, base: event.target.value })
						}
						placeholder={t(`${protocol}Placeholder`)}
						autoComplete="off"
						spellCheck={false}
					/>
					{baseNote ? (
						<p className="mt-2 text-xs leading-5 text-gray-500">{baseNote}</p>
					) : null}
				</div>
			) : (
				<div>
					<fieldset className="border-b border-gray-100 px-4 py-4">
						<legend className="sr-only">{t("selectCapabilities")}</legend>
						<div className="flex flex-wrap gap-2">
							{PROVIDER_ENDPOINT_FIELDS[protocol].map(
								({ capability, description }) => {
									const checked = selectedCapabilities.includes(capability);
									return (
										<label
											key={capability}
											title={t(`endpointCapabilities.${description}`)}
											className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
												checked
													? "border-gray-200 bg-gray-50 text-gray-800"
													: "border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50"
											}`}
										>
											<Checkbox
												checked={checked}
												onChange={(event) =>
													onChange(
														toggleProtocolCapability(
															protocol,
															form,
															capability,
															event.target.checked
														)
													)
												}
											/>
											{t(`endpointCapabilityLabels.${description}`)}
										</label>
									);
								}
							)}
						</div>
					</fieldset>
					{selectedCapabilities.length === 0 ? (
						<p className="px-4 py-8 text-center text-sm text-gray-400">
							{t("noCapabilitiesSelected")}
						</p>
					) : null}
					<div className="divide-y divide-gray-100">
						{protocol === "gemini" &&
						form.legacyPerAction &&
						selectedCapabilities.includes("models.generate") ? (
							<>
								<p className="mx-4 my-3 rounded-md bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
									{t("legacyPerActionNotice")}
								</p>
								{(["generateContent", "streamGenerateContent"] as const).map(
									(action) => (
										<EndpointUrlField
											key={action}
											id={`${panelId}-${action}`}
											name={t(
												`endpointCapabilityLabels.${
													action === "generateContent"
														? "geminiGenerate"
														: "geminiStream"
												}`
											)}
											path={`/{model}:${action}`}
											description={t(
												`endpointCapabilities.${
													action === "generateContent"
														? "geminiGenerate"
														: "geminiStream"
												}`
											)}
											value={form.legacyPerAction?.[action] ?? ""}
											suggestedUrl={suggestProtocolEndpointUrl(
												protocol,
												form.base,
												"models.generate",
												action
											)}
											placeholder={t("endpointUrlPlaceholder")}
											onChange={(value) =>
												updatePartial({
													...form,
													legacyPerAction: {
														...form.legacyPerAction!,
														[action]: value,
													},
												})
											}
										/>
									)
								)}
							</>
						) : null}
						{PROVIDER_ENDPOINT_FIELDS[protocol]
							.filter(
								({ field, capability }) =>
									selectedCapabilities.includes(capability) &&
									!(
										protocol === "gemini" &&
										form.legacyPerAction &&
										field === "modelsGenerate"
									)
							)
							.map(({ field, capability, path, description, websocket }) => (
								<EndpointUrlField
									key={field}
									id={`${panelId}-${field}`}
									name={t(`endpointCapabilityLabels.${description}`)}
									path={path}
									description={t(`endpointCapabilities.${description}`)}
									value={form[field]}
									suggestedUrl={suggestProtocolEndpointUrl(
										protocol,
										form.base,
										capability
									)}
									placeholder={t("endpointUrlPlaceholder")}
									websocket={websocket}
									onChange={(value) =>
										updatePartial({ ...form, [field]: value })
									}
								/>
							))}
					</div>
				</div>
			)}
			{protocol === "gemini" ? (
				<div className="border-t border-gray-200 bg-gray-50/50 px-4 py-4">
					<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
						<label
							htmlFor={`${panelId}-auth`}
							className="shrink-0 text-xs font-medium text-gray-700"
						>
							{t("geminiAuth")}
						</label>
						<NativeSelect
							className="flex-1"
							id={`${panelId}-auth`}
							value={form.auth}
							onChange={(event) =>
								onChange({
									...form,
									auth:
										event.target.value === "query-key" ||
										event.target.value === "bearer"
											? event.target.value
											: "auto",
								})
							}
						>
							<option value="auto">{t("geminiAuthAuto")}</option>
							<option value="query-key">{t("geminiAuthQueryKey")}</option>
							<option value="bearer">{t("geminiAuthBearer")}</option>
						</NativeSelect>
					</div>
					<p className="mt-2 text-xs leading-5 text-gray-500">
						{t("geminiAuthHint")}
					</p>
				</div>
			) : null}
		</div>
	);
}

/** 单协议的 Provider 级默认 `custom_params` 编辑区：headers 键值对列表 + body JSON 文本框。没有 force_override 控件（Provider 层没有这个概念）。 */
function CustomParamsFields({
	form,
	onChange,
}: {
	form: ProtocolCustomParamsForm;
	onChange: (next: ProtocolCustomParamsForm) => void;
}) {
	const t = useTranslations("providers.modal");
	const panelId = useId();
	return (
		<div className="provider-endpoint-fields overflow-hidden rounded-xl border border-gray-200 bg-white">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-gray-50/70 px-4 py-2.5">
				<div className="flex items-center gap-1.5">
					<h4 className="text-sm font-medium text-gray-800">{t("paramsHeadersLabel")}</h4>
					<InfoHintPopover
						label={t("paramsHeadersLabel")}
						openOnHover
						openOnFocus
						portal
						align="start"
					>
						<p className="leading-5">{t("paramsHeadersHint")}</p>
					</InfoHintPopover>
				</div>
				<Button
					tone="quiet"
					controlSize="dense"
					onClick={() =>
						onChange({ ...form, headers: [...form.headers, { name: "", value: "" }] })
					}
				>
					<PlusIcon className="h-3.5 w-3.5" aria-hidden />
					{t("paramsAddHeader")}
				</Button>
			</div>
			{form.headers.length > 0 ? (
				<div className="divide-y divide-gray-100">
					{form.headers.map((row, index) => (
						<div key={index} className="flex items-center gap-2 px-4 py-2.5">
							<Input
								controlSize="compact"
								className="flex-1 font-mono placeholder:text-zinc-400"
								type="text"
								value={row.name}
								onChange={(event) => {
									const headers = [...form.headers];
									headers[index] = { ...headers[index], name: event.target.value };
									onChange({ ...form, headers });
								}}
								placeholder={t("paramsHeaderNamePlaceholder")}
								spellCheck={false}
								autoComplete="off"
							/>
							<Input
								controlSize="compact"
								className="flex-[2] font-mono placeholder:text-zinc-400"
								type="text"
								value={row.value}
								onChange={(event) => {
									const headers = [...form.headers];
									headers[index] = { ...headers[index], value: event.target.value };
									onChange({ ...form, headers });
								}}
								placeholder={t("paramsHeaderValuePlaceholder")}
								spellCheck={false}
								autoComplete="off"
							/>
							<button
								type="button"
								onClick={() =>
									onChange({
										...form,
										headers: form.headers.filter((_, i) => i !== index),
									})
								}
								aria-label={t("paramsRemoveHeader")}
								title={t("paramsRemoveHeader")}
								className="shrink-0 rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-red-600 ui-focus"
							>
								<XMarkIcon className="h-4 w-4" aria-hidden />
							</button>
						</div>
					))}
				</div>
			) : (
				<p className="px-4 py-3 text-xs text-gray-400">{t("paramsHeadersEmpty")}</p>
			)}
			<div className="border-t border-gray-200 px-4 py-4">
				<JsonEditor
					id={`${panelId}-body`}
					rows={8}
					value={form.bodyText}
					onValueChange={(next) => onChange({ ...form, bodyText: next })}
					expect="object"
					showFormatButton
					label={<span className="text-sm font-medium text-gray-800">{t("paramsBodyLabel")}</span>}
					labelExtra={
						<InfoHintPopover
							label={t("paramsBodyLabel")}
							openOnHover
							openOnFocus
							portal
							align="start"
						>
							<p className="leading-5">{t("paramsBodyHint")}</p>
						</InfoHintPopover>
					}
					textareaClassName="resize-none leading-6"
					placeholder={t("paramsBodyPlaceholder")}
				/>
			</div>
		</div>
	);
}

export function ProviderModal(props: ProviderModalProps) {
	const {
		open,
		catalogRows,
		catalogLoading,
		catalogError,
		initialTab = "basic",
		editingProvider,
		duplicateSourceId,
		formData,
		saveError,
		isSaving,
		isApiKeyLoading,
		isDeleting,
		onClose,
		onFormChange,
		onSave,
		onDelete,
		onDuplicate,
		onRoutesChanged,
	} = props;

	const t = useTranslations("providers.modal");
	const tKind = useTranslations("providers.kind");
	const tCommon = useTranslations("common");
	const locale = useLocale();
	const permissions = useAdminPagePermissions();
	const canWrite = permissions.includes("providers.write");
	const canReadRoutes = permissions.includes("routes.read");
	const canReadSecret = permissions.includes("providers.secrets.read");
	const routesState = useProviderRoutes(
		open && canReadRoutes ? editingProvider?.id ?? null : null,
		onRoutesChanged
	);
	const busy = isSaving || isDeleting || routesState.isDeleting;
	const relatedCount = canReadRoutes ? routesState.routes.length : Number(editingProvider?.routes_count ?? 0);
	const deleteDisabled =
		busy || (canReadRoutes && !routesState.ready) || relatedCount > 0;
	const deleteDisabledReason = canReadRoutes && routesState.error
		? t("relatedRoutes.loadFailed")
		: canReadRoutes && !routesState.ready
		? tCommon("loading")
		: relatedCount > 0
		? t("routesBlocked", { count: relatedCount })
		: isSaving
		? tCommon("saving")
		: isDeleting || routesState.isDeleting
		? tCommon("deleting")
		: undefined;

	const [activeTab, setActiveTab] = useState<
		"basic" | "endpoints" | "params" | "routes"
	>("basic");
	const dialogRef = useRef<HTMLDivElement>(null);
	const titleId = useId();
	const tabsId = useId();
	const [endpointTab, setEndpointTab] = useState<UpstreamProtocol>("openai");
	const [paramsTab, setParamsTab] = useState<UpstreamProtocol>("openai");
	const [showEndpointsJson, setShowEndpointsJson] = useState(false);
	const [showApiKey, setShowApiKey] = useState(false);
	const [apiKeyFocused, setApiKeyFocused] = useState(false);
	const previewApiKey =
		Boolean(editingProvider) && !showApiKey && !apiKeyFocused;
	const [apiKeyCopied, setApiKeyCopied] = useState(false);
	const mainTabs: Array<{
		key: "basic" | "endpoints" | "params" | "routes";
		label: string;
		Icon: typeof InformationCircleIcon;
	}> = [
		{ key: "basic", label: t("basicInfo"), Icon: InformationCircleIcon },
		{
			key: "endpoints",
			label: t("endpointSettings"),
			Icon: AdjustmentsHorizontalIcon,
		},
		{
			key: "params",
			label: t("paramsSettings"),
			Icon: Cog6ToothIcon,
		},
		...(editingProvider && canReadRoutes
			? [
					{
						key: "routes" as const,
						label: t("relatedRoutes.title"),
						Icon: ShareIcon,
					},
			  ]
			: []),
	];
	const kindChoices = useMemo(() => {
		return catalogRows.map((row) => ({
			...row,
			label: providerImportCatalogCopy(row, locale).name,
		})).sort((a, b) => a.label.localeCompare(b.label, locale));
	}, [catalogRows, locale]);
	const selectedKind = kindChoices.find((choice) => choice.name === formData.kind);
	const showUnclassified =
		Boolean(editingProvider) && !String(editingProvider?.kind ?? "").trim();
	const savedKind = editingProvider?.kind === formData.kind ? editingProvider : null;
	const catalogIntro = savedKind?.kind_descriptions
		? pickProviderCatalogText(savedKind.kind_descriptions, locale)
		: selectedKind && providerImportCatalogCopy(selectedKind, locale).description;
	const catalogLinks = savedKind?.catalog_links ?? selectedKind?.links;

	useEffect(() => {
		setActiveTab(editingProvider?.id && (initialTab !== "routes" || canReadRoutes) ? initialTab : "basic");
		setShowEndpointsJson(false);
		setShowApiKey(false);
		setApiKeyFocused(false);
		setApiKeyCopied(false);
	}, [open, editingProvider?.id, duplicateSourceId, initialTab, canReadRoutes]);

	useEffect(() => {
		if (!open) return;
		const firstConfigured = PROTOCOL_TABS.find(({ key }) =>
			protocolFormIsConfigured(key, formData[key])
		);
		setEndpointTab(firstConfigured?.key ?? "openai");
		const firstConfiguredParams = PROTOCOL_TABS.find(({ key }) =>
			protocolCustomParamsHasValues(formData.customParams[key])
		);
		setParamsTab(firstConfiguredParams?.key ?? firstConfigured?.key ?? "openai");
		// 仅在打开不同供应商时选中已配置协议；输入过程中不重置 Tab。
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, editingProvider?.id, duplicateSourceId]);

	useEffect(() => {
		if (!open) return;
		const previous =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		const previousOverflow = document.body.style.overflow;
		document.body.style.overflow = "hidden";
		dialogRef.current?.focus();
		return () => {
			document.body.style.overflow = previousOverflow;
			previous?.focus();
		};
	}, [open]);

	useEffect(() => {
		// Shared confirmation dialogs remove their focused button when dismissed.
		if (open && !busy && document.activeElement === document.body) {
			dialogRef.current?.focus();
		}
	}, [open, busy]);

	if (!open) return null;

	const deleteButton = editingProvider ? (
		<button
			type="button"
			onClick={() => {
				if (!deleteDisabled) void onDelete(editingProvider.id);
			}}
			disabled={deleteDisabled}
			className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-100 disabled:pointer-events-none disabled:opacity-50"
		>
			<TrashIcon className="h-4 w-4" aria-hidden />
			{isDeleting ? tCommon("deleting") : t("deleteProvider")}
		</button>
	) : null;

	return (
		<div
			className="providers-design-workspace fixed inset-0 z-50 flex items-center justify-center bg-gray-950/40 p-3 sm:p-6"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget && !busy) {
					onClose();
				}
			}}
		>
			<div
				ref={dialogRef}
				tabIndex={-1}
				onKeyDown={(event) => {
					if (event.defaultPrevented || isComposing(event)) return;
					if (
						event.key === "Escape" &&
						!busy &&
						!document.querySelector('[role="alertdialog"]')
					) {
						event.stopPropagation();
						onClose();
					}
					if (
						event.key !== "Tab" ||
						document.querySelector('[role="alertdialog"]')
					)
						return;
					const focusable = Array.from(
						event.currentTarget.querySelectorAll<HTMLElement>(
							'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]'
						)
					).filter((element) => element.getClientRects().length > 0);
					const first = focusable[0];
					const last = focusable[focusable.length - 1];
					if (
						event.shiftKey &&
						(document.activeElement === first ||
							document.activeElement === event.currentTarget)
					) {
						event.preventDefault();
						last?.focus();
					} else if (
						!event.shiftKey &&
						(document.activeElement === last ||
							document.activeElement === event.currentTarget)
					) {
						event.preventDefault();
						first?.focus();
					}
				}}
				className="provider-dialog flex h-[min(720px,90dvh)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-panel outline-none"
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
			>
				<div className="provider-dialog-heading flex shrink-0 items-center justify-between gap-4 px-5 pb-5 pt-6 sm:px-7">
					<div className="min-w-0 flex-1">
						<h2 id={titleId} className="flex min-w-0 items-center gap-3 text-lg font-medium text-gray-900">
							<span className="provider-dialog-symbol" aria-hidden><ServerStackIcon className="h-5 w-5" /></span>
							<span className="shrink-0">{editingProvider ? t("editTitle") : t("newTitle")}</span>
							{editingProvider?.name ? (
								<span
									className="min-w-0 truncate border-l border-gray-200 pl-3 text-sm font-normal text-gray-500"
									title={editingProvider.name}
								>
									{editingProvider.name}
								</span>
							) : null}
						</h2>
						{!editingProvider && duplicateSourceId ? (
							<p className="mt-1.5 text-sm text-gray-500">
								{t("duplicateHint")}
							</p>
						) : null}
					</div>
					<IconButton
						onClick={() => {
							if (!busy) onClose();
						}}
						disabled={busy}
						aria-label={tCommon("close")}
					>
						<XMarkIcon className="h-5 w-5" aria-hidden />
					</IconButton>
				</div>

				<div className="provider-main-tabs flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 sm:px-7">
					<div
						role="tablist"
						aria-label={t("modalTabs")}
						className="provider-tablist flex flex-wrap gap-1"
					>
						{mainTabs.map(({ key, label, Icon }) => (
							<button
								key={key}
								type="button"
								role="tab"
								id={`${tabsId}-${key}`}
								aria-selected={activeTab === key}
								aria-controls={`${tabsId}-${key}-panel`}
								onClick={() => {
									setActiveTab(key);
									setShowEndpointsJson(false);
								}}
								onKeyDown={navigateTabs}
								tabIndex={activeTab === key ? 0 : -1}
								className={`inline-flex items-center gap-2 whitespace-nowrap border-b-2 pb-3 text-sm font-medium ui-focus ${
									activeTab === key
										? "border-gray-600 text-gray-800"
										: "border-transparent text-gray-500 hover:text-gray-900"
								}`}
							>
								<Icon className="hidden h-4 w-4 sm:block" aria-hidden />
								{label}
								{key === "routes" && routesState.ready ? (
									<span
										className={`rounded-full px-2 py-0.5 text-xs ${
											activeTab === key
												? "bg-gray-50 text-gray-800"
												: "bg-gray-100 text-gray-600"
										}`}
									>
										{routesState.routes.length}
									</span>
								) : null}
							</button>
						))}
					</div>
					{activeTab === "endpoints" ? (
						<div
							role="group"
							aria-label={t("endpointsViewLabel")}
							className="inline-flex shrink-0 items-center gap-1 rounded-[10px] border border-[#eeeff2] bg-[#f4f5f7] p-1"
						>
							{(
								[
									{
										json: false,
										label: t("endpointsFormView"),
										Icon: AdjustmentsHorizontalIcon,
									},
									{
										json: true,
										label: t("endpointsJsonView"),
										Icon: CodeBracketIcon,
									},
								] as const
							).map(({ json, label, Icon }) => (
								<button
									key={String(json)}
									type="button"
									aria-pressed={showEndpointsJson === json}
									onClick={() => setShowEndpointsJson(json)}
									className={`inline-flex items-center gap-1.5 rounded-[7px] px-3 py-2 text-[13px] font-medium leading-5 transition-colors ui-focus ${
										showEndpointsJson === json
											? "bg-white text-[#242a35] shadow-[0_1px_3px_rgb(24_24_27_/_7%)]"
											: "text-[#6c727e] hover:text-gray-900"
									}`}
								>
									<Icon className="h-3.5 w-3.5" aria-hidden />
									{label}
								</button>
							))}
						</div>
					) : null}
				</div>
				<div className="provider-dialog-body flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-6 sm:px-7">
					{saveError && (
						<div role="alert" className="mb-4 shrink-0 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-600">
							{saveError}
						</div>
					)}

					<div className="flex min-h-0 flex-1 flex-col">
						<section
							className="min-h-0 flex-1"
							hidden={activeTab !== "basic"}
							role="tabpanel"
							id={`${tabsId}-basic-panel`}
							aria-labelledby={`${tabsId}-basic`}
						>
							<div className="grid items-stretch gap-5 md:grid-cols-2">
								<div className="provider-credentials flex min-w-0 flex-col gap-4">
									<h3 className="provider-section-title">
										<ServerStackIcon className="h-4 w-4" aria-hidden />
										{t("providerInfoTitle")}
									</h3>
									<div>
										<label
											htmlFor={`${tabsId}-kind`}
											className="mb-1 block text-sm font-medium text-gray-700"
										>
											{editingProvider ? t("kind") : t("kindRequired")}
										</label>
										<div className="flex items-center gap-2">
											<NativeSelect
												className="flex-1"
												id={`${tabsId}-kind`}
												value={formData.kind}
												onChange={(e) => {
													const nextKind = e.target.value;
													if (editingProvider) {
														onFormChange({ ...formData, kind: nextKind });
														return;
													}
													onFormChange({
														...formData,
														kind: nextKind,
														id:
															nextKind === CUSTOM_PROVIDER_KIND
																? formData.id.trim() || generateCustomProviderId()
																: "",
													});
												}}
												required={!editingProvider}
												aria-busy={catalogLoading}
											>
												<option value="" disabled={!showUnclassified}>
													{showUnclassified
														? tKind("unclassified")
														: t("kindPlaceholder")}
												</option>
												<option value={CUSTOM_PROVIDER_KIND}>
													{tKind("custom")}
												</option>
												{formData.kind && formData.kind !== CUSTOM_PROVIDER_KIND && !selectedKind && (
													<option value={formData.kind}>
														{savedKind?.kind_labels ? pickProviderKindLabel(savedKind.kind_labels, locale) : formData.kind}
													</option>
												)}
												{kindChoices.map((choice) => (
													<option key={choice.name} value={choice.name}>
														{choice.label}
													</option>
												))}
											</NativeSelect>
											{formData.kind === CUSTOM_PROVIDER_KIND ? (
												<>
													<VendorIcon
														vendor="other"
														iconKey="other"
														customSeed={formData.id || editingProvider?.id}
														size="default"
														className="!h-10 !w-10 [&>span:first-child]:!h-6 [&>span:first-child]:!w-6"
													/>
													{!editingProvider && (
														<button
															type="button"
															disabled={busy || !canWrite}
															onClick={() =>
																onFormChange({
																	...formData,
																	id: rerollCustomProviderId(formData.id),
																})
															}
															title={t("randomizeIcon")}
															aria-label={t("randomizeIcon")}
															className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-gray-300 bg-white text-gray-600 transition-colors hover:bg-gray-50 hover:text-gray-900 ui-focus disabled:cursor-not-allowed disabled:opacity-50"
														>
															<ArrowPathIcon className="h-4 w-4" aria-hidden />
														</button>
													)}
												</>
											) : selectedKind || savedKind?.vendor_key ? (
												<VendorIcon
													vendor={selectedKind?.vendor_key ?? savedKind?.vendor_key ?? "other"}
													iconKey={selectedKind?.icon_key ?? savedKind?.icon_key}
													customSeed={formData.id || editingProvider?.id}
													size="default"
													className="!h-10 !w-10 [&>span:first-child]:!h-6 [&>span:first-child]:!w-6"
												/>
											) : null}
										</div>
										<p className="mt-1.5 text-xs text-gray-500">
											{t("kindHint")}
										</p>
										{catalogError && <p className="mt-1.5 text-xs text-red-700" role="status">{catalogError}</p>}
									</div>
									{catalogIntro ? (
										<div className="rounded-lg border border-gray-100 bg-gray-50/80 px-3 py-2.5">
											<p
												tabIndex={0}
												aria-label={t("catalogIntro")}
												className="max-h-32 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words text-xs leading-5 text-gray-600 ui-focus"
											>
												{catalogIntro}
											</p>
										</div>
									) : null}
									<div>
										<label
											htmlFor={`${tabsId}-name`}
											className="mb-1 block text-sm font-medium text-gray-700"
										>
											{t("nameRequired")}
										</label>
										<Input
											type="text"
											id={`${tabsId}-name`}
											value={formData.name}
											onChange={(e) =>
												onFormChange({ ...formData, name: e.target.value })
											}
											placeholder={t("namePlaceholder")}
											autoComplete="off"
											required
										/>
									</div>
								</div>
								<div className="flex min-w-0 flex-col gap-4">
									<div className="provider-credentials min-w-0 space-y-3">
										<h3 className="provider-section-title">
											<KeyIcon className="h-4 w-4" aria-hidden />
											{t("credentialsTitle")}
										</h3>
										<div>
											<div className="mb-1 flex items-center justify-between gap-2">
												<label
													htmlFor={`${tabsId}-api-key`}
													className="block text-sm font-medium text-gray-700"
												>
													{editingProvider
														? t("apiKeyOptional")
														: t("apiKeyRequired")}
												</label>
												<ProviderCatalogOutboundLink
													links={catalogLinks}
													className="inline-flex items-center gap-1 text-xs font-medium text-gray-800 hover:text-gray-900"
												/>
											</div>
											<div className="relative">
												<Input
													className={editingProvider && formData.api_key ? "font-mono pr-16" : "font-mono"}
													id={`${tabsId}-api-key`}
													disabled={!canWrite || isApiKeyLoading}
													aria-busy={isApiKeyLoading}
													type={
														previewApiKey || (editingProvider && canReadSecret && showApiKey)
															? "text"
															: "password"
													}
													value={
														previewApiKey
															? providerApiKeyPreview(formData.api_key)
															: formData.api_key
													}
													onFocus={() => setApiKeyFocused(true)}
													onBlur={() => setApiKeyFocused(false)}
													spellCheck={false}
													autoCapitalize="none"
													onChange={(e) =>
														onFormChange({ ...formData, api_key: e.target.value })
													}
													placeholder={
														isApiKeyLoading
															? tCommon("loading")
															: editingProvider
															? t("apiKeyEditPlaceholder")
															: t("apiKeyPlaceholder")
													}
													autoComplete="new-password"
												/>
												{editingProvider && canReadSecret && formData.api_key ? (
													<div className="absolute inset-y-0 right-1 flex items-center">
														<button
															type="button"
															onClick={() => setShowApiKey((current) => !current)}
															className="inline-flex h-7 w-7 items-center justify-center rounded-md text-gray-400 hover:bg-slate-100 hover:text-gray-700"
															aria-pressed={showApiKey}
															aria-label={
																showApiKey ? tCommon("hide") : tCommon("show")
															}
															title={
																showApiKey ? tCommon("hide") : tCommon("show")
															}
														>
															{showApiKey ? (
																<EyeSlashIcon className="h-4 w-4" aria-hidden />
															) : (
																<EyeIcon className="h-4 w-4" aria-hidden />
															)}
														</button>
														<button
															type="button"
															onClick={() => {
																const value = formData.api_key.trim();
																if (!value || !navigator.clipboard?.writeText)
																	return;
																void navigator.clipboard
																	.writeText(value)
																	.then(() => {
																		setApiKeyCopied(true);
																		window.setTimeout(
																			() => setApiKeyCopied(false),
																			2000
																		);
																	});
															}}
															className="inline-flex h-7 w-7 items-center justify-center rounded-md text-gray-400 hover:bg-slate-100 hover:text-gray-700"
															aria-label={
																apiKeyCopied ? tCommon("copied") : tCommon("copy")
															}
															title={
																apiKeyCopied ? tCommon("copied") : tCommon("copy")
															}
														>
															{apiKeyCopied ? (
																<CheckIcon
																	className="h-4 w-4 text-emerald-600"
																	aria-hidden
																/>
															) : (
																<ClipboardDocumentIcon
																	className="h-4 w-4"
																	aria-hidden
																/>
															)}
														</button>
													</div>
												) : null}
											</div>
											<p className="mt-1 text-xs text-gray-500">
												{editingProvider ? t("apiKeyEditHint") : t("apiKeyHint")}
											</p>
										</div>
									</div>
									<div className="provider-note flex flex-1 flex-col">
										<label
											htmlFor={`${tabsId}-note`}
											className="provider-section-title mb-3 text-xs font-medium text-gray-700"
										>
											<ChatBubbleLeftEllipsisIcon className="h-4 w-4" aria-hidden />{t("note")}
										</label>
										<Textarea
											className="min-h-40 flex-1 resize-none overflow-y-auto overscroll-contain leading-6"
											id={`${tabsId}-note`}
											rows={6}
											value={formData.note}
											onChange={(e) =>
												onFormChange({ ...formData, note: e.target.value })
											}
											placeholder={t("notePlaceholder")}
											autoComplete="off"
										/>
									</div>
								</div>
							</div>
						</section>

						<section
							hidden={activeTab !== "endpoints"}
							role="tabpanel"
							id={`${tabsId}-endpoints-panel`}
							aria-labelledby={`${tabsId}-endpoints`}
							className={showEndpointsJson ? "flex min-h-0 flex-1 flex-col" : undefined}
						>
							{showEndpointsJson ? (
								<ProviderEndpointsJsonPreview form={formData} />
							) : (
								<div className="grid items-start gap-5 md:grid-cols-[160px_minmax(0,1fr)]">
									<div
										className="provider-endpoint-tabs flex flex-wrap gap-1 rounded-xl bg-gray-50 p-2 md:flex-col"
										role="tablist"
										aria-label={t("endpointsTabsAria")}
									>
										{PROTOCOL_TABS.map(({ key, labelKey }) => {
											const selected = endpointTab === key;
											const configured = protocolFormIsConfigured(
												key,
												formData[key]
											);
											return (
												<button
													key={key}
													type="button"
													role="tab"
													id={`provider-endpoint-tab-${key}`}
													aria-selected={selected}
													aria-controls={`provider-endpoint-panel-${key}`}
													aria-label={t(labelKey)}
													onClick={() => {
														setEndpointTab(key);
														setParamsTab(key);
													}}
													onKeyDown={navigateTabs}
													tabIndex={selected ? 0 : -1}
													className={`inline-flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ui-focus ${
														selected
															? "bg-white text-gray-900 shadow-sm ring-1 ring-gray-200"
															: "text-gray-600 hover:bg-white/70 hover:text-gray-900"
													}`}
												>
													<span className="h-4 w-4 shrink-0" aria-hidden>
														<ProviderProtocolIcon protocol={key} />
													</span>
													{t(labelKey)}
													{configured ? (
														<span
															className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500"
															title={t("configured")}
															aria-label={t("configured")}
														/>
													) : null}
												</button>
											);
										})}
									</div>
									<div
										key={endpointTab}
										className="min-w-0"
										role="tabpanel"
										id={`provider-endpoint-panel-${endpointTab}`}
										aria-labelledby={`provider-endpoint-tab-${endpointTab}`}
									>
										<ProtocolFields
											protocol={endpointTab}
											form={formData[endpointTab]}
											onChange={(next) =>
												onFormChange({ ...formData, [endpointTab]: next })
											}
										/>
									</div>
								</div>
							)}
						</section>

						<section
							hidden={activeTab !== "params"}
							role="tabpanel"
							id={`${tabsId}-params-panel`}
							aria-labelledby={`${tabsId}-params`}
						>
							<div className="grid items-start gap-5 md:grid-cols-[160px_minmax(0,1fr)]">
								<div
									className="provider-endpoint-tabs flex flex-wrap gap-1 rounded-xl bg-gray-50 p-2 md:flex-col"
									role="tablist"
									aria-label={t("paramsTabsAria")}
								>
									{PROTOCOL_TABS.map(({ key, labelKey }) => {
										const selected = paramsTab === key;
										const endpointConfigured = protocolFormIsConfigured(
											key,
											formData[key]
										);
										const paramsConfigured = protocolCustomParamsHasValues(
											formData.customParams[key]
										);
										return (
											<button
												key={key}
												type="button"
												role="tab"
												id={`provider-params-tab-${key}`}
												aria-selected={selected}
												aria-controls={`provider-params-panel-${key}`}
												aria-label={t(labelKey)}
												onClick={() => {
													setParamsTab(key);
													setEndpointTab(key);
												}}
												onKeyDown={navigateTabs}
												tabIndex={selected ? 0 : -1}
												className={`inline-flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ui-focus ${
													selected
														? "bg-white text-gray-900 shadow-sm ring-1 ring-gray-200"
														: endpointConfigured || paramsConfigured
															? "text-gray-600 hover:bg-white/70 hover:text-gray-900"
															: "text-gray-400 opacity-65 hover:bg-white/70 hover:text-gray-700 hover:opacity-100"
												}`}
											>
												<span className="h-4 w-4 shrink-0" aria-hidden>
													<ProviderProtocolIcon protocol={key} />
												</span>
												{t(labelKey)}
												{paramsConfigured ? (
													<span
														className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500"
														title={t("configured")}
														aria-label={t("configured")}
													/>
												) : null}
											</button>
										);
									})}
								</div>
								<div
									key={paramsTab}
									className="min-w-0"
									role="tabpanel"
									id={`provider-params-panel-${paramsTab}`}
									aria-labelledby={`provider-params-tab-${paramsTab}`}
								>
									<CustomParamsFields
										form={formData.customParams[paramsTab] ?? EMPTY_PROTOCOL_CUSTOM_PARAMS_FORM}
										onChange={(next) =>
											onFormChange({
												...formData,
												customParams: { ...formData.customParams, [paramsTab]: next },
											})
										}
									/>
								</div>
							</div>
						</section>

						{editingProvider && canReadRoutes ? (
							<section
								hidden={activeTab !== "routes"}
								role="tabpanel"
								id={`${tabsId}-routes-panel`}
								aria-labelledby={`${tabsId}-routes`}
							>
								<ProviderRelatedRoutes
									key={editingProvider.id}
									state={routesState}
									disabled={busy || !permissions.includes("routes.write")}
								/>
							</section>
						) : null}
					</div>
				</div>

				<div className="provider-dialog-footer flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-gray-200 bg-gray-50 px-5 py-4 sm:px-7">
					<div className="flex flex-wrap items-center gap-2">
						{editingProvider && canWrite &&
							(deleteDisabledReason ? (
								<InfoHintPopover
									label={t("deleteProvider")}
									disabledTrigger={deleteButton}
									openOnHover
									openOnFocus
									portal
									align="start"
								>
									<p className="leading-5">{deleteDisabledReason}</p>
								</InfoHintPopover>
							) : (
								deleteButton
							))}
					</div>
					<div className="ml-auto flex flex-wrap justify-end gap-2">
						<Button
							onClick={() => {
								if (!busy) onClose();
							}}
							disabled={busy}
						>
							{tCommon("cancel")}
						</Button>
						{editingProvider && canWrite && (
							<Button
								onClick={() => onDuplicate(editingProvider)}
								disabled={busy}
							>
								<DocumentDuplicateIcon className="h-4 w-4" aria-hidden />
								{tCommon("duplicate")}
							</Button>
						)}
						{canWrite && <Button
							onClick={() => void onSave()}
							disabled={busy}
							tone="primary"
						>
							{isSaving
								? tCommon("saving")
								: editingProvider
								? tCommon("save")
								: tCommon("create")}
						</Button>}
					</div>
				</div>
			</div>
		</div>
	);
}
