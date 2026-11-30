const PROVIDER_URL = 'https://api.ashareapi.com/v1/quote';
const SOURCE_LABEL = 'AshareAPI（免费匿名行情，约 5 分钟缓存）';
const MARKET_TIMEZONES = { 'A股': 'Asia/Shanghai', '港股': 'Asia/Hong_Kong', '美股': 'America/New_York' };
let lastProviderRequestAt = 0;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function respectProviderRateLimit(minIntervalMs) {
  if (!minIntervalMs) return;
  const remaining = minIntervalMs - (Date.now() - lastProviderRequestAt);
  if (remaining > 0) await wait(remaining);
  lastProviderRequestAt = Date.now();
}

function providerSymbol(stock) {
  if (stock.providerSymbol) return stock.providerSymbol;
  if (stock.market === 'A股') { const prefix = String(stock.exchange||'').includes('上交所') ? 'sh' : String(stock.exchange||'').includes('北交所') ? 'bj' : 'sz'; return prefix + stock.symbol; }
  if (stock.market === '港股') return 'hk' + stock.symbol.padStart(5, '0');
  return 'us' + stock.symbol;
}

function retryAfterSeconds(response, payload) {
  const data = payload?.data && !Array.isArray(payload.data) ? payload.data : {};
  const raw = payload?.retry_after_s ?? data.retry_after_s;
  if (raw != null && Number.isFinite(Number(raw)) && Number(raw) >= 0) return Number(raw);
  const header = response?.headers?.get?.('Retry-After');
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const dateDelay = (Date.parse(header) - Date.now()) / 1000;
  return Number.isFinite(dateDelay) ? Math.max(0, dateDelay) : null;
}

function providerReason(payload) {
  const data = payload?.data && !Array.isArray(payload.data) ? payload.data : {};
  return String(payload?.reason || data.reason || payload?.message || payload?.error || '');
}

async function requestQuoteBatch(url, fetcher, options = {}) {
  const minIntervalMs = Number(options.minIntervalMs) || 0;
  const sleep = options.sleep || wait;
  const maxRetryWaitMs = Number.isFinite(Number(options.maxRetryWaitMs))
    ? Math.max(0, Number(options.maxRetryWaitMs))
    : 120_000;
  let lastPayload = null;
  let lastResponse = null;
  let retryAfterSecondsValue = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    await respectProviderRateLimit(minIntervalMs);
    const response = await fetcher(url, { headers: { Accept: 'application/json' } });
    lastResponse = response;

    if (!response.ok) {
      let body = null;
      try { body = await response.json(); } catch {}
      const detail = body?.error || body?.message || (body?.max_codes
        ? '单次最多查询 ' + body.max_codes + ' 只，当前请求 ' + (body.requested_codes || '')
        : '');
      const retryHeader = retryAfterSeconds(response, body);
      const shouldRetry = attempt === 0 && [429, 502, 503, 504].includes(response.status);
      if (shouldRetry) {
        const delaySeconds = retryHeader ?? (response.status === 429 ? 30 : 15);
        retryAfterSecondsValue = delaySeconds;
        if (delaySeconds * 1000 <= maxRetryWaitMs) {
          await sleep(delaySeconds * 1000);
          continue;
        }
      }
      const waitHint = retryAfterSecondsValue != null
        ? '；服务建议等待 ' + Math.ceil(retryAfterSecondsValue) + ' 秒后再试'
        : '';
      throw Object.assign(new Error(
        '行情服务返回 HTTP ' + response.status + (detail ? '：' + detail : '') + waitHint
      ), { retryAfterSeconds: retryAfterSecondsValue });
    }

    const payload = await response.json();
    lastPayload = payload;
    const data = payload?.data && !Array.isArray(payload.data) ? payload.data : {};
    const reason = providerReason(payload);
    const degraded = Boolean(payload?.degraded ?? data.degraded);
    const temporaryUnavailable = payload?.ok === false && /temporarily[_ ]unavailable|temporarily unavailable|暂时不可用/i.test(reason);
    if (attempt === 0 && (degraded || temporaryUnavailable)) {
      const delaySeconds = retryAfterSeconds(response, payload) ?? 15;
      retryAfterSecondsValue = delaySeconds;
      if (delaySeconds * 1000 <= maxRetryWaitMs) {
        await sleep(delaySeconds * 1000);
        continue;
      }
    }
    const finalData = payload?.data && !Array.isArray(payload.data) ? payload.data : {};
    const stillDegraded = Boolean(payload?.degraded ?? finalData.degraded) ||
      (payload?.ok === false && /temporarily[_ ]unavailable|temporarily unavailable|暂时不可用/i.test(providerReason(payload)));
    return { response, payload, retryAfterSeconds: stillDegraded ? retryAfterSecondsValue : null };
  }
  return { response: lastResponse, payload: lastPayload, retryAfterSeconds: retryAfterSecondsValue };
}

export async function fetchMarketQuotes(stocks, fetcher = fetch, options = {}) {
  const uniqueSymbols = [...new Set(stocks.map(providerSymbol))];
  const byProviderSymbol = new Map();
  const notFound = [];
  const errors = [];
  const failedSymbols = [];
  const diagnostics = [];
  let updatedAt = null;
  let stale = false;

  for (let start = 0; start < uniqueSymbols.length; start += 5) {
    const batch = uniqueSymbols.slice(start, start + 5);
    const url = PROVIDER_URL + '?code=' + encodeURIComponent(batch.join(','));
    try {
      const { response, payload, retryAfterSeconds: retryAfter } = await requestQuoteBatch(url, fetcher, options);
      if (!response?.ok) throw new Error('行情请求失败');
      if (payload?.ok === false) {
        const reason = providerReason(payload) || '行情数据源未能提供有效报价';
        const waitHint = retryAfter != null ? '；服务建议等待 ' + Math.ceil(retryAfter) + ' 秒后再试' : '';
        throw Object.assign(new Error(reason + waitHint), { retryAfterSeconds: retryAfter });
      }
      if (payload?.code !== undefined && ![0, 200].includes(Number(payload.code))) {
        throw new Error(payload.message || payload.reason || '行情服务暂不可用（状态码：' + payload.code + '）');
      }

      const data = payload.data ?? payload;
      const rows = Array.isArray(data) ? data : Array.isArray(data.quotes) ? data.quotes : [];
      const batchStale = Boolean(payload.stale ?? data.stale);
      const batchDegraded = Boolean(payload.degraded ?? data.degraded);
      const staleAge = payload.stale_age_s ?? data.stale_age_s ?? null;
      const reason = providerReason(payload);
      if (batchStale || batchDegraded || reason || retryAfter != null) {
        diagnostics.push({
          symbols: batch,
          stale: batchStale || batchDegraded,
          staleAgeSeconds: staleAge != null && Number.isFinite(Number(staleAge)) ? Number(staleAge) : null,
          degraded: batchDegraded,
          retryAfterSeconds: retryAfter,
          reason
        });
      }
      if (batchStale || batchDegraded) stale = true;

      const batchRetrievedAt = new Date().toISOString();
      const grouped = new Map();
      rows.forEach(row => {
        const key = String(row.symbol || '').toLowerCase();
        if (!key) return;
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(row);
      });
      grouped.forEach((history, key) => {
        history.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        const latest = history[0];
        const previous = history.find(row => row !== latest && row.last != null);
        const price = Number(latest.last ?? latest.price);
        const previousClose = Number(previous?.last ?? latest.prevClose);
        const changePercent = Number.isFinite(price) && Number.isFinite(previousClose) && previousClose > 0
          ? (price / previousClose - 1) * 100
          : latest.changePercent == null ? null : Number(latest.changePercent);
        byProviderSymbol.set(key, {
          symbol: latest.symbol,
          price,
          changePercent,
          prevClose: Number.isFinite(previousClose) && previousClose > 0 ? previousClose : null,
          time: latest.date || latest.time || null,
          stale: batchStale || batchDegraded || Boolean(latest.stale),
          staleAgeSeconds: (latest.stale_age_s ?? staleAge) != null && Number.isFinite(Number(latest.stale_age_s ?? staleAge)) ? Number(latest.stale_age_s ?? staleAge) : null,
          staleReason: String(latest.reason || reason || ''),
          marketDate: latest.date || null,
          marketTime: latest.time || null,
          timestampPrecision: latest.time ? 'minute' : 'date',
          retrievedAt: batchRetrievedAt,
          providerCacheAgeSeconds: staleAge != null && Number.isFinite(Number(staleAge)) ? Number(staleAge) : null
        });
      });
      if (Array.isArray(payload.notFound)) notFound.push(...payload.notFound);
      updatedAt = payload.updatedAt || payload.updated_at || updatedAt;
      stale = stale || Boolean(payload.stale);
    } catch (error) {
      const message = error?.message || '行情请求失败';
      errors.push(message);
      failedSymbols.push(...batch);
      diagnostics.push({
        symbols: batch,
        stale: true,
        degraded: true,
        staleAgeSeconds: null,
        retryAfterSeconds: error?.retryAfterSeconds ?? null,
        reason: message
      });
      stale = true;
    }
  }

  const quotes = stocks.flatMap(stock => {
    const row = byProviderSymbol.get(providerSymbol(stock).toLowerCase());
    if (!row) return [];
    const price = Number(row.price);
    if (!Number.isFinite(price) || price <= 0) return [];
    const changePercent = row.changePercent == null ? null : Number(row.changePercent);
    return [{
      symbol: stock.symbol,
      price,
      changePercent: Number.isFinite(changePercent) ? changePercent : null,
      prevClose: row.prevClose == null ? null : Number(row.prevClose),
      time: row.time || null,
      stale: Boolean(row.stale),
      staleAgeSeconds: row.staleAgeSeconds ?? null,
      staleReason: row.staleReason || '',
      marketDate: row.marketDate,
      marketTime: row.marketTime,
      marketTimezone: MARKET_TIMEZONES[stock.market] || null,
      timestampPrecision: row.timestampPrecision,
      retrievedAt: row.retrievedAt,
      delaySeconds: null,
      providerCacheAgeSeconds: row.providerCacheAgeSeconds,
      source: SOURCE_LABEL
    }];
  });
  if (uniqueSymbols.length && !quotes.length && errors.length) throw new Error(errors.join('；'));
  const retrievedAt = new Date().toISOString();
  return { quotes, notFound, updatedAt, retrievedAt, stale, errors, failedSymbols, diagnostics, source: SOURCE_LABEL };
}

export async function searchMarketStocks(keyword, fetcher = fetch) {
  const q=String(keyword||'').trim();
  if(q.length<2)return [];
  const response=await fetcher('https://api.miao.club/api/stock/search?q='+encodeURIComponent(q),{headers:{Accept:'application/json'}});
  if(!response.ok)throw new Error('证券搜索服务返回 HTTP '+response.status);
  const payload=await response.json();
  if(payload.code!==undefined&&![0,200].includes(Number(payload.code)))throw new Error(payload.message||'证券搜索服务暂不可用');
  const data=payload.data??payload;
  const rows=Array.isArray(data)?data:Array.isArray(data.items)?data.items:Array.isArray(data.results)?data.results:[];
  return rows.flatMap(row=>{
    const providerSymbol=String(row.symbol||'').trim();
    const prefix=providerSymbol.slice(0,2).toLowerCase();
    const marketMap={sh:'A股',sz:'A股',bj:'A股',hk:'港股',us:'美股'};
    const market=marketMap[prefix];
    if(!market||!providerSymbol||row.symbol==null)return [];
    const code=String(row.code||providerSymbol.slice(2));
    const currency=market==='港股'?'HKD':market==='美股'?'USD':code.startsWith('900')?'USD':code.startsWith('200')?'HKD':'CNY';
    const exchange=prefix==='sh'?'上交所':prefix==='sz'?'深交所':prefix==='bj'?'北交所':prefix==='hk'?'香港交易所':'美国市场';
    const typeName=String(row.typeName||'未分类');
    const typeMap={'A股':'EQUITY','股票':'EQUITY','普通股':'EQUITY','B股':'B_SHARE','ETF':'EQUITY_ETF','股票ETF':'EQUITY_ETF','债券ETF':'BOND_ETF','债券交易型开放式指数基金':'BOND_ETF','货币ETF':'MONEY_MARKET_FUND','货币市场基金':'MONEY_MARKET_FUND','交易型货币市场基金':'MONEY_MARKET_FUND','黄金ETF':'GOLD_ETF','黄金交易型开放式证券投资基金':'GOLD_ETF','商品期货ETF':'COMMODITY_FUTURES_ETF','商品期货交易型开放式指数基金':'COMMODITY_FUTURES_ETF','跨境ETF':'CROSS_BORDER_ETF','跨境交易型开放式指数基金':'CROSS_BORDER_ETF','跨境LOF':'CROSS_BORDER_LOF','跨境上市开放式基金':'CROSS_BORDER_LOF','权证':'WARRANT','债券':'BOND','指数':'INDEX','基金':'FUND','期货':'FUTURE'};
    const securityType=typeMap[typeName]||'UNKNOWN';
    const tradable=['EQUITY','B_SHARE','EQUITY_ETF','BOND_ETF','MONEY_MARKET_FUND','GOLD_ETF','COMMODITY_FUTURES_ETF','CROSS_BORDER_ETF','CROSS_BORDER_LOF','WARRANT'].includes(securityType);
    const providerLot=Number(row.lotSize??row.lot??row.unit);
    const lot=Number.isInteger(providerLot)&&providerLot>0?providerLot:market==='A股'&&securityType==='EQUITY'?100:market==='美股'&&securityType==='EQUITY'?1:null;
    const lotVerified=(Number.isInteger(providerLot)&&providerLot>0)||(market==='A股'&&securityType==='EQUITY')||(market==='美股'&&securityType==='EQUITY');
    return [{symbol:providerSymbol,providerSymbol,displaySymbol:code,price:0,change:0,name:String(row.name||row.enName||code),market,currency,exchange,lot,lotVerified,tickSize:market==='A股'&&securityType==='EQUITY'?0.01:null,sector:'未分类',securityType,tradable,desc:'来自第三方证券搜索结果。证券类别：'+typeName+'；未知类别、港股交易单位或价格最小变动单位未核实的证券不会开放交易。',quoteMode:'demo'}];
  });
}
