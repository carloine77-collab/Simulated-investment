import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchReferenceRates } from './fxRates.js';

test('Frankfurter v2 response is parsed into CNY-base rates', async () => {
  const fakeFetch=async()=>({ok:true,json:async()=>[
    {date:'2026-11-27',base:'CNY',quote:'CNY',rate:1},
    {date:'2026-11-27',base:'CNY',quote:'HKD',rate:1.08},
    {date:'2026-11-27',base:'CNY',quote:'USD',rate:0.14}
  ]});
  const result=await fetchReferenceRates(fakeFetch);
  assert.equal(result.rates.CNY,1);
  assert.equal(result.rates.HKD,1.08);
  assert.equal(result.rates.USD,0.14);
  assert.equal(result.status,'reference');
  assert.equal(result.date,'2026-11-27');
});

test('latest observation is selected separately for each quote currency', async () => {
  const fakeFetch=async()=>({ok:true,json:async()=>[
    {date:'2026-11-26',base:'CNY',quote:'HKD',rate:1.07},
    {date:'2026-11-27',base:'CNY',quote:'HKD',rate:1.08},
    {date:'2026-11-26',base:'CNY',quote:'USD',rate:0.139},
    {date:'2026-11-27',base:'CNY',quote:'USD',rate:0.14}
  ]});
  const result=await fetchReferenceRates(fakeFetch);
  assert.equal(result.date,'2026-11-27');
  assert.equal(result.rateDates.HKD,'2026-11-27');
  assert.equal(result.rateDates.USD,'2026-11-27');
});

test('incomplete rate payload is rejected', async () => {
  const fakeFetch=async()=>({ok:true,json:async()=>[{date:'2026-11-27',base:'CNY',quote:'HKD',rate:1.08}]});
  await assert.rejects(()=>fetchReferenceRates(fakeFetch),/未提供有效/);
});
