import sse from './data/sse.json';
import szse from './data/szse.json';
import bse from './data/bse.json';
import hkex from './data/hkex.json';
import nasdaq from './data/nasdaq.json';
import nyse from './data/nyse.json';
import amex from './data/amex.json';
import snapshot from './data/market-snapshot.json';

export const SECURITY_MASTER = [...sse, ...szse, ...bse, ...hkex, ...nasdaq, ...nyse, ...amex];
export const MARKET_SNAPSHOT = snapshot;
const quoteById = new Map((snapshot.quotes || []).map(q => [q.id || q.symbol, q]));

export function getInitialStocks() {
  return SECURITY_MASTER.map(security => {
    const quote = quoteById.get(security.id) || quoteById.get(security.symbol);
    const validPrice = Number.isFinite(Number(quote?.price)) && Number(quote.price) > 0;
    return {
      ...security,
      price: validPrice ? Number(quote.price) : 0,
      change: quote?.changePercent != null && Number.isFinite(Number(quote.changePercent)) ? Number(quote.changePercent) : null,
      prevClose: quote?.prevClose != null && Number.isFinite(Number(quote.prevClose)) ? Number(quote.prevClose) : null,
      volume: quote?.volume != null && Number.isFinite(Number(quote.volume)) ? Number(quote.volume) : null,
      turnover: quote?.turnover != null && Number.isFinite(Number(quote.turnover)) ? Number(quote.turnover) : null,
      open: quote?.open != null && Number.isFinite(Number(quote.open)) ? Number(quote.open) : null,
      high: quote?.high != null && Number.isFinite(Number(quote.high)) ? Number(quote.high) : null,
      low: quote?.low != null && Number.isFinite(Number(quote.low)) ? Number(quote.low) : null,
      history: Array.isArray(quote?.history) ? quote.history : [],
      quoteMode: validPrice ? 'snapshot' : 'missing',
      quoteMarketDate: quote?.marketDate || snapshot.marketDate || null,
      quoteMarketTime: quote?.marketTime || null,
      quoteRetrievedAt: quote?.retrievedAt || snapshot.updatedAt || null,
      quoteSource: quote?.source || snapshot.source || '尚未采集',
      quoteError: quote?.validationError || ''
    };
  });
}

export function getSnapshotStatus() {
  const quotes = snapshot.quotes || [];
  const valid = quotes.filter(q => Number.isFinite(Number(q.price)) && Number(q.price) > 0);
  return {
    mode: valid.length ? 'snapshot' : 'missing',
    updatedAt: snapshot.updatedAt || null,
    marketDate: snapshot.marketDate || null,
    source: snapshot.source || '尚未采集',
    quoteCount: valid.length,
    totalCount: SECURITY_MASTER.length,
    coverage: snapshot.coverage || {},
    validation: snapshot.validation || {}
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

export function hasUsableSnapshotQuote(stock) {
  return stock?.quoteMode === 'snapshot' &&
    Number.isFinite(Number(stock.price)) && Number(stock.price) > 0 &&
    Boolean(stock.quoteMarketDate || stock.quoteRetrievedAt);
}

export function validateMarketSnapshot(nextSnapshot, securities = SECURITY_MASTER) {
  const rows = Array.isArray(nextSnapshot?.quotes) ? nextSnapshot.quotes : [];
  const ids = new Set(securities.map(s => s.id));
  const seen = new Set();
  const errors = [];
  for (const row of rows) {
    const id = row.id || row.symbol;
    if (!id || seen.has(id)) errors.push('证券标识缺失或重复：' + String(id || '空值'));
    seen.add(id);
    if (!ids.has(id) && !securities.some(s => s.symbol === row.symbol)) errors.push('行情对应的证券不在主数据库：' + id);
    if (!Number.isFinite(Number(row.price)) || Number(row.price) <= 0) errors.push('无效价格：' + id);
    if (row.changePercent != null && !Number.isFinite(Number(row.changePercent))) errors.push('无效涨跌幅：' + id);
    if (row.volume != null && (!Number.isFinite(Number(row.volume)) || Number(row.volume) < 0)) errors.push('无效成交量：' + id);
  }
  return { valid: errors.length === 0, errors, quoteCount: rows.length };
}
