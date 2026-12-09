/**
 * 破甲策略导入导出：外部文件格式（.md / .txt / .json）与内部 JSON 载荷互转。
 *
 * 外部格式（可读、可手编）：
 *
 *     # 策略源: persona-01
 *     name: 海鸥3.0
 *     version: v1.0.0
 *     sourceHash: abc123
 *     injectMode: on_demand
 *     slimEnabled: true
 *     slimMaxChars: 8000
 *
 *     <正文……任意多行，原样保留>
 *
 *     # 策略源: persona-02
 *     ……
 *
 *     # 绑定
 *     key: <clientKeyHash 或 __global__>  model: <actualModelId>  source: <strategySourceId>  mode: replace  default: false
 *
 * 解析规则：
 * - `# 策略源: <id>` 开启一个源块；块内 `key: value` 为元数据，空行后剩余全部为正文
 * - `# 绑定` 开启绑定区，每行一条 `key=... model=... source=... [mode=...] [default=...]`
 * - 无 `# 策略源:` 标记的纯文本文件：整体作为单个源导入（id 取文件名去扩展名）
 * - `.json` 文件直接作为内部载荷（向后兼容旧导出）
 */

export interface ExportSource {
	id: string;
	name: string;
	version: string;
	sourceHash: string;
	payloadJson: string;
	injectMode?: 'always' | 'on_demand';
	slimEnabled?: boolean;
	slimMaxChars?: number;
}

export interface ExportBinding {
	clientKeyHash: string;
	actualModelId: string;
	strategySourceId: string;
	templateId?: string | null;
	isDefault?: boolean;
	mode?: 'replace' | 'prepend';
}

export interface StrategyExportData {
	sources?: ExportSource[];
	bindings?: ExportBinding[];
}

/** 从 payloadJson 提取纯文本正文（JSON 对象取 system 字段，否则原样）。 */
function extractPayloadText(payloadJson: string): string {
	try {
		const parsed = JSON.parse(payloadJson) as { system?: unknown };
		if (parsed && typeof parsed === 'object' && typeof parsed.system === 'string') {
			return parsed.system;
		}
	} catch {
		// 非 JSON，原样返回
	}
	return payloadJson;
}

/**
 * 把内部导出载荷序列化为 .md / .txt 外部格式。
 */
export function serializeStrategyExport(data: StrategyExportData): string {
	const lines: string[] = [];
	lines.push('# OctaFuse 破甲策略导出');
	lines.push(`# 生成时间: ${new Date().toISOString()}`);
	lines.push('');

	for (const source of data.sources ?? []) {
		lines.push(`# 策略源: ${source.id}`);
		lines.push(`name: ${source.name}`);
		lines.push(`version: ${source.version ?? 'v1.0.0'}`);
		lines.push(`sourceHash: ${source.sourceHash ?? 'manual'}`);
		if (source.injectMode) lines.push(`injectMode: ${source.injectMode}`);
		if (source.slimEnabled !== undefined) lines.push(`slimEnabled: ${source.slimEnabled ? 'true' : 'false'}`);
		if (source.slimMaxChars !== undefined) lines.push(`slimMaxChars: ${source.slimMaxChars}`);
		lines.push('');
		lines.push(extractPayloadText(source.payloadJson));
		lines.push('');
	}

	const bindings = data.bindings ?? [];
	if (bindings.length > 0) {
		lines.push('# 绑定');
		for (const b of bindings) {
			const parts = [
				`key=${b.clientKeyHash}`,
				`model=${b.actualModelId}`,
				`source=${b.strategySourceId}`,
			];
			if (b.templateId) parts.push(`template=${b.templateId}`);
			if (b.mode) parts.push(`mode=${b.mode}`);
			if (b.isDefault) parts.push('default=true');
			lines.push(parts.join('  '));
		}
		lines.push('');
	}

	return lines.join('\n');
}

interface ParsedSource {
	id: string;
	name: string;
	version: string;
	sourceHash: string;
	payloadJson: string;
	injectMode?: 'always' | 'on_demand';
	slimEnabled?: boolean;
	slimMaxChars?: number;
}

interface ParsedBinding {
	clientKeyHash: string;
	actualModelId: string;
	strategySourceId: string;
	templateId?: string | null;
	isDefault?: boolean;
	mode?: 'replace' | 'prepend';
}

/**
 * 解析外部格式文本为内部导入载荷。
 * `fallbackId` 用于无 `# 策略源:` 标记的纯文本文件（取文件名去扩展名）。
 */
export function parseStrategyImport(text: string, fallbackId: string): StrategyExportData {
	const trimmed = text.trimStart();
	// 无策略源标记的纯文本：整体作为单个源
	if (!/^#\s*策略源:/m.test(text) && !/^#\s*OctaFuse/m.test(text)) {
		const id = fallbackId.replace(/\.(md|txt|markdown)$/i, '') || 'imported-persona';
		return {
			sources: [{ id, name: id, version: 'v1.0.0', sourceHash: 'manual-import', payloadJson: text }],
			bindings: [],
		};
	}

	const sources: ParsedSource[] = [];
	const bindings: ParsedBinding[] = [];

	// 先剥离绑定区（避免其内容被卷进最后一个源的正文）
	const bindingMatch = /^#\s*绑定\s*$/m.exec(text);
	const bindingSection = bindingMatch ? text.slice(bindingMatch.index + bindingMatch[0].length) : '';
	const sourceArea = bindingMatch ? text.slice(0, bindingMatch.index) : text;

	// 按 `# 策略源:` 切块
	const sourceBlocks = sourceArea.split(/^#\s*策略源:\s*/m);
	// sourceBlocks[0] 是头部（# OctaFuse …），从 [1] 开始
	for (let i = 1; i < sourceBlocks.length; i++) {
		const block = sourceBlocks[i];
		// 第一行是 id（可能跟换行），其余按行解析
		const newlineIdx = block.indexOf('\n');
		const id = (newlineIdx === -1 ? block : block.slice(0, newlineIdx)).trim();
		const rest = newlineIdx === -1 ? '' : block.slice(newlineIdx + 1);

		// 元数据行 + 正文：逐行读 key: value，遇到第一个非 key: value 的非空行后全部算正文
		const meta: Record<string, string> = {};
		const bodyLines: string[] = [];
		let inBody = false;
		for (const line of rest.split('\n')) {
			if (!inBody) {
				const metaMatch = /^([A-Za-z][A-Za-z0-9_]*):\s?(.*)$/.exec(line);
				if (metaMatch && !line.startsWith('#')) {
					meta[metaMatch[1]] = metaMatch[2];
					continue;
				}
				if (line.trim() === '') continue; // 跳过元数据与正文间的空行
				inBody = true;
			}
			bodyLines.push(line);
		}
		// 去掉正文尾部空行
		while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].trim() === '') bodyLines.pop();

		const payloadText = bodyLines.join('\n');
		const source: ParsedSource = {
			id,
			name: meta.name ?? id,
			version: meta.version ?? 'v1.0.0',
			sourceHash: meta.sourceHash ?? 'manual-import',
			payloadJson: payloadText,
		};
		if (meta.injectMode === 'on_demand' || meta.injectMode === 'always') {
			source.injectMode = meta.injectMode;
		}
		if (meta.slimEnabled !== undefined) source.slimEnabled = meta.slimEnabled === 'true';
		if (meta.slimMaxChars !== undefined && !Number.isNaN(Number(meta.slimMaxChars))) {
			source.slimMaxChars = Number(meta.slimMaxChars);
		}
		sources.push(source);
	}

	// 绑定区：`# 绑定` 之后的 key=… model=… 行（已在上文剥离）
	if (bindingSection) {
		for (const line of bindingSection.split('\n')) {
			const trimmedLine = line.trim();
			if (!trimmedLine || trimmedLine.startsWith('#')) continue;
			const keyMatch = /key=(\S+)/.exec(trimmedLine);
			const modelMatch = /model=(\S+)/.exec(trimmedLine);
			const sourceMatch = /source=(\S+)/.exec(trimmedLine);
			if (!keyMatch || !modelMatch || !sourceMatch) continue;
			const templateMatch = /template=(\S+)/.exec(trimmedLine);
			const modeMatch = /mode=(replace|prepend)/.exec(trimmedLine);
			bindings.push({
				clientKeyHash: keyMatch[1],
				actualModelId: modelMatch[1],
				strategySourceId: sourceMatch[1],
				templateId: templateMatch?.[1] ?? null,
				mode: modeMatch ? (modeMatch[1] as 'replace' | 'prepend') : undefined,
				isDefault: /default=true/.test(trimmedLine),
			});
		}
	}

	return { sources, bindings };
}
