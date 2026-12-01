import {
  settlementDateFor, validateOrder, consumeSellableLots
} from './marketRules.js';
import {
  calculateTradeFees, addPositionCostBasisCNY, reducePositionCostBasisCNY
} from './tradingLedger.js';
import { getQuoteFreshness } from './marketData.js';

/**
 * Pure simulation transaction engine.
 * It receives a frozen quote snapshot and returns a new account; it never fetches data,
 * reads browser storage, or mutates React state.
 */
export function executeSimulationTrade({
  account, stock, side, quantity, orderType = '市价单', limitPrice,
  fxRates = { CNY: 1, HKD: 0.91, USD: 7.12 },
  fxData = {}, now = new Date()
}) {
  if (!account || !stock) return { ok: false, reason: '账户或证券信息缺失。' };
  if (!Number.isFinite(Number(stock.price)) || Number(stock.price) <= 0) {
    return { ok: false, reason: '当前没有有效成交报价，已阻止模拟成交。' };
  }
  if (stock.quoteMode === 'stale') return { ok: false, reason: '当前证券报价已过期，已阻止模拟成交。' };
  if (stock.quoteMode === 'snapshot' && (!stock.quoteSource || !getQuoteFreshness({ market: stock.market, marketDate: stock.quoteMarketDate, retrievedAt: stock.quoteRetrievedAt }, now).fresh)) return { ok: false, reason: '行情快照缺少有效逐证券来源/采集时间或已超过有效期，已阻止模拟成交。' };
  if (stock.quoteMode !== 'snapshot') return { ok: false, reason: '当前证券没有有效的行情快照，已阻止模拟成交。请先在聊天中更新行情。' };

  const securityId = stock.id || stock.securityId || (stock.exchangeCode ? stock.exchangeCode + ':' + stock.symbol : null);
  if (!securityId) return { ok: false, reason: '证券唯一标识缺失，已阻止模拟交易。' };
  const current = account.positions.find(p => (p.securityId || p.id || p.symbol) === securityId || (!p.securityId && p.symbol === stock.symbol));
  const qty = Number(quantity);
  const requestedPrice = orderType === '限价单' ? Number(limitPrice) : Number(stock.price);
  const validation = validateOrder({
    stock, side, quantity: qty, price: requestedPrice,
    orderType, position: current, now
  });
  if (!validation.valid) return { ok: false, reason: validation.reason };

  const marketable = orderType === '市价单' ||
    (side === '买入' ? requestedPrice >= stock.price : requestedPrice <= stock.price);
  if (!marketable) {
    const order = {
      id: now.getTime(), securityId, side, symbol: stock.symbol,
      displaySymbol: stock.displaySymbol || stock.symbol, name: stock.name,
      market: stock.market, securityType: validation.profile.instrumentType,
      qty, limitPrice: requestedPrice, currency: stock.currency,
      time: now.toISOString(), status: '等待触发',
      settlementCycle: validation.profile.settlementLabel
    };
    return {
      ok: true, account: { ...account, orders: [order, ...(account.orders || [])] },
      kind: 'limit-order', message: '限价委托已记录。当前系统不模拟自动撮合、队列优先级或部分成交。'
    };
  }

  const price = Number(stock.price);
  const notional = qty * price;
  const feeBreakdown = calculateTradeFees({
    stock: { ...stock, securityType: validation.profile.instrumentType },
    side, notional, settings: account.feeSettings, tradeDate: now
  });
  const fee = feeBreakdown.total;
  const currency = stock.currency || (stock.market === 'A股' ? 'CNY' : stock.market === '港股' ? 'HKD' : 'USD');
  const fxRateToCNY = Number(fxRates[currency]) || 1;
  const cost = notional + (side === '买入' ? fee : -fee);
  const settlementDate = settlementDateFor(stock, now);
  const tradeId = now.getTime();
  const tradeBase = {
    id: tradeId, securityId, side, symbol: stock.symbol,
    displaySymbol: stock.displaySymbol || stock.symbol,
    name: stock.name, market: stock.market,
    securityType: validation.profile.instrumentType, qty, price, fee,
    feeBreakdown, notional, fxRateToCNY,
    fxRateDate: fxData.rateDates?.[currency] || fxData.date || null,
    fxRateSource: fxData.source || '示例汇率',
    currency, time: now.toISOString(), settlementDate,
    sameDayRoundTrip: validation.profile.sameDayRoundTrip,
    status: '模拟成交（人工行情快照）'
  };

  if (side === '买入') {
    if ((Number(account.cash?.[currency]) || 0) < cost) {
      return { ok: false, reason: '该币种现金余额不足。请先在换汇模块模拟兑换，或减少委托数量。' };
    }
    const newLot = {
      id: tradeId, qty, price, acquiredAt: now.toISOString(),
      settlementDate, fxRateToCNY,
      fxRateDate: fxData.rateDates?.[currency] || fxData.date || null
    };
    const positions = current
      ? account.positions.map(p => (p.securityId || p.id || p.symbol) === securityId || (!p.securityId && p.symbol === stock.symbol) ? {
          ...p,
          avg: (p.avg * p.qty + price * qty + fee) / (p.qty + qty),
          costBasisCNY: addPositionCostBasisCNY(p, notional + fee, fxRateToCNY),
          qty: p.qty + qty, last: price,
          lots: [...(p.lots || []), newLot],
          legacyUntrackedQty: Number(p.legacyUntrackedQty) || 0
        } : p)
      : [...account.positions, {
          securityId, symbol: stock.symbol, displaySymbol: stock.displaySymbol || stock.symbol,
          name: stock.name, market: stock.market, currency,
          securityType: validation.profile.instrumentType, exchange: stock.exchange,
          lot: validation.profile.lotSize, lotVerified: validation.profile.lotVerified,
          tickSize: validation.profile.tickSize, providerSymbol: stock.providerSymbol,
          qty, avg: price + fee / qty,
          costBasisCNY: addPositionCostBasisCNY(null, notional + fee, fxRateToCNY),
          last: price, lots: [newLot], legacyUntrackedQty: 0
        }];
    const next = {
      ...account,
      cash: { ...account.cash, [currency]: (Number(account.cash?.[currency]) || 0) - cost },
      positions,
      trades: [tradeBase, ...(account.trades || [])]
    };
    return { ok: true, account: next, kind: 'filled', message: '买入已成交，费用已计入持仓成本。' };
  }

  if (!current) return { ok: false, reason: '没有可卖出的持仓。' };
  const consumed = consumeSellableLots(current, qty, stock, now);
  if (consumed.remainingUnconsumed > 0) {
    return { ok: false, reason: '可卖持仓批次不足，已阻止卖出。' };
  }
  const saleNet = notional - fee;
  const costAllocation = reducePositionCostBasisCNY(current, qty, fxRateToCNY);
  if (saleNet < 0) {
    return { ok: false, reason: '本次费用高于卖出金额，请调整模拟佣金参数后再交易。' };
  }
  const settlement = {
    id: 'settle-' + tradeId, tradeId, securityId, symbol: stock.symbol,
    name: stock.name, market: stock.market, currency,
    amount: saleNet, tradeDate: now.toISOString(),
    settlementDate, status: '待交收'
  };
  const trade = {
    ...tradeBase,
    realizedPnlCNY: saleNet * fxRateToCNY - costAllocation.allocatedCostBasisCNY,
    costBasisAllocatedCNY: costAllocation.allocatedCostBasisCNY,
    settlementAmount: saleNet
  };
  const next = {
    ...account,
    pendingSettlements: [settlement, ...(account.pendingSettlements || [])],
    positions: account.positions.map(p => (p.securityId || p.id || p.symbol) === securityId || (!p.securityId && p.symbol === stock.symbol) ? {
      ...p, qty: p.qty - qty,
      costBasisCNY: costAllocation.remainingCostBasisCNY,
      lots: consumed.lots,
      legacyUntrackedQty: consumed.legacyUntrackedQty
    } : p).filter(p => p.qty > 0),
    trades: [trade, ...(account.trades || [])]
  };
  return {
    ok: true, account: next, kind: 'filled',
    message: '卖出已成交；净款 ' + saleNet.toFixed(2) + ' ' + currency +
      ' 已进入待交收资金，预计 ' + settlementDate + ' 可用（仅按周末估算）。'
  };
}
