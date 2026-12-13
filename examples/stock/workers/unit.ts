import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { stocks } from '../src/backend.ts';
import { loadStocks, StockRows, toggleWatchlist } from '../src/frontend.ts';

export async function acceptance() {
  const request = async (url: string) => stocks(new Request('http://localhost' + url));
  const rows = await loadStocks('', request);
  assert.equal(rows.length, 4);
  assert.deepEqual((await loadStocks('Apple', request)).map((row) => row.symbol), ['AAPL']);
  assert.equal((await loadStocks('nothing', request)).length, 0);
  const favorites = toggleWatchlist([], 'AAPL');
  assert.deepEqual(toggleWatchlist(favorites, 'AAPL'), []);
  const view = (state: Parameters<typeof StockRows>[0]['state']) =>
    renderToStaticMarkup(createElement(StockRows, { state, watchlist: favorites, watchedOnly: true, toggle() {} }));
  assert.match(view({ loading: true }), /role="status".*Loading/);
  assert.match(view({ error: 'Try again' }), /role="alert"/);
  assert.match(view({ rows }), /198\.45/);
  assert.doesNotMatch(view({ rows }), /MSFT/);
  assert.match(view({ rows: [] }), /No matching stocks/);
  await assert.rejects(loadStocks('', async () => new Response(null, { status: 500 })), /Could not load/);
}
