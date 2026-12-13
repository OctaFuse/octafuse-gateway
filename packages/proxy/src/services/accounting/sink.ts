/** 文本流水线通过此接口写入记账事件，当前实现直接调用 recordUsage。 */
import type { GatewayRepositories } from '@octafuse/core';
import { recordUsage } from '../usage-tracker';
import type { AccountingEvent } from './types';

export type AccountingSink = {
	flush(event: AccountingEvent): Promise<void>;
};

export function createDirectFlushAccountingSink(repos: GatewayRepositories): AccountingSink {
	return {
		flush: (event) => recordUsage(repos, event),
	};
}
