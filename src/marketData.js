const PROVIDER_URL = 'https://api.miao.club/api/stock/quote';
const SOURCE_LABEL = '腾讯财经（经 Miao API 转发）';

function providerSymbol(stock) {
  if (stock.market === 'A股') return (stock.exchange === '上交所' ? 'sh' : 'sz') + stock.symbol;
  if (stock.market === '港股') return 'hk' + stock.symbol.padStart(5, '0');
  return 'us' + stock.symbol;
}

export async function fetchMarketQuotes(stocks) {
  const symbols = stocks.map(providerSymbol);
  const url = PROVIDER_URL + '?symbols=' + encodeURIComponent(symbols.join(','));
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('行情服务返回 HTTP ' + response.status);
  const payload = await response.json();
  // Miao API's public endpoints may use either 0 or HTTP-style 200 for success.
  // Treat other explicit codes as provider errors instead of silently parsing an error payload.
  if (payload.code !== undefined && ![0, 200].includes(Number(payload.code))) {
    throw new Error(payload.message || '行情服务暂不可用（状态码：' + payload.code + '）');
  }
  const data = payload.data || payload;
  const rows = Array.isArray(data.quotes) ? data.quotes : [];
  const byProviderSymbol = new Map(rows.map(row => [String(row.symbol || '').toLowerCase(), row]));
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
      time: row.time || null
    }];
  });
  return {
    quotes,
    notFound: Array.isArray(data.notFound) ? data.notFound : [],
    updatedAt: payload.updatedAt || data.updatedAt || null,
    stale: Boolean(payload.stale || data.stale),
    source: SOURCE_LABEL
  };
}