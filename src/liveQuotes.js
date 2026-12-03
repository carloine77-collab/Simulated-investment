import { validateOrderBook } from './orderBook.js';
const ENDPOINTS = ['https://push2.eastmoney.com/api/qt/stock/get','https://82.push2.eastmoney.com/api/qt/stock/get','https://91.push2.eastmoney.com/api/qt/stock/get','https://push2delay.eastmoney.com/api/qt/stock/get'];
const FIELDS = 'f11,f12,f13,f14,f15,f16,f17,f18,f19,f20,f21,f22,f23,f24,f25,f26,f27,f28,f29,f30,f31,f32,f33,f34,f35,f36,f37,f38,f39,f40,f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86,f169,f170';
const SOURCE = '东方财富公开网页行情（实时/延迟状态未获授权核验）';
export const EASTMONEY_UT = 'fa5fd1943c7b386f172d6893dbf1b0c';
const MARKET = {
  SSE: { secid: '1', timezone: 'Asia/Shanghai', market: 'A股', page: code => 'https://quote.eastmoney.com/sh' + code + '.html' },
  SZSE: { secid: '0', timezone: 'Asia/Shanghai', market: 'A股', page: code => 'https://quote.eastmoney.com/sz' + code + '.html' },
  HKEX: { secid: '116', timezone: 'Asia/Hong_Kong', market: '港股', page: code => 'https://quote.eastmoney.com/hk/' + code.padStart(5, '0') + '.html' },
  NASDAQ: { secid: '105', timezone: 'America/New_York', market: '美股', page: code => 'https://quote.eastmoney.com/us/' + code + '.html' },
  NYSE: { secid: '106', timezone: 'America/New_York', market: '美股', page: code => 'https://quote.eastmoney.com/us/' + code + '.html' },
  AMEX: { secid: '107', timezone: 'America/New_York', market: '美股', page: code => 'https://quote.eastmoney.com/us/' + code + '.html' }
};
let callbackSequence = 0;

export function resolveEastmoneySecid(stock = {}) {
  const exchange = String(stock.exchangeCode || '').toUpperCase();
  const symbol = String(stock.symbol || stock.displaySymbol || '').trim().toUpperCase();
  if (exchange === 'BSE' || exchange === 'AMEX') return null;
  const config = MARKET[exchange];
  if (!config || !symbol) return null;
  const code = exchange === 'HKEX' ? symbol.padStart(5, '0') : symbol;
  return { secid: config.secid + '.' + code, code, config };
}

function marketLocalDate(date, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return value.year + '-' + value.month + '-' + value.day;
}

function marketLocalTime(date, timezone) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23', timeZoneName: 'short'
  }).format(date);
}

function parseLocalTimestamp(raw, timezone) {
  const value = String(raw ?? '').trim();
  if (/^\d{10}$/.test(value)) return new Date(Number(value) * 1000);
  if (/^\d{13}$/.test(value)) return new Date(Number(value));
  if (!/^\d{12}(\d{2})?$/.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const hour = Number(value.slice(8, 10));
  const minute = Number(value.slice(10, 12));
  const second = value.length === 14 ? Number(value.slice(12, 14)) : 0;
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(guess));
  const mapped = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
  const representedAsUtc = Date.UTC(mapped.year, mapped.month - 1, mapped.day, mapped.hour, mapped.minute, mapped.second);
  return new Date(guess - (representedAsUtc - guess));
}

function finiteNumber(value) {
  if (value == null || value === '' || value === '-' || value === '--') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function parseEastmoneyQuote(stock, row, retrievedAt = new Date()) {
  const resolved = resolveEastmoneySecid(stock);
  if (!resolved || !row || typeof row !== 'object') throw new Error('无法识别证券对应的东方财富市场代码。');
  const returnedSymbol = String(row.f57 ?? '').trim().toUpperCase();
  const expectedSymbol = resolved.code.toUpperCase();
  const normalizedReturned = stock.market === '港股' ? returnedSymbol.padStart(5, '0') : returnedSymbol;
  if (!returnedSymbol || normalizedReturned !== expectedSymbol) throw new Error('行情返回的证券代码与所选证券不一致。');

  const price = finiteNumber(row.f43);
  const prevClose = finiteNumber(row.f60);
  const sourceTime = parseLocalTimestamp(row.f86, resolved.config.timezone);
  if (!(price > 0)) throw new Error('行情源未返回有效最新价。');
  if (!sourceTime || !Number.isFinite(sourceTime.getTime())) throw new Error('行情源未提供可识别的逐证券更新时间。');

  const retrieved = retrievedAt instanceof Date ? retrievedAt : new Date(retrievedAt);
  if (!Number.isFinite(retrieved.getTime())) throw new Error('本地采集时间无效。');
  if (sourceTime.getTime() > retrieved.getTime() + 120_000) throw new Error('行情源时间位于未来，已拒绝该报价。');

  let changePercent = finiteNumber(row.f170);
  if (changePercent == null && prevClose > 0) changePercent = (price / prevClose - 1) * 100;
  if (changePercent == null) throw new Error('行情源未返回有效涨跌幅。');
  if (prevClose > 0 && Math.abs((price / prevClose - 1) * 100 - changePercent) > 2) {
    throw new Error('最新价、昨收与涨跌幅校验不一致。');
  }

  const sourceAgeMs = retrieved.getTime() - sourceTime.getTime();
  const fresh = sourceAgeMs >= -30_000 && sourceAgeMs <= 90_000;
  const bidPairs = [['f19','f20'],['f17','f18'],['f15','f16'],['f13','f14'],['f11','f12']];
  const askPairs = [['f39','f40'],['f37','f38'],['f35','f36'],['f33','f34'],['f31','f32']];
  const quantityMultiplier = stock.market === 'A股' ? 100 : 1;
  const readLevels = pairs => {
    const rawLevels = pairs.map(([priceField,quantityField]) => {
      const levelPrice = finiteNumber(row[priceField]);
      const rawQuantity = finiteNumber(row[quantityField]);
      if (!(levelPrice > 0) || !(rawQuantity > 0)) return null;
      const quantity = rawQuantity * quantityMultiplier;
      if (!Number.isSafeInteger(quantity) || quantity <= 0) return null;
      return { price: levelPrice, quantity };
    });
    const hasGap = rawLevels.some((level, index) => !level && rawLevels.slice(index + 1).some(Boolean));
    return { levels: rawLevels.filter(Boolean), hasGap };
  };
  const bidBook = readLevels(bidPairs);
  const askBook = readLevels(askPairs);
  const bids = bidBook.levels;
  const asks = askBook.levels;
  const candidateBook = bids.length===5 && asks.length===5 && !bidBook.hasGap && !askBook.hasGap && sourceAgeMs >= -5_000 && sourceAgeMs <= 30_000 ? {
    verified: true,
    depthComplete: bids.length===5&&asks.length===5,
    depthHasGaps: bidBook.hasGap || askBook.hasGap,
    depthGapSides: [bidBook.hasGap ? 'bids' : null, askBook.hasGap ? 'asks' : null].filter(Boolean),
    levelCount: { bids: bids.length, asks: asks.length },
    securityId: stock.id,
    market: stock.market,
    marketDate: marketLocalDate(sourceTime, resolved.config.timezone),
    source: SOURCE + ' · 单次证券报价响应中的五档字段',
    sourceUrl: resolved.config.page(resolved.code),
    retrievedAt: retrieved.toISOString(),
    sourceTimestamp: sourceTime.toISOString(),
    quantityUnit: '股',
    rawQuantityUnit: stock.market === 'A股' ? '手（已换算为股）' : '股',
    bids,
    asks
  } : null;
  const depthErrors = [];
  if (bidBook.hasGap || askBook.hasGap) depthErrors.push('盘口档位存在空档，不能视为连续五档深度');
  if (bids.length !== 5) depthErrors.push('买盘仅解析出 ' + bids.length + '/5 档有效价格和数量');
  if (asks.length !== 5) depthErrors.push('卖盘仅解析出 ' + asks.length + '/5 档有效价格和数量');
  if (sourceAgeMs < -5_000) depthErrors.push('行情源盘口时间位于未来');
  if (sourceAgeMs > 30_000) depthErrors.push('行情源原始盘口数据超过30秒有效期');
  const orderBookCheck = candidateBook
    ? validateOrderBook(candidateBook,retrieved,undefined,{securityId:stock.id,market:stock.market,marketDate:candidateBook.marketDate})
    : {valid:false,errors:depthErrors.length?depthErrors:['盘口字段缺失或不完整，未达到连续五档要求']};
  const orderBook = orderBookCheck.valid ? candidateBook : null;
  const quote = {
    price,
    change: changePercent,
    prevClose,
    volume: finiteNumber(row.f47),
    turnover: finiteNumber(row.f48),
    open: finiteNumber(row.f46),
    high: finiteNumber(row.f44),
    low: finiteNumber(row.f45),
    quoteMode: 'live',
    quoteLive: true,
    quoteFresh: fresh,
    quoteStaleReason: fresh ? '' : '行情源时间距当前超过 90 秒，可能存在延迟或停更',
    quoteMarketDate: marketLocalDate(sourceTime, resolved.config.timezone),
    quoteMarketTime: marketLocalTime(sourceTime, resolved.config.timezone),
    quoteSourceTimestamp: sourceTime.toISOString(),
    quoteRetrievedAt: retrieved.toISOString(),
    quoteSource: SOURCE,
    quoteSourceUrl: resolved.config.page(resolved.code),
    prevCloseVerified: prevClose > 0,
    prevCloseMethod: prevClose > 0 ? '东方财富公开行情字段 f60（昨收）' : null,
    orderBook,
    orderBookStatus: orderBook ? { valid: true, depthComplete: orderBook.depthComplete, levelCount: orderBook.levelCount, errors: [] } : { valid: false, errors: orderBookCheck.errors }
  };
  return quote;
}

export function hasUsableLiveQuote(stock, now = new Date()) {
  if (stock?.quoteMode !== 'live' || stock?.quoteLive !== true || stock?.quoteFresh !== true) return false;
  const retrieved = Date.parse(stock.quoteRetrievedAt);
  const sourceTime = Date.parse(stock.quoteSourceTimestamp);
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (![retrieved, sourceTime, current].every(Number.isFinite)) return false;
  const retrievedAge = current - retrieved;
  const sourceAge = current - sourceTime;
  return retrievedAge >= -5_000 && retrievedAge <= 90_000 && sourceAge >= -30_000 && sourceAge <= 90_000;
}

function requestJsonp(url, timeoutMs = 10_000) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('实时网页行情只能在浏览器页面中请求。'));
  }
  return new Promise((resolve, reject) => {
    const callbackName = '__papertradeEastmoney' + Date.now() + (++callbackSequence);
    const script = document.createElement('script');
    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      try { delete window[callbackName]; } catch { window[callbackName] = undefined; }
      script.onerror = null;
      script.remove();
    };
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error('行情源请求超时；可能受到网络限制或来源限流。'));
    }, timeoutMs);
    window[callbackName] = payload => {
      cleanup();
      resolve(payload);
    };
    script.onerror = () => {
      cleanup();
      reject(new Error('浏览器无法连接公开行情源，可能被网络或来源策略拦截。'));
    };
    script.async = true;
    script.src = url + (url.includes('?') ? '&' : '?') + 'cb=' + encodeURIComponent(callbackName);
    (document.head || document.body).appendChild(script);
  });
}


export function parseEastmoneyTrades(stock, rows, marketDate, retrievedAt = new Date()) {
  const resolved=resolveEastmoneySecid(stock);
  if(!resolved||!Array.isArray(rows))return [];
  const multiplier=stock.market==='A股'?100:1;
  const received=retrievedAt instanceof Date?retrievedAt:new Date(retrievedAt);
  const occurrences=new Map();
  const parsed=[];
  for(const raw of rows){
    const columns=String(raw||'').split(',');
    if(columns.length<5)continue;
    const [clock,rawPrice,rawQuantity,rawAmount,rawSide]=columns;
    const price=finiteNumber(rawPrice);
    const quantity=finiteNumber(rawQuantity);
    const amount=finiteNumber(rawAmount);
    const side=String(rawSide||'').trim();
    if(!(price>0)||!(quantity>0)||!['1','2'].includes(side))continue;
    const digits=String(clock||'').replace(/\D/g,'');
    if(!/^\d{6}$/.test(digits))continue;
    const timestamp=parseLocalTimestamp(String(marketDate).replaceAll('-','')+digits,resolved.config.timezone);
    if(!timestamp||timestamp.getTime()>received.getTime()+5_000)continue;
    const shares=quantity*multiplier;
    if(!Number.isSafeInteger(shares)||shares<=0)continue;
    const time=timestamp.toISOString();
    // The public endpoint has no exchange execution ID. Preserve repeated
    // identical prints with a stable per-signature occurrence ordinal.
    const signature=[stock.id,time,price,shares,amount??'',side].join(':');
    const ordinal=occurrences.get(signature)||0;
    occurrences.set(signature,ordinal+1);
    const id=signature+':'+ordinal;
    parsed.push({id,time,price,quantity:shares,aggressorSide:side==='1'?'买方主动':'卖方主动',sourceOrdinal:ordinal});
  }
  return parsed.sort((a,b)=>Date.parse(a.time)-Date.parse(b.time)||a.sourceOrdinal-b.sourceOrdinal);
}

export async function fetchLiveTrades(stock, marketDate) {
  const resolved=resolveEastmoneySecid(stock);
  if(!resolved)throw new Error('无法识别逐笔成交对应的证券市场代码。');
  const params=new URLSearchParams({
    secid:resolved.secid,fields1:'f1',fields2:'f51,f52,f53,f54,f55',
    pos:'0',lmt:'500',ut:'fa5fd1943c7b386f172d6893dbf1b0c',_:String(Date.now())
  });
  const payload=await requestJsonp('https://push2.eastmoney.com/api/qt/stock/details/get?'+params.toString());
  if(payload?.rc!==0||!Array.isArray(payload?.data?.details))throw new Error('行情源未返回可解析的逐笔成交。');
  return parseEastmoneyTrades(stock,payload.data.details,marketDate,new Date());
}

const HISTORY_ENDPOINT='https://push2his.eastmoney.com/api/qt/stock/kline/get';
const TRENDS_ENDPOINT='https://push2his.eastmoney.com/api/qt/stock/trends2/get';

export function parseEastmoneyKlines(rows) {
  if(!Array.isArray(rows))return [];
  return rows.map(raw=>{
    const parts=String(raw||'').split(',');
    if(parts.length<7)return null;
    const [date,open,close,high,low,volume,amount,amplitude,change,changeAmount,turnover]=parts;
    const values=[open,close,high,low,volume,amount].map(finiteNumber);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||values.slice(0,4).some(value=>!(value>0)))return null;
    return {date,open:values[0],close:values[1],high:values[2],low:values[3],volume:values[4],amount:values[5],amplitude:finiteNumber(amplitude),change:finiteNumber(change),changeAmount:finiteNumber(changeAmount),turnover:finiteNumber(turnover)};
  }).filter(Boolean);
}

export function parseEastmoneyTrends(stock, rows) {
  const resolved=resolveEastmoneySecid(stock);
  if(!resolved||!Array.isArray(rows))return [];
  return rows.map(raw=>{
    const parts=String(raw||'').split(',');
    if(parts.length<2)return null;
    const [clock,rawPrice,rawVolume,rawAmount]=parts;
    const price=finiteNumber(rawPrice);
    if(!(price>0))return null;
    const digits=String(clock||'').replace(/\D/g,'');
    if(!/^\d{12}$/.test(digits))return null;
    const timestamp=parseLocalTimestamp(digits,resolved.config.timezone);
    if(!timestamp)return null;
    return {time:timestamp.toISOString(),label:String(clock),price,volume:finiteNumber(rawVolume),amount:finiteNumber(rawAmount)};
  }).filter(Boolean);
}

export async function fetchHistoricalKlines(stock,{period='daily',limit=180,adjustment='forward'}={}) {
  const resolved=resolveEastmoneySecid(stock);
  if(!resolved)throw new Error('该证券不支持历史K线代码映射。');
  const klt=period==='weekly'?'102':period==='monthly'?'103':'101';
  const params=new URLSearchParams({
    secid:resolved.secid,fields1:'f1,f2,f3,f4,f5,f6',
    fields2:'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    klt,fqt:adjustment==='none'?'0':adjustment==='backward'?'2':'1',
    end:'20500101',lmt:String(Math.min(500,Math.max(1,Number(limit)||180))),
    ut:'fa5fd1943c7b386f172d6893dbf1b0c',_:String(Date.now())
  });
  const payload=await requestJsonp(HISTORY_ENDPOINT+'?'+params.toString());
  if(payload?.rc!==0||!Array.isArray(payload?.data?.klines))throw new Error('历史行情源未返回有效K线。');
  return parseEastmoneyKlines(payload.data.klines);
}

export async function fetchIntradayTrends(stock,{days=1}={}) {
  const resolved=resolveEastmoneySecid(stock);
  if(!resolved)throw new Error('该证券不支持分时行情代码映射。');
  const params=new URLSearchParams({
    secid:resolved.secid,fields1:'f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11',
    fields2:'f51,f52,f53,f54,f55,f56,f57',ndays:String(days),iscr:'0',iscca:'0',
    ut:'fa5fd1943c7b386f172d6893dbf1b0c',_:String(Date.now())
  });
  const payload=await requestJsonp(TRENDS_ENDPOINT+'?'+params.toString());
  if(payload?.rc!==0||!Array.isArray(payload?.data?.trends))throw new Error('分时行情源未返回有效数据。');
  return parseEastmoneyTrends(stock,payload.data.trends);
}
export async function fetchLiveQuote(stock,{includeTrades=false}={}) {
  const resolved = resolveEastmoneySecid(stock);
  if (!resolved) throw new Error('该证券暂不支持当前公开行情源的代码映射。');
  const params = new URLSearchParams({
    secid: resolved.secid,
    fields: FIELDS,
    fltt: '2',
    invt: '2',
    ut: EASTMONEY_UT,
    _: String(Date.now())
  });
  let payload = null, failures = [];
  for (const endpoint of ENDPOINTS) {
    try {
      const candidate = await requestJsonp(endpoint + '?' + params.toString());
      if (candidate?.rc === 0 && candidate?.data) { payload = candidate; break; }
      failures.push(endpoint.split('/')[2] + ': 无有效证券数据');
    } catch (error) {
      failures.push(endpoint.split('/')[2] + ': ' + (error?.message || '请求失败'));
    }
  }
  if (!payload) throw new Error('主行情源及备用节点均不可用：' + failures.join('；'));
  if (payload?.rc !== 0 || !payload?.data) throw new Error('行情源未返回该证券报价（可能不在该数据源覆盖范围内）。');
  const quote=parseEastmoneyQuote(stock,payload.data,new Date());
  if(includeTrades&&quote.orderBook){
    try{
      const trades=await fetchLiveTrades(stock,quote.quoteMarketDate);
      quote.orderBook={...quote.orderBook,trades,tradesRetrievedAt:new Date().toISOString()};
    }catch(error){
      quote.orderBookStatus={valid:true,errors:['盘口有效；逐笔成交暂不可用：'+(error?.message||'来源不可用')]};
    }
  }
  return quote;
}

export function getPriorityQuoteTargets({ stocks = [], positions = [], pendingOrders = [], watchlist = [], selectedId = '', max = 3, offset = 0, now = new Date() } = {}) {
  const byId = new Map(stocks.map(stock => [stock.id, stock]));
  const bySymbol = new Map();
  for (const stock of stocks) {
    const key = String(stock.symbol || '').toUpperCase();
    if (!key) continue;
    const matches = bySymbol.get(key) || [];
    matches.push(stock);
    bySymbol.set(key, matches);
  }

  const identifiers = [
    ...pendingOrders.map(order => order.securityId),
    ...positions.map(position => position.securityId || position.id || position.symbol),
    ...watchlist
  ].filter(Boolean);
  const pendingIds=new Set(pendingOrders.map(order=>order.securityId).filter(Boolean));
  const seen = new Set();
  const ordered = [];
  for (const identifier of identifiers) {
    let stock = byId.get(identifier);
    if (!stock) {
      const matches = bySymbol.get(String(identifier).split(':').at(-1).toUpperCase()) || [];
      if (matches.length === 1) stock = matches[0];
    }
    if (!stock || stock.id === selectedId || seen.has(stock.id) || !resolveEastmoneySecid(stock)) continue;
    seen.add(stock.id);
    ordered.push(stock);
  }

  if (!ordered.length) return [];
  const start = Math.abs(Number(offset) || 0) % ordered.length;
  const rotated = [...ordered.slice(start), ...ordered.slice(0, start)];
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const limit = Math.max(0, Math.floor(Number(max) || 0));
  const targets = [];
  if (limit <= 0) return targets;
  for (const stock of rotated) {
    if(pendingIds.has(stock.id)){
      const tapeTime=Date.parse(stock.orderBook?.tradesRetrievedAt);
      const tapeAge=current-tapeTime;
      if(Number.isFinite(tapeAge)&&tapeAge>=-5_000&&tapeAge<25_000)continue;
    }else if(stock.quoteMode==='live'){
      const retrieved=Date.parse(stock.quoteRetrievedAt);
      const age=current-retrieved;
      if(Number.isFinite(age)&&age>=-5_000&&age<45_000)continue;
    }
    targets.push(stock);
    if (targets.length >= limit) break;
  }
  return targets;
}
