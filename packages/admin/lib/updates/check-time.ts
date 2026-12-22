const languageTimeZones: Record<string, string> = {
	en: 'UTC',
	zh: 'Asia/Shanghai',
	ja: 'Asia/Tokyo',
	ko: 'Asia/Seoul',
};

/** Format the same check instant again for the current UI language; never show a timezone suffix. */
export function formatUpdateCheckTime(raw: string, locale: string): string {
	const date = new Date(raw);
	if (!Number.isFinite(date.getTime())) return '—';
	const language = locale.toLowerCase().split('-')[0];
	return new Intl.DateTimeFormat(locale, {
		timeZone: languageTimeZones[language] ?? 'UTC',
		year: 'numeric', month: '2-digit', day: '2-digit',
		hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
	}).format(date);
}
