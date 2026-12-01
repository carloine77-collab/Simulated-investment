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
  const current = account.positions.find(p => (p.securityId || p.id) === securityId);
  const qty = Number(quantity);
  const requestedPrice = orderType === '限价单' ? Number(limitPrice) : Number(stock.price);
  const reservedSellQty=(account.orders||[]).filter(order=>order.securityId===securityId&&order.side==='卖出').reduce((sum,order)=>sum+(Number(order.qty)||0),0);
  const validation = validateOrder({
    stock, side, quantity: qty, price: requestedPrice,
    orderType, position: current, now
  });
  if (!validation.valid) return { ok: false, reason: validation.reason };
  if(side==='卖出' && qty+reservedSellQty>validation.sellableQty) return {ok:false,reason:'已有未成交卖出委托占用可卖数量；当前可用委托数量为 '+Math.max(0,validation.sellableQty-reservedSellQty)+' 股。'};

  const marketable = orderType === '市价单' ||
    (side === '买入' ? requestedPrice >= stock.price : requestedPrice <= stock.price);
  if (!marketable) {
    const currency=stock.currency||(stock.market==='A股'?'CNY':stock.market==='港股'?'HKD':'USD');
    const estimate=calculateTradeFees({stock:{...stock,securityType:validation.profile.instrumentType,feeShareQuantity:qty},side,notional:qty*requestedPrice,settings:account.feeSettings,tradeDate:now});
    const reservedAmount=side==='买入'?qty*requestedPrice+estimate.total:0;
    const availableCash=(Number(account.cash?.[currency])||0)-(Number(account.reservedCash?.[currency])||0);
    if(side==='买入' && reservedAmount>availableCash) return {ok:false,reason:'可用现金不足；已有委托冻结资金 '+(Number(account.reservedCash?.[currency])||0).toFixed(2)+' '+currency+'。'};
    const order = {
      id: 'order-'+now.getTime()+'-'+securityId+'-'+side+'-'+(account.orders||[]).length, securityId, side, symbol: stock.symbol,
      displaySymbol: stock.displaySymbol || stock.symbol, name: stock.name,
      market: stock.market, securityType: validation.profile.instrumentType,
      qty, limitPrice: requestedPrice, currency, reservedAmount,
      time: now.toISOString(), status: '等待触发',
      settlementCycle: validation.profile.settlementLabel
    };
    return {
      ok: true, account: { ...account, orders: [order, ...(account.orders || [])], reservedCash:{CNY:0,HKD:0,USD:0,...(account.reservedCash||{}),[currency]:(Number(account.reservedCash?.[currency])||0)+reservedAmount} },
      kind: 'limit-order', message: '限价委托已提交；买入委托已冻结预计资金，达到限价后按最新快照模拟成交。'
    };
  }

  const price = Number(stock.price);
  const notional = qty * price;
  const feeBreakdown = calculateTradeFees({
    stock: { ...stock, securityType: validation.profile.instrumentType, feeShareQuantity: qty },
    side, notional, settings: account.feeSettings, tradeDate: now
  });
  const fee = feeBreakdown.total;
  const currency = stock.currency || (stock.market === 'A股' ? 'CNY' : stock.market === '港股' ? 'HKD' : 'USD');
  const fxRateToCNY = Number(fxRates[currency]) || 1;
  const cost = notional + (side === '买入' ? fee : -fee);
  const availableCash=(Number(account.cash?.[currency])||0)-(Number(account.reservedCash?.[currency])||0);
  const settlementDate = settlementDateFor(stock, now);
  const tradeId = 'trade-'+now.getTime()+'-'+securityId+'-'+side+'-'+(account.trades||[]).length;
  const tradeBase = {
    id: tradeId, securityId, side, symbol: stock.symbol, orderType, limitPrice:orderType==='限价单'?requestedPrice:null,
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
    if (availableCash < cost) {
      return { ok: false, reason: '该币种现金余额不足。请先在换汇模块模拟兑换，或减少委托数量。' };
    }
    const newLot = {
      id: tradeId, qty, price, acquiredAt: now.toISOString(),
      settlementDate, fxRateToCNY,
      fxRateDate: fxData.rateDates?.[currency] || fxData.date || null
    };
    const positions = current
      ? account.positions.map(p => (p.securityId || p.id) === securityId ? {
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
    settlementDate, status: '待交收', cashCredited:stock.market==='A股'
  };
  const trade = {
    ...tradeBase,
    realizedPnlCNY: saleNet * fxRateToCNY - costAllocation.allocatedCostBasisCNY,
    costBasisAllocatedCNY: costAllocation.allocatedCostBasisCNY,
    settlementAmount: saleNet
  };
  const next = {
    ...account,
    cash: stock.market==='A股' ? {...account.cash,[currency]:(Number(account.cash?.[currency])||0)+saleNet} : account.cash,
    pendingSettlements: [settlement, ...(account.pendingSettlements || [])],
    positions: account.positions.map(p => (p.securityId || p.id) === securityId ? {
      ...p, qty: p.qty - qty,
      costBasisCNY: costAllocation.remainingCostBasisCNY,
      lots: consumed.lots,
      legacyUntrackedQty: consumed.legacyUntrackedQty
    } : p).filter(p => p.qty > 0),
    trades: [trade, ...(account.trades || [])]
  };
  return {
    ok: true, account: next, kind: 'filled',
    message: stock.market==='A股' ? '卖出已成交；净款已即时计入可用资金，预计 '+settlementDate+' 可转出。' : '卖出已成交；净款 '+saleNet.toFixed(2)+' '+currency+' 已进入待交收资金，预计 '+settlementDate+' 可用。'
  };
}


export function matchPendingLimitOrders({account,stocks,fxRates,fxData,now=new Date()}) {
  if(!account||!Array.isArray(account.orders)||!account.orders.length)return {account,filled:0};
  const quotesById=new Map((stocks||[]).map(stock=>[stock.id,stock]));
  let next=account;
  let filled=0;
  const pending=[...account.orders].sort((a,b)=>String(a.time||'').localeCompare(String(b.time||'')));
  for(const order of pending){
    const quote=quotesById.get(order.securityId);
    if(!quote||quote.quoteMode!=='snapshot'||!quote.quoteSource||Date.parse(quote.quoteRetrievedAt)<=Date.parse(order.time)||!getQuoteFreshness({market:quote.market,marketDate:quote.quoteMarketDate,retrievedAt:quote.quoteRetrievedAt},now).fresh)continue;
    const price=Number(quote.price);
    const triggered=order.side==='买入'?price<=Number(order.limitPrice):price>=Number(order.limitPrice);
    if(!triggered)continue;
    const currency=order.currency||quote.currency;
    const reservedCash={CNY:0,HKD:0,USD:0,...(next.reservedCash||{})};
    reservedCash[currency]=Math.max(0,(Number(reservedCash[currency])||0)-(Number(order.reservedAmount)||Number(order.qty)*Number(order.limitPrice)||0));
    const withoutOrder={...next,orders:next.orders.filter(item=>item.id!==order.id),reservedCash};
    const result=executeSimulationTrade({account:withoutOrder,stock:quote,side:order.side,quantity:order.qty,orderType:'市价单',fxRates,fxData,now});
    if(result.ok){
      const trades=[...result.account.trades];
      if(trades.length)trades[0]={...trades[0],orderId:order.id,orderType:'限价单',limitPrice:Number(order.limitPrice)};
      next={...result.account,trades,orderHistory:[{...order,status:'已成交',filledAt:now.toISOString(),fillPrice:price},...(result.account.orderHistory||[])]};
      filled+=1;
    }else{
      const restored={...reservedCash};
      restored[currency]=(Number(restored[currency])||0)+(Number(order.reservedAmount)||0);
      next={...withoutOrder,orders:[{...order,lastAttemptReason:result.reason},...withoutOrder.orders],reservedCash:restored};
    }
  }
  return {account:next,filled};
}
