import { SECURITY_MASTER } from './marketData.js';

const EXPECTED_EXCHANGE = {
  SSE: { market: 'A股', currency: 'CNY', exchange: '上交所' },
  SZSE: { market: 'A股', currency: 'CNY', exchange: '深交所' },
  BSE: { market: 'A股', currency: 'CNY', exchange: '北交所' },
  HKEX: { market: '港股', currency: 'HKD' },
  NASDAQ: { market: '美股', currency: 'USD' },
  NYSE: { market: '美股', currency: 'USD' },
  AMEX: { market: '美股', currency: 'USD', exchange: 'NYSE American' }
};

export function auditSecurityMaster(securities = SECURITY_MASTER) {
  const countBy = key => Object.fromEntries([...new Set(securities.map(s => String(s[key] ?? '缺失')))]
    .sort().map(value => [value, securities.filter(s => String(s[key] ?? '缺失') === value).length]));
  const duplicates = (keyFn) => {
    const groups = new Map();
    for (const item of securities) {
      const key = keyFn(item);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    return [...groups.entries()].filter(([, rows]) => rows.length > 1)
      .map(([key, rows]) => ({ key, count: rows.length, ids: rows.slice(0, 10).map(x => x.id) }));
  };
  const missingRequired = securities.filter(s =>
    !s.id || !s.symbol || !String(s.name || '').trim() || !s.exchangeCode ||
    !s.market || !s.currency || !s.securityType || !s.listingStatus
  );
  const exchangeMismatches = securities.filter(s => {
    const expected = EXPECTED_EXCHANGE[s.exchangeCode];
    return !expected || s.market !== expected.market || s.currency !== expected.currency ||
      (expected.exchange && s.exchange !== expected.exchange);
  });
  const lotProblems = securities.filter(s =>
    !Number.isFinite(Number(s.lot)) || Number(s.lot) <= 0 || s.lotVerified !== true
  );
  const tradableLotConflicts = securities.filter(s => s.tradable === true && s.lotVerified !== true);
  const nameProblems = securities.filter(s =>
    !String(s.name || '').trim() || /^(unknown|n\/a|null|undefined|\d+)$/i.test(String(s.name || '').trim())
  );
  const ipoStatusUnverified = securities.filter(s => s.market === 'A股' && s.ipoRuleVerified !== true && !s.listingDate);
  const statusCounts = countBy('listingStatus');
  const typeCounts = countBy('securityType');
  const marketCounts = countBy('market');
  const exchangeCounts = countBy('exchangeCode');
  const symbolCollisions = duplicates(s => s.symbol);
  const duplicateIds = duplicates(s => s.id);
  const duplicateExchangeSymbols = duplicates(s => s.exchangeCode && s.symbol ? s.exchangeCode + ':' + s.symbol : '');
  const allStatusesListed = Object.keys(statusCounts).length === 1 && statusCounts.LISTED === securities.length;
  return {
    total: securities.length,
    uniqueSecurityIds: new Set(securities.map(s => s.id).filter(Boolean)).size,
    duplicateIdGroups: duplicateIds,
    duplicateExchangeSymbolGroups: duplicateExchangeSymbols,
    crossExchangeSymbolCollisions: symbolCollisions.filter(group => new Set(group.ids.map(id => id.split(':')[0])).size > 1),
    missingRequiredCount: missingRequired.length,
    missingRequiredSamples: missingRequired.slice(0, 30).map(s => s.id || s.symbol || '(无标识)'),
    exchangeMismatchCount: exchangeMismatches.length,
    exchangeMismatchSamples: exchangeMismatches.slice(0, 30).map(s => ({ id: s.id, exchangeCode: s.exchangeCode, exchange: s.exchange, market: s.market, currency: s.currency })),
    invalidOrUnverifiedLotCount: lotProblems.length,
    invalidOrUnverifiedLotSamples: lotProblems.slice(0, 30).map(s => ({ id: s.id, lot: s.lot, lotVerified: s.lotVerified, tradable: s.tradable })),
    tradableLotConflictCount: tradableLotConflicts.length,
    tradableLotConflictSamples: tradableLotConflicts.slice(0, 30).map(s => ({ id: s.id, lot: s.lot, tradable: s.tradable })),
    suspiciousNameCount: nameProblems.length,
    suspiciousNameSamples: nameProblems.slice(0, 30).map(s => ({ id: s.id, name: s.name })),
    marketCounts, exchangeCounts, typeCounts, statusCounts,
    ipoStatusUnverifiedCount: ipoStatusUnverified.length,
    ipoStatusUnverifiedSamples: ipoStatusUnverified.slice(0,30).map(s=>s.id),
    statusCoverageWarning: allStatusesListed ? '全部记录均标记 LISTED；当前源数据不足以证明停牌、退市及历史状态覆盖完整。' : '',
    nameVerification: '仅完成格式与空值检查；名称真实性须与交易所官方名录逐条核验。',
    lotVerification: '已检查交易单位字段完整性及 tradable/lotVerified 一致性；未核实标记的证券不得按普通股票规则交易。'
  };
}
