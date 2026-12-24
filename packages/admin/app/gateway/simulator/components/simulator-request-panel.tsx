'use client';
import { Button, FileInput, Radio } from '@/components/ui/controls';
import { JsonEditor, JsonFormatButton, useJsonEditor } from '@/components/json-editor';
import { AdminContentMark } from '@/components/admin-content-mark';

import { PaperAirplaneIcon, StopIcon, ArrowUpTrayIcon } from '@heroicons/react/24/outline';
import { useTranslations } from 'next-intl';
import { RequestTargetUrl } from '@/components/request-target-url';
import { validateAudioTranscriptionFile } from '@/lib/audio-transcriptions';
import {
	IMAGE_MAX_REFERENCE_COUNT,
	validateEditImageFiles,
	type ImageOperation,
} from '@/lib/image-generations';
import type { OpenaiLlmOperation } from '@/lib/invoke-kind';
import type { SimulatorGeminiAction, SimulatorProtocol } from '@/lib/simulator/endpoint';
import {
	labelClass,
	type SimulatorClientSurfaceOptions,
} from '../simulator-utils';
import type { WirePreview } from '../types';

import { LlmRequestEditor } from '@/components/model-test/llm-request-editor';
import type { PlaygroundLlmFamily } from '@/lib/playground/samples';
import { SimulatorActualRequest, SimulatorGatewayHeaders } from './simulator-request-inspection';

type Props = {
	llmFamily: PlaygroundLlmFamily | null;
	modelHint: string;
	wireSent: boolean;
	protocol: SimulatorProtocol;
	onProtocolChange: (p: SimulatorProtocol) => void;
	supportedSurfaces: SimulatorClientSurfaceOptions;
	hasSelectedModel: boolean;
	hideProtocolControls?: boolean;
	geminiAction: SimulatorGeminiAction;
	onGeminiActionChange: (a: SimulatorGeminiAction) => void;
	openaiLlmOperation: OpenaiLlmOperation;
	onOpenaiLlmOperationChange: (op: OpenaiLlmOperation) => void;
	bodyText: string;
	onBodyTextChange: (v: string) => void;
	bodyDirty: boolean;
	onApplyTemplate: () => void;
	infoHint: string | null;
	bodyError: string | null;
	displayWire: WirePreview | null;
	requestLogId?: string | null;
	selectedKeyId: string;
	sending: boolean;
	canSend: boolean;
	sendBlockedHint: string | null;
	onSend: () => void;
	onStop: () => void;
	/** Image catalog model selected with openai protocol. */
	showImageOperation?: boolean;
	imageOperation?: ImageOperation;
	onImageOperationChange?: (op: ImageOperation) => void;
	editFiles?: File[];
	onEditFilesChange?: (files: File[]) => void;
	/** Audio ASR model selected with openai protocol. */
	showAudioTranscriptions?: boolean;
	/** Audio TTS model selected with openai protocol. */
	showAudioSpeech?: boolean;
	/** DashScope realtime TTS uses the native WebSocket task lifecycle. */
	showAudioRealtime?: boolean;
	audioFile?: File | null;
	onAudioFileChange?: (file: File | null) => void;
	showAudioRealtimeMicrophone?: boolean;
	audioInputMode?: 'file' | 'microphone';
	onAudioInputModeChange?: (mode: 'file' | 'microphone') => void;
};

export function SimulatorRequestPanel({
	llmFamily,
	modelHint,
	wireSent,
	protocol,
	onProtocolChange,
	supportedSurfaces,
	hasSelectedModel,
	hideProtocolControls = false,
	geminiAction,
	onGeminiActionChange,
	openaiLlmOperation,
	onOpenaiLlmOperationChange,
	bodyText,
	onBodyTextChange,
	bodyDirty,
	onApplyTemplate,
	infoHint,
	bodyError,
	displayWire,
	requestLogId,
	selectedKeyId,
	sending,
	canSend,
	sendBlockedHint,
	onSend,
	onStop,
	showImageOperation = false,
	imageOperation = 'generations',
	onImageOperationChange,
	editFiles = [],
	onEditFilesChange,
	showAudioTranscriptions = false,
	showAudioSpeech = false,
	showAudioRealtime = false,
	audioFile = null,
	onAudioFileChange,
	showAudioRealtimeMicrophone = false,
	audioInputMode = 'file',
	onAudioInputModeChange,
}: Props) {
	const t = useTranslations('simulator');
	const tCommon = useTranslations('common');
	const requestHeaders = <SimulatorGatewayHeaders wire={displayWire} />;
	const actualRequest = (
		<SimulatorActualRequest
			wire={displayWire}
			wireSent={wireSent}
			protocol={protocol}
			tool={hideProtocolControls}
			showUpstream={Boolean(llmFamily || requestLogId)}
			requestLogId={requestLogId}
			selectedKeyId={selectedKeyId}
			sending={sending}
		/>
	);

	const supportedProtocols = supportedSurfaces.protocols;
	const supportedOpenaiOps = supportedSurfaces.openaiLlmOperations;
	const supportedGeminiActions = supportedSurfaces.geminiActions;
	const supportedImageOps = supportedSurfaces.imageOperations;
	const showOpenaiOperation = protocol === 'openai' && !hideProtocolControls && supportedOpenaiOps.length > 1;
	const showGeminiAction =
		protocol === 'gemini' &&
		!hideProtocolControls &&
		!showImageOperation &&
		supportedGeminiActions.length > 1;

	const protocolControls = hideProtocolControls ? (
		<p className="text-xs text-gray-500">{t('toolProtocolHidden')}</p>
	) : !hasSelectedModel ? null : supportedProtocols.length === 0 ? (
		<p className="text-xs text-amber-800/90">{t('supportedSurfacesEmpty')}</p>
	) : (
		<div className="flex flex-wrap items-center gap-2">
			<div
				className="inline-flex flex-wrap rounded-md border border-gray-200 bg-gray-50 p-0.5"
				role="group"
				aria-label={t('protocol')}
			>
				{supportedProtocols.map((p) => {
					const active = protocol === p;
					return (
						<button
							key={p}
							type="button"
							disabled={sending}
							aria-pressed={active}
							onClick={() => onProtocolChange(p)}
							className={
								active
									? 'rounded px-2.5 py-1 text-xs font-medium bg-white text-gray-900 shadow-sm'
									: 'rounded px-2.5 py-1 text-xs font-medium text-gray-600 hover:text-gray-900'
							}
						>
							{p}
						</button>
					);
				})}
			</div>
			{showOpenaiOperation ? (
				<div
					className="inline-flex rounded-md border border-gray-200 bg-gray-50 p-0.5"
					role="group"
					aria-label={t('openaiOperation')}
					title={t('openaiOperationHint')}
				>
					{supportedOpenaiOps.map((op) => {
						const active = openaiLlmOperation === op;
						return (
							<button
								key={op}
								type="button"
								disabled={sending}
								aria-pressed={active}
								onClick={() => onOpenaiLlmOperationChange(op)}
								className={
									active
										? 'rounded px-2.5 py-1 text-xs font-medium bg-white text-gray-900 shadow-sm'
										: 'rounded px-2.5 py-1 text-xs font-medium text-gray-600 hover:text-gray-900'
								}
							>
								{op}
							</button>
						);
					})}
				</div>
			) : null}
			{showGeminiAction && !llmFamily ? (
				<div
					className="inline-flex rounded-md border border-gray-200 bg-gray-50 p-0.5"
					role="group"
					aria-label={t('geminiAction')}
				>
					{supportedGeminiActions.map((action) => {
						const active = geminiAction === action;
						return (
							<button
								key={action}
								type="button"
								disabled={sending}
								aria-pressed={active}
								onClick={() => onGeminiActionChange(action)}
								className={
									active
										? 'rounded px-2.5 py-1 font-mono text-xs font-medium bg-white text-gray-900 shadow-sm'
										: 'rounded px-2.5 py-1 font-mono text-xs font-medium text-gray-600 hover:text-gray-900'
								}
							>
								{action}
							</button>
						);
					})}
				</div>
			) : null}
		</div>
	);

	if (llmFamily)
		return (
			<LlmRequestEditor
				headingMark={<AdminContentMark icon={ArrowUpTrayIcon} compact />}
				family={llmFamily}
				modelHint={modelHint}
				modelValue="<auto>"
				bodyText={bodyText}
				onChange={onBodyTextChange}
				geminiStreaming={geminiAction === 'streamGenerateContent'}
				onGeminiStreamingChange={(stream) =>
					onGeminiActionChange(stream ? 'streamGenerateContent' : 'generateContent')
				}
				streamingDisabled={protocol === 'gemini' && supportedGeminiActions.length < 2}
				controls={protocolControls}
				sending={sending}
				canSend={canSend}
				onSend={onSend}
				onStop={onStop}
				blockedHint={sendBlockedHint}
				error={bodyError}
				notice={infoHint}
				url={displayWire?.url ?? null}
				inlineInspection={{ headers: requestHeaders, body: actualRequest }}
			/>
		);

	return (
		<section className="admin-editor-panel admin-content-panel flex h-full min-h-0 flex-col gap-4 overflow-y-auto rounded-xl border border-gray-200 bg-white p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="flex items-center gap-2 text-sm font-medium text-gray-900"><AdminContentMark icon={ArrowUpTrayIcon} compact />{t('requestBody')}</h2>
				<div className="flex flex-wrap items-center gap-2">
					{sending ? (
						<button
							type="button"
							onClick={onStop}
							className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 bg-amber-600 text-white text-sm font-medium rounded-md hover:bg-amber-700"
						>
							<StopIcon className="h-4 w-4" />
							{tCommon('stop')}
						</button>
					) : (
						<Button
							onClick={onSend}
							disabled={!canSend}
							title={sendBlockedHint ?? undefined}
							tone="primary" controlSize="compact"
						>
							<PaperAirplaneIcon className="h-4 w-4" />
							{tCommon('send')}
						</Button>
					)}
				</div>
			</div>
			{sendBlockedHint && !sending ? <p className="text-xs text-gray-500 -mt-1">{sendBlockedHint}</p> : null}
			{infoHint ? (
				<div className="p-2.5 bg-gray-50 border border-gray-200 rounded-md text-gray-950 text-sm">
					{infoHint}
				</div>
			) : null}
			{protocolControls}
			{showAudioTranscriptions ? (
				<div className="space-y-2">
					<p className="text-xs text-gray-500">
						{showAudioRealtimeMicrophone
							? protocol === 'elevenlabs'
								? t('audioRealtimeElevenLabsAsrHint')
								: t('audioRealtimeDashScopeHint')
							: protocol === 'elevenlabs'
							? t('audioTranscriptionsElevenLabsHint')
							: t('audioTranscriptionsHint')}
					</p>
					{showAudioRealtimeMicrophone ? (
						<fieldset className="flex flex-wrap items-center gap-4 rounded-md border border-gray-200 px-3 py-2 text-sm">
							<legend className="sr-only">{t('audioInputMode')}</legend>
							<span className="font-medium text-gray-600">{t('audioInputMode')}</span>
							<label className="inline-flex cursor-pointer items-center gap-2">
								<Radio
									name="simulatorAudioInput"
									checked={audioInputMode === 'file'}
									onChange={() => onAudioInputModeChange?.('file')}
									disabled={sending}
								/>
								{t('audioInputFile')}
							</label>
							<label className="inline-flex cursor-pointer items-center gap-2">
								<Radio
									name="simulatorAudioInput"
									checked={audioInputMode === 'microphone'}
									onChange={() => onAudioInputModeChange?.('microphone')}
									disabled={sending}
								/>
								{t('audioInputMicrophone')}
							</label>
						</fieldset>
					) : null}
					{!showAudioRealtimeMicrophone || audioInputMode === 'file' ? (
						<div>
							<label className={labelClass} htmlFor="simulator-audio-file">
								{t('audioFile')}
							</label>
							<FileInput
								id="simulator-audio-file"
								accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg,.flac,.pcm"
								disabled={sending}
								onChange={(e) => {
									onAudioFileChange?.(e.target.files?.[0] ?? null);
								}}
							/>
							<p className="mt-1 text-xs text-gray-400">
								{showAudioRealtimeMicrophone
									? protocol === 'elevenlabs'
										? t('audioRealtimeFileElevenLabsHint')
										: t('audioRealtimeFileDashScopeHint')
									: t('audioFileHint')}
							</p>
							{!audioFile ? (
								<p className="mt-1 text-xs text-amber-700">{t('audioFileRequired')}</p>
							) : (
								<p className="mt-1 text-xs text-gray-600">
									{audioFile.name} ({audioFile.size} bytes)
								</p>
							)}
							{(() => {
								if (!audioFile) return null;
								const validated = validateAudioTranscriptionFile(audioFile);
								if (validated.ok) return null;
								return <p className="mt-1 text-xs text-red-600">{validated.error}</p>;
							})()}
						</div>
					) : null}
				</div>
			) : null}
			{showAudioSpeech ? (
				<p className="text-xs text-gray-500">
					{showAudioRealtime
						? protocol === 'elevenlabs'
							? t('audioRealtimeSpeechElevenLabsHint')
							: t('audioRealtimeSpeechHint')
						: protocol === 'dashscope'
						? t('audioSpeechDashScopeHint')
						: protocol === 'minimax'
						? t('audioSpeechMiniMaxHint')
						: protocol === 'elevenlabs'
						? t('audioSpeechElevenLabsHint')
						: t('audioSpeechHint')}
				</p>
			) : null}
			{showImageOperation ? (
				<>
					{supportedImageOps.length > 1 ? (
						<fieldset className="flex flex-wrap items-center gap-4 text-sm border border-gray-200 rounded-md px-3 py-2">
							<legend className="sr-only">{t('imageOperation')}</legend>
							<span className="text-gray-600 font-medium">{t('imageOperation')}</span>
							{supportedImageOps.map((op) => (
								<label key={op} className="inline-flex items-center gap-2 cursor-pointer">
									<Radio
										name="simulatorImageOperation"
										checked={imageOperation === op}
										onChange={() => onImageOperationChange?.(op)}
										disabled={sending}
									/>
									{op}
								</label>
							))}
						</fieldset>
					) : null}
					{imageOperation === 'generations' || protocol === 'gemini' ? (
						<p className="text-xs text-gray-500">
							{t(
								protocol === 'gemini'
									? 'imageGeminiHint'
									: protocol === 'volcengine'
									? 'imageVolcengineHint'
									: protocol === 'minimax'
									? 'imageMiniMaxHint'
									: 'imageGenerationsHint'
							)}
						</p>
					) : (
						<p className="text-xs text-gray-500">{t('imageEditsHint')}</p>
					)}
					{(protocol === 'openai' || protocol === 'minimax') && imageOperation === 'edits' ? (
						<div>
							<label className={labelClass} htmlFor="simulator-edit-files">
								{t('referenceImages')}
							</label>
							<FileInput
								id="simulator-edit-files"
								accept="image/png,image/jpeg,image/webp,image/*"
								multiple
								disabled={sending}
								onChange={(e) => {
									const list = e.target.files ? Array.from(e.target.files) : [];
									onEditFilesChange?.(list.slice(0, IMAGE_MAX_REFERENCE_COUNT));
								}}
							/>
							<p className="mt-1 text-xs text-gray-400">
								{t('referenceImagesHint', { max: IMAGE_MAX_REFERENCE_COUNT })}
								{editFiles.length > 0
									? ` · ${t('referenceImagesSelected', {
											count: editFiles.length,
									  })}`
									: ''}
							</p>
							{protocol === 'openai' && editFiles.length === 0 ? (
								<p className="mt-1 text-xs text-amber-700">{t('referenceImagesRequired')}</p>
							) : null}
							{(() => {
								if (editFiles.length === 0) return null;
								const validated = validateEditImageFiles(editFiles);
								if (validated.ok) return null;
								return <p className="mt-1 text-xs text-red-600">{validated.error}</p>;
							})()}
							{editFiles.length > 0 ? (
								<ul className="mt-1 text-xs text-gray-600 list-disc list-inside">
									{editFiles.map((f) => (
										<li key={`${f.name}-${f.size}-${f.lastModified}`}>
											{f.name} ({f.size} bytes)
										</li>
									))}
								</ul>
							) : null}
						</div>
					) : null}
				</>
			) : null}
			<div className="flex min-h-0 flex-1 flex-col gap-3">
				<RequestTargetUrl
					label={t('requestTargetUrl')}
					method={showAudioRealtime ? 'WebSocket' : displayWire?.method ?? 'POST'}
					url={displayWire?.url}
					emptyHint={t('requestTargetUrlEmpty')}
				/>
				{requestHeaders}
				<SimulatorBodyField
					bodyText={bodyText}
					bodyDirty={bodyDirty}
					bodyError={bodyError}
					sending={sending}
					inputBodyLabel={t('inspection.inputBody')}
					applyTemplateLabel={t('applyTemplate')}
					onBodyTextChange={onBodyTextChange}
					onApplyTemplate={onApplyTemplate}
				/>
				{actualRequest}
			</div>
		</section>
	);
}

function SimulatorBodyField({
	bodyText,
	bodyDirty,
	bodyError,
	sending,
	inputBodyLabel,
	applyTemplateLabel,
	onBodyTextChange,
	onApplyTemplate,
}: {
	bodyText: string;
	bodyDirty: boolean;
	bodyError: string | null;
	sending: boolean;
	inputBodyLabel: string;
	applyTemplateLabel: string;
	onBodyTextChange: (next: string) => void;
	onApplyTemplate: () => void;
}) {
	const editor = useJsonEditor(bodyText, 'object');
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<label htmlFor="simulator-json-body" className="text-xs font-medium text-gray-700">
					{inputBodyLabel}
				</label>
				<div className="flex items-center gap-1.5">
					<JsonFormatButton
						canFormat={editor.canFormat}
						disabled={sending}
						onFormat={() => {
							if (editor.formattedValue != null) onBodyTextChange(editor.formattedValue);
						}}
						className="h-7 px-2 text-xs"
					/>
					<button
						type="button"
						onClick={onApplyTemplate}
						disabled={!bodyDirty || sending}
						className="text-xs px-2.5 py-1.5 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
					>
						{applyTemplateLabel}
					</button>
				</div>
			</div>
			<JsonEditor
				id="simulator-json-body"
				value={bodyText}
				onValueChange={onBodyTextChange}
				expect="object"
				editorState={editor}
				hideError={Boolean(bodyError)}
				rows={12}
				disabled={sending}
				containerClassName="min-h-44 flex-[3]"
				textareaClassName="min-h-44 flex-1 resize-y text-xs xl:resize-none"
			/>
			{bodyError && (
				<p role="alert" className="max-h-24 shrink-0 overflow-auto text-xs leading-5 text-red-700">
					{bodyError}
				</p>
			)}
		</>
	);
}
