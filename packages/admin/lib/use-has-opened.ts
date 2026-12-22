'use client';

import { useState } from 'react';

/** Keep a lazily opened panel mounted so switching tabs preserves drafts and results. */
export function useHasOpened(active: boolean) {
	const [opened, setOpened] = useState(active);
	if (active && !opened) setOpened(true);
	return active || opened;
}
