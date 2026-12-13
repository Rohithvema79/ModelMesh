import type { Stock } from '../contracts/stocks.ts';

const observations: readonly Stock[] = [
  { symbol: 'AAPL', name: 'Apple', price: 198.45 },
  { symbol: 'MSFT', name: 'Microsoft', price: 425.25 },
  { symbol: 'NVDA', name: 'NVIDIA', price: 131.76 },
  { symbol: 'AMD', name: 'Advanced Micro Devices', price: 121.05 },
];

export function stocks(request: Request): Response {
  const { pathname, searchParams } = new URL(request.url);
  if (request.method !== 'GET') return Response.json({ error: 'Method not allowed' }, { status: 405 });
  if (pathname === '/api/stocks') {
    const query = (searchParams.get('q') ?? '').trim().toLowerCase();
    return Response.json(observations.filter((item) => (item.symbol + ' ' + item.name).toLowerCase().includes(query)));
  }
  const symbol = /^\/api\/stocks\/([A-Z]+)$/.exec(pathname)?.[1];
  const stock = observations.find((item) => item.symbol === symbol);
  return stock ? Response.json(stock) : Response.json({ error: 'Stock not found' }, { status: 404 });
}
