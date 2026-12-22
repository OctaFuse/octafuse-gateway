'use client';

import { NativeSelect } from '@/components/ui/controls';
import { useLocale, useTranslations } from 'next-intl';
import { MCP_REQUEST_LOG_PROVIDER_ID } from '@/lib/invoke-kind';
import { GATEWAY_TOOLS_PROVIDER_ID } from '@/lib/gateway-tools';
import { providerKindDisplayLabel, providerKindFilterKey, providerKindSnapshotLabels, type ProviderKindLabels } from '@/lib/provider-kind';
import type { GatewayProvider } from '@/lib/types';

type Kind = { key: string; label: string };
export type AnalyticsProviderOption = Pick<GatewayProvider, 'id' | 'name' | 'kind' | 'kind_labels'>;

export function analyticsServiceKind(id: string | null | undefined) {
  if (id === GATEWAY_TOOLS_PROVIDER_ID) return 'rest';
  if (id === MCP_REQUEST_LOG_PROVIDER_ID) return 'mcp';
  return null;
}

type ProviderGroup = { provider_id: string; service_name?: string | null };

export function providerGroupKey(row: ProviderGroup) {
  return JSON.stringify([row.provider_id, row.service_name ?? null]);
}

export function setProviderGroupFilter(params: URLSearchParams, row: ProviderGroup) {
  params.set('provider_id', row.provider_id);
  if (row.service_name != null) params.set('service_name', row.service_name);
}

/** Type is independent of account name, even when the two labels happen to match. */
export function useAnalyticsProviderKind(
  catalog: ReadonlyMap<string, AnalyticsProviderOption>,
  kindLabelsByKind?: Readonly<Record<string, ProviderKindLabels>>,
) {
  const locale = useLocale();
  const t = useTranslations('analytics.providerDimensions');
  const tNav = useTranslations('sidebar.nav');
  const tKind = useTranslations('providers.kind');
  return (providerId: string | null | undefined, snapshotKind?: string | null): Kind => {
    const service = analyticsServiceKind(providerId);
    if (service) return { key: service, label: tNav(service === 'rest' ? 'toolsConfig' : 'mcpServers') };
    const provider = providerId ? catalog.get(providerId) : undefined;
    if (provider) {
      return {
        key: `kind:${providerKindFilterKey(provider.kind)}`,
        label: providerKindDisplayLabel(provider, locale, tKind('custom')) || tKind('unclassified'),
      };
    }
    // Deleted provider: use the log's provider_kind snapshot when available; never infer kind from account name.
    if (snapshotKind != null) {
      return {
        key: `kind:${providerKindFilterKey(snapshotKind)}`,
        label:
          providerKindDisplayLabel(
            { kind: snapshotKind, kind_labels: providerKindSnapshotLabels(snapshotKind, kindLabelsByKind) },
            locale,
            tKind('custom'),
          ) || tKind('unclassified'),
      };
    }
    return { key: 'unknown', label: t('unknown') };
  };
}

export function AnalyticsProviderKindText({ label }: { label: string }) {
  return <span className="block max-w-[14rem] truncate" title={label}>{label}</span>;
}

export function AnalyticsProviderKindFilter({ value, onChange, kinds }: {
  value: string; onChange: (value: string) => void; kinds: Kind[];
}) {
  const t = useTranslations('analytics.providerDimensions');
  const tA = useTranslations('analytics.columns');
  const options = [...new Map(kinds.map(kind => [kind.key, kind])).values()];
  options.sort((a, b) => a.label.localeCompare(b.label));
  return <label className="flex items-center gap-2 text-sm text-gray-600">
    <span className="whitespace-nowrap">{tA('providerKind')}</span>
    <NativeSelect className="w-auto" aria-label={tA('providerKind')} value={value} onChange={event => onChange(event.target.value)}>
      <option value="">{t('all')}</option>
      {value && !options.some(option => option.key === value) && <option value={value}>{t('noMatchingKind')}</option>}
      {options.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
    </NativeSelect>
  </label>;
}
