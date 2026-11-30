import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySecurity, getSellableQuantity, validateOrder, settlementDateFor
} from './marketRules.js';

const shStock = {symbol:'600519',market:'A股',exchange:'上交所',securityType:'EQUITY',lot:100};
const now = new Date('2026-11-30T03:00:00.000Z'); // 11:00 Shanghai, Monday

test('ordinary A-share cannot be sold on the purchase date', () => {
  const position = {qty:100,lots:[{qty:100,acquiredAt:'2026-11-30T02:00:00.000Z'}]};
  assert.equal(getSellableQuantity(position,shStock,now),0);
});

test('ordinary A-share lot becomes sellable on the next business day', () => {
  const position = {qty:100,lots:[{qty:100,acquiredAt:'2026-11-27T02:00:00.000Z'}]};
  assert.equal(getSellableQuantity(position,shStock,now),100);
});

test('only explicitly classified SSE intraday instruments qualify; equity ETF does not', () => {
  assert.equal(classifySecurity({...shStock,securityType:'EQUITY_ETF'}).sameDayRoundTrip,false);
  assert.equal(classifySecurity({...shStock,securityType:'BOND_ETF'}).sameDayRoundTrip,true);
  assert.equal(classifySecurity({...shStock,securityType:'CROSS_BORDER_ETF'}).sameDayRoundTrip,false);
  assert.equal(classifySecurity({...shStock,securityType:'CROSS_BORDER_ETF',underlyingIntradayEligible:true}).sameDayRoundTrip,true);
});

test('HK and US settlement cycles do not block same-day resale', () => {
  const hk={symbol:'00700',market:'港股',exchange:'香港交易所',lot:100,lotVerified:true};
  const us={symbol:'AAPL',market:'美股',exchange:'NASDAQ',lot:1};
  assert.equal(classifySecurity(hk).settlementDays,2);
  assert.equal(classifySecurity(hk).sameDayRoundTrip,true);
  assert.equal(classifySecurity(us).settlementDays,1);
  assert.equal(classifySecurity(us).sameDayRoundTrip,true);
});

test('unverified HK board lot blocks order validation', () => {
  const hk={symbol:'09988',market:'港股',exchange:'香港交易所',lot:100,lotVerified:false};
  const result=validateOrder({stock:hk,side:'买入',quantity:100,price:100,now});
  assert.equal(result.valid,false);
  assert.match(result.reason,/交易单位/);
});

test('settlement date skips weekends (but not exchange holidays)', () => {
  const stock={...shStock};
  assert.equal(settlementDateFor(stock,new Date('2026-11-27T02:00:00.000Z')),'2026-11-30');
});
