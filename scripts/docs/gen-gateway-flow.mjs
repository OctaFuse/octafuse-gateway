// Run with the local Admin dev server. Only the demo diagram and the example ledger are exported.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import postcss from 'postcss';

const root = resolve(import.meta.dirname, '../..');
const admin = resolve(root, 'packages/admin');
const origin = 'http://localhost:8789';
const css = postcss.parse(readFileSync(resolve(admin, 'components/layout/LoginShowcase.module.css'), 'utf8'));
const flow = css.nodes.find(rule => rule.selector === '.flow');
const cycle = parseFloat(flow.nodes.find(decl => decl.prop === '--cycle').value);
const iconLicense = readFileSync(resolve(root, 'node_modules/@heroicons/react/LICENSE'), 'utf8')
	.replace('Copyright (c) Tailwind Labs, Inc.', 'Copyright (c) Tailwind Labs, Inc.\nCopyright (c) 2023 LobeHub');
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Preserve the login screen's motion paths and timing. Prefix the selectors and animation
// names because the website also embeds the SVG inline.
function diagramStyles(classes) {
	const sheet = postcss.root();
	css.walkRules(rule => {
		if (rule.parent !== css || !classes.some(name => rule.selector.includes('.' + name))) return;
		const copy = rule.clone({ selector: rule.selectors.map(s => '.of-map ' + s).join(', ') });
		copy.walkDecls('animation', decl => { decl.value = 'of-map-' + decl.value; });
		sheet.append(copy);
	});
	css.walkAtRules('keyframes', rule => {
		if (sheet.toString().includes('of-map-' + rule.params + ' ')) sheet.append(rule.clone({ params: 'of-map-' + rule.params }));
	});
	return sheet.toString();
}

async function capture(page, lang) {
	await page.context().addCookies([{ url: origin, name: 'NEXT_LOCALE', value: lang }]);
	await page.goto(origin + '/dashboard', { waitUntil: 'domcontentloaded' });
	return page.locator('aside svg:has(#gateway-node)').evaluate(async svg => {
		const charge = svg.querySelector('[class$="__charge"]');
		const bill = svg.nextElementSibling;
		const last = bill.firstElementChild.querySelector('span:last-child');
		const animated = [...svg.querySelectorAll('[opacity="1"],[opacity="0"],path[opacity="0.65"],path[opacity="0.32"]')];
		const counts = [...svg.querySelectorAll('text[text-anchor="end"]')];
		if (!charge || !animated.length || counts.length !== 2) throw Error('Check LoginShowcase markup');
		// Keep the final settlement on screen for one cycle without starting another request.
		animated.push(charge, ...svg.querySelectorAll('[class$="__flash"],[class$="__ripple"]'));
		const snapshot = () => ({
			caller: last.textContent,
			counts: counts.map(el => el.textContent),
			lights: animated.map(el => el.getAttribute('opacity') ?? '1'),
			metrics: [...bill.querySelectorAll('strong')].map(el => ({
				label: el.previousElementSibling.textContent,
				value: el.getAttribute('aria-label'),
				delta: el.nextElementSibling?.textContent ?? '',
			})),
		});
		const frames = [snapshot()];
		do {
			const previous = last.textContent;
			charge.dispatchEvent(new AnimationEvent('animationiteration', { bubbles: true }));
			await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			if (previous === last.textContent || frames.length > 60) throw Error('Cannot read demo sequence');
			frames.push(snapshot());
		} while (last.textContent !== frames[0].caller);
		frames.at(-1).lights = animated.map(el => el.localName === 'path' ? '0.32' : '0');

		const classes = new Set();
		for (const el of svg.querySelectorAll('[class]')) {
			const name = el.getAttribute('class').split('__').pop();
			classes.add(name);
			el.setAttribute('class', name);
		}
		animated.forEach((el, i) => {
			// Route selection and moving pulses need separate CSS animations.
			if (el.hasAttribute('class')) {
				const group = document.createElementNS(svg.namespaceURI, 'g');
				el.replaceWith(group);
				group.setAttribute('opacity', el.getAttribute('opacity') ?? '1');
				el.removeAttribute('opacity');
				group.append(el);
				el = group;
			}
			el.setAttribute('class', 'lamp' + i);
		});
		counts.forEach((el, i) => {
			el.classList.add('ledger-values');
			el.replaceChildren(...frames.map((frame, j) => {
				const span = document.createElementNS(svg.namespaceURI, 'tspan');
				span.setAttribute('x', el.getAttribute('x'));
				span.setAttribute('class', 'frame f' + j);
				span.textContent = frame.counts[i];
				return span;
			}));
		});

		// SVGs loaded through <img> cannot fetch other files.
		for (const image of svg.querySelectorAll('image')) {
			const res = await fetch(image.getAttribute('href'));
			if (!res.ok) throw Error('Missing SVG ' + res.url);
			const icon = new DOMParser().parseFromString(await res.text(), 'image/svg+xml').documentElement;
			if (icon.localName !== 'svg' || icon.querySelector('script,foreignObject,image')) throw Error('Expected a local icon');
			icon.removeAttribute('style');
			icon.setAttribute('color', '#111827');
			for (const attr of image.attributes) if (attr.name !== 'href') icon.setAttribute(attr.name, attr.value);
			image.replaceWith(icon);
		}
		return { diagram: svg.innerHTML, frames, classes: [...classes] };
	});
}

function checkSettlements(frames) {
	// Compare integer counts and ten-thousandths of a dollar, including the last call.
	const units = value => Number(value.replace(/\D/g, ''));
	assert.ok(frames.length > 1, 'Missing demo calls');
	assert.equal(frames.at(-1).caller, frames[0].caller, 'Missing final settlement');
	for (let i = 1; i < frames.length; i++) {
		const previous = frames[i - 1].metrics;
		frames[i].metrics.forEach(({ label, value, delta }, j) => {
			assert.equal(units(value), units(previous[j].value) + units(delta), `Call ${i}: ${label}`);
		});
	}
}

function sequence(frames) {
	const period = cycle * frames.length;
	const rules = [`.of-map .ledger-values{animation:of-map-reset ${period}s ease-in-out infinite}
@keyframes of-map-reset{0%,100%{opacity:0}1.5%,98%{opacity:1}}
.of-map .frame{opacity:0;animation:of-map-frame ${period}s steps(1) infinite}
.of-map .f0{opacity:1}
@keyframes of-map-frame{0%{opacity:1}${100 / frames.length}%,100%{opacity:0}}`];
	frames.forEach((_, i) => rules.push(`.of-map .f${i}{animation-delay:${((i - frames.length) * cycle).toFixed(2)}s}`));
	frames[0].lights.forEach((_, i) => {
		const changes = frames.map((frame, j) => {
			if (j && frames[j - 1].lights[i] === frame.lights[i]) return '';
			return `${100 * j / frames.length}%{opacity:${frame.lights[i]}}`;
		});
		rules.push(`.of-map .lamp${i}{animation:of-map-light${i} ${period}s steps(1) infinite}
@keyframes of-map-light${i}{${changes.join('')}}`);
	});
	return rules.join('\n');
}

function bill(frames, t) {
	const text = (x, y, value, attrs = '') => `<text x="${x}" y="${y}" ${attrs}>${escape(value)}</text>`;
	const moneyX = [142, 340, 538];
	return `<g transform="translate(0 402)" font-size="16">
<rect x="44" y="0" width="592" height="196" rx="21" class="receipt" />
<path d="M72 18h10l6 6v13H72z M76 27h8m-8 5h6" fill="none" stroke="#427cf7" stroke-width="2" stroke-linejoin="round"/>
${text(98, 34, t.billing, 'font-weight="650" font-size="18"')}
${text(612, 34, t.demo, 'text-anchor="end" class="muted"')}
<rect x="64" y="50" width="552" height="40" rx="9" class="usage-bg"/>
${text(78, 76, t.tokens, 'class="muted"')}
${text(365, 76, t.toolCalls, 'class="muted"')}
<path d="M240 105v73m200 -73v73" stroke="#86a6cd" stroke-opacity=".4"/>
${moneyX.map((x, i) => text(x, 119, frames[0].metrics[i + 2].label, 'class="muted" text-anchor="middle"')).join('')}
<g class="ledger-values">
${frames.map(({ caller, metrics: m }, i) => `<g class="frame f${i}">
${text(377, 33, caller, 'class="muted" font-size="15" text-anchor="middle"')}
<g class="amounts" font-weight="600">
${text(193, 76, m[0].value, 'font-size="18"')}${text(276, 76, m[0].delta, 'class="delta"')}
${text(490, 76, m[1].value, 'font-size="18"')}${text(564, 76, m[1].delta, 'class="delta"')}
${moneyX.map((x, j) => text(x, 151, m[j + 2].value, `text-anchor="middle" font-size="26"${j === 2 ? ' class="charged"' : ''}`) + text(x, 178, m[j + 2].delta, 'class="delta" text-anchor="middle"')).join('')}
</g></g>`).join('\n')}
</g></g>`;
}

function render(lang, { diagram, frames, classes }) {
	const t = JSON.parse(readFileSync(resolve(admin, 'messages', lang + '.json'), 'utf8')).auth.showcase;
	const dark = '--sky:#0c172b;--card:#15253c;--ink:#f0f6ff;--muted:#b6c9e4;--strip:#213956;--delta:#60e7c6;--blue:#73bcff;--group:#162a46;--ray:.32;--wire:#365583;';
	return `<svg xmlns="http://www.w3.org/2000/svg" class="of-map" lang="${lang}" viewBox="0 0 728 638" width="728" height="638" role="img">
<!-- Generated by scripts/docs/gen-gateway-flow.mjs from LoginShowcase. Icons: LobeHub and Heroicons.
${iconLicense.trim()}
-->
<title>${escape(t.headline)} · ${escape(t.billing)}</title>
<desc>${escape(t.summary)} ${escape(t.demo)}</desc>
<style>
.of-map{--cycle:${cycle}s;--sky:#f2f7ff;--card:white;--ink:#133464;--muted:#465e80;--strip:#ebf3ff;--delta:#008168;--blue:#225de1;--group:white;font-family:system-ui,sans-serif;font-variant-numeric:tabular-nums;fill:var(--ink)}
@media(prefers-color-scheme:dark){:root.of-map{${dark}}}
html[data-theme="dark"] .of-map{${dark}}
.of-map .receipt{fill:var(--card);stroke:#7ba9ed66;filter:drop-shadow(0 6px 12px #28519a20)}
.of-map g[fill="url(#gateway-column)"]>path{opacity:var(--ray,1)}
.of-map path[stroke="#fff"][stroke-width="4"]{stroke:var(--wire,#fff)}
.of-map .usage-bg{fill:var(--strip)}
.of-map .charged{fill:var(--blue)}
.of-map .muted{fill:var(--muted)}
.of-map .delta{fill:var(--delta)}
.of-map rect[fill-opacity=".75"]{fill:var(--group)}
@media(prefers-color-scheme:dark){:root.of-map text:is([y="31"],[y="51"]){fill:#bde6ff}}
html[data-theme="dark"] .of-map text:is([y="31"],[y="51"]){fill:#bde6ff}
.of-map .amounts{animation:of-map-count var(--cycle) ease-out infinite}
@keyframes of-map-count{0%{opacity:.35;transform:translateY(5px)}17%,100%{opacity:1;transform:translateY(0)}}
${diagramStyles(classes)}
${sequence(frames)}
@media(prefers-reduced-motion:reduce){
  .of-map *{animation:none!important}
  .of-map .inbound,.of-map .outbound,.of-map .send,.of-map .receive,.of-map .charge,.of-map .orbit{display:none}
}
</style>
<defs>
<radialGradient id="of-sky"><stop stop-color="#61d8ff" stop-opacity=".22"/><stop offset="1" stop-color="#659bff" stop-opacity="0"/></radialGradient>
<pattern id="of-dots" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="10" cy="10" r="1" fill="#6699ea" opacity=".25"/></pattern>
</defs>
<rect width="728" height="638" rx="24" fill="var(--sky)"/>
<rect width="728" height="638" rx="24" fill="url(#of-sky)"/>
<rect width="728" height="638" rx="24" fill="url(#of-dots)"/>
<g transform="translate(24 15)">
<g fill="#111827">${diagram}</g>
${bill(frames, t)}
</g>
</svg>
`;
}

const browser = await chromium.launch({ channel: 'chrome' });
try {
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
	await page.route('**/*', route => {
		const url = new URL(route.request().url());
		if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
		if (url.pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: false } });
		return url.pathname.startsWith('/api/') ? route.abort() : route.continue();
	});
	for (const lang of ['zh', 'en', 'ja', 'ko']) {
		const snapshot = await capture(page, lang);
		checkSettlements(snapshot.frames);
		const asset = render(lang, snapshot);
		await page.evaluate(source => {
			const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
			if (!doc.querySelector('.inbound') || !doc.querySelector('.outbound') || !doc.querySelector('.charge')) {
				throw Error('Missing gateway motion path');
			}
			if (doc.querySelector('parsererror,script,foreignObject,image,[href]:not([href^="#"])')) {
				throw Error('Expected a standalone SVG');
			}
		}, asset);
		const file = resolve(root, 'docs/assets/brand/gateway-flow-' + lang + '.svg');
		writeFileSync(file, asset);
		console.log(lang, snapshot.frames.length - 1, 'calls,', Buffer.byteLength(asset), 'bytes');
	}
} finally {
	await browser.close();
}
