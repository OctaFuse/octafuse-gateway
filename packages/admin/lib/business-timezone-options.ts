/**
 * IANA 时区选项（供 Gateway Config 下拉）；值须与 gateway `BUSINESS_TIMEZONE` 校验一致。
 * 若库中存了不在列表中的合法 IANA 名，UI 会追加一条对应 option。
 */
export const BUSINESS_TIMEZONE_VALUES = [
	'UTC',
	'Asia/Shanghai',
	'Asia/Hong_Kong',
	'Asia/Taipei',
	'Asia/Tokyo',
	'Asia/Seoul',
	'Asia/Singapore',
	'Asia/Dubai',
	'Europe/London',
	'Europe/Paris',
	'Europe/Berlin',
	'America/New_York',
	'America/Chicago',
	'America/Denver',
	'America/Los_Angeles',
	'America/Sao_Paulo',
	'Australia/Sydney',
	'Pacific/Auckland',
] as const;

export type TimezoneOptionTranslator = (
	key: 'timezones.UTC' | `timezones.${string}` | 'timezones.otherManual',
) => string;

export function getBusinessTimezoneOptions(
	t: TimezoneOptionTranslator,
): ReadonlyArray<{ value: string; label: string }> {
	return BUSINESS_TIMEZONE_VALUES.map((value) => ({
		value,
		label: t(`timezones.${value}` as `timezones.${string}`),
	}));
}

export const BUSINESS_TIMEZONE_KEY = 'BUSINESS_TIMEZONE';
