import type { StableRelease } from '@/lib/updates/types';

export function UpdateReleaseNotes({ release, label }: { release: StableRelease; label: string }) {
	if (!release.notes?.length) return release.url ?
		<a href={release.url} target="_blank" rel="noreferrer" className="text-sm underline">{label}</a> : null;
	return <details className="text-sm">
		<summary className="cursor-pointer underline">{label}</summary>
		<div className="mt-2 max-h-60 space-y-3 overflow-auto">
			{release.notes.map(({ to, description }) => <div key={to} className="space-y-1">
				<p className={to === release.version ? 'font-semibold' : 'font-medium text-gray-600'}>{to}</p>
				{description.split(/\n[ \t]*\n+/).filter(Boolean).map((paragraph, index) =>
					<p key={index} className="whitespace-pre-wrap break-words">{paragraph}</p>)}
			</div>)}
		</div>
	</details>;
}
