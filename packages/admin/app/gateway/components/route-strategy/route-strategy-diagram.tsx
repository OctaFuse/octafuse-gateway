'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import {
	ArrowPathIcon,
	ArrowRightIcon,
	ChartPieIcon,
	FingerPrintIcon,
	QueueListIcon,
	ServerStackIcon,
	UserIcon,
} from '@heroicons/react/24/outline';
import { PauseIcon, PlayIcon } from '@heroicons/react/20/solid';
import { Button, IconButton } from '@/components/ui/controls';
import type { RouteStrategyDiagramKind } from './route-strategy-meta';
import {
	buildStrategyPreview, previewRequest, previewUsers as users, type StrategyPreview, type TierPreview,
} from './route-strategy-preview';
import styles from './route-strategy-diagram.module.css';

const icons = {
	hash_affinity: FingerPrintIcon,
	weight_priority: QueueListIcon,
	weighted_random: ChartPieIcon,
	weighted_round_robin: ArrowPathIcon,
};

function marker(index: number) {
	return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

function nextExample(plan: StrategyPreview, step: number, draw: number, counts: number[], picks: number[]) {
	const request = previewRequest(plan, step, draw);
	const next = [...counts];
	next[request.selected]++;
	return { ...request, counts: next, picks: [...picks.slice(-3), request.selected] };
}

function useExample(plan: StrategyPreview, playing: boolean) {
	const [example, setExample] = useState(() => nextExample(
		plan, 0, plan.configured && plan.kind === 'weighted_random' ? Math.random() : 0.46,
		plan.providers.map(() => 0), [],
	));
	useEffect(() => {
		if (!playing) return;
		const timer = window.setInterval(() => {
			const draw = plan.kind === 'weighted_random' ? Math.random() : 0;
			setExample(({ step, counts, picks }) => nextExample(plan, step + 1, draw, counts, picks));
		}, 1400);
		return () => window.clearInterval(timer);
	}, [plan, playing]);

	const finishRound = () => setExample(({ step }) => {
		const cycles = Math.floor((step + 1) / plan.total) + 1;
		return {
			...previewRequest(plan, cycles * plan.total - 1, 0),
			counts: plan.providers.map(provider => cycles * provider.weight),
			picks: [],
		};
	});
	return { example, finishRound };
}

type Example = ReturnType<typeof useExample>['example'];

function Connections({ count, current, incoming = false }: {
	count: number;
	current: number;
	incoming?: boolean;
}) {
	const paths = Array.from({ length: count }, (_, index) => {
		// Match the centers of the equally sized user and provider rows.
		const y = (index + 0.5) * 100 / count;
		const from = incoming ? y : 50;
		const to = incoming ? 50 : y;
		return `M0 ${from} C48 ${from} 52 ${to} 100 ${to}`;
	});
	return (
		<svg className={styles.links} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
			{paths.map((d, index) => index !== current && <path key={d} d={d} vectorEffect="non-scaling-stroke" />)}
			<g data-current="true">
				<path d={paths[current]} vectorEffect="non-scaling-stroke" />
				<path d={paths[current]} pathLength={100} className={incoming ? styles.inbound : styles.outbound} />
			</g>
		</svg>
	);
}

function Decisions({ plan, example }: { plan: StrategyPreview; example: Example }) {
	const t = useTranslations('routes.strategy.diagram');
	const { kind, providers, total } = plan;
	const { user, slot, step, selected, unavailable, picks, draw } = example;

	if (kind === 'hash_affinity') {
		return (
			<div className={styles.mappings}>
				{plan.affinity.map((index, i) => (
					<div key={i} data-current={user === i} data-tone={index % 6}>
						{users[i]} <ArrowRightIcon /> {marker(index)}
					</div>
				))}
			</div>
		);
	}

	if (kind === 'weighted_round_robin') {
		return (
			<>
				{total <= 4 ? (
					<div className={styles.tiles}>
						{Array.from({ length: total }, (_, i) => {
							const index = plan.providerAt(i);
							return <span key={i} data-tone={index % 6} data-current={slot === i}>{marker(index)}</span>;
						})}
					</div>
				) : (
					<span className={styles.position}>{slot + 1} / {total}</span>
				)}
				<span className={styles.note}>{t('round', { number: Math.floor(step / total) + 1 })}</span>
			</>
		);
	}

	if (kind === 'weighted_random') {
		return (
			<>
				<div className={styles.scale}>
					{providers.map(({ providerId, weight }, index) => (
						<span key={providerId} data-tone={index % 6} style={{ width: `${weight / total * 100}%` }} />
					))}
					<i style={{ left: `${draw * 100}%` }} />
				</div>
				<span className={styles.note}>{t('picks')}</span>
				<div className={styles.tiles}>
					{Array.from({ length: 4 }, (_, i) => {
						const index = picks[picks.length - 4 + i];
						return index == null ? <span key={i}>·</span> : (
							<span key={i} data-tone={index % 6} data-current={i === 3}>{marker(index)}</span>
						);
					})}
				</div>
			</>
		);
	}

	return (
		<div className={`${styles.tiles} ${styles.ranking}`} data-wrap={providers.length > 3 || undefined}>
			{plan.ranking.map((index, rank) => (
				<span key={index} data-tone={index % 6} data-current={selected === index} data-down={rank < unavailable}>
					{marker(index)}
				</span>
			))}
		</div>
	);
}

type FlowProps = {
	plan: StrategyPreview;
	playing: boolean;
	visible: boolean;
	setPlaying: (playing: boolean) => void;
};

function RequestFlow({ plan, playing, visible, setPlaying }: FlowProps) {
	const t = useTranslations('routes.strategy');
	const format = useFormatter();
	const { providers, kind, configured } = plan;
	const { example, finishRound } = useExample(plan, playing && visible);
	const { step, user, selected, unavailable, counts } = example;
	const Icon = icons[kind];
	const rows = providers.map(({ providerId, name, weight, weights }, index) => {
		const status = index < unavailable ? 'unavailable' : selected === index ? 'selected' : 'standby';
		const label = configured ? name : t('diagram.provider', { name });
		const countLabel = t('diagram.requestCount', { provider: name, count: counts[index] });
		const weightLabel = t('diagram.weight', { value: weights.join(' / ') });
		let detail = kind === 'hash_affinity' && !configured ? '' : weightLabel;
		if (kind === 'weighted_random') {
			const share = format.number(weight / plan.total, { style: 'percent', maximumSignificantDigits: 3 });
			detail = configured ? `${weightLabel} · ${share}` : share;
		}
		if (status === 'unavailable') detail = t('diagram.unavailable');
		return { providerId, status, label, countLabel, detail };
	});
	const totals = rows.map(({ countLabel, detail }) => detail ? `${countLabel} · ${detail}` : countLabel).join(', ');
	const caption = providers.length === 1 ? t('diagram.singleProvider')
		: configured && kind === 'weighted_round_robin' ? t('diagram.tierRoundRobin')
		: t(`diagramCaption.${kind}`);
	const action = t(playing ? 'diagram.pause' : 'diagram.play');
	const roundComplete = example.slot === plan.total - 1;

	return (
		<>
			<div className="flex flex-wrap items-center gap-2">
				<span className="flex-1 basis-24 font-medium text-gray-700">{caption}</span>
				{configured && kind === 'weighted_round_robin' && plan.total > 4 && providers.length > 1 && (
					<Button
						controlSize="dense"
						title={t(roundComplete ? 'diagram.nextRoundHint' : 'diagram.finishRoundHint')}
						onClick={() => {
							setPlaying(false);
							finishRound();
						}}
					>
						{t(roundComplete ? 'diagram.nextRound' : 'diagram.finishRound')}
					</Button>
				)}
				<IconButton aria-label={action} title={action} onClick={() => setPlaying(!playing)}>
					{playing ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="h-4 w-4" />}
				</IconButton>
			</div>
			<div
				className={styles.flow}
				role="img"
				aria-label={`${t('diagram.user', { number: users[user] })} → ${t(`display.${kind}`)} → ${rows[selected].label} · ${totals}`}
				aria-live="off"
				data-provider={providers[selected].providerId}
				data-tone={selected % 6}
				data-tier={configured || undefined}
				style={{ '--providers': providers.length } as CSSProperties}
			>
				<div className={styles.nodes} data-column="users" title={t('diagram.request')}>
					{users.map((number, index) => (
						<div key={number} data-user={number} data-current={user === index} className={styles.user}>
							<UserIcon />
							<span>
								{t('diagram.user', { number })}
								{user === index && <small>{t('diagram.requestNumber', { number: step + 1 })}</small>}
							</span>
						</div>
					))}
				</div>
				<Connections key={`in-${step}`} current={user} count={users.length} incoming />
				<div className={styles.router} data-column="strategy">
					<Icon className={styles.symbol} />
					<span className="font-semibold">{t(`display.${kind}`)}</span>
					<Decisions plan={plan} example={example} />
				</div>
				<Connections key={`out-${step}`} current={selected} count={providers.length} />
				<div className={styles.nodes} data-column="providers">
					{rows.map(({ providerId, status, label, countLabel, detail }, index) => (
						<div
							key={providerId}
							data-provider={providerId}
							data-tone={index % 6}
							data-status={status}
							title={configured ? `${label} · ${detail}` : t(`diagram.${status}`)}
							className={styles.provider}
						>
							{configured ? <span className={styles.marker}>{marker(index)}</span> : <ServerStackIcon />}
							<span className={styles.identity}>
								<span>{label}</span>
								{detail && <small>{detail}</small>}
							</span>
							<span className={styles.count} title={countLabel}>
								<strong data-request-count>{counts[index]}</strong>
								{t('diagram.requestUnit')}
							</span>
						</div>
					))}
				</div>
			</div>
		</>
	);
}

export function RouteStrategyDiagram({ kind, tier }: { kind: RouteStrategyDiagramKind; tier?: TierPreview }) {
	const t = useTranslations('routes.strategy');
	const plan = useMemo(() => buildStrategyPreview(kind, tier), [kind, tier]);
	const frame = useRef<HTMLDivElement>(null);
	const [visible, setVisible] = useState(false);
	const [playing, setPlaying] = useState(false);

	useEffect(() => {
		const media = window.matchMedia('(prefers-reduced-motion: reduce)');
		const sync = () => setPlaying(!media.matches);
		sync();
		media.addEventListener('change', sync);
		// Other config panels stay mounted when hidden.
		const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
		observer.observe(frame.current!);
		return () => {
			observer.disconnect();
			media.removeEventListener('change', sync);
		};
	}, []);

	return (
		<div ref={frame} className={styles.frame} data-playing={playing && visible}>
			{plan ? (
				<RequestFlow
					key={JSON.stringify([kind, tier])}
					plan={plan}
					playing={playing}
					visible={visible}
					setPlaying={setPlaying}
				/>
			) : (
				<p className="px-3 py-8 text-center leading-5 text-gray-500">{t('diagram.emptyTier')}</p>
			)}
		</div>
	);
}
