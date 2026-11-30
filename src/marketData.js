import sse from './data/sse.json' assert { type: 'json' };
import szse from './data/szse.json' assert { type: 'json' };
import bse from './data/bse.json' assert { type: 'json' };
import hkex from './data/hkex.json' assert { type: 'json' };
import nasdaq from './data/nasdaq.json' assert { type: 'json' };
import nyse from './data/nyse.json' assert { type: 'json' };
import amex from './data/amex.json' assert { type: 'json' };
import snapshot from './data/market-snapshot.json' assert { type: 'json' };
import masterManifest from './data/security-master-manifest.json' assert { type: 'json' };

export const SECURITY_MASTER = [...sse, ...szse, ...bse, ...hkex, ...nasdaq, ...nyse, ...amex];
export const MARKET_SNAPSHOT = snapshot;
export const SECURITY_MASTER_META = masterManifest;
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
    masterUpdatedAt: masterManifest.updatedAt,
    masterSource: masterManifest.sourceName,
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
    const id = row.id;
    if (!id) errors.push('行情记录缺少证券主键');
    if (id && seen.has(id)) errors.push('证券标识重复：' + id);
    if (id) seen.add(id);
    if (id && !ids.has(id)) errors.push('行情对应的证券主键不在主数据库：' + id);
    if (!Number.isFinite(Number(row.price)) || Number(row.price) <= 0) errors.push('无效价格：' + String(id || row.symbol || '空值'));
    for (const field of ['changePercent','prevClose','open','high','low','volume','turnover']) {
      if (row[field] != null && (!Number.isFinite(Number(row[field])) || (['volume','turnover'].includes(field) && Number(row[field]) < 0))) {
        errors.push('无效行情字段 ' + field + '：' + String(id || row.symbol || '空值'));
      }
    }
    if (!row.source) errors.push('缺少逐证券行情来源：' + String(id || row.symbol || '空值'));
    if (!row.marketDate) errors.push('缺少交易所行情日期：' + String(id || row.symbol || '空值'));
  }
  return { valid: errors.length === 0, errors, quoteCount: rows.length };
}
