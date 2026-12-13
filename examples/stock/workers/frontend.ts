import { createElement as h, useEffect, useState } from 'react';
import type { ChangeEvent } from 'react';
import type { Stock } from '../contracts/stocks.ts';

export type ViewState = { loading: true } | { error: string } | { rows: Stock[] };
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export async function loadStocks(query: string, fetcher: Fetch = fetch, signal?: AbortSignal): Promise<Stock[]> {
  const suffix = query.trim() ? '?q=' + encodeURIComponent(query.trim()) : '';
  const response = await fetcher('/api/stocks' + suffix, { signal });
  if (!response.ok) throw new Error('Could not load stock prices. Try again.');
  return await response.json() as Stock[];
}

export function toggleWatchlist(current: string[], symbol: string): string[] {
  return current.includes(symbol) ? current.filter((item) => item !== symbol) : [...current, symbol];
}

const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function StockRows({ state, watchlist, watchedOnly, toggle }: {
  state: ViewState; watchlist: string[]; watchedOnly: boolean; toggle: (symbol: string) => void;
}) {
  if ('loading' in state) return h('p', { role: 'status', className: 'status' }, 'Loading stock prices…');
  if ('error' in state) return h('p', { role: 'alert', className: 'status' }, state.error);
  const rows = state.rows.filter((stock) => !watchedOnly || watchlist.includes(stock.symbol));
  if (!rows.length) return h('p', { role: 'status' }, 'No matching stocks.');
  return h('ul', { 'aria-label': 'Stock prices' }, rows.map((stock) => {
    const watching = watchlist.includes(stock.symbol);
    return h('li', { key: stock.symbol },
      h('div', null, h('strong', null, stock.symbol), h('span', null, stock.name)),
      h('div', null, h('span', { className: 'price' }, price.format(stock.price)),
        h('button', { 'aria-pressed': watching, 'aria-label': (watching ? 'Remove ' : 'Watch ') + stock.symbol,
          onClick: () => toggle(stock.symbol) }, watching ? 'Watching' : 'Watch')));
  }));
}

const watchlistKey = 'stock-observation-watchlist';

export function StockObservation() {
  const [query, setQuery] = useState('');
  const [watchedOnly, setWatchedOnly] = useState(false);
  const [reload, setReload] = useState(0);
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(watchlistKey) ?? '[]');
      return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
    } catch { return []; }
  });
  const [state, setState] = useState<ViewState>({ loading: true });
  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true });
    void loadStocks(query, fetch, controller.signal).then((rows) => {
      if (!controller.signal.aborted) setState({ rows });
    }).catch(() => {
      if (!controller.signal.aborted) setState({ error: 'Could not load stock prices. Try again.' });
    });
    return () => controller.abort();
  }, [query, reload]);
  useEffect(() => {
    try { localStorage.setItem(watchlistKey, JSON.stringify(watchlist)); } catch { /* Storage is optional. */ }
  }, [watchlist]);
  return h('main', null,
    h('header', null, h('h1', null, 'Stock Observation'), h('p', null, 'Track a watchlist with demo prices.')),
    h('section', { className: 'controls', 'aria-label': 'Stock filters' },
      h('label', null, 'Search', h('input', { value: query, onChange: (change: ChangeEvent<HTMLInputElement>) => setQuery(change.target.value) })),
      h('button', { 'aria-pressed': watchedOnly, onClick: () => setWatchedOnly(!watchedOnly) }, 'Watchlist'),
      'error' in state ? h('button', { onClick: () => setReload(reload + 1) }, 'Try again') : null),
    h(StockRows, { state, watchedOnly, watchlist, toggle: (symbol) => setWatchlist((current) => toggleWatchlist(current, symbol)) }));
}
