/**
 * 测试用模型目录。模板只在 octafuse-website 的 `catalog/models/` 维护，本文件按文件名读取，仓库内不保存副本。
 *
 * 仅包含**有自研/自有模型**的厂商，文件名为 `<vendor-key>.json`。
 * 聚合平台（OpenRouter、SiliconFlow、Groq、Together、Ollama 等）与云托管面（AWS Bedrock、Azure、火山方舟接入层等）
 * 不在此目录占位；其 `vendor` 仍可在 `model-vendors.json` 中用于下拉与归一化。
 *
 * 命名约定：
 * - `<vendor>.json` — LLM（`modalities.output` 以 `text` 为主，含多模态「看图」LLM）
 * - `<vendor>-image.json` — 纯文生图（`modalities.output` 含 `image`）
 * - `<vendor>-audio-asr.json` — 语音转写 ASR（`audio_billing_mode: per_second | token`）
 * - `<vendor>-audio-tts.json` — 语音合成 TTS（`audio_billing_mode: per_character | token`）
 * - `<vendor>-embedding.json` — 向量模型（`modalities.output` 为 `embedding`；仅按输入 token 计费，output / cache 价为 0 / null）
 *
 * 各预设内 **`pricing.usd`** 与 D1 导出 `data/remote/.../data-remote-table-models-*.sql` 中 `pricing_profile` 一致（美元口径）；
 * **`pricing.cny`**：有官方人民币标价的（国内厂商，以中国区官方/Postgres 价为准）取官方价；没有的（海外厂商，如 openai / anthropic / google / xai / elevenlabs 等）一律按 **USD × 7** 换算占位，不使用实时汇率，且不得留空（测试会拦截）。
 * 导入时按当前 `BILLING_CURRENCY` 选用 `usd` / `cny` **整段**写入 `pricing_profile`（含可选 `schedule` 官方时段，不只 `tiers`）。
 * DeepSeek V4 / V4.1 目录价为空闲价；`schedule` 为北京时间工作日高峰 09:00–12:00、14:00–18:00、`factor` 2。命中按 `BUSINESS_TIMEZONE` 墙钟，中国区请设 `Asia/Shanghai`。
 * Google Gemini 目录价为 Standard 标准价，不含限时导入价、Batch、Flex。Flash 3.7 / 3.8 写入 $1.50 / $7.50，而不是 2026-12-31 前的 $0.75 / $3.75。
 * Gemini 4 Argon 目录价为 2026-12-01 起的 Standard 刊例 $4 / $20，缓存读取 $0.20；不含 2026-11-30 前的入门价 $2 / $10。只支持隐式缓存，`cache_write_price` 留空。上下文与长解码上限为 1M（1000000），同步默认输出 64K（64000）记在 `max_tokens` 与介绍里。输入含文本、图像、音频、视频与 PDF。`gemini-4-barium` 无官方刊例，不入库。
 * Claude Sonnet 5 目录价为官方标准价 $2 / $10（2026-08-10 起入门价转正，不再使用原定 9 月 1 日的 $3 / $15）。
 * GPT-5.6 Terra / Luna 目录价为 2026-07-30 起的标准价 $2 / $12 与 $0.20 / $1.20；GPT-5.6 Sol 与 `gpt-5.6` 别名仍写刊例 $5 / $30，不含至少到 2026-11-21 的促销价。
 * GPT-6 Sol / Luna 目录价为 2026-09-22 起的 Standard 刊例：短上下文 $2 / $10 与 $0.10 / $0.50；输入超过 272K 时整单按 2 倍输入与缓存、1.5 倍输出。不含 Batch、Flex 半价与 Fast 双倍。
 * GPT-6.1 Sol 目录价为 2026-09-29 起的 Standard 刊例：短上下文输入/输出与 Sol 相同（$2 / $10），缓存读取为未缓存输入的 5%（$0.10 / $0.20），不是 Sol 的 10%。不含 Batch、Flex 半价、Fast 双倍，以及尚未作为刊例写入的 Ultrafast。
 * Claude Opus 5.5 目录价为 $4 / $20；缓存读取 $0.20，`cache_write_price` 取 5 分钟写入 $5（1 小时写入 $8 不单列）。
 * Grok 4.7 目录价与 Grok 4.6 相同（200K 阶梯，$2 / $6 与 $4 / $12）。不含仅 Cursor / Grok Build 提供的 Fast 双倍价。官方未公布文本输出上限，`max_tokens` 沿用同系 128000。
 * Xiaomi MiMo-V2.6 目录价为实时推理刊例（USD / CNY 分源）。Pro 与 Flash 的批量推理半价不写入 preset；UltraSpeed 无批量推理。缓存写入官网标明限时免费，`cache_write_price` 保持 null。
 * MiniMax M3 目录价为官方标准现价（按量页永久五折后的价格）：输入 ≤512K 时美元 $0.30 / $1.20、缓存读取 $0.06，中国区 ¥2.10 / ¥8.40、缓存读取 ¥0.42；输入超过 512K 时整档加倍。不含 Priority 与划线原价。`cache_write_price` 留空。
 * MiniMax 上下文和最大输出按十进制记：K = 1000，M = 1000000。M2.5 / M2.7 / Highspeed 的官网上限是 204800，标注为 200K，目录写 200000。M3 / M3.1 Flash 的官网输出上限是 524288，标注为 512K，目录写 512000。M4 的官网输出上限是 262144，标注为 256K，目录写 256000。上下文 1,000,000 写 1000000。阶梯价的 512K 分界同样写 512000。
 * MiniMax M3.1 Flash 目录价为 2026-10-19 起的官方单一档标准刊例：美元 $0.15 / $0.60，缓存读取 $0.015；中国区按量价 ¥1 / ¥4，缓存读取 ¥0.1。不含 Priority。`cache_write_price` 留空。预览 id `minimax-m3.1-flash-preview` 已从官网模型目录移除。
 * MiniMax M4 目录价为 2026-12-03 起的官方单一档标准刊例：美元 $0.80 / $3.10，缓存读取 $0.05；中国区按量价 ¥5 / ¥20，缓存读取 ¥0.30。不含 Priority 与 M Plan 夜间加量。`cache_write_price` 留空。
 * Kimi K3.1 Pro / Highspeed 目录价取 2026-10-23 的 platform.kimi.ai 与 platform.kimi.com 首页刊例。Pro：美元 $2 / $10、缓存读取 $0.20、缓存写入 $2；人民币 ¥13 / ¥68、缓存读取 ¥1.30、缓存写入 ¥13。Highspeed：美元 $4 / $20、缓存读取 $0.20、缓存写入 $4；人民币 ¥26 / ¥136、缓存读取 ¥1.30、缓存写入 ¥26。高速版缓存命中与 Pro 相同，不是输入价的 10%。`cache_write_price` 取默认 5 分钟档；1 小时档官网只以 kimi-k3 举例为 5 分钟的 2 倍，K3.1 未单列，不写入。上下文与最大输出按 1M 记为 1000000。
 * 面向管理后台的英文摘要与中、英、日、韩介绍写在官网模型模板里，按界面语言只读展示，不写入数据库。
 *
 * 读取 `catalog/models/*.json`，按文件名排序后合并。尚未录入价目的厂商保留 `[]` 占位文件。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StaticModelPresetRow } from '../model-preset';
import { websiteModelCatalogDir } from '../../../../scripts/catalog/website-catalog-root.mjs';

function loadStaticModelPresets(): StaticModelPresetRow[] {
	const dir = websiteModelCatalogDir();
	const files = readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
	const rows: StaticModelPresetRow[] = [];
	for (const file of files) {
		const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8')) as unknown;
		if (!Array.isArray(parsed)) {
			throw new Error(`模型模板 ${file} 必须是数组`);
		}
		rows.push(...(parsed as StaticModelPresetRow[]));
	}
	return rows;
}

let rows: StaticModelPresetRow[] | undefined;

export function listStaticModelPresets(): StaticModelPresetRow[] {
	rows ??= loadStaticModelPresets();
	return rows;
}

