const PROVIDER_URL = 'https://api.ashareapi.com/v1/quote';
const SOURCE_LABEL = 'AshareAPI（免费行情）';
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
    await respectProviderRateLimit(Number(options.minIntervalMs) || 0);
    const url = PROVIDER_URL + '?code=' + encodeURIComponent(batch.join(','));
    try {
      const response = await fetcher(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) {
        let detail = '';
        try {
          const body = await response.json();
          detail = body.error || body.message || (body.max_codes ? '单次最多查询 ' + body.max_codes + ' 只，当前请求 ' + (body.requested_codes || batch.length) + ' 只' : '');
        } catch {
          try { detail = await response.text(); } catch {}
        }
        throw new Error('行情服务返回 HTTP ' + response.status + (detail ? '：' + detail : ''));
      }
      const payload = await response.json();
      if (payload.ok === false) {
        throw new Error(payload.reason || payload.message || payload.error || '行情数据源未能提供有效报价');
      }
      if (payload.code !== undefined && ![0, 200].includes(Number(payload.code))) {
        throw new Error(payload.message || payload.reason || '行情服务暂不可用（状态码：' + payload.code + '）');
      }
      const data = payload.data ?? payload;
      const rows = Array.isArray(data) ? data : Array.isArray(data.quotes) ? data.quotes : [];
      const batchStale = Boolean(payload.stale ?? data.stale);
      const batchDegraded = Boolean(payload.degraded ?? data.degraded);
      const staleAge = payload.stale_age_s ?? data.stale_age_s ?? null;
      const reason = payload.reason || data.reason || payload.message || '';
      if (batchStale || batchDegraded || reason) {
        diagnostics.push({
          symbols: batch,
          stale: batchStale || batchDegraded,
          staleAgeSeconds: staleAge != null && Number.isFinite(Number(staleAge)) ? Number(staleAge) : null,
          degraded: batchDegraded,
          reason: String(reason || '')
        });
      }
      if (batchStale || batchDegraded) stale = true;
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
          staleReason: String(latest.reason || reason || '')
        });
      });
      if (Array.isArray(payload.notFound)) notFound.push(...payload.notFound);
      updatedAt = payload.updatedAt || updatedAt;
      stale = stale || Boolean(payload.stale);
    } catch (error) {
      const message = error?.message || '行情请求失败';
      errors.push(message);
      failedSymbols.push(...batch);
      diagnostics.push({ symbols: batch, stale: true, degraded: true, staleAgeSeconds: null, reason: message });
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
      staleReason: row.staleReason || ''
    }];
  });
  if (uniqueSymbols.length && !quotes.length && errors.length) throw new Error(errors.join('；'));
  return { quotes, notFound, updatedAt, stale, errors, failedSymbols, diagnostics, source: SOURCE_LABEL };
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
