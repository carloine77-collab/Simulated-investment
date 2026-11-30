import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchReferenceRates } from './fxRates.js';

test('Frankfurter response is parsed into CNY-base rates', async () => {
  const fakeFetch=async()=>({ok:true,json:async()=>({base:'CNY',date:'2026-11-27',rates:{HKD:1.08,USD:0.14}})});
  const result=await fetchReferenceRates(fakeFetch);
  assert.equal(result.rates.CNY,1);
  assert.equal(result.rates.HKD,1.08);
  assert.equal(result.rates.USD,0.14);
  assert.equal(result.status,'reference');
});

test('invalid exchange-rate payload is rejected', async () => {
  const fakeFetch=async()=>({ok:true,json:async()=>({date:'2026-11-27',rates:{HKD:1.08}})});
  await assert.rejects(()=>fetchReferenceRates(fakeFetch),/不完整/);
});
