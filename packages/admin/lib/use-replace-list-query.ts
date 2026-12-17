'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { replacePageQuery } from './replace-page-query';

/** Skip the initial filter defaults, including Strict Mode replays, until URL restoration or user input changes them. */
export function useReplaceListPageQuery(buildParams: () => URLSearchParams) {
  const pathname = usePathname();
  const previous = useRef<string | null>(null);

  useEffect(() => {
    const query = buildParams().toString();
    const before = previous.current;
    previous.current = query;
    if (before !== null && before !== query) replacePageQuery(pathname, query);
  }, [pathname, buildParams]);
}
