'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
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
import { IconButton } from '@/components/ui/controls';
import { STRATEGY_DIAGRAM_TARGETS as targets, type RouteStrategyDiagramKind } from './route-strategy-meta';
import styles from './route-strategy-diagram.module.css';

type Provider = (typeof targets)[number]['label'];
const users = [1, 2, 3];
const affinity = ['A', 'A', 'B'] as const;
const round = ['A', 'A', 'A', 'B'] as const;
const icons = {
	hash_affinity: FingerPrintIcon,
	weight_priority: QueueListIcon,
	weighted_random: ChartPieIcon,
	weighted_round_robin: ArrowPathIcon,
};

function providerAt(percent: number): Provider {
	let end = 0;
	for (const target of targets) {
		end += target.weightPct;
		if (percent < end) return target.label;
	}
	return targets[targets.length - 1].label;
}

function unavailableInPriorityDemo(step: number): number {
	// A goes offline on request 10, B follows on 12, and both recover next cycle.
	const request = (step % 12) + 1;
	if (request <= 9) return 0;
	return request <= 11 ? 1 : 2;
}

function allocateRequest(
	kind: RouteStrategyDiagramKind,
	step: number,
	draws: number[],
	counts: Record<Provider, number>
) {
	const user = step % users.length;
	const slot = step % round.length;
	const unavailable = kind === 'weight_priority' ? unavailableInPriorityDemo(step) : 0;
	const providers = kind === 'weighted_random' || kind === 'weight_priority' ? targets : targets.slice(0, 2);
	const selected = {
		hash_affinity: affinity[user],
		weight_priority: targets[unavailable].label,
		weighted_random: providerAt(draws[draws.length - 1]),
		weighted_round_robin: round[slot],
	}[kind];
	return {
		kind, step, user, slot, unavailable, selected, providers, draws,
		counts: { ...counts, [selected]: counts[selected] + 1 },
	};
}

function useExample(kind: RouteStrategyDiagramKind, playing: boolean) {
	// The initial frame represents one request, including with reduced motion.
	const [example, setExample] = useState(() => allocateRequest(kind, 0, [46], { A: 0, B: 0, C: 0 }));
	useEffect(() => {
		if (!playing) return;
		const timer = window.setInterval(() => {
			const draw = kind === 'weighted_random' ? Math.random() * 100 : null;
			setExample(({ step, draws, counts }) => allocateRequest(
				kind,
				step + 1,
				draw === null ? draws : [...draws.slice(-3), draw],
				counts
			));
		}, 1400);
		return () => window.clearInterval(timer);
	}, [kind, playing]);
	return example;
}

type Example = ReturnType<typeof useExample>;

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

function Decisions({ example }: { example: Example }) {
	const t = useTranslations('routes.strategy.diagram');
	const { kind, user, slot, step, selected, unavailable, draws } = example;
	if (kind === 'hash_affinity') {
		return (
			<div className={styles.mappings}>
				{affinity.map((name, index) => (
					<div key={index} data-current={user === index} data-provider={name}>
						{users[index]} <ArrowRightIcon /> {name}
					</div>
				))}
			</div>
		);
	}
	if (kind === 'weighted_round_robin') {
		return (
			<>
				<div className={styles.tiles}>
					{round.map((name, index) => (
						<span key={index} data-provider={name} data-current={slot === index}>{name}</span>
					))}
				</div>
				<span className={styles.note}>{t('round', { number: Math.floor(step / round.length) + 1 })}</span>
			</>
		);
	}
	if (kind === 'weighted_random') {
		return (
			<>
				<div className={styles.scale}>
					{targets.map(({ label, weightPct }) => (
						<span key={label} data-provider={label} style={{ width: `${weightPct}%` }} />
					))}
					<i style={{ left: `${draws[draws.length - 1]}%` }} />
				</div>
				<span className={styles.note}>{t('picks')}</span>
				<div className={styles.tiles}>
					{Array.from({ length: 4 }, (_, index) => {
						const draw = draws[draws.length - 4 + index];
						const name = draw == null ? undefined : providerAt(draw);
						return (
							<span key={index} data-provider={name} data-current={index === 3}>
								{name ?? '·'}
							</span>
						);
					})}
				</div>
			</>
		);
	}
	return (
		<div className={`${styles.tiles} ${styles.ranking}`}>
			{targets.map(({ label }, index) => (
				<span key={label} data-provider={label} data-current={selected === label} data-down={index < unavailable}>
					{label}
				</span>
			))}
		</div>
	);
}

function RequestFlow({ kind, playing }: { kind: RouteStrategyDiagramKind; playing: boolean }) {
	const t = useTranslations('routes.strategy');
	const example = useExample(kind, playing);
	const { step, user, selected, providers, unavailable, counts } = example;
	const Icon = icons[kind];
	const totals = providers.map(({ label }) =>
		t('diagram.requestCount', { provider: label, count: counts[label] })
	).join(', ');

	return (
		<div
			className={styles.flow}
			role="img"
			aria-label={`${t('diagram.user', { number: users[user] })} → ${t(`display.${kind}`)} → ${t('diagram.provider', { name: selected })} · ${totals}`}
			aria-live="off"
			data-provider={selected}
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
				<Decisions example={example} />
			</div>
			<Connections key={`out-${step}`} current={providers.findIndex(p => p.label === selected)} count={providers.length} />
			<div className={styles.nodes} data-column="providers">
				{providers.map(({ label, weightPct }, index) => {
					const status = index < unavailable ? 'unavailable' : selected === label ? 'selected' : 'standby';
					let detail = '';
					if (kind === 'weighted_random') detail = `${weightPct}%`;
					if (kind === 'weighted_round_robin') detail = t('diagram.weight', { value: round.filter(p => p === label).length });
					if (kind === 'weight_priority') {
						detail = status === 'unavailable' ? t('diagram.unavailable') : t('diagram.weight', { value: weightPct });
					}
					return (
						<div
							key={label}
							data-provider={label}
							data-status={status}
							title={kind === 'weight_priority' || status === 'selected' ? t(`diagram.${status}`) : undefined}
							className={styles.provider}
						>
							<ServerStackIcon />
							<span className={styles.identity}>
								<span>{t('diagram.provider', { name: label })}</span>
								{detail && <small>{detail}</small>}
							</span>
							<span className={styles.count} title={t('diagram.requestCount', { provider: label, count: counts[label] })}>
								<strong data-request-count>{counts[label]}</strong>
								{t('diagram.requestUnit')}
							</span>
						</div>
					);
				})}
			</div>
		</div>
	);
}

export function RouteStrategyDiagram({ kind }: { kind: RouteStrategyDiagramKind }) {
	const t = useTranslations('routes.strategy');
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

	const caption = t(`diagramCaption.${kind}`);
	const action = t(playing ? 'diagram.pause' : 'diagram.play');
	return (
		<div ref={frame} className={styles.frame} data-playing={playing && visible}>
			<div className="flex items-center gap-2">
				<span className="flex-1 font-medium text-gray-700">{caption}</span>
				<IconButton aria-label={action} title={action} onClick={() => setPlaying(!playing)}>
					{playing ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="h-4 w-4" />}
				</IconButton>
			</div>
			<RequestFlow key={kind} kind={kind} playing={playing && visible} />
		</div>
	);
}
