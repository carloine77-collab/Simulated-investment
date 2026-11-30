const PROVIDER_URL = 'https://api.miao.club/api/stock/quote';
const SOURCE_LABEL = '腾讯财经（经 Miao API 转发）';

function providerSymbol(stock) {
  if (stock.providerSymbol) return stock.providerSymbol;
  if (stock.market === 'A股') return (stock.exchange === '上交所' ? 'sh' : 'sz') + stock.symbol;
  if (stock.market === '港股') return 'hk' + stock.symbol.padStart(5, '0');
  return 'us' + stock.symbol;
}

export async function fetchMarketQuotes(stocks) {
  const symbols = stocks.map(providerSymbol);
  const requestSymbols=symbols.slice(0,30);
  const url = PROVIDER_URL + '?symbols=' + encodeURIComponent(requestSymbols.join(','));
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

export async function searchMarketStocks(keyword) {
  const q=String(keyword||'').trim();
  if(q.length<2)return [];
  const response=await fetch('https://api.miao.club/api/stock/search?q='+encodeURIComponent(q),{headers:{Accept:'application/json'}});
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
    return [{symbol:providerSymbol,providerSymbol,displaySymbol:code,name:String(row.name||row.enName||code),market,currency,exchange,lot:market==='A股'?100:market==='美股'?1:null,sector:'未分类',securityType:typeName,tradable:!['指数','基金','债券','期货'].includes(typeName),desc:'来自第三方证券搜索结果。证券类别：'+typeName+'；行业、交易单位及公司资料仍需核实。',quoteMode:'demo'}];
  });
}
