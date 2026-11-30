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
    const typeMap={'股票':'EQUITY','普通股':'EQUITY','ETF':'EQUITY_ETF','股票ETF':'EQUITY_ETF','债券ETF':'BOND_ETF','债券交易型开放式指数基金':'BOND_ETF','货币ETF':'MONEY_MARKET_FUND','货币市场基金':'MONEY_MARKET_FUND','交易型货币市场基金':'MONEY_MARKET_FUND','黄金ETF':'GOLD_ETF','黄金交易型开放式证券投资基金':'GOLD_ETF','商品期货ETF':'COMMODITY_FUTURES_ETF','商品期货交易型开放式指数基金':'COMMODITY_FUTURES_ETF','跨境ETF':'CROSS_BORDER_ETF','跨境交易型开放式指数基金':'CROSS_BORDER_ETF','跨境LOF':'CROSS_BORDER_LOF','跨境上市开放式基金':'CROSS_BORDER_LOF','权证':'WARRANT','债券':'BOND','指数':'INDEX','基金':'FUND','期货':'FUTURE'};
    const securityType=typeMap[typeName]||'UNKNOWN';
    const tradable=['EQUITY','EQUITY_ETF','BOND_ETF','MONEY_MARKET_FUND','GOLD_ETF','COMMODITY_FUTURES_ETF','CROSS_BORDER_ETF','CROSS_BORDER_LOF','WARRANT'].includes(securityType);
    const providerLot=Number(row.lotSize??row.lot??row.unit);
    const lot=Number.isInteger(providerLot)&&providerLot>0?providerLot:market==='A股'&&securityType==='EQUITY'?100:market==='美股'&&securityType==='EQUITY'?1:null;
    const lotVerified=(Number.isInteger(providerLot)&&providerLot>0)||(market==='A股'&&securityType==='EQUITY')||(market==='美股'&&securityType==='EQUITY');
    return [{symbol:providerSymbol,providerSymbol,displaySymbol:code,name:String(row.name||row.enName||code),market,currency,exchange,lot,lotVerified,tickSize:market==='A股'&&securityType==='EQUITY'?0.01:null,sector:'未分类',securityType,tradable,desc:'来自第三方证券搜索结果。证券类别：'+typeName+'；未知类别、港股交易单位或价格最小变动单位未核实的证券不会开放交易。',quoteMode:'demo'}];
  });
}
