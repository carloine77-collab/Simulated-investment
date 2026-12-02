import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySecurity, getSellableQuantity, validateOrder, settlementDateFor, getDailyPriceLimitPct, getDailyPriceLimitBand, getPriceTick, getMarketSession, isDayOrderExpired
} from './marketRules.js';

const shStock = {symbol:'600519',market:'A股',exchange:'上交所',exchangeCode:'SSE',securityType:'EQUITY',lot:100,prevClose:100,price:100};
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
  const hk={id:'HKEX:00700',symbol:'00700',market:'港股',exchange:'香港交易所',lot:100,lotVerified:true};
  const us={id:'NASDAQ:AAPL',symbol:'AAPL',market:'美股',exchange:'NASDAQ',lot:1};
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

test('unclassified A-share search result fails closed', () => {
  const unknown={symbol:'sh123456',displaySymbol:'123456',market:'A股',exchange:'上交所',securityType:'UNKNOWN',tradable:false,lot:null};
  assert.equal(classifySecurity(unknown).isTradable,false);
});

test('SSE intraday exception is not automatically copied to Shenzhen', () => {
  const szEtf={symbol:'159001',market:'A股',exchange:'深交所',securityType:'BOND_ETF',lot:100,lotVerified:true};
  assert.equal(classifySecurity(szEtf).sameDayRoundTrip,false);
});

test('same-day A-share buy is rejected by order validation', () => {
  const position={qty:100,lots:[{qty:100,acquiredAt:'2026-11-30T02:00:00.000Z'}]};
  const result=validateOrder({stock:shStock,side:'卖出',quantity:100,price:100,position,now});
  assert.equal(result.valid,false);
  assert.match(result.reason,/可卖数量为 0/);
});

test('US regular session uses New York local time', () => {
  const us={symbol:'AAPL',market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1};
  const result=validateOrder({stock:us,side:'买入',quantity:1,price:200,now:new Date('2026-11-30T16:00:00.000Z')});
  assert.equal(result.session.isOpen,true);
});

test('A-share odd-lot sale must dispose of the entire remaining position', () => {
  const settledPosition={qty:150,lots:[{qty:150,acquiredAt:'2026-11-27T02:00:00.000Z'}]};
  const partial=validateOrder({stock:shStock,side:'卖出',quantity:50,price:100,position:settledPosition,now});
  const full=validateOrder({stock:shStock,side:'卖出',quantity:150,price:100,position:settledPosition,now});
  assert.equal(partial.valid,false);
  assert.equal(full.valid,true);
});

test('US common equity limit orders use the one-cent minimum tick', () => {
  const us={symbol:'XYZ',market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1};
  const valid=validateOrder({stock:us,side:'买入',quantity:1,price:12.34,orderType:'限价单',now:new Date('2026-11-30T16:00:00.000Z')});
  const invalid=validateOrder({stock:us,side:'买入',quantity:1,price:12.345,orderType:'限价单',now:new Date('2026-11-30T16:00:00.000Z')});
  assert.equal(valid.valid,true);
  assert.equal(invalid.valid,false);
  assert.match(invalid.reason,/最小变动单位/);
});

test('Chinese exchange instrument names normalize to exact rule categories', () => {
  assert.equal(classifySecurity({...shStock,securityType:'债券交易型开放式指数基金'}).sameDayRoundTrip,true);
  assert.equal(classifySecurity({...shStock,securityType:'交易型货币市场基金'}).sameDayRoundTrip,true);
  assert.equal(classifySecurity({...shStock,securityType:'跨境上市开放式基金'}).sameDayRoundTrip,false);
});

test('legacy HK position with unknown board lot can only be fully closed', () => {
  const hk={symbol:'00700',market:'港股',exchange:'香港交易所',securityType:'EQUITY',lot:100,lotVerified:false};
  const position={qty:200,legacyUntrackedQty:200,lots:[]};
  const partial=validateOrder({stock:hk,side:'卖出',quantity:100,price:100,position,now});
  const full=validateOrder({stock:hk,side:'卖出',quantity:200,price:100,position,now});
  assert.equal(partial.valid,false);
  assert.equal(full.valid,true);
});

test('B shares become resellable on the next trading day but use T+3 settlement', () => {
  const bShare={symbol:'900901',market:'A股',exchange:'上交所',exchangeCode:'SSE',securityType:'B_SHARE',lot:100,lotVerified:true,prevClose:100,price:100};
  const profile=classifySecurity(bShare);
  const position={qty:100,lots:[{qty:100,acquiredAt:'2026-11-27T02:00:00.000Z'}]};
  assert.equal(profile.resaleDays,1);
  assert.equal(profile.settlementDays,3);
  assert.equal(getSellableQuantity(position,bShare,now),100);
  assert.equal(settlementDateFor(bShare,new Date('2026-11-27T02:00:00.000Z')),'2026-12-02');
});

test('orders without a positive quote are rejected', () => {
  const result=validateOrder({stock:shStock,side:'买入',quantity:100,price:0,now});
  assert.equal(result.valid,false);
  assert.match(result.reason,/有效成交价格/);
});

test('2026 official exchange holidays block order entry', () => {
  const holiday=validateOrder({stock:shStock,side:'买入',quantity:100,price:100,now:new Date('2026-10-01T02:00:00.000Z')});
  assert.equal(holiday.valid,false);
  assert.match(holiday.reason,/休市/);
});

test('A-share price limits vary by board and ST status', () => {
  assert.equal(getDailyPriceLimitPct({...shStock,name:'普通股'}),10);
  assert.equal(getDailyPriceLimitPct({...shStock,symbol:'300750',displaySymbol:'300750'}),20);
  assert.equal(getDailyPriceLimitPct({...shStock,exchangeCode:'BSE',symbol:'920001'}),30);
  assert.equal(getDailyPriceLimitPct({...shStock,name:'*ST风险股'}),5);
  assert.deepEqual(getDailyPriceLimitBand({...shStock,prevClose:100}),{pct:10,lower:90,upper:110});
});

test('A-share orders outside the daily price band are rejected', () => {
  const result=validateOrder({stock:{...shStock,prevClose:100,price:100},side:'买入',quantity:100,price:111,orderType:'限价单',now});
  assert.equal(result.valid,false);
  assert.match(result.reason,/涨跌停/);
});

test('A-share settlement skips the 2026 Spring Festival holiday', () => {
  const holidayEve=new Date('2026-02-13T02:00:00.000Z');
  assert.equal(settlementDateFor(shStock,holidayEve),'2026-02-24');
});

test('US early close on 2026-11-27 ends continuous trading at 13:00 ET', () => {
  const us={symbol:'AAPL',market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1};
  const before=validateOrder({stock:us,side:'买入',quantity:1,price:200,now:new Date('2026-11-27T17:00:00.000Z')});
  const after=validateOrder({stock:us,side:'买入',quantity:1,price:200,now:new Date('2026-11-27T18:30:00.000Z')});
  assert.equal(before.valid,true);
  assert.equal(after.valid,false);
});

test('Hong Kong tick size changes with the share price band', () => {
  const hk={market:'港股',currency:'HKD'};
  assert.equal(getPriceTick(hk,0.2),0.001);
  assert.equal(getPriceTick(hk,0.4),0.005);
  assert.equal(getPriceTick(hk,15),0.02);
  assert.equal(getPriceTick(hk,80),0.05);
  assert.equal(getPriceTick(hk,250),0.2);
});

test('US equity limit prices use the one-cent minimum increment', () => {
  const us={market:'美股',symbol:'AAPL',securityType:'EQUITY'};
  assert.equal(getPriceTick(us,200),0.01);
});


test('verified A-share IPO first five trading days are exempt from daily price limits', () => {
  const ipo={...shStock,price:150,prevClose:100,ipoFirstFiveTradingDays:true,ipoRuleVerified:true};
  const allowed=validateOrder({stock:ipo,side:'买入',quantity:100,price:150,now});
  const unverified=validateOrder({stock:{...ipo,ipoRuleVerified:false},side:'买入',quantity:100,price:150,now});
  assert.equal(allowed.valid,true);
  assert.equal(unverified.valid,false);
  assert.match(unverified.reason,/涨跌停/);
});

test('Hong Kong VCM dynamic band is enforced only with verified instrument metadata', () => {
  const hk={symbol:'00700',displaySymbol:'00700',market:'港股',exchange:'香港交易所',securityType:'EQUITY',lot:100,lotVerified:true,price:100,vcm:{applicable:true,monitoring:true,referencePrice5mAgo:100,thresholdPct:10,ruleVerified:true}};
  const outside=validateOrder({stock:hk,side:'买入',quantity:100,price:111,now});
  const inside=validateOrder({stock:hk,side:'买入',quantity:100,price:109,now});
  assert.equal(outside.valid,false);
  assert.match(outside.reason,/VCM/);
  assert.equal(inside.valid,true);
});

test('US LULD pause and verified dynamic price bands are enforced', () => {
  const us={symbol:'AAPL',market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1,price:100,luld:{status:'banded',lowerBand:95,upperBand:105,ruleVerified:true}};
  const outside=validateOrder({stock:us,side:'买入',quantity:1,price:106,now:new Date('2026-11-30T16:00:00Z')});
  const inside=validateOrder({stock:us,side:'买入',quantity:1,price:104,now:new Date('2026-11-30T16:00:00Z')});
  const paused=validateOrder({stock:{...us,luld:{status:'paused'}},side:'买入',quantity:1,price:100,now:new Date('2026-11-30T16:00:00Z')});
  assert.equal(outside.valid,false);
  assert.match(outside.reason,/LULD/);
  assert.equal(inside.valid,true);
  assert.match(paused.reason,/暂停/);
});

test('unknown calendar years fail closed instead of assuming weekday trading', () => {
  const us={symbol:'AAPL',market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1,price:100};
  const result=getMarketSession(us,new Date('2029-01-04T16:00:00Z'));
  assert.equal(result.isOpen,false);
  assert.equal(result.label,'交易日历未覆盖');
});


test('A-share IPO listing-date calculation exempts exactly the first five trading days',()=>{
  const ipo={...shStock,ipoListingDate:'2026-12-02',ipoRuleVerified:true};
  assert.equal(getDailyPriceLimitPct(ipo,new Date('2026-12-02T04:00:00.000Z')),null);
  assert.equal(getDailyPriceLimitPct(ipo,new Date('2026-12-08T04:00:00.000Z')),null);
  assert.equal(getDailyPriceLimitPct(ipo,new Date('2026-12-09T04:00:00.000Z')),10);
});

test('app-level Hong Kong trades fail closed when VCM applicability is unknown',()=>{
  const base={id:'HKEX:00700',symbol:'00700',displaySymbol:'00700',market:'港股',exchange:'香港交易所',securityType:'EQUITY',lot:100,lotVerified:true,price:100,requireMarketControlVerification:true};
  const unknown=validateOrder({stock:base,side:'买入',quantity:100,price:100,now});
  const verifiedNotApplicable=validateOrder({stock:{...base,vcm:{applicable:false,ruleVerified:true,securityId:'HKEX:00700',source:'HKEX OMD-C',sourceTimestamp:now.toISOString(),marketDate:'2026-11-30',retrievedAt:now.toISOString()}},side:'买入',quantity:100,price:100,now});
  assert.equal(unknown.valid,false);
  assert.match(unknown.reason,/VCM/);
  assert.equal(verifiedNotApplicable.valid,true);
});

test('app-level US trades fail closed until a verified LULD state is supplied',()=>{
  const base={id:'NASDAQ:AAPL',symbol:'AAPL',market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1,price:100,requireMarketControlVerification:true};
  const unknown=validateOrder({stock:base,side:'买入',quantity:1,price:100,now:new Date('2026-11-30T16:00:00Z')});
  const normal=validateOrder({stock:{...base,luld:{status:'normal',ruleVerified:true,securityId:'NASDAQ:AAPL',source:'UTP SIP',sourceTimestamp:'2026-11-30T15:59:59.000Z',marketDate:'2026-11-30',retrievedAt:'2026-11-30T15:59:59.000Z'}},side:'买入',quantity:1,price:100,now:new Date('2026-11-30T16:00:00Z')});
  assert.equal(unknown.valid,false);
  assert.match(unknown.reason,/LULD/);
  assert.equal(normal.valid,true);
});

test('A-share trade requires a verified previous close when app provenance gate is enabled',()=>{
  const unverified=validateOrder({stock:{...shStock,requireVerifiedPreviousClose:true,prevCloseVerified:false},side:'买入',quantity:100,price:100,now});
  const verified=validateOrder({stock:{...shStock,requireVerifiedPreviousClose:true,prevCloseVerified:true},side:'买入',quantity:100,price:100,now});
  assert.equal(unverified.valid,false);
  assert.match(unverified.reason,/前收盘价来源/);
  assert.equal(verified.valid,true);
});


test('stale VCM and LULD monitoring snapshots are rejected even when marked verified',()=>{
  const hk={symbol:'00700',market:'港股',exchange:'香港交易所',securityType:'EQUITY',lot:100,lotVerified:true,price:100,requireMarketControlVerification:true,vcm:{applicable:false,ruleVerified:true,securityId:'HKEX:00001',source:'HKEX OMD-C',sourceTimestamp:'2026-11-30T02:00:00.000Z',marketDate:'2026-11-30',retrievedAt:'2026-11-30T02:00:00.000Z'}};
  const us={symbol:'AAPL',market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1,price:100,requireMarketControlVerification:true,luld:{status:'normal',ruleVerified:true,securityId:'NASDAQ:AAPL',source:'UTP SIP',sourceTimestamp:'2026-11-30T15:00:00.000Z',marketDate:'2026-11-30',retrievedAt:'2026-11-30T15:00:00.000Z'}};
  const hkResult=validateOrder({stock:hk,side:'买入',quantity:100,price:100,now});
  const usResult=validateOrder({stock:us,side:'买入',quantity:1,price:100,now:new Date('2026-11-30T16:00:00.000Z')});
  assert.equal(hkResult.valid,false);
  assert.match(hkResult.reason,/VCM/);
  assert.equal(usResult.valid,false);
  assert.match(usResult.reason,/LULD/);
});

test('verified VCM cooling-off period blocks orders until expiry',()=>{
  const hk={id:'HKEX:00700',symbol:'00700',market:'港股',exchange:'香港交易所',securityType:'EQUITY',lot:100,lotVerified:true,price:100,requireMarketControlVerification:true,vcm:{applicable:true,monitoring:false,coolingOffUntil:'2026-11-30T03:02:00.000Z',ruleVerified:true,securityId:'HKEX:00700',source:'HKEX OMD-C',sourceTimestamp:'2026-11-30T03:00:45.000Z',marketDate:'2026-11-30',retrievedAt:'2026-11-30T03:00:45.000Z'}};
  const result=validateOrder({stock:hk,side:'买入',quantity:100,price:100,now:new Date('2026-11-30T03:01:00.000Z')});
  assert.equal(result.valid,false);
  assert.match(result.reason,/冷静期/);
});


test('A-share orders require verified listing dates even when inside the regular price band',()=>{
  const unknown=validateOrder({stock:{...shStock,requireVerifiedIpoStatus:true,requireVerifiedPreviousClose:true,prevCloseVerified:true,ipoRuleVerified:false},side:'买入',quantity:100,price:100,now});
  const verified=validateOrder({stock:{...shStock,requireVerifiedIpoStatus:true,ipoRuleVerified:true,ipoListingDate:'2000-01-01'},side:'买入',quantity:100,price:100,now});
  assert.equal(unknown.valid,false);
  assert.match(unknown.reason,/IPO首五个交易日/);
  assert.equal(verified.valid,true);
});


test('unknown A-share IPO dates block orders regardless of whether price is inside the regular band',()=>{
  const stock={...shStock,requireVerifiedIpoStatus:true,requireVerifiedPreviousClose:true,prevCloseVerified:true,ipoRuleVerified:false,ipoListingDate:null,price:100};
  const inside=validateOrder({stock,side:'买入',quantity:100,price:100,now});
  const outside=validateOrder({stock:{...stock,price:111},side:'买入',quantity:100,price:111,now});
  assert.equal(inside.valid,false);
  assert.equal(outside.valid,false);
  assert.match(inside.reason,/IPO首五个交易日/);
});


test('2027 official A-share and Hong Kong holidays block trading', () => {
  const cn = getMarketSession(shStock,new Date('2027-02-08T02:00:00.000Z'));
  const hk = getMarketSession({symbol:'00700',market:'港股',exchange:'香港交易所',securityType:'EQUITY',lot:100,lotVerified:true},new Date('2027-03-26T02:00:00.000Z'));
  assert.equal(cn.isOpen,false);
  assert.equal(cn.label,'节假日休市');
  assert.equal(hk.isOpen,false);
  assert.equal(hk.label,'节假日休市');
});

test('2027 US holidays and early closes are respected', () => {
  const us={symbol:'AAPL',market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1};
  const holiday=getMarketSession(us,new Date('2027-01-18T16:00:00.000Z'));
  const earlyBefore=getMarketSession(us,new Date('2027-11-26T17:00:00.000Z'));
  const earlyAfter=getMarketSession(us,new Date('2027-11-26T18:30:00.000Z'));
  assert.equal(holiday.isOpen,false);
  assert.equal(earlyBefore.isOpen,true);
  assert.equal(earlyAfter.isOpen,false);
});

test('calendar fails closed outside the published market-specific year range', () => {
  const hk={symbol:'00700',market:'港股',exchange:'香港交易所',securityType:'EQUITY',lot:100,lotVerified:true};
  const us={symbol:'AAPL',market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1};
  assert.equal(getMarketSession(hk,new Date('2028-01-03T02:00:00.000Z')).label,'交易日历未覆盖');
  assert.notEqual(getMarketSession(us,new Date('2028-01-03T16:00:00.000Z')).label,'交易日历未覆盖');
});


test('HKEX 2027 half-days and NYSE 2028 early closes use exchange-published times',()=>{
 const hk={symbol:'00700',market:'港股',exchange:'香港交易所',securityType:'EQUITY',lot:100,lotVerified:true};
 const us={symbol:'AAPL',market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1};
 const hkBefore=getMarketSession(hk,new Date('2027-02-05T03:30:00Z'));
 const hkAfter=getMarketSession(hk,new Date('2027-02-05T04:30:00Z'));
 const usBefore=getMarketSession(us,new Date('2028-07-03T16:30:00Z'));
 const usAfter=getMarketSession(us,new Date('2028-07-03T18:00:00Z'));
 assert.equal(hkBefore.isOpen,true);
 assert.equal(hkAfter.isOpen,false);
 assert.equal(usBefore.isOpen,true);
 assert.equal(usAfter.isOpen,false);
});

test('DAY orders expire at the local market close on the order date',()=>{
  assert.equal(isDayOrderExpired('A股','2026-11-30',new Date('2026-11-30T06:59:00Z')),false);
  assert.equal(isDayOrderExpired('A股','2026-11-30',new Date('2026-11-30T07:00:00Z')),true);
  assert.equal(isDayOrderExpired('港股','2026-12-24',new Date('2026-12-24T04:00:00Z')),true);
  assert.equal(isDayOrderExpired('美股','2026-11-27',new Date('2026-11-27T18:00:00Z')),true);
  assert.equal(isDayOrderExpired('美股','2026-11-30',new Date('2026-11-30T21:00:00Z')),true);
});


test('verified HKEX non-VCM securities do not require a VCM live-state feed',()=>{
  const hk={
    id:'HKEX:00001',symbol:'00001',displaySymbol:'00001',market:'港股',
    exchange:'香港交易所',securityType:'EQUITY',lot:100,lotVerified:true,
    price:100,vcmEligibilityVerified:true,vcmApplicable:false,
    requireMarketControlVerification:false
  };
  const result=validateOrder({stock:hk,side:'买入',quantity:100,price:100,now});
  assert.equal(result.valid,true);
});
