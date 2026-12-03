import { validateOrderBook } from './orderBook.js';
import sse from './data/sse.json' with { type: 'json' };
import szse from './data/szse.json' with { type: 'json' };
import bse from './data/bse.json' with { type: 'json' };
import hkex from './data/hkex.json' with { type: 'json' };
import nasdaq from './data/nasdaq.json' with { type: 'json' };
import nyse from './data/nyse.json' with { type: 'json' };
import amex from './data/amex.json' with { type: 'json' };
import snapshot from './data/market-snapshot.json' with { type: 'json' };
import masterManifest from './data/security-master-manifest.json' with { type: 'json' };
import archiveManifest from './data/snapshot-archive-manifest.json' with { type: 'json' };
import hkLotOverrides from './data/hk-board-lot-overrides.json' with { type: 'json' };
import ipoOverrides from './data/ipo-status-overrides.json' with { type: 'json' };
import vcmEligibility from './data/vcm-security-list.json' with { type: 'json' };
import { classifySecurity, isAshareIpoPriceLimitExempt, marketDate } from './marketRules.js';

const LOT_OVERRIDES=hkLotOverrides.overrides||{};
const IPO_SECURITIES=ipoOverrides.securities||[];
const IPO_BY_ID=Object.fromEntries(IPO_SECURITIES.map(item=>[item.id,item]));
const VCM_BY_ID=new Map((vcmEligibility.securities||[]).map(item=>[item.id,item]));
const VCM_ELIGIBILITY_MAX_AGE_MS=45*24*60*60*1000;

export function getVcmEligibility(securityId,now=new Date(),dataset=vcmEligibility){
  const updated=Date.parse(dataset?.updatedAt);
  const effective=dataset?.effectiveDate;
  const age=now.getTime()-updated;
  const verified=Number.isFinite(updated)&&age>=0&&age<=VCM_ELIGIBILITY_MAX_AGE_MS&&/^\d{4}-\d{2}-\d{2}$/.test(String(effective||''))&&effective<=marketDate(now,'港股')&&Number(dataset?.count)>0&&Array.isArray(dataset?.securities);
  if(!verified)return {verified:false,applicable:null,thresholdPct:null,reason:'HKEX VCM官方适用名单缺失、尚未生效或已过期'};
  const record=dataset===vcmEligibility?VCM_BY_ID.get(securityId):(dataset.securities||[]).find(item=>item.id===securityId);
  return {verified:true,applicable:Boolean(record),thresholdPct:record?.thresholdPct??null,source:dataset.source||'HKEX'};
}
const BASE_SECURITY_MASTER=[...sse, ...szse, ...bse, ...hkex, ...nasdaq, ...nyse, ...amex];
const BASE_SECURITY_IDS=new Set(BASE_SECURITY_MASTER.map(item=>item.id));
export const SECURITY_MASTER = [...BASE_SECURITY_MASTER,...IPO_SECURITIES.filter(item=>!BASE_SECURITY_IDS.has(item.id))]
  .map(security=>({...security,...(LOT_OVERRIDES[security.id]||{}),...(IPO_BY_ID[security.id]?{listingDate:IPO_BY_ID[security.id].listingDate,ipoRuleVerified:IPO_BY_ID[security.id].ipoRuleVerified===true,ipoSource:IPO_BY_ID[security.id].ipoSource,ipoSourceUrl:IPO_BY_ID[security.id].ipoSourceUrl}:{})}));
const SECURITY_MASTER_ID_SET = new Set(SECURITY_MASTER.map(item => item.id));
export const MARKET_SNAPSHOT = snapshot;
export const SECURITY_MASTER_META = masterManifest;
export const SNAPSHOT_ARCHIVE = archiveManifest;
const quoteById = new Map();
const quoteIdCounts = new Map();
for (const quote of snapshot.quotes || []) {
  if (quote.id) quoteIdCounts.set(quote.id, (quoteIdCounts.get(quote.id) || 0) + 1);
}
for (const quote of snapshot.quotes || []) {
  if (!['BSE','AMEX'].includes(String(quote.id||'').split(':')[0]) && quoteIdCounts.get(quote.id) === 1 && validateMarketSnapshot({ quotes: [quote] }).valid) {
    quoteById.set(quote.id, quote);
  }
}

export const QUOTE_MAX_AGE_MS = { 'A股': 60 * 60 * 1000, '港股': 60 * 60 * 1000, '美股': 60 * 60 * 1000 };
export const SOURCE_QUOTE_MAX_AGE_MS = 60 * 60 * 1000;

export function getQuoteFreshness(quote, now = new Date()) {
  if (!quote || !quote.retrievedAt || !quote.marketDate) return { fresh: false, reason: '缺少逐证券采集时间或交易日' };
  if (!['A股', '港股', '美股'].includes(quote.market)) return { fresh: false, reason: '证券市场缺失或不受支持' };
  const retrievedAt = Date.parse(quote.retrievedAt);
  const sourceTimestamp = Date.parse(quote.sourceTimestamp);
  const marketDate = Date.parse(quote.marketDate + 'T00:00:00Z');
  if (!Number.isFinite(retrievedAt) || !Number.isFinite(marketDate)) return { fresh: false, reason: '行情时间格式无效' };
  if (!Number.isFinite(sourceTimestamp)) return { fresh: false, reason: '缺少行情源原始时间戳' };
  const age = now.getTime() - retrievedAt;
  const sourceAge = now.getTime() - sourceTimestamp;
  if (age < -5 * 60 * 1000) return { fresh: false, reason: '采集时间位于未来' };
  if (sourceAge < -5_000) return { fresh: false, reason: '行情源时间位于未来' };
  if (sourceAge > SOURCE_QUOTE_MAX_AGE_MS) return { fresh: false, reason: '行情源原始时间超过60分钟有效期' };
  const maxAge = QUOTE_MAX_AGE_MS[quote.market] || 72 * 60 * 60 * 1000;
  if (age > maxAge) return { fresh: false, reason: '行情采集时间超过有效期' };
  if (now.getTime() - marketDate > maxAge + 24 * 60 * 60 * 1000) return { fresh: false, reason: '交易所行情日期过旧' };
  return { fresh: true, ageMs: age, sourceAgeMs: sourceAge, reason: '' };
}

function isFreshControlSnapshot(control, now = new Date(), securityId = null, marketDate = null) {
  const timestamp=Date.parse(control?.retrievedAt);
  const sourceTimestamp=Date.parse(control?.sourceTimestamp);
  return Number.isFinite(timestamp) && Number.isFinite(sourceTimestamp) &&
    typeof control?.source === 'string' && control.source.trim().length>0 &&
    typeof control?.securityId === 'string' && control.securityId.length>0 &&
    (!securityId || control.securityId===securityId) &&
    /^\d{4}-\d{2}-\d{2}$/.test(String(control?.marketDate||'')) &&
    (!marketDate || control.marketDate===marketDate) &&
    sourceTimestamp<=timestamp+5_000 && timestamp-sourceTimestamp<=30_000 &&
    now.getTime()-timestamp<=30_000 && timestamp-now.getTime()<=5_000;
}

function isVerifiedVcmSnapshot(control, now = new Date(), securityId = null, date = null) {
  return control?.ruleVerified===true && typeof control.applicable==='boolean' && isFreshControlSnapshot(control,now,securityId,date) &&
    (control.applicable===false || typeof control.monitoring==='boolean') &&
    (control.monitoring!==true || (Number.isFinite(Number(control.referencePrice5mAgo)) && Number(control.referencePrice5mAgo)>0 && [10,15,20].includes(Number(control.thresholdPct)))) &&
    (control.coolingOffUntil==null || Number.isFinite(Date.parse(control.coolingOffUntil)));
}

function isVerifiedLuldSnapshot(control, now = new Date(), securityId = null, date = null) {
  return control?.ruleVerified===true && ['normal','banded','paused'].includes(control.status) && isFreshControlSnapshot(control,now,securityId,date) &&
    (control.status!=='banded' || (Number.isFinite(Number(control.lowerBand)) && Number.isFinite(Number(control.upperBand)) && Number(control.lowerBand)>0 && Number(control.upperBand)>Number(control.lowerBand)));
}


export function getSecurityState(stock, now = new Date()) {
  const profile = classifySecurity(stock);
  const inDirectory = Boolean(stock?.id && SECURITY_MASTER_ID_SET.has(stock.id));
  const listingStatus = String(stock?.listingStatus || "UNKNOWN").toUpperCase();
  const listed = listingStatus === "LISTED";
  const quoteUnsupported = stock?.quoteUnsupported === true || stock?.quoteMode === 'unsupported';
  const quoteAvailable = !quoteUnsupported && Number(stock?.price) > 0 && ["snapshot", "live", "stale"].includes(stock?.quoteMode) && Boolean(stock?.quoteSource);
  const quoteFresh = quoteAvailable && stock?.quoteFresh === true && getQuoteFreshness({market:stock.market,marketDate:stock.quoteMarketDate,retrievedAt:stock.quoteRetrievedAt,sourceTimestamp:stock.quoteSourceTimestamp},now).fresh;
  const bookValid = stock?.orderBookStatus?.valid === true && Boolean(stock?.orderBook);
  const fiveLevelBook = bookValid && stock.orderBook.depthComplete === true &&
    stock.orderBook.levelCount?.bids === 5 && stock.orderBook.levelCount?.asks === 5;
  const controlDate = stock?.quoteMarketDate || marketDate(now, stock?.market);
  let controlReady = true;
  let controlReason = "";
  if (stock?.market === "港股") {
    controlReady = stock.vcmEligibilityVerified === true && (
      stock.vcmApplicable === false ||
      (stock.vcmApplicable === true && isVerifiedVcmSnapshot(stock.vcm, now, stock.id, controlDate))
    );
    if (!controlReady) controlReason = "VCM 适用名单或逐证券动态状态未经官方核验/已过期";
  } else if (stock?.market === "美股") {
    controlReady = isVerifiedLuldSnapshot(stock.luld, now, stock.id, controlDate);
    if (!controlReady) controlReason = "缺少有效的 CTA/UTP SIP LULD 动态状态";
  }
  const reasons = [];
  if (!inDirectory) reasons.push("证券不在证券主目录");
  if (!listed) reasons.push(listingStatus === "UPCOMING" ? "证券尚未上市" : "上市状态未核实");
  if (!profile.isTradable) reasons.push("证券类别或交易单位未满足交易规则");
  if (quoteUnsupported) reasons.push("该交易所当前没有可靠行情源，报价暂不支持");
  else if (!quoteAvailable) reasons.push("没有有效证券报价");
  else if (!quoteFresh) reasons.push("证券报价已过期或来源时间戳不完整");
  if (!controlReady) reasons.push(controlReason);
  if (stock?.market === "A股" && stock.requireVerifiedPreviousClose === true && stock.prevCloseVerified !== true && stock.priceLimitExempt !== true && stock.ipoFirstFiveTradingDays !== true) reasons.push("前收盘价未经核验");
  if (stock?.market === "A股" && stock.requireVerifiedIpoStatus === true && stock.ipoRuleVerified !== true) reasons.push("IPO/上市日期状态未经逐证券核验");
  if (!profile.lotVerified) reasons.push("交易单位未经核验");
  const eligible = reasons.length === 0;
  const executionReasons = [...reasons];
  if (!bookValid) executionReasons.push("没有有效真实盘口");
  else if (!fiveLevelBook) executionReasons.push("盘口未通过完整五档验收");
  return {
    inDirectory,
    listing: { status: listingStatus, isListed: listed },
    quote: {
      available: quoteAvailable, fresh: quoteFresh, unsupported: quoteUnsupported,
      source: stock?.quoteSource || null,
      sourceTimestamp: stock?.quoteSourceTimestamp || null,
      retrievedAt: stock?.quoteRetrievedAt || null,
      reason: quoteAvailable ? (quoteFresh ? "" : stock?.quoteStaleReason || "报价不够新鲜") : "没有有效证券报价"
    },
    orderBook: {
      valid: bookValid, fiveLevel: fiveLevelBook,
      levelCount: stock?.orderBook?.levelCount || null,
      sourceTimestamp: stock?.orderBook?.sourceTimestamp || null,
      retrievedAt: stock?.orderBook?.retrievedAt || null,
      reason: bookValid ? (fiveLevelBook ? "" : "盘口未通过完整五档验收") : (stock?.orderBookStatus?.errors?.join("；") || "没有有效真实盘口")
    },
    marketControl: { verified: controlReady, reason: controlReason },
    trading: { eligible, reasons },
    execution: { ready: eligible && fiveLevelBook, reasons: executionReasons }
  };
}

export function getInitialStocks(now = new Date()) {
  return SECURITY_MASTER.map(security => {
    const ipo=IPO_BY_ID[security.id]||null;
    const currentMarketDate=marketDate(now,'A股');
    const ipoListed=Boolean(ipo?.listingDate && currentMarketDate>=ipo.listingDate);
    const currentSecurity=ipo?{...security,listingStatus:ipoListed?'LISTED':'UPCOMING',tradable:ipoListed,ipoListingDate:ipo.listingDate,ipoRuleVerified:ipo.ipoRuleVerified===true,ipoSource:ipo.ipoSource,ipoSourceUrl:ipo.ipoSourceUrl,ipoSourceType:ipo.ipoSourceType||null,ipoFirstFiveTradingDays:isAshareIpoPriceLimitExempt({...security,...ipo,ipoListingDate:ipo.listingDate},now)}:security;
    const vcmEligibility=currentSecurity.market==='港股'?getVcmEligibility(currentSecurity.id,now):{verified:false,applicable:null,thresholdPct:null};
    const quote = quoteById.get(security.id);
    const quoteUnsupported = ['BSE','AMEX'].includes(String(security.id||'').split(':')[0]);
    const validPrice = Number.isFinite(Number(quote?.price)) && Number(quote.price) > 0;
    const freshness = getQuoteFreshness(quote, now);
    const quoteValid = validPrice && validateMarketSnapshot({ quotes: [quote] }).valid;
    const quoteFresh = quoteValid && freshness.fresh;
    const stock = {
      ...currentSecurity,
      price: validPrice ? Number(quote.price) : 0,
      change: quote?.changePercent != null && Number.isFinite(Number(quote.changePercent)) ? Number(quote.changePercent) : null,
      prevClose: quote?.prevClose != null && Number.isFinite(Number(quote.prevClose)) ? Number(quote.prevClose) : null,
      volume: quote?.volume != null && Number.isFinite(Number(quote.volume)) ? Number(quote.volume) : null,
      turnover: quote?.turnover != null && Number.isFinite(Number(quote.turnover)) ? Number(quote.turnover) : null,
      open: quote?.open != null && Number.isFinite(Number(quote.open)) ? Number(quote.open) : null,
      high: quote?.high != null && Number.isFinite(Number(quote.high)) ? Number(quote.high) : null,
      low: quote?.low != null && Number.isFinite(Number(quote.low)) ? Number(quote.low) : null,
      history: Array.isArray(quote?.history) ? quote.history : [],
      quoteMode: quoteUnsupported ? 'unsupported' : quoteValid ? (quoteFresh ? 'snapshot' : 'stale') : 'missing',
      quoteUnsupported,
      quoteFresh: quoteUnsupported ? false : quoteFresh,
      quoteStaleReason: quoteUnsupported ? '该交易所当前没有可靠行情源，报价暂不支持' : quoteValid ? freshness.reason : '',
      quoteMarketDate: quote?.marketDate || snapshot.marketDate || null,
      quoteMarketTime: quote?.marketTime || null,
      quoteSourceTimestamp: quote?.sourceTimestamp || null,
      quoteRetrievedAt: quote?.retrievedAt || null,
      quoteSource: quote?.source || '尚未采集',
      quoteSourceUrl: quote?.sourceUrl || null,
      priceLimitPct: quote?.priceLimitPct ?? security.priceLimitPct ?? null,
      priceLimitExempt: quote?.priceLimitExempt === true,
      quoteError: quote?.validationError || '',
      orderBook: quote?.orderBook?.depthComplete === true && quote.orderBook.levelCount?.bids === 5 && quote.orderBook.levelCount?.asks === 5 && Date.parse(quote.orderBook.retrievedAt)<=Date.parse(quote.retrievedAt)+5_000 && validateOrderBook(quote.orderBook, now, undefined, {securityId:currentSecurity.id,market:currentSecurity.market,marketDate:quote.marketDate}).valid ? quote.orderBook : null,
      orderBookStatus: quote?.orderBook ? (
        quote.orderBook.depthComplete !== true || quote.orderBook.levelCount?.bids !== 5 || quote.orderBook.levelCount?.asks !== 5
          ? {valid:false,errors:['盘口未通过完整五档验收']}
          : Date.parse(quote.orderBook.retrievedAt)>Date.parse(quote.retrievedAt)+5_000
            ? {valid:false,errors:['盘口采集时间晚于证券行情快照']}
            : validateOrderBook(quote.orderBook, now, undefined, {securityId:currentSecurity.id,market:currentSecurity.market,marketDate:quote.marketDate})
      ) : { valid:false, errors:['尚无真实盘口快照'] },
      requireMarketControlVerification: currentSecurity.market==='美股'||(currentSecurity.market==='港股'&&(!vcmEligibility.verified||vcmEligibility.applicable===true)),
      vcmEligibilityVerified:vcmEligibility.verified,
      vcmApplicable:vcmEligibility.applicable,
      vcmThresholdPct:vcmEligibility.thresholdPct,
      vcmEligibilitySource:vcmEligibility.source||null,
      requireVerifiedPreviousClose: currentSecurity.market==='A股' && ['EQUITY','B_SHARE'].includes(String(currentSecurity.securityType||'').toUpperCase()),
      requireVerifiedIpoStatus: currentSecurity.market==='A股' && ['EQUITY','B_SHARE'].includes(String(currentSecurity.securityType||'').toUpperCase()),
      prevCloseVerified: quote?.prevCloseVerified === true || currentSecurity.prevCloseVerified === true,
      prevCloseMethod: quote?.prevCloseMethod || currentSecurity.prevCloseMethod || null,
      ipoFirstFiveTradingDays: currentSecurity.ipoFirstFiveTradingDays === true || (quote?.ipoFirstFiveTradingDays === true && quote?.ipoRuleVerified === true),
      ipoRuleVerified: currentSecurity.ipoRuleVerified === true || quote?.ipoRuleVerified === true,
      ipoStatus: currentSecurity.market==='A股' ? (currentSecurity.ipoRuleVerified===true ? (currentSecurity.listingStatus==='UPCOMING'?'即将上市 '+(currentSecurity.ipoListingDate||'') : currentSecurity.ipoFirstFiveTradingDays?'上市前五个交易日':'上市日期已核验') : '上市日期未核验') : null,
      vcm: quote?.vcm || null,
      luld: quote?.luld || null
    };
    return { ...stock, securityState: getSecurityState(stock, now) };
  });
}

export function getSnapshotStatus(now = new Date()) {
  const quotes = snapshot.quotes || [];
  const valid = [...quoteById.values()];
  const securitiesByMarket = Object.groupBy ? Object.groupBy(SECURITY_MASTER, s => s.market) : SECURITY_MASTER.reduce((o,s)=>((o[s.market] ||= []).push(s),o),{});
  const freshQuotes = valid.filter(q => getQuoteFreshness(q, now).fresh);
  const staleQuotes = valid.filter(q => !getQuoteFreshness(q, now).fresh);
  const marketUpdates = Object.fromEntries(['A股','港股','美股'].map(market => { const rows=valid.filter(q=>q.market===market); const fresh=rows.filter(q=>getQuoteFreshness(q,now).fresh); const times=rows.map(q=>q.retrievedAt).filter(Boolean).sort(); return [market,{total:securitiesByMarket[market]?.length||0,quoteCount:rows.length,freshCount:fresh.length,staleCount:rows.length-fresh.length,missingCount:Math.max(0,(securitiesByMarket[market]?.length||0)-rows.length),latestRetrievedAt:times.at(-1)||null,latestMarketDate:rows.map(q=>q.marketDate).filter(Boolean).sort().at(-1)||null,sources:[...new Set(rows.map(q=>q.source).filter(Boolean))]}]; }));
  const marketDates = valid.map(q => q.marketDate).filter(Boolean).sort();
  const retrievalTimes = valid.map(q => q.retrievedAt).filter(Boolean).sort();
  const sources = [...new Set(valid.map(q => q.source).filter(Boolean))];
  const depthCount=valid.filter(q=>q.orderBook&&Date.parse(q.orderBook.retrievedAt)<=Date.parse(q.retrievedAt)+5_000&&validateOrderBook(q.orderBook,now,undefined,{securityId:q.id,market:q.market,marketDate:q.marketDate}).valid).length;
  const vcmVerifiedCount=valid.filter(q=>q.market==='港股'&&isVerifiedVcmSnapshot(q.vcm,now,q.id,q.marketDate)).length;
  const luldVerifiedCount=valid.filter(q=>q.market==='美股'&&isVerifiedLuldSnapshot(q.luld,now,q.id,q.marketDate)).length;
  const ipoVerifiedCount=IPO_SECURITIES.filter(s=>s.market==='A股'&&s.ipoRuleVerified===true&&s.listingDate).length;
  const vcmTotalCount=SECURITY_MASTER.filter(s=>s.market==='港股').length;
  const hkLotTotalCount=vcmTotalCount;
  const hkLotVerifiedCount=SECURITY_MASTER.filter(s=>s.market==='港股'&&s.lotVerified===true&&Number.isInteger(s.lot)&&s.lot>0).length;
  const hkLotMissingCount=Math.max(0,hkLotTotalCount-hkLotVerifiedCount);
  const vcmEligibilityRows=SECURITY_MASTER.filter(s=>s.market==='港股').map(s=>getVcmEligibility(s.id,now));
  const vcmEligibilityKnownCount=vcmEligibilityRows.filter(item=>item.verified).length;
  const vcmApplicableCount=vcmEligibilityRows.filter(item=>item.verified&&item.applicable).length;
  const vcmNotApplicableCount=vcmEligibilityRows.filter(item=>item.verified&&!item.applicable).length;
  const vcmEligibilityUnknownCount=vcmTotalCount-vcmEligibilityKnownCount;
  const luldTotalCount=SECURITY_MASTER.filter(s=>s.market==='美股').length;
  const ipoTotalCount=SECURITY_MASTER.filter(s=>s.market==='A股').length;

  return {
    mode: freshQuotes.length ? 'snapshot' : 'missing',
    freshQuoteCount: freshQuotes.length,
    depthCount, vcmVerifiedCount, luldVerifiedCount, vcmTotalCount, luldTotalCount, ipoTotalCount, hkLotTotalCount, hkLotVerifiedCount, hkLotMissingCount,
    vcmMissingCount: vcmEligibilityUnknownCount+Math.max(0,vcmApplicableCount-vcmVerifiedCount), vcmEligibilityKnownCount,vcmApplicableCount,vcmNotApplicableCount,vcmEligibilityUnknownCount, luldMissingCount: Math.max(0,luldTotalCount-luldVerifiedCount), ipoMissingCount: Math.max(0,ipoTotalCount-ipoVerifiedCount),
    ipoStatusUnverifiedCount: SECURITY_MASTER.filter(s=>s.market==='A股'&&!IPO_BY_ID[s.id]&&s.ipoRuleVerified!==true&&!s.listingDate).length, ipoVerifiedCount,
    staleQuoteCount: staleQuotes.length,
    missingQuoteCount: Math.max(0, SECURITY_MASTER.length - valid.length),
    marketUpdates,
    missingQuoteIds: SECURITY_MASTER.filter(s => !quoteById.has(s.id)).map(s => s.id),
    staleQuoteIds: staleQuotes.map(q => q.id),
    updatedAt: snapshot.updatedAt || retrievalTimes.at(-1) || null,
    lastAttemptAt: snapshot.collectionDiagnostics?.lastAttemptAt || snapshot.lastAttemptAt || null,
    marketDate: snapshot.marketDate || marketDates.at(-1) || null,
    source: snapshot.source || (sources.length === 1 ? sources[0] : sources.length ? '多来源（' + sources.length + '）' : '尚未采集'),
    quoteCount: freshQuotes.length,
    validatedQuoteCount: valid.length,
    archiveCount: Array.isArray(archiveManifest.archives) ? archiveManifest.archives.length : 0,
    archivedSnapshots: Array.isArray(archiveManifest.archives) ? archiveManifest.archives : [],
    totalCount: SECURITY_MASTER.length,
    masterUpdatedAt: masterManifest.updatedAt,
    masterSource: masterManifest.sourceName,
    coverage: snapshot.coverage || {},
    sourceNote: snapshot.sourceNote || '',
    collectionDiagnostics: snapshot.collectionDiagnostics || null,
    validation: { ...(snapshot.validation || {}), ...validateMarketSnapshot(snapshot) }
  };
}

export function searchMarketStocks(keyword, options = {}) {
  const q = String(keyword || '').trim().toLocaleLowerCase();
  if (!q) return [];
  const limit = Math.max(1, Math.min(2000, Number(options.limit) || 500));
  const matches = SECURITY_MASTER.filter(item =>
    item.symbol.toLocaleLowerCase().includes(q) ||
    item.displaySymbol.toLocaleLowerCase().includes(q) ||
    item.name.toLocaleLowerCase().includes(q) ||
    item.exchange.toLocaleLowerCase().includes(q)
  );
  matches.sort((a, b) => {
    const aExact = a.symbol.toLocaleLowerCase() === q || a.displaySymbol.toLocaleLowerCase() === q;
    const bExact = b.symbol.toLocaleLowerCase() === q || b.displaySymbol.toLocaleLowerCase() === q;
    if (aExact !== bExact) return aExact ? -1 : 1;
    const aPrefix = a.symbol.toLocaleLowerCase().startsWith(q) || a.name.toLocaleLowerCase().startsWith(q);
    const bPrefix = b.symbol.toLocaleLowerCase().startsWith(q) || b.name.toLocaleLowerCase().startsWith(q);
    return Number(bPrefix) - Number(aPrefix) || a.name.localeCompare(b.name);
  });
  return matches.slice(0, limit);
}

export function hasUsableSnapshotQuote(stock, now = new Date()) {
  if (stock?.quoteMode !== 'snapshot' || stock?.quoteFresh !== true) return false;
  if (!Number.isFinite(Number(stock.price)) || Number(stock.price) <= 0 || !stock.quoteSource || !stock.quoteRetrievedAt || !stock.quoteMarketDate) return false;
  return getQuoteFreshness({ market: stock.market, marketDate: stock.quoteMarketDate, retrievedAt: stock.quoteRetrievedAt, sourceTimestamp: stock.quoteSourceTimestamp }, now).fresh;
}

export function validateMarketSnapshot(nextSnapshot, securities = SECURITY_MASTER) {
  const rows = Array.isArray(nextSnapshot?.quotes) ? nextSnapshot.quotes : [];
  const securityById = new Map(securities.map(s => [s.id, s]));
  const ids = new Set(securityById.keys());
  const seen = new Set();
  const errors = [];
  const depthWarnings = [];
  for (const row of rows) {
    const id = row.id;
    if (!id) errors.push('行情记录缺少证券主键');
    if (id && seen.has(id)) errors.push('证券标识重复：' + id);
    if (id) seen.add(id);
    if (id && !ids.has(id)) errors.push('行情对应的证券主键不在主数据库：' + id);
    if (id && ['BSE','AMEX'].includes(String(id).split(':')[0])) errors.push('行情源暂不支持该交易所：' + id);
    const security = id ? securityById.get(id) : null;
    if (security && row.symbol !== security.symbol) errors.push('证券代码与主数据库不一致：' + id);
    if (security && row.market !== security.market) errors.push('证券市场与主数据库不一致：' + id);
    if (security && row.currency !== security.currency) errors.push('计价货币与主数据库不一致：' + id);
    if (!Number.isFinite(Number(row.price)) || Number(row.price) <= 0) errors.push('无效价格：' + String(id || row.symbol || '空值'));
    for (const field of ['changePercent','prevClose','open','high','low','volume','turnover']) {
      if (row[field] != null && (!Number.isFinite(Number(row[field])) || (['volume','turnover'].includes(field) && Number(row[field]) < 0))) {
        errors.push('无效行情字段 ' + field + '：' + String(id || row.symbol || '空值'));
      }
    }
    if (!row.source) errors.push('缺少逐证券行情来源：' + String(id || row.symbol || '空值'));
    if (!row.sourceTimestamp || !Number.isFinite(Date.parse(row.sourceTimestamp))) errors.push('缺少或无效的行情源原始时间戳：' + String(id || row.symbol || '空值'));
    if (Number.isFinite(Date.parse(row.sourceTimestamp)) && Number.isFinite(Date.parse(row.retrievedAt)) && Date.parse(row.sourceTimestamp) > Date.parse(row.retrievedAt) + 5_000) errors.push('行情源时间晚于采集时间：' + String(id || row.symbol || '空值'));
    if (!row.market || !row.currency) errors.push('缺少证券市场或计价货币：' + String(id || row.symbol || '空值'));
    if (!row.retrievedAt || Number.isNaN(Date.parse(row.retrievedAt))) errors.push('缺少或无效的逐证券采集时间：' + String(id || row.symbol || '空值'));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(row.marketDate || ''))) errors.push('缺少或无效的交易所行情日期：' + String(id || row.symbol || '空值'));
    if (row.open != null && row.high != null && row.low != null && (Number(row.high) < Number(row.low) || Number(row.high) < Number(row.open) || Number(row.low) > Number(row.open) || Number(row.high) < Number(row.price) || Number(row.low) > Number(row.price))) errors.push('OHLC 高低价关系异常：' + String(id || row.symbol || '空值'));
    if (row.prevClose != null && Number(row.prevClose) > 0 && row.changePercent != null) { const implied=(Number(row.price)/Number(row.prevClose)-1)*100; if (Math.abs(implied-Number(row.changePercent))>2) errors.push('价格与涨跌幅偏差异常：' + String(id || row.symbol || '空值')); }
    if (row.orderBook) {
      const depth=validateOrderBook(row.orderBook,new Date(),undefined,{securityId:id,market:row.market,marketDate:row.marketDate});
      if (Number.isFinite(Date.parse(row.retrievedAt)) && Date.parse(row.orderBook.retrievedAt)>Date.parse(row.retrievedAt)+5_000) depthWarnings.push({id,errors:['盘口采集时间晚于该证券行情快照']});
      if (!depth.valid) depthWarnings.push({id,errors:depth.errors});
    }
    if (row.market==='港股') { const eligibility=getVcmEligibility(row.id,new Date()); if (!eligibility.verified || eligibility.applicable===true) { if (!isVerifiedVcmSnapshot(row.vcm,new Date(),row.id,row.marketDate)) depthWarnings.push({id,errors:[eligibility.verified?'适用VCM证券的实时监控数据未提供、无效或已过期':'HKEX VCM适用名单未核验，不能推断该证券不适用']}); } }
    if (row.market==='美股' && !isVerifiedLuldSnapshot(row.luld,new Date(),row.id,row.marketDate)) depthWarnings.push({id,errors:['LULD实时状态未提供、无效或已过期']});
  }
  return { valid: errors.length === 0, errors, depthWarnings, quoteCount: rows.length };
}
