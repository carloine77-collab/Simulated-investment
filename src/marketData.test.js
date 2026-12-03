import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SECURITY_MASTER, SECURITY_MASTER_META, MARKET_SNAPSHOT, getInitialStocks, getSnapshotStatus,
  searchMarketStocks, hasUsableSnapshotQuote, validateMarketSnapshot, getQuoteFreshness, getVcmEligibility, getSecurityState
} from './marketData.js';

test('security master covers the three markets and keeps exchange-qualified identifiers', () => {
  assert.equal(SECURITY_MASTER.length, 15545);
  assert.equal(SECURITY_MASTER.filter(s => s.market === 'A股').length, 4967);
  assert.equal(SECURITY_MASTER.filter(s => s.market === '港股').length, 3211);
  assert.equal(SECURITY_MASTER.filter(s => s.market === '美股').length, 7367);
  assert.equal(new Set(SECURITY_MASTER.map(s => s.id)).size, SECURITY_MASTER.length);
  assert.ok(SECURITY_MASTER.filter(s => s.id !== 'SSE:688845').every(s => s.listingStatus === 'LISTED'));
  assert.equal(SECURITY_MASTER.find(s => s.id === 'SSE:688845')?.listingStatus, 'UPCOMING');
  assert.equal(SECURITY_MASTER_META.updatedAt, '2026-11-28');
  assert.equal(SECURITY_MASTER_META.counts.total, SECURITY_MASTER.length);
});

test('local security search returns exact ticker matches before partial matches', () => {
  const results = searchMarketStocks('AAPL');
  assert.equal(results[0].symbol, 'AAPL');
  assert.equal(results[0].name, 'Apple Inc. Common Stock');
  assert.equal(searchMarketStocks('贵州茅台')[0].symbol, '600519');
  assert.equal(searchMarketStocks('no-such-security').length, 0);
});

test('security records retain market, exchange, type, status and conservative lot verification', () => {
  const aShare = SECURITY_MASTER.find(s => s.symbol === '600519' && s.market === 'A股');
  const hkShare = SECURITY_MASTER.find(s => s.symbol === '00001' && s.market === '港股');
  const usWarrant = SECURITY_MASTER.find(s => s.market === '美股' && s.securityType === 'WARRANT');
  assert.equal(aShare.exchange, '上交所');
  assert.equal(aShare.lot, 100);
  assert.equal(aShare.lotVerified, true);
  if(hkShare.lotVerified){assert.ok(Number.isInteger(hkShare.lot)&&hkShare.lot>0);}else{assert.equal(hkShare.tradable,false);}
  assert.equal(usWarrant.tradable, false);
});

test('partial real snapshot loads only quoted securities and leaves all other prices empty', () => {
  const now=new Date(Date.parse(MARKET_SNAPSHOT.updatedAt)+60_000);
  const stocks = getInitialStocks(now);
  const status = getSnapshotStatus(now);
  assert.ok(MARKET_SNAPSHOT.quotes.length>=100);
  const expectedValidated=MARKET_SNAPSHOT.quotes.filter(quote=>validateMarketSnapshot({quotes:[quote]}).valid).length;
  assert.equal(status.validatedQuoteCount, expectedValidated);
  assert.equal(status.quoteCount, status.freshQuoteCount);
  assert.equal(status.missingQuoteCount, SECURITY_MASTER.length-status.validatedQuoteCount);
  assert.equal(status.totalCount, SECURITY_MASTER.length);
  const quoted=stocks.find(s=>s.id==='SSE:601318');
  const quotedMoutai=stocks.find(s=>s.id==='SSE:600519');
  const unquoted=stocks.find(s=>s.id==='SSE:600004');
  assert.ok(quoted.price>0);
  assert.equal(quoted.quoteMode,'stale');
  assert.ok(quotedMoutai.price>0);
  assert.equal(quotedMoutai.prevCloseVerified,true);
  assert.equal(quotedMoutai.quoteMode,'stale');
  assert.equal(unquoted.price,0);
  assert.equal(unquoted.quoteMode,'missing');
  assert.equal(hasUsableSnapshotQuote(quoted,now),false);
  assert.equal(hasUsableSnapshotQuote(unquoted,now),false);
});

test('snapshot validation rejects duplicate identifiers and invalid prices', () => {
  const result = validateMarketSnapshot({ quotes: [
    { id: 'SSE:600519', price: 100 },
    { id: 'SSE:600519', price: -1 }
  ] });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(error => error.includes('重复')));
  assert.ok(result.errors.some(error => error.includes('无效价格')));
});

test('snapshot validation accepts a known security with a positive quote', () => {
  const result = validateMarketSnapshot({ quotes: [
    { id: 'SSE:600519', symbol: '600519', market: 'A股', currency: 'CNY', price: 1500, changePercent: 1.2, volume: 1000, marketDate: '2026-12-01', retrievedAt: '2026-12-01T00:00:02.000Z', sourceTimestamp: '2026-12-01T00:00:00.000Z', source: '公开收盘行情' }
  ] });
  assert.equal(result.valid, true);
  assert.equal(result.quoteCount, 1);
});

test('a provenance-complete local snapshot quote is usable for simulation', () => {
  assert.equal(hasUsableSnapshotQuote({
    id: 'SSE:600519', market: 'A股', quoteMode: 'snapshot', quoteFresh: true, price: 1500, quoteMarketDate: '2026-12-03', quoteRetrievedAt: new Date().toISOString(), quoteSourceTimestamp: new Date().toISOString(), quoteSource: '公开收盘行情'
  }), true);
  assert.equal(hasUsableSnapshotQuote({
    market: 'A股', quoteMode: 'snapshot', quoteFresh: true, price: 1500, quoteMarketDate: '2026-12-03', quoteRetrievedAt: new Date().toISOString(), quoteSourceTimestamp: '', quoteSource: '公开收盘行情'
  }), false);
});

test('snapshot validation rejects mismatched security identity', () => {
  const result = validateMarketSnapshot({ quotes: [
    { id: 'SSE:600519', symbol: '000001', price: 1500, marketDate: '2026-11-27', source: '公开收盘行情' }
  ] });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(error => error.includes('证券代码与主数据库不一致')));
});

test('freshness gate rejects expired, future-dated and timestamp-less quotes', () => {
  const now = new Date('2026-12-01T12:00:00.000Z');
  assert.equal(getQuoteFreshness({ market: 'A股', marketDate: '2026-12-01', retrievedAt: '2026-12-01T11:59:30.000Z', sourceTimestamp: '2026-12-01T11:59:00.000Z' }, now).fresh, true);
  assert.equal(getQuoteFreshness({ market: 'A股', marketDate: '2026-11-25', retrievedAt: '2026-11-25T11:00:00.000Z', sourceTimestamp: '2026-11-25T10:59:00.000Z' }, now).fresh, false);
  assert.equal(getQuoteFreshness({ market: 'A股', marketDate: '2026-12-01' }, now).fresh, false);
  assert.equal(getQuoteFreshness({ market: 'A股', marketDate: '2026-12-01', retrievedAt: '2026-12-02T11:00:00.000Z', sourceTimestamp: '2026-12-02T10:59:00.000Z' }, now).fresh, false);
});


test('snapshot quote freshness uses source time, not just the recent fetch time', () => {
  const now = new Date('2026-12-01T12:00:00.000Z');
  const staleSource = getQuoteFreshness({
    market:'美股', marketDate:'2026-12-01',
    retrievedAt:'2026-12-01T11:59:30.000Z',
    sourceTimestamp:'2026-12-01T01:00:00.000Z'
  }, now);
  assert.equal(staleSource.fresh, false);
  assert.match(staleSource.reason, /行情源原始时间超过60分钟/);
  const missingSource = getQuoteFreshness({
    market:'港股', marketDate:'2026-12-01', retrievedAt:'2026-12-01T11:59:30.000Z'
  }, now);
  assert.equal(missingSource.fresh, false);
  assert.match(missingSource.reason, /缺少行情源原始时间戳/);
});

test('market snapshot requires per-security source, market, currency and retrieval time', () => {
  const result = validateMarketSnapshot({ quotes: [
    { id: 'SSE:600519', symbol: '600519', price: 1500, marketDate: '2026-12-01', source: 'source' }
  ] });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(error => error.includes('市场或计价货币')));
  assert.ok(result.errors.some(error => error.includes('采集时间')));
});

test('Hong Kong board-lot overrides enable only the specifically verified securities', () => {
  const stocks=getInitialStocks(new Date(Date.parse(MARKET_SNAPSHOT.updatedAt)+60_000));
  for(const [id,lot] of [['HKEX:00700',100],['HKEX:09988',100],['HKEX:03690',100],['HKEX:01810',200]]){
    const stock=stocks.find(item=>item.id===id);
    assert.equal(stock.lot,lot);
    assert.equal(stock.lotVerified,true);
    assert.ok(['snapshot','stale'].includes(stock.quoteMode));
  }
  const verified=stocks.filter(item=>item.market==='港股'&&item.lotVerified===true);
  assert.ok(verified.length>=4);
  assert.ok(verified.every(item=>Number.isInteger(item.lot)&&item.lot>0));
  const unverified=stocks.filter(item=>item.market==='港股'&&item.lotVerified!==true);
  assert.ok(unverified.every(item=>item.tradable===false));
});


test('manual quote expansion increases coverage without manufacturing order books',()=>{
  const now=new Date(Date.parse(MARKET_SNAPSHOT.updatedAt)+60_000);
  const stocks=getInitialStocks(now);
  const status=getSnapshotStatus(now);
  assert.equal(status.marketUpdates['A股'].quoteCount,MARKET_SNAPSHOT.quotes.filter(q=>q.market==='A股'&&!q.id.startsWith('BSE:')&&validateMarketSnapshot({quotes:[q]}).valid).length);
  assert.equal(status.marketUpdates['港股'].quoteCount,MARKET_SNAPSHOT.quotes.filter(q=>q.market==='港股'&&validateMarketSnapshot({quotes:[q]}).valid).length);
  assert.equal(status.marketUpdates['美股'].quoteCount,MARKET_SNAPSHOT.quotes.filter(q=>q.market==='美股'&&!q.id.startsWith('AMEX:')&&validateMarketSnapshot({quotes:[q]}).valid).length);
  assert.ok(stocks.filter(s=>s.quoteMode==='snapshot').every(s=>s.orderBook===null));
});

test('verified IPO listing date controls the first five A-share trading-day exemption',()=>{
  const before=getInitialStocks(new Date('2026-12-01T04:00:00.000Z')).find(s=>s.id==='SSE:688845');
  const first=getInitialStocks(new Date('2026-12-02T04:00:00.000Z')).find(s=>s.id==='SSE:688845');
  const fifth=getInitialStocks(new Date('2026-12-08T04:00:00.000Z')).find(s=>s.id==='SSE:688845');
  const sixth=getInitialStocks(new Date('2026-12-09T04:00:00.000Z')).find(s=>s.id==='SSE:688845');
  assert.equal(before.listingStatus,'UPCOMING');
  assert.equal(before.tradable,false);
  assert.equal(first.ipoFirstFiveTradingDays,true);
  assert.equal(fifth.ipoFirstFiveTradingDays,true);
  assert.equal(sixth.ipoFirstFiveTradingDays,false);
  assert.equal(sixth.tradable,true);
});


test('expanded snapshot passes identity validation while reporting absent depth and control feeds',()=>{
  const status=getSnapshotStatus(new Date(Date.parse(MARKET_SNAPSHOT.updatedAt)+60_000));
  const validation=validateMarketSnapshot(MARKET_SNAPSHOT);
  assert.equal(validation.valid,true);
  assert.equal(status.depthCount,0);
  assert.equal(status.vcmVerifiedCount,0);
  assert.equal(status.luldVerifiedCount,0);
  assert.ok(status.ipoVerifiedCount>=29);
  assert.equal(status.ipoTotalCount,4967);
  assert.equal(status.vcmTotalCount,3211);
  assert.equal(status.luldTotalCount,7367);
  assert.equal(status.vcmMissingCount,600);
  assert.equal(status.hkLotTotalCount,3211);
  assert.ok(status.hkLotVerifiedCount>=4);
  assert.equal(status.hkLotMissingCount,status.hkLotTotalCount-status.hkLotVerifiedCount);
  assert.equal(status.luldMissingCount,7367);
  assert.equal(status.ipoMissingCount,Math.max(0,status.ipoTotalCount-status.ipoVerifiedCount));
  assert.equal(status.ipoStatusUnverifiedCount,Math.max(0,status.ipoTotalCount-status.ipoVerifiedCount));
});


test('A-share quote coverage distinguishes sourced prior closes from verified IPO dates',()=>{
  const now=new Date(Date.parse(MARKET_SNAPSHOT.updatedAt)+60_000);
  const stocks=getInitialStocks(now);
  const quoted=stocks.filter(s=>s.market==='A股'&&s.price>0&&['snapshot','stale'].includes(s.quoteMode));
  const priorCloseVerified=quoted.filter(s=>s.prevCloseVerified===true&&s.prevClose>0);
  const ipoVerified=quoted.filter(s=>s.ipoRuleVerified===true&&/^\d{4}-\d{2}-\d{2}$/.test(s.ipoListingDate));
  assert.equal(quoted.length,MARKET_SNAPSHOT.quotes.filter(q=>q.market==='A股'&&!q.id.startsWith('BSE:')&&validateMarketSnapshot({quotes:[q]}).valid).length);
  assert.ok(priorCloseVerified.length>0);
  assert.ok(ipoVerified.every(s=>s.ipoRuleVerified===true&&/^\\d{4}-\\d{2}-\\d{2}$/.test(s.ipoListingDate)));
  assert.ok(quoted.filter(s=>!s.prevCloseVerified).every(s=>s.prevCloseVerified===false));
});


test('four newly added SSE securities have official listing dates and remain subject to prior-close verification',()=>{
  const stocks=getInitialStocks(new Date(Date.parse(MARKET_SNAPSHOT.updatedAt)+60_000));
  for(const [id,date] of [['SSE:688827','2026-11-10'],['SSE:688826','2026-08-18'],['SSE:688820','2026-04-21'],['SSE:688757','2025-03-25']]){
    const stock=stocks.find(s=>s.id===id);
    assert.equal(stock.listingStatus,'LISTED');
    assert.equal(stock.ipoListingDate,date);
    assert.equal(stock.ipoRuleVerified,true);
    assert.equal(stock.ipoFirstFiveTradingDays,false);
    assert.equal(stock.prevCloseVerified,false);
  }
});


test('HKEX VCM eligibility distinguishes verified non-applicable securities from unknown status',()=>{
  const now=new Date('2026-12-02T04:00:00.000Z');
  const dataset={
    source:'HKEX VCM Securities List',
    effectiveDate:'2026-12-01',
    updatedAt:'2026-12-01T02:00:00.000Z',
    count:1,
    securities:[{id:'HKEX:00700',stockCode:'00700',thresholdPct:10}]
  };
  assert.deepEqual(getVcmEligibility('HKEX:00700',now,dataset),{
    verified:true,applicable:true,thresholdPct:10,source:'HKEX VCM Securities List'
  });
  assert.deepEqual(getVcmEligibility('HKEX:00001',now,dataset),{
    verified:true,applicable:false,thresholdPct:null,source:'HKEX VCM Securities List'
  });
  assert.equal(getVcmEligibility('HKEX:00001',new Date('2027-02-01T04:00:00.000Z'),dataset).verified,false);
});


test('refreshed official HKEX VCM list is loaded with its effective date and full row count',()=>{
  const now=new Date('2026-12-03T04:00:00.000Z');
  const status=getSnapshotStatus(now);
  assert.equal(status.vcmEligibilityKnownCount,3211);
  assert.equal(status.vcmApplicableCount,600);
  assert.equal(status.vcmNotApplicableCount,2611);
  assert.equal(status.vcmEligibilityUnknownCount,0);
  assert.equal(getInitialStocks(now).find(s=>s.id==='HKEX:00001').vcmApplicable,true);
});


test('unified security state separates directory, listing, quote, book, eligibility and execution readiness', () => {
  const now = new Date('2026-12-03T03:00:00.000Z');
  const hk = {
    id:'HKEX:00001', symbol:'00001', displaySymbol:'00001', market:'港股',
    exchange:'香港交易所', securityType:'EQUITY', listingStatus:'LISTED',
    tradable:true, lot:100, lotVerified:true, price:10,
    quoteMode:'snapshot', quoteFresh:true, quoteSource:'verified delayed feed',
    quoteMarketDate:'2026-12-03', quoteRetrievedAt:now.toISOString(), quoteSourceTimestamp:now.toISOString(),
    vcmEligibilityVerified:true, vcmApplicable:false
  };
  const state = getSecurityState(hk, now);
  assert.equal(state.inDirectory, true);
  assert.equal(state.listing.isListed, true);
  assert.equal(state.quote.available, true);
  assert.equal(state.quote.fresh, true);
  assert.equal(state.marketControl.verified, true);
  assert.equal(state.trading.eligible, true);
  assert.equal(state.orderBook.valid, false);
  assert.equal(state.execution.ready, false);
  assert.ok(state.execution.reasons.some(reason => reason.includes('盘口')));
});

test('unified security state blocks US securities without a fresh official LULD state', () => {
  const now = new Date('2026-12-03T15:00:00.000Z');
  const us = {
    id:'NASDAQ:AAPL', symbol:'AAPL', market:'美股', exchange:'NASDAQ',
    securityType:'EQUITY', listingStatus:'LISTED', tradable:true,
    lot:1, lotVerified:true, price:100, quoteMode:'snapshot',
    quoteFresh:true, quoteSource:'delayed quote', quoteMarketDate:'2026-12-03',
    quoteRetrievedAt:now.toISOString(), quoteSourceTimestamp:now.toISOString()
  };
  const state = getSecurityState(us, now);
  assert.equal(state.trading.eligible, false);
  assert.ok(state.trading.reasons.some(reason => reason.includes('LULD')));
});

test('unified security state reports unknown listing and quote provenance independently', () => {
  const state = getSecurityState({
    id:'SSE:999999', symbol:'999999', market:'A股', exchange:'上交所',
    securityType:'UNKNOWN', listingStatus:'UNKNOWN', tradable:false,
    price:0, quoteMode:'missing', quoteFresh:false
  }, new Date('2026-12-03T03:00:00.000Z'));
  assert.equal(state.inDirectory, false);
  assert.equal(state.listing.isListed, false);
  assert.equal(state.quote.available, false);
  assert.equal(state.trading.eligible, false);
  assert.ok(state.trading.reasons.some(reason => reason.includes('上市状态')));
  assert.ok(state.trading.reasons.some(reason => reason.includes('报价')));
});


test('snapshot status exposes per-exchange coverage and failed collection diagnostics', () => {
  const status = getSnapshotStatus(new Date('2026-12-03T12:00:00.000Z'));
  assert.ok(['failed', 'partial', 'success'].includes(status.collectionDiagnostics?.status));
  assert.ok(Number.isInteger(status.collectionDiagnostics?.successfulQuoteUpdates));
  assert.equal(status.coverage?.quotedByExchange?.AMEX?.total, 306);
  assert.equal(status.coverage?.quotedByExchange?.HKEX?.total, 3211);
  assert.ok(status.sourceNote.length > 0);
});

test('the 60-minute gate checks both provider time and retrieval time at the boundary', () => {
  const now = new Date('2026-12-03T12:00:00.000Z');
  const within = {
    market:'A股', marketDate:'2026-12-03',
    retrievedAt:'2026-12-03T11:00:00.000Z',
    sourceTimestamp:'2026-12-03T11:00:00.000Z'
  };
  assert.equal(getQuoteFreshness(within, now).fresh, true);
  assert.equal(getQuoteFreshness({...within, sourceTimestamp:'2026-12-03T10:59:59.999Z'}, now).fresh, false);
  assert.equal(getQuoteFreshness({...within, retrievedAt:'2026-12-03T10:59:59.999Z'}, now).fresh, false);
});

test('unsupported BSE and AMEX quotes are explicitly marked unsupported', () => {
  const now = new Date('2026-12-03T12:00:00.000Z');
  const stocks = getInitialStocks(now);
  assert.equal(stocks.find(s=>s.id.startsWith('BSE:'))?.quoteMode, 'unsupported');
  assert.equal(stocks.find(s=>s.id.startsWith('AMEX:'))?.quoteMode, 'unsupported');
});
