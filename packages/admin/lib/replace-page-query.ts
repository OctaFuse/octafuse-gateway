/**
 * These filters are read by the client. Keep the current history entry and hash,
 * and let Next sync useSearchParams without requesting a new server component.
 */
export function replacePageQuery(pathname: string, query: string) {
  const url = new URL(window.location.href);
  if (url.pathname !== pathname || url.searchParams.toString() === query) return;
  url.search = query;
  window.history.replaceState(null, '', url);
}
