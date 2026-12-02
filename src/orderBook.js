export const ORDER_BOOK_MAX_AGE_MS = 30_000;

const validLevel = level =>
  level && Number.isFinite(Number(level.price)) && Number(level.price) > 0 &&
  Number.isSafeInteger(Number(level.quantity)) && Number(level.quantity) > 0;

export function validateOrderBook(book, now = new Date(), maxAgeMs = ORDER_BOOK_MAX_AGE_MS, expected = {}) {
  const errors = [];
  if (!book || book.verified !== true) errors.push('盘口未标记为已核实');
  if (!book?.source) errors.push('缺少盘口数据来源');
  if (!String(book?.sourceUrl || '').startsWith('https://')) errors.push('缺少可核验的盘口来源链接');
  if (expected.securityId && book?.securityId !== expected.securityId) errors.push('盘口证券唯一标识不匹配');
  if (expected.market && book?.market !== expected.market) errors.push('盘口市场不匹配');
  if (expected.marketDate && book?.marketDate !== expected.marketDate) errors.push('盘口交易日期与行情快照不匹配');
  if (book?.depthHasGaps === true) errors.push('盘口档位存在空档，不能视为连续五档深度');
  if (!book?.retrievedAt || !Number.isFinite(Date.parse(book.retrievedAt))) errors.push('缺少有效盘口采集时间');
  if (!book?.sourceTimestamp || !Number.isFinite(Date.parse(book.sourceTimestamp))) errors.push('缺少行情源原始盘口时间戳');
  const retrievedAt = Date.parse(book?.retrievedAt);
  const sourceTimestamp = Date.parse(book?.sourceTimestamp);
  const age = retrievedAt - now.getTime();
  if (Number.isFinite(age) && age > 5_000) errors.push('盘口采集时间位于未来');
  if (Number.isFinite(age) && -age > maxAgeMs) errors.push('盘口超过30秒有效期');
  if (Number.isFinite(sourceTimestamp) && Number.isFinite(retrievedAt) && sourceTimestamp > retrievedAt + 5_000) errors.push('行情源盘口时间晚于本地采集时间');
  if (Number.isFinite(sourceTimestamp) && now.getTime() - sourceTimestamp > maxAgeMs) errors.push('行情源原始盘口数据超过30秒有效期');
  if (Number.isFinite(sourceTimestamp) && sourceTimestamp - now.getTime() > 5_000) errors.push('行情源盘口时间位于未来');
  for (const side of ['bids', 'asks']) {
    const levels = book?.[side];
    if (!Array.isArray(levels) || levels.length < 1 || levels.length > 5 || !levels.every(validLevel)) {
      errors.push(side === 'bids' ? '买盘必须包含1至5档有效价格和数量' : '卖盘必须包含1至5档有效价格和数量');
      continue;
    }
    for (let i = 1; i < levels.length; i++) {
      const previous = Number(levels[i - 1].price), current = Number(levels[i].price);
      if (side === 'bids' ? current >= previous : current <= previous) errors.push(side === 'bids' ? '买盘档位必须由高到低排列' : '卖盘档位必须由低到高排列');
    }
  }
  if (Array.isArray(book?.bids) && Array.isArray(book?.asks) && validLevel(book.bids[0]) && validLevel(book.asks[0]) && Number(book.bids[0].price) >= Number(book.asks[0].price)) errors.push('盘口交叉或锁定，无法作为正常连续竞价盘口');
  if (book?.trades != null && (!Array.isArray(book.trades) || book.trades.some(t => !t.id || !Number.isFinite(Number(t.price)) || Number(t.price) <= 0 || !Number.isInteger(Number(t.quantity)) || Number(t.quantity) <= 0 || !['买方主动','卖方主动'].includes(t.aggressorSide) || !Number.isFinite(Date.parse(t.time)) || Date.parse(t.time)>Date.parse(book.retrievedAt)+5_000) || new Set((book.trades||[]).map(t=>t.id)).size!==(book.trades||[]).length)) errors.push('逐笔成交必须含唯一编号、价格、整数数量、主动方向和不晚于快照的时间');
  return { valid: errors.length === 0, errors, ageMs: Number.isFinite(age) ? -age : null };
}

export function walkOrderBook({ book, side, quantity, limitPrice = null }) {
  const requested = Math.max(0, Number(quantity) || 0);
  if (!['买入', '卖出'].includes(side) || requested <= 0) return { quantity: 0, remaining: requested, notional: 0, vwap: null, fills: [], slippageBps: null };
  const levels = side === '买入' ? book.asks : book.bids;
  const limit = limitPrice == null ? null : Number(limitPrice);
  let remaining = requested, notional = 0;
  const fills = [];
  for (const level of levels) {
    const price = Number(level.price), available = Number(level.quantity);
    if (limit != null && (side === '买入' ? price > limit : price < limit)) break;
    const fillQty = Math.min(remaining, available);
    if (fillQty <= 0) continue;
    fills.push({ price, quantity: fillQty, level: fills.length + 1 });
    notional += price * fillQty;
    remaining -= fillQty;
    if (remaining <= 0) break;
  }
  const filled = requested - remaining;
  const vwap = filled > 0 ? notional / filled : null;
  const mid = (Number(book.bids[0].price) + Number(book.asks[0].price)) / 2;
  const slippageBps = filled > 0 && mid > 0 ? (side === '买入' ? (vwap - mid) : (mid - vwap)) / mid * 10_000 : null;
  return { quantity: filled, remaining, notional, vwap, fills, midPrice: mid, slippageBps };
}

export function estimateQueueAheadBreakdown(book, side, limitPrice) {
  if (!['买入','卖出'].includes(side)) return { better: 0, same: 0, total: 0 };
  const levels = side === '买入' ? book?.bids : book?.asks;
  const limit = Number(limitPrice);
  if (!Array.isArray(levels) || !Number.isFinite(limit) || limit <= 0) return { better: 0, same: 0, total: 0 };
  let better = 0, same = 0;
  for (const level of levels) {
    const price = Number(level?.price), quantity = Number(level?.quantity);
    if (!Number.isFinite(price) || !Number.isFinite(quantity) || quantity <= 0) continue;
    if (side === '买入' ? price > limit + 1e-9 : price < limit - 1e-9) better += quantity;
    else if (Math.abs(price - limit) <= 1e-9) same += quantity;
  }
  return { better, same, total: better + same };
}

export function estimateQueueAhead(book, side, limitPrice) {
  return estimateQueueAheadBreakdown(book, side, limitPrice).total;
}

/**
 * Conservative queue model for an aggregated public tape.
 * Only prints at the exact limit price with a verified aggressor direction advance the queue.
 * Hidden liquidity, order-level priority and unobserved venues are not inferred.
 */
export function consumeTradeQueue(order, trades = []) {
  let betterAhead = Math.max(0, Number(order?.queueAheadBetter) || 0);
  let sameAhead = Math.max(0, Number(order?.queueAheadSame) || 0);
  // Legacy orders only stored one total; conservatively treat it as same-price queue.
  if (order?.queueAheadBetter == null && order?.queueAheadSame == null) {
    sameAhead = Math.max(0, Number(order?.queueAhead) || 0);
  }
  let remaining = Math.max(0, Number(order?.remainingQty ?? order?.qty) || 0);
  const processed = new Set(order?.processedTradeIds || []);
  const accepted = [];
  const expectedAggressor = order?.side === '买入' ? '卖方主动' : '买方主动';
  const limit = Number(order?.limitPrice);
  const ordered = [...trades].filter(t => t?.id && !processed.has(t.id) && Date.parse(t.time) > Date.parse(order.time || 0)).sort((a,b) => Date.parse(a.time)-Date.parse(b.time));
  for (const trade of ordered) {
    processed.add(trade.id);
    if (trade.aggressorSide !== expectedAggressor) continue;
    const price = Number(trade.price);
    const betterPrint = order.side === '买入' ? price > limit + 1e-9 : price < limit - 1e-9;
    const atLimit = Math.abs(price - limit) <= 1e-9;
    if (!betterPrint && !atLimit) continue;
    let volume = Number(trade.quantity);
    if (betterPrint) {
      const consumed = Math.min(betterAhead, volume);
      betterAhead -= consumed;
      continue;
    }
    const consumed = Math.min(sameAhead, volume);
    sameAhead -= consumed;
    volume -= consumed;
    if (betterAhead <= 0 && sameAhead <= 0 && volume > 0) {
      const fill = Math.min(remaining, volume);
      if (fill > 0) {
        accepted.push({ tradeId: trade.id, price, quantity: fill, time: trade.time });
        remaining -= fill;
      }
    }
    if (remaining <= 0) break;
  }
  const queueAhead = betterAhead + sameAhead;
  return {
    filledQuantity: accepted.reduce((sum, item) => sum + item.quantity, 0),
    remainingQuantity: remaining,
    queueAhead,
    queueAheadBetter: betterAhead,
    queueAheadSame: sameAhead,
    fills: accepted,
    processedTradeIds: [...processed]
  };
}
