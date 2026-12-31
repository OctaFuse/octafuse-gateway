'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Field, Input, NativeSelect, PasswordInput } from '@/components/ui/controls';
import { useAdminPagePermissions } from '@/lib/admin-page-permissions';
import { useGatewayDateTime } from '@/lib/use-gateway-datetime';
import { hasStaticAuthorization, needsUpstreamAuthorization, UPSTREAM_OAUTH_CALLBACK, upstreamOAuthInput, type UpstreamOAuthInput } from '../mcp-upstream-oauth';
import type { ServerSummary } from '../mcp-types';
import { McpDialog } from './mcp-dialog';

type Props = {
	server: ServerSummary;
	busy: boolean;
	onAuthorize: () => void;
	onDisconnect: () => void;
};

export function McpUpstreamOAuth({ server, busy, onAuthorize, onDisconnect }: Props) {
	const t = useTranslations('mcp.upstreamOAuth');
	const canWrite = useAdminPagePermissions().includes('mcp.write');
	const { formatDateTime } = useGatewayDateTime();
	const auth = server.upstreamOAuth;
	if (!auth || auth.status === 'disconnected' || auth.status === 'required') return null;
	const hasAuthorization = hasStaticAuthorization(server);

	return (
		<section className="space-y-3 rounded-lg bg-gray-50 p-3" aria-label={t('title')}>
			<dl className="grid gap-4 text-xs sm:grid-cols-2">
				{auth.issuer && (
					<div>
						<dt className="text-gray-500">{t('issuer')}</dt>
						<dd className="mt-1 break-all font-mono">{auth.issuer}</dd>
					</div>
				)}
				{auth.scopes.length > 0 && (
					<div>
						<dt className="text-gray-500">{t('scopes')}</dt>
						<dd className="mt-1 break-all font-mono">{auth.scopes.join(' ')}</dd>
					</div>
				)}
				{auth.status === 'connected' && (
					<>
						<div>
							<dt className="text-gray-500">{t('refresh')}</dt>
							<dd className="mt-1">{t(auth.refreshable ? 'automatic' : 'manual')}</dd>
						</div>
						{auth.expiresAt != null && (
							<div>
								<dt className="text-gray-500">{t('expires')}</dt>
								<dd className="mt-1">{formatDateTime(new Date(auth.expiresAt).toISOString())}</dd>
							</div>
						)}
					</>
				)}
			</dl>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className="ui-field-hint min-w-0 flex-1 basis-64">{hasAuthorization ? t('removeHeader') : t('shared')}</p>
				{canWrite && (
					<div className="flex flex-wrap gap-2">
						<Button controlSize="compact" tone="danger" disabled={busy} onClick={onDisconnect}>
							{t('disconnect')}
						</Button>
						{!needsUpstreamAuthorization(auth) && (
							<Button controlSize="compact" disabled={busy || hasAuthorization} onClick={onAuthorize}>
								{t('reauthorize')}
							</Button>
						)}
					</div>
				)}
			</div>
		</section>
	);
}

export function McpAuthorizeDialog({
	server, busy, recommendedScopes, onAuthorize, onClose,
}: Pick<Props, 'server' | 'busy'> & {
	recommendedScopes?: string[];
	onAuthorize: (input: UpstreamOAuthInput) => void;
	onClose: () => void;
}) {
	const t = useTranslations('mcp.upstreamOAuth');
	const common = useTranslations('common');
	const mcp = useTranslations('mcp');
	const detected = server.upstreamOAuth?.status === 'required';
	const id = useId();
	const [registered, setRegistered] = useState(false);
	const [hasSecret, setHasSecret] = useState(false);
	const redirectUri = window.location.origin + UPSTREAM_OAUTH_CALLBACK;
	const initialScopes = recommendedScopes?.length
		? recommendedScopes.join(' ')
		: (server.upstreamOAuth?.scopes.join(' ') ?? '');
	return (
		<McpDialog
			title={`${t('title')} | ${server.name}`}
			subtitle={server.urlMasked}
			busy={busy}
			onClose={onClose}
			footer={
				<div className="flex flex-wrap justify-end gap-2">
					<Button disabled={busy} onClick={onClose}>{common('cancel')}</Button>
					<Button type="submit" form={id} tone="primary" disabled={busy}>
						{busy ? common('loading') : t('continue')}
					</Button>
				</div>
			}
		>
			<form
				id={id}
				method="post"
				autoComplete="off"
				className="ui-dialog-card space-y-4"
				onSubmit={(event) => {
					event.preventDefault();
					onAuthorize(upstreamOAuthInput(new FormData(event.currentTarget), redirectUri));
				}}
			>
				{detected && (
					<div>
						<h3 className="ui-section-title">{mcp('detect.required')}</h3>
						<p className="ui-field-hint">{mcp('detect.next')}</p>
					</div>
				)}
				<p className="rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-900">{t('shared')}</p>
				<Field htmlFor={id + '-scopes'} label={t('scopes')}>
					<Input
						id={id + '-scopes'}
						name="scopes"
						maxLength={2048}
						className="font-mono"
						defaultValue={initialScopes}
						spellCheck={false}
						aria-describedby={id + '-scope-hint'}
					/>
					<p id={id + '-scope-hint'} className="ui-field-hint">
						{recommendedScopes?.length ? mcp('presets.oauthRecommendedScopesHint') : t('scopeHint')}
					</p>
				</Field>
				<div className="border-t border-gray-100 pt-4">
					<label className="inline-flex items-center gap-2 text-sm font-medium">
						<Checkbox checked={registered} onChange={(event) => {
							setRegistered(event.target.checked);
							setHasSecret(false);
						}} />
						{t('registered')}
					</label>
					{registered ? (
						<div className="mt-3 space-y-4">
							<Field htmlFor={id + '-redirect'} label={t('redirectUri')}>
								<Input id={id + '-redirect'} className="font-mono" value={redirectUri} readOnly onFocus={(e) => e.target.select()} />
							</Field>
							<div className="grid gap-4 sm:grid-cols-2">
								<Field htmlFor={id + '-client'} label={t('clientId')}>
									<Input id={id + '-client'} name="clientId" maxLength={2048} className="font-mono" required pattern={'.*\\S.*'} />
								</Field>
								<Field htmlFor={id + '-secret'} label={t('clientSecret')}>
									<PasswordInput id={id + '-secret'} name="clientSecret" maxLength={4096} autoComplete="new-password"
										onChange={(event) => setHasSecret(!!event.target.value)}
										showLabel={mcp('showValues')} hideLabel={mcp('hide')} />
								</Field>
							</div>
							{hasSecret && (
								<Field htmlFor={id + '-method'} label={t('authMethod')}>
									<NativeSelect id={id + '-method'} name="tokenEndpointAuthMethod" defaultValue="">
										<option value="">{t('authMethodAuto')}</option>
										<option value="client_secret_basic">client_secret_basic</option>
										<option value="client_secret_post">client_secret_post</option>
									</NativeSelect>
								</Field>
							)}
						</div>
					) : <p className="ui-field-hint">{t('dynamic')}</p>}
				</div>
			</form>
		</McpDialog>
	);
}
