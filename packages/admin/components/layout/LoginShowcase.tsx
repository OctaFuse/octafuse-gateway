'use client';

import { memo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  ChatBubbleLeftRightIcon, CommandLineIcon, UserCircleIcon,
  DocumentTextIcon, MagnifyingGlassIcon, PauseIcon, PlayIcon,
} from '@heroicons/react/24/outline';
import openai from '@lobehub/icons-static-svg/icons/openai.svg';
import claude from '@lobehub/icons-static-svg/icons/claude-color.svg';
import gemini from '@lobehub/icons-static-svg/icons/gemini-color.svg';
import deepseek from '@lobehub/icons-static-svg/icons/deepseek-color.svg';
import mcp from '@lobehub/icons-static-svg/icons/mcp.svg';
import BrandMark from '@/components/brand-mark';
import styles from './LoginShowcase.module.css';

const agents = { coding: CommandLineIcon, chat: ChatBubbleLeftRightIcon };
const accounts = { crm: 'U-1024', erp: 'U-2048' };
type Caller = keyof typeof agents | keyof typeof accounts;

const models = { openai, claude, gemini, deepseek };
const tools = { search: null, mcp };
type Source = keyof typeof models | keyof typeof tools;

// Public demo only. Money is stored in ten-thousandths of USD.
const calls = [
  { source: 'openai', client: 'crm', tokens: 1842, standard: 92, metered: 55, charged: 74 },
  { source: 'search', client: 'coding', tokens: 0, standard: 50, metered: 30, charged: 45 },
  { source: 'claude', client: 'erp', tokens: 3216, standard: 181, metered: 120, charged: 163 },
  { source: 'mcp', client: 'crm', tokens: 0, standard: 100, metered: 80, charged: 120 },
  { source: 'gemini', client: 'chat', tokens: 2140, standard: 48, metered: 28, charged: 38 },
  { source: 'deepseek', client: 'erp', tokens: 956, standard: 15, metered: 8, charged: 12 },
  { source: 'mcp', client: 'coding', tokens: 0, standard: 100, metered: 80, charged: 120 },
  { source: 'openai', client: 'crm', tokens: 1236, standard: 62, metered: 37, charged: 49 },
  { source: 'search', client: 'erp', tokens: 0, standard: 50, metered: 30, charged: 45 },
  { source: 'gemini', client: 'crm', tokens: 1724, standard: 39, metered: 23, charged: 31 },
] as const;

const initialLedger = {
  step: 0, tokens: 128450, toolCalls: 18, standard: 5892, metered: 3519, charged: 4836,
  requests: { crm: 26, erp: 19 },
};

function credit(ledger: typeof initialLedger) {
  const call = calls[ledger.step];
  return {
    step: (ledger.step + 1) % calls.length,
    tokens: ledger.tokens + call.tokens,
    toolCalls: ledger.toolCalls + Number(call.source in tools),
    standard: ledger.standard + call.standard,
    metered: ledger.metered + call.metered,
    charged: ledger.charged + call.charged,
    requests: {
      crm: ledger.requests.crm + Number(call.client === 'crm'),
      erp: ledger.requests.erp + Number(call.client === 'erp'),
    },
  };
}

function Sources({ active }: { active: Source }) {
  const t = useTranslations('auth.showcase');
  const groups = [
    { title: t('models'), items: models, y: 12, height: 198, color: '#326bea', path: 'M153 109 C211 109 203 173 268 173' },
    { title: t('tools'), items: tools, y: 228, height: 151, color: '#008c80', path: 'M153 303 C211 303 203 226 268 226' },
  ];
  return groups.map(({ title, items, y, height, color, path }) => (
    <g key={y}>
      <Connection path={path} color={color} active={active in items} />
      <g transform={`translate(6 ${y})`} textAnchor="middle">
        <rect width="150" height={height} rx="22" fill="#fff" fillOpacity=".75" stroke={color} strokeOpacity=".25" />
        <text x="75" y="31" fontWeight="600" fontSize="17" fill={color}>{title}</text>
        {Object.entries(items).map(([name, logo], i) => (
          <g key={name} transform={`translate(${42 + (i % 2) * 66} ${79 + Math.floor(i / 2) * 66})`}>
            <g opacity={active === name ? 1 : 0}>
              <rect x="-29" y="-29" width="58" height="58" rx="16" fill={color} className={styles.receive} />
            </g>
            <use href="#gateway-node" className={styles.tile} transform="scale(.85)" />
            {logo ? (
              <image href={typeof logo === 'string' ? logo : logo.src} x="-15" y="-15" width="30" height="30" />
            ) : (
              <MagnifyingGlassIcon x="-15" y="-15" width="30" height="30" color={color} strokeWidth={2} />
            )}
            {items === tools && <text y="51" fontSize="15" fontWeight="500" fill="#12665f">
              {name === 'search' ? t('search') : t('mcp')}
            </text>}
          </g>
        ))}
      </g>
    </g>
  ));
}

function Callers({ active, requests }: { active: Caller; requests: typeof initialLedger.requests }) {
  const t = useTranslations('auth.showcase');
  const countFormat = new Intl.NumberFormat(useLocale(), { notation: 'compact', maximumFractionDigits: 0 });
  return (
    <g textAnchor="middle">
      <Connection path="M153 88 C211 88 203 173 268 173" color="#7551de" active={active in agents} fromCaller />
      <Connection path="M153 282 C211 282 203 226 268 226" color="#2262cc" active={active in accounts} fromCaller />
      <g transform="translate(524 12)">
        <rect width="150" height="151" rx="22" fill="#fff" fillOpacity=".75" stroke="#7551de" strokeOpacity=".25" />
        <text x="75" y="31" fontSize="17" fontWeight="600" fill="#6540c9">{t('agents')}</text>
        {Object.entries(agents).map(([name, Icon], i) => (
          <g key={name} transform={`translate(${42 + i * 66} 79)`}>
            <g opacity={active === name ? 1 : 0}>
              <rect x="-29" y="-29" width="58" height="58" rx="16" fill="#8854ee" className={styles.send} />
            </g>
            <use href="#gateway-node" className={styles.tile} transform="scale(.85)" />
            <Icon x="-15" y="-15" width="30" height="30" color="#6940ce" strokeWidth={1.8} />
            <text y="51" fontSize="15" fontWeight="500" fill="#594197">{t(name)}</text>
          </g>
        ))}
      </g>
      <g transform="translate(524 181)">
        <rect width="150" height="198" rx="22" fill="#fff" fillOpacity=".75" stroke="#2262cc" strokeOpacity=".25" />
        <text x="75" y="31" fontSize="17" fontWeight="600" fill="#255bad">{t('systems')}</text>
        {(['crm', 'erp'] as const).map((name, i) => (
          <g key={name} transform={`translate(75 ${78 + i * 69})`}>
            <g opacity={active === name ? 1 : 0}>
              <rect x="-63" y="-30" width="126" height="60" rx="13" fill="#4194f9" className={styles.send} />
            </g>
            <rect x="-61" y="-29" width="122" height="58" rx="12" fill="#fff" className={styles.tile} />
            <text x="-51" y="-6" textAnchor="start" fontSize="16" fontWeight="600" fill="#163668">{t(name)}</text>
            <text x="51" y="-6" textAnchor="end" fontSize="14" fill="#245bc7">{t('requests', { count: countFormat.format(requests[name]) })}</text>
            <UserCircleIcon x="-49" y="2" width="19" height="19" color="#526989" />
            <text x="-24" y="17" textAnchor="start" fontSize="15" fill="#435b7c">{accounts[name]}</text>
          </g>
        ))}
      </g>
    </g>
  );
}

function Connection({ path, color, active, fromCaller = false }: {
  path: string; color: string; active: boolean; fromCaller?: boolean;
}) {
  return (
    <g transform={fromCaller ? 'translate(680 0) scale(-1 1)' : undefined} fill="none" strokeLinecap="round" color={color}>
      <path d={path} stroke="#fff" strokeWidth="4" />
      <path d={path} stroke="currentColor" opacity={active ? .65 : .32} strokeWidth="1.6" />
      <g opacity={active ? 1 : 0} className={fromCaller ? styles.inbound : styles.outbound}>
        <path d={path} pathLength="100" stroke="currentColor" strokeOpacity=".22" strokeWidth="14" strokeDasharray="17 183" />
        <path d={path} pathLength="100" stroke="currentColor" strokeWidth="3" strokeDasharray="19 181" />
        <path d={path} pathLength="100" stroke="white" strokeWidth="1.4" strokeDasharray="15 185" />
        <path d={path} pathLength="100" stroke="currentColor" strokeWidth="10" strokeDasharray="0.1 199.9" />
        <path d={path} pathLength="100" stroke="white" strokeWidth="5" strokeDasharray="0.1 199.9" />
      </g>
    </g>
  );
}

function Orbits() {
  return (
    <g transform="translate(340 185)">
      <circle r="184" fill="url(#gateway-halo)" />
      {[-27, 27].map(angle => (
        <g key={angle} transform={`rotate(${angle})`} fill="none" stroke={angle < 0 ? '#6698ff' : '#8d78fa'}>
          <ellipse rx="170" ry="91" opacity=".24" />
          <ellipse rx="170" ry="91" pathLength="100" strokeDasharray="7 93" className={styles.orbit} />
        </g>
      ))}
      <g fill="url(#gateway-column)">
        <path d="M-100 -24 L-122 -168 H122 L100 -24 L0 34Z" />
        {[-68, -43, -23, 16, 36, 62].map((x, i) => (
          <rect key={x} x={x} y="-80" width="2" height="44" rx="1" className={styles.streak} style={{ animationDelay: -i * .47 + 's' }} />
        ))}
      </g>
    </g>
  );
}

function Gateway() {
  return (
    <g transform="translate(340 162)">
      <defs>
        <linearGradient id="gateway-lid" x2=".35" y2="1">
          <stop stopColor="#fff" /><stop offset=".5" stopColor="#f6fbff" /><stop offset="1" stopColor="#cde4ff" />
        </linearGradient>
        <linearGradient id="gateway-glass">
          <stop stopColor="#a2ccff" /><stop offset=".05" stopColor="#e5f5ff" /><stop offset=".46" stopColor="#91c0ff" />
          <stop offset=".5" stopColor="#d6f6ff" /><stop offset=".54" stopColor="#74aaff" />
          <stop offset=".95" stopColor="#528ff9" /><stop offset="1" stopColor="#bde9ff" />
        </linearGradient>
        <linearGradient id="gateway-core">
          <stop stopColor="#2965f8" /><stop offset=".25" stopColor="#51cdff" /><stop offset=".5" stopColor="#1d74ff" />
          <stop offset=".65" stopColor="#2445ea" /><stop offset="1" stopColor="#469cff" />
        </linearGradient>
        <path id="gateway-face" d="M-100 0 Q-100 -6 -90 -11 L-17 -52 Q0 -61 17 -52 L90 -11 Q110 0 90 11 L17 52 Q0 61 -17 52 L-90 11 Q-100 6 -100 0Z" />
        <path id="gateway-edge" d="M-100 0 V15 Q-100 21 -90 26 L-17 67 Q0 76 17 67 L90 26 Q100 21 100 15 V0Z" />
      </defs>
      <g fill="none" stroke="#77acff" transform="translate(0 52)">
        <use href="#gateway-face" transform="scale(1.32)" opacity=".45" />
        <use href="#gateway-face" transform="scale(1.55)" opacity=".3" strokeDasharray="2 4" />
        <use href="#gateway-face" className={styles.ripple} />
      </g>
      <g transform="translate(0 64)" className={styles.shadow}>
        <use href="#gateway-edge" fill="url(#gateway-glass)" stroke="#82affc" />
        <use href="#gateway-face" fill="url(#gateway-lid)" stroke="white" strokeWidth="2" />
      </g>
      <g transform="translate(0 32)">
        <use href="#gateway-edge" fill="url(#gateway-core)" />
        <use href="#gateway-face" fill="#2e80ff" stroke="#82eaff" strokeWidth="3" />
        <use href="#gateway-face" fill="none" stroke="white" />
        <use href="#gateway-face" fill="none" stroke="#e6ffff" strokeWidth="5" className={styles.flash} />
        <path d="M-81 24 l24 13" stroke="#b7fbff" strokeWidth="3" strokeLinecap="round" />
        <g fill="#c5ffff">
          <circle cx="68" cy="31" r="2" /><circle cx="76" cy="26.5" r="2" /><circle cx="84" cy="22" r="2" />
        </g>
      </g>
      <g className={styles.lid}>
        <use href="#gateway-edge" fill="url(#gateway-glass)" stroke="#b1daff" />
        <use href="#gateway-face" fill="url(#gateway-lid)" stroke="white" strokeWidth="3" />
        <use href="#gateway-face" fill="none" stroke="#cfdef8" transform="scale(.94)" />
        <image href="/brand/octafuse-symbol.svg" x="-58" y="-58" width="116" height="116" transform="scale(1 .63)" />
      </g>
    </g>
  );
}

function RollingValue({ previous, current }: { previous: string; current: string }) {
  const before = previous.padStart(current.length);
  return (
    <strong className={styles.total} aria-label={current}>
      {Array.from(current, (digit, i) => (
        <span key={i} aria-hidden="true">
          {digit === before[i] ? digit : (
            <span key={current} className={styles.roll}><span>{before[i]}</span><span>{digit}</span></span>
          )}
        </span>
      ))}
    </strong>
  );
}

function Billing({ ledger }: { ledger: typeof initialLedger }) {
  const t = useTranslations('auth.showcase');
  const locale = useLocale();
  const last = calls[(ledger.step + calls.length - 1) % calls.length];
  const caller = last.client === 'crm' || last.client === 'erp'
    ? t('account', { system: t(last.client), id: accounts[last.client] })
    : t('agentName', { name: t(last.client) });
  const formatCount = (count: number) => count.toLocaleString(locale);
  const usd = (units: number) => '$' + (units / 10000).toFixed(4);

  function metric(key: Exclude<keyof typeof ledger, 'step' | 'requests'>) {
    const delta = key === 'toolCalls' ? Number(last.source in tools) : last[key];
    const format = key === 'tokens' || key === 'toolCalls' ? formatCount : usd;
    return (
      <div>
        <span>{t(key)}</span>
        <RollingValue previous={format(ledger[key] - delta)} current={format(ledger[key])} />
        {delta > 0 && <small className={styles.delta}>+{format(delta)}</small>}
      </div>
    );
  }

  return (
    <div className={styles.billing}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          <DocumentTextIcon className="h-[18px] w-[18px] text-blue-600" />
          <span>{t('billing')}</span>
          <span className="ml-1 border-l border-blue-100 pl-2.5 text-xs font-medium text-[#536480]">
            {t('lastCall', { caller, source: t(last.source) })}
          </span>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-[#536480]">
          <span className={styles.status} />{t('demo')}
        </span>
      </div>
      <div className={styles.usage}>
        {metric('tokens')}
        {metric('toolCalls')}
      </div>
      <div className={styles.metrics}>
        {metric('standard')}
        {metric('metered')}
        {metric('charged')}
      </div>
    </div>
  );
}

function GatewayFlow() {
  const [ledger, setLedger] = useState(initialLedger);
  const call = calls[ledger.step];
  // The pulse reaching the ledger is the only clock. Pausing CSS also stops the counter.
  const settle = () => setLedger(credit);
  return (
    <div className={styles.flow} aria-hidden="true">
      <svg viewBox="0 0 680 398" className="w-full">
        <defs>
          <radialGradient id="gateway-halo">
            <stop stopColor="#00cfff" stopOpacity=".55" />
            <stop offset=".58" stopColor="#53acff" stopOpacity=".3" />
            <stop offset="1" stopColor="#a2beff" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="gateway-column" x2="0" y2="1">
            <stop stopColor="#fff" stopOpacity="0" /><stop offset="1" stopColor="#fff" stopOpacity=".95" />
          </linearGradient>
          <linearGradient id="gateway-tile" x2="0" y2="1">
            <stop stopColor="#fff" /><stop offset="1" stopColor="#f7faff" />
          </linearGradient>
          <path id="gateway-spark" d="M0 -8 Q1 -1 7 0 Q1 1 0 8 Q-1 1 -7 0 Q-1 -1 0 -8" />
          <rect id="gateway-node" x="-30" y="-30" width="60" height="60" rx="17" fill="url(#gateway-tile)" stroke="#fff" strokeWidth="2" />
        </defs>
        <Orbits />
        <Sources active={call.source} />
        <Callers active={call.client} requests={ledger.requests} />
        <path d="M340 285 V398" stroke="#6fafff" strokeWidth="2" />
        <g className={styles.charge} onAnimationIteration={settle}>
          <path d="M340 -38 V0" stroke="#1598ff" strokeOpacity=".24" strokeWidth="12" strokeLinecap="round" />
          <path d="M340 -38 V0" stroke="#009dff" strokeWidth="4" />
          <circle cx="340" r="6" fill="white" stroke="#009dff" strokeWidth="3" />
        </g>
        <g fill="#579cff">
          <use href="#gateway-spark" x="261" y="99" />
          <use href="#gateway-spark" x="410" y="74" />
          <use href="#gateway-spark" transform="translate(426 88) scale(.55)" />
          <use href="#gateway-spark" transform="translate(245 324) scale(.65)" />
          <use href="#gateway-spark" transform="translate(438 326) scale(.8)" />
        </g>
        <Gateway />
      </svg>
      <Billing ledger={ledger} />
    </div>
  );
}

export default memo(function LoginShowcase() {
  const t = useTranslations('auth.showcase');
  const brand = useTranslations('brand');
  const [paused, setPaused] = useState(false);
  const ToggleIcon = paused ? PlayIcon : PauseIcon;
  const label = paused ? t('play') : t('pause');
  return (
    <aside className={`${styles.panel} hidden flex-col lg:flex`} data-paused={paused}>
      <div className="flex h-[clamp(3.25rem,calc(15dvh-2.5rem),6rem)] items-center gap-2 px-9 text-xl font-semibold tracking-tight">
        <BrandMark className="h-10 w-10" />
        {brand('product')}
      </div>
      <div className="my-auto text-center">
        <GatewayFlow />
        <div className="mt-7 px-8">
          <h2 className="text-balance text-[clamp(1.4rem,1.95vw,2rem)] font-semibold leading-tight tracking-tight text-gray-950">{t('headline')}</h2>
          <p className="mt-3 text-balance text-sm leading-6 text-[#536480] xl:text-[15px]">{t('summary')}</p>
        </div>
      </div>
      <div className="flex h-[clamp(3.25rem,calc(15dvh-2.5rem),6rem)] items-center px-10">
        <button type="button" className="ui-focus rounded-full border border-blue-100 bg-white/70 p-2 text-gray-600 hover:bg-white motion-reduce:hidden"
          aria-label={label} title={label} onClick={() => setPaused(!paused)}>
          <ToggleIcon className="h-4 w-4" strokeWidth={2} />
        </button>
      </div>
    </aside>
  );
});
