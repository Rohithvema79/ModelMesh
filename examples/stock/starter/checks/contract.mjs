import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Ajv } from 'ajv';

const contract = JSON.parse(await readFile(new URL('../contracts/stocks.openapi.json', import.meta.url), 'utf8'));
const validators = new Ajv({ allErrors: true });
assert.match(contract.openapi, /^3\.1/);
const required = [
  ['/api/stocks', 200, '/api/stocks'],
  ['/api/stocks/{symbol}', 200, '/api/stocks/AAPL'],
  ['/api/stocks/{symbol}', 404, '/api/stocks/UNKNOWN'],
];
for (const [route, status] of required) {
  assert.ok(contract.paths[route]?.get?.responses[status]?.content['application/json'].schema,
    'OpenAPI contract missing GET ' + route + ' ' + status);
}
if (process.argv[2] !== 'define') {
  const { stocks } = await import('../src/backend.ts');
  for (const [route, status, requested] of required) {
    const response = stocks(new Request('http://localhost' + requested));
    assert.equal(response.status, status, 'OpenAPI contract GET ' + route + ' response status');
    const valid = validators.compile(contract.paths[route].get.responses[status].content['application/json'].schema);
    assert.ok(valid(await response.json()), 'OpenAPI contract GET ' + route + ': ' + validators.errorsText(valid.errors));
  }
}
