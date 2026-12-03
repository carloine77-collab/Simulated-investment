import {
  settlementDateFor, validateOrder, consumeSellableLots, marketDate, isDayOrderExpired
} from './marketRules.js';
import {
  calculateTradeFees, addPositionCostBasisCNY, reducePositionCostBasisCNY, reconcileAccountLedger
} from './tradingLedger.js';
import { getQuoteFreshness } from './marketData.js';
import { hasUsableLiveQuote } from './liveQuotes.js';
import { isUsableReferenceFx } from './fxRates.js';
import { validateOrderBook, walkOrderBook, estimateQueueAhead, estimateQueueAheadBreakdown, consumeTradeQueue } from './orderBook.js';

function incrementalFeeSettings(settings,currency,previousNotional,commissionPaid,additionalNotional){
  const broker=settings?.[currency]||{rate:0,min:0};
  const cumulativeNotional=Math.max(0,Number(previousNotional)||0)+Math.max(0,Number(additionalNotional)||0);
  const targetCommission=Math.max(Number(broker.min)||0,cumulativeNotional*(Number(broker.rate)||0));
  const incremental=Math.max(0,targetCommission-(Number(commissionPaid)||0));
  return {...settings,[currency]:{...broker,rate:0,min:incremental}};
}


function executeDepthSimulationTrade({ account, stock, side, quantity, orderType, limitPrice, fxRates, fxData, now, feeSettingsOverride = null }) {
  const tradeNow=stock.executionTime?new Date(stock.executionTime):now;
  const bookCheck = validateOrderBook(stock.orderBook, now, undefined, {securityId:stock.id||stock.securityId,market:stock.market,marketDate:stock.quoteMarketDate});
  if (!stock.quoteMarketDate || marketDate(now,stock.market)!==stock.quoteMarketDate) return {ok:false,reason:'盘口快照不属于当前交易日，不能用于模拟撮合。'};
  if (!bookCheck.valid) return { ok:false, reason:'五档盘口不可用于撮合：'+bookCheck.errors.join('；')+'。' };
  const securityId = stock.id || stock.securityId;
  if (!securityId) return { ok:false, reason:'证券唯一标识缺失，已阻止模拟交易。' };
  const current = account.positions.find(p => (p.securityId || p.id) === securityId);
  const qty = Number(quantity);
  const requestedPrice = orderType === '限价单' ? Number(limitPrice) : Number(stock.price);
  const validation = validateOrder({ stock, side, quantity:qty, price:requestedPrice, orderType, position:current, now });
  if (!validation.valid) return { ok:false, reason:validation.reason };
  const reservedSellQty=(account.orders||[]).filter(order=>order.securityId===securityId&&order.side==='卖出').reduce((sum,order)=>sum+(Number(order.remainingQty??order.qty)||0),0);
  if(side==='卖出' && qty+reservedSellQty>validation.sellableQty) return {ok:false,reason:'已有未成交卖出委托占用可卖数量；当前可用委托数量为 '+Math.max(0,validation.sellableQty-reservedSellQty)+' 股。'};
  const bookFill = walkOrderBook({book:stock.orderBook,side,quantity:qty,limitPrice:orderType==='限价单'?requestedPrice:null});
  for (const fill of bookFill.fills) {
    const levelCheck=validateOrder({stock:{...stock,price:fill.price,partialFillExecution:true},side,quantity:fill.quantity,price:fill.price,orderType:'市价单',position:current,now});
    if (!levelCheck.valid) return {ok:false,reason:'盘口第'+fill.level+'档价格未通过交易规则校验：'+levelCheck.reason};
  }
  if (orderType !== '限价单' && bookFill.quantity <= 0) return {ok:false,reason:'五档盘口没有可成交对手盘，市价单未成交。'};
  const currency=stock.currency||(stock.market==='A股'?'CNY':stock.market==='港股'?'HKD':'USD');
  const remaining = Math.max(0, qty-bookFill.quantity);
  const nextOrderId = 'depth-order-'+now.getTime()+'-'+securityId+'-'+side+'-'+(account.orders||[]).length;
  let nextAccount = account;
  let trade = null;
  if (bookFill.quantity > 0) {
    const result = executeSimulationTrade({
      account, stock:{...stock,price:bookFill.vwap,orderBook:null,partialFillExecution:true}, side,
      quantity:bookFill.quantity, orderType:'市价单', fxRates, fxData, now, feeSettingsOverride
    });
    if (!result.ok) return result;
    nextAccount=result.account;
    trade=nextAccount.trades?.[0]||null;
    if (trade) {
      const trades=[...nextAccount.trades];
      trades[0]={...trade,orderType,limitPrice:orderType==='限价单'?requestedPrice:null,requestedQty:qty,unfilledQty:remaining,executionMode:'五档盘口逐档撮合',status:'模拟成交（五档盘口逐档撮合）',depthFills:bookFill.fills,midPrice:bookFill.midPrice,slippageBps:bookFill.slippageBps};
      nextAccount={...nextAccount,trades};
    }
  }
  let pendingOrder = null;
  let orderHistory = [...(nextAccount.orderHistory||[])];
  if (remaining > 0 && orderType === '限价单') {
    const priorCommission=Number(trade?.feeBreakdown?.brokerage)||0;
    const priorNotional=Number(trade?.notional)||0;
    const remainingFeeSettings=incrementalFeeSettings(account.feeSettings,currency,priorNotional,priorCommission,remaining*requestedPrice);
    const estimate=calculateTradeFees({stock:{...stock,securityType:validation.profile.instrumentType,feeShareQuantity:remaining},side,notional:remaining*requestedPrice,settings:remainingFeeSettings,tradeDate:tradeNow});
    const reserve = side==='买入' ? remaining*requestedPrice+estimate.total : 0;
    const available=(Number(nextAccount.cash?.[currency])||0)-(Number(nextAccount.reservedCash?.[currency])||0);
    if (side==='买入' && reserve>available+1e-8) {
      orderHistory=[{id:nextOrderId,securityId,side,qty:remaining,limitPrice:requestedPrice,currency,time:now.toISOString(),status:'余量撤销（可用资金不足）',reason:'部分成交后剩余委托资金不足',executionMode:'五档盘口撮合'},...orderHistory];
    } else {
      pendingOrder={id:nextOrderId,securityId,side,symbol:stock.symbol,displaySymbol:stock.displaySymbol||stock.symbol,name:stock.name,market:stock.market,securityType:validation.profile.instrumentType,qty:remaining,remainingQty:remaining,limitPrice:requestedPrice,currency,reservedAmount:reserve,filledNotional:priorNotional,commissionPaid:priorCommission,queueAhead:estimateQueueAhead(stock.orderBook,side,requestedPrice),queueAheadBetter:estimateQueueAheadBreakdown(stock.orderBook,side,requestedPrice).better,queueAheadSame:estimateQueueAheadBreakdown(stock.orderBook,side,requestedPrice).same,processedTradeIds:(stock.orderBook.trades||[]).map(t=>t.id),time:now.toISOString(),timeInForce:'DAY',expireDate:marketDate(now,stock.market),status:bookFill.quantity>0?'部分成交，等待排队':'等待排队',executionMode:'公开逐笔成交队列估算',settlementCycle:validation.profile.settlementLabel};
      const reservedCash={CNY:0,HKD:0,USD:0,...(nextAccount.reservedCash||{})};
      reservedCash[currency]=(Number(reservedCash[currency])||0)+reserve;
      nextAccount={...nextAccount,reservedCash,orders:[pendingOrder,...(nextAccount.orders||[])]};
    }
  } else if (remaining > 0) {
    orderHistory=[{id:nextOrderId,securityId,side,qty:remaining,currency,time:now.toISOString(),status:'部分成交，余量撤销',reason:'五档可见深度不足，市价单剩余数量按IOC规则撤销',executionMode:'五档盘口逐档撮合'},...orderHistory];
  }
  if (orderHistory.length !== (nextAccount.orderHistory||[]).length) nextAccount={...nextAccount,orderHistory};
  return {
    ok:true,account:nextAccount,kind:bookFill.quantity>0?'filled':'limit-order',
    filledQuantity:bookFill.quantity,remainingQuantity:remaining,depthFill:bookFill,
    message:bookFill.quantity>0
      ? (remaining>0?'已按五档盘口部分成交；限价单余量进入队列，市价单余量已撤销。':'已按五档盘口逐档成交。')
      : '限价单未立即成交，已按当前同价位可见挂单量估算队列位置。'
  };
}

/**
 * Pure simulation transaction engine.
 * It receives a frozen quote snapshot and returns a new account; it never fetches data,
 * reads browser storage, or mutates React state.
 */
export function executeSimulationTrade({
  account, stock, side, quantity, orderType = '市价单', limitPrice,
  fxRates = { CNY: 1, HKD: 0.91, USD: 7.12 },
  fxData = {}, now = new Date(), feeSettingsOverride = null
}) {
  if (!account || !stock) return { ok: false, reason: '账户或证券信息缺失。' };
  if (!Number.isFinite(Number(stock.price)) || Number(stock.price) <= 0) {
    return { ok: false, reason: '当前没有有效成交报价，已阻止模拟成交。' };
  }
  if (!['snapshot','live'].includes(stock.quoteMode)) return { ok: false, reason: stock.quoteMode === 'unsupported' ? '该交易所当前没有可靠行情源，已阻止模拟成交。' : '当前证券没有有效的行情快照，已阻止模拟成交。请先更新行情。' };
  const quoteFreshness = getQuoteFreshness({
    market: stock.market, marketDate: stock.quoteMarketDate,
    retrievedAt: stock.quoteRetrievedAt, sourceTimestamp: stock.quoteSourceTimestamp
  }, now);
  if (!stock.quoteSource || !stock.market || !stock.quoteMarketDate || !quoteFreshness.fresh) {
    return { ok: false, reason: '报价来源信息不完整或已超过60分钟有效期（' + (quoteFreshness.reason || '缺少逐证券来源') + '），已阻止模拟成交。' };
  }
  if (stock.quoteMode === 'live' && !hasUsableLiveQuote(stock, now)) return { ok: false, reason: '当前公开行情报价超过实时快照有效期，已阻止模拟成交。' };
  const tradeCurrency=stock.currency||(stock.market==='A股'?'CNY':stock.market==='港股'?'HKD':'USD');
  if(tradeCurrency!=='CNY'&&!isUsableReferenceFx(fxData,tradeCurrency,now))return {ok:false,reason:tradeCurrency+'参考汇率缺失或过期，交易引擎已阻止外币成交及人民币成本记账。'};
  if (stock.orderBook && !['港股','美股'].includes(stock.market)) return executeDepthSimulationTrade({account,stock,side,quantity,orderType,limitPrice,fxRates,fxData,now,feeSettingsOverride});
  if (!stock.quoteMarketDate || marketDate(now,stock.market)!==stock.quoteMarketDate) return {ok:false,reason:'没有当日有效五档盘口时，只能在报价所属交易日按参考价模拟；请先更新该证券当日行情。'};
  const tradeNow=stock.executionTime?new Date(stock.executionTime):now;

  const securityId = stock.id || stock.securityId || (stock.exchangeCode ? stock.exchangeCode + ':' + stock.symbol : null);
  if (!securityId) return { ok: false, reason: '证券唯一标识缺失，已阻止模拟交易。' };
  const current = account.positions.find(p => (p.securityId || p.id) === securityId);
  const qty = Number(quantity);
  const requestedPrice = orderType === '限价单' ? Number(limitPrice) : Number(stock.price);
  const reservedSellQty=(account.orders||[]).filter(order=>order.securityId===securityId&&order.side==='卖出').reduce((sum,order)=>sum+(Number(order.remainingQty??order.qty)||0),0);
  const validation = validateOrder({
    stock, side, quantity: qty, price: requestedPrice,
    orderType, position: current, now:tradeNow
  });
  if (!validation.valid) return { ok: false, reason: validation.reason };
  if(side==='卖出' && qty+reservedSellQty>validation.sellableQty) return {ok:false,reason:'已有未成交卖出委托占用可卖数量；当前可用委托数量为 '+Math.max(0,validation.sellableQty-reservedSellQty)+' 股。'};

  const marketable = orderType === '市价单' ||
    (side === '买入' ? requestedPrice >= stock.price : requestedPrice <= stock.price);
  if (!marketable) {
    const currency=stock.currency||(stock.market==='A股'?'CNY':stock.market==='港股'?'HKD':'USD');
    const estimate=calculateTradeFees({stock:{...stock,securityType:validation.profile.instrumentType,feeShareQuantity:qty},side,notional:qty*requestedPrice,settings:feeSettingsOverride||account.feeSettings,tradeDate:tradeNow});
    const reservedAmount=side==='买入'?qty*requestedPrice+estimate.total:0;
    const availableCash=(Number(account.cash?.[currency])||0)-(Number(account.reservedCash?.[currency])||0);
    if(side==='买入' && reservedAmount>availableCash) return {ok:false,reason:'可用现金不足；已有委托冻结资金 '+(Number(account.reservedCash?.[currency])||0).toFixed(2)+' '+currency+'。'};
    const order = {
      id: 'order-'+now.getTime()+'-'+securityId+'-'+side+'-'+(account.orders||[]).length, securityId, side, symbol: stock.symbol,
      displaySymbol: stock.displaySymbol || stock.symbol, name: stock.name,
      market: stock.market, securityType: validation.profile.instrumentType,
      qty, limitPrice: requestedPrice, currency, reservedAmount,
      time: now.toISOString(), timeInForce:'DAY', expireDate:marketDate(now,stock.market), status: '等待触发',
      settlementCycle: validation.profile.settlementLabel,
      executionMode: '参考价触发（无五档盘口）', queueModel: '未模拟'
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
    side, notional, settings: feeSettingsOverride||account.feeSettings, tradeDate: tradeNow
  });
  const fee = feeBreakdown.total;
  const currency = stock.currency || (stock.market === 'A股' ? 'CNY' : stock.market === '港股' ? 'HKD' : 'USD');
  const fxRateToCNY = currency==='CNY' ? 1 : Number(fxData?.rates?.[currency]);
  if(!Number.isFinite(fxRateToCNY)||fxRateToCNY<=0)return {ok:false,reason:currency+'参考汇率无效，已阻止人民币持仓成本记账。'};
  const cost = notional + (side === '买入' ? fee : -fee);
  const availableCash=(Number(account.cash?.[currency])||0)-(Number(account.reservedCash?.[currency])||0);
  const settlementDate = settlementDateFor(stock, tradeNow);
  const tradeId = 'trade-'+tradeNow.getTime()+'-'+securityId+'-'+side+'-'+(account.trades||[]).length;
  const tradeBase = {
    id: tradeId, securityId, side, symbol: stock.symbol, orderType, limitPrice:orderType==='限价单'?requestedPrice:null,
    displaySymbol: stock.displaySymbol || stock.symbol,
    name: stock.name, market: stock.market,
    securityType: validation.profile.instrumentType, qty, price, fee,
    feeBreakdown, notional, fxRateToCNY,
    fxRateDate: fxData.rateDates?.[currency] || fxData.date || null,
    fxRateSource: fxData.source || '示例汇率',
    currency, time: tradeNow.toISOString(), settlementDate,
    sameDayRoundTrip: validation.profile.sameDayRoundTrip,
    status: '模拟成交（公开行情参考价，无盘口）',
    executionMode: '公开网页行情参考价成交（无五档盘口）', queueModel: '未模拟', slippageBps: null
  };

  if (side === '买入') {
    if (availableCash < cost) {
      return { ok: false, reason: '该币种现金余额不足。请先在换汇模块模拟兑换，或减少委托数量。' };
    }
    const newLot = {
      id: tradeId, qty, price, acquiredAt: tradeNow.toISOString(),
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
  const consumed = consumeSellableLots(current, qty, stock, tradeNow);
  if (consumed.remainingUnconsumed > 0) {
    return { ok: false, reason: '可卖持仓批次不足，已阻止卖出。' };
  }
  const saleNet = notional - fee;
  const costAllocation = reducePositionCostBasisCNY(current, qty, fxRateToCNY);
  if (saleNet < 0) {
    return { ok: false, reason: '本次费用高于卖出金额，请调整模拟佣金参数后再交易。' };
  }
  const cashCreditedImmediately = stock.market === 'A股' && validation.profile.instrumentType !== 'B_SHARE';
  const settlement = {
    id: 'settle-' + tradeId, tradeId, securityId, symbol: stock.symbol,
    name: stock.name, market: stock.market, currency,
    amount: saleNet, tradeDate: tradeNow.toISOString(),
    settlementDate, status: '待交收', cashCredited:cashCreditedImmediately
  };
  const trade = {
    ...tradeBase,
    realizedPnlCNY: saleNet * fxRateToCNY - costAllocation.allocatedCostBasisCNY,
    costBasisAllocatedCNY: costAllocation.allocatedCostBasisCNY,
    settlementAmount: saleNet
  };
  const next = {
    ...account,
    cash: cashCreditedImmediately ? {...account.cash,[currency]:(Number(account.cash?.[currency])||0)+saleNet} : account.cash,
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
    message: cashCreditedImmediately ? '卖出已成交；净款已即时计入可用资金，预计 '+settlementDate+' 可转出。' : '卖出已成交；净款 '+saleNet.toFixed(2)+' '+currency+' 已进入待交收资金，预计 '+settlementDate+' 可用。'
  };
}


export function cancelPendingOrder(account,id,now=new Date()) {
  if(!account||!Array.isArray(account.orders)) return {ok:false,account,reason:'账户或委托列表缺失。'};
  const order=account.orders.find(item=>item.id===id);
  if(!order) return {ok:false,account,reason:'未找到可撤销委托。'};
  const currency=order.currency||'CNY';
  const reservedCash={CNY:0,HKD:0,USD:0,...(account.reservedCash||{})};
  if(order.side==='买入'&&currency in reservedCash) {
    reservedCash[currency]=Math.max(0,(Number(reservedCash[currency])||0)-(Number(order.reservedAmount)||0));
  }
  const cancelled={...order,status:'已撤销',cancelledAt:now.toISOString()};
  const next=reconcileAccountLedger({
    ...account,
    orders:account.orders.filter(item=>item.id!==id),
    reservedCash,
    orderHistory:[cancelled,...(account.orderHistory||[])]
  });
  return {ok:true,account:next,order:cancelled};
}

export function expirePendingOrders(account,now=new Date()){
  if(!account||!Array.isArray(account.orders)||!account.orders.length)return account;
  const expired=[];
  const active=[];
  for(const order of account.orders){
    const orderDate=order.expireDate||marketDate(new Date(order.time||now),order.market);
    const today=marketDate(now,order.market);
    if(order.timeInForce!=='GTC'&&isDayOrderExpired(order.market,orderDate,now))expired.push({...order,status:'已过期',expiredAt:now.toISOString(),reason:'当日有效委托跨交易日未成交'});
    else active.push(order);
  }
  if(!expired.length)return account;
  const next={...account,orders:active,orderHistory:[...expired,...(account.orderHistory||[])]};
  return reconcileAccountLedger(next);
}

export function matchPendingLimitOrders({account,stocks,fxRates,fxData,now=new Date()}) {
  if(!account)return {account,filled:0};
  const currentAccount=expirePendingOrders(account,now);
  if(!Array.isArray(currentAccount.orders)||!currentAccount.orders.length)return {account:currentAccount,filled:0};
  const quotesById=new Map((stocks||[]).map(stock=>[stock.id,stock]));
  let next=currentAccount;
  let filled=0;
  const pending=[...currentAccount.orders].sort((a,b)=>String(a.time||'').localeCompare(String(b.time||'')));
  for(const order of pending){
    const quote=quotesById.get(order.securityId);
    const quoteFresh=Boolean(quote?.quoteSource)&&getQuoteFreshness({market:quote.market,marketDate:quote.quoteMarketDate,retrievedAt:quote.quoteRetrievedAt,sourceTimestamp:quote.quoteSourceTimestamp},now).fresh;
    const snapshotUsable=quote?.quoteMode==='snapshot'&&quoteFresh;
    const liveUsable=quote?.quoteMode==='live'&&quoteFresh&&hasUsableLiveQuote(quote,now);
    if(!quote||(!snapshotUsable&&!liveUsable)||!quote.quoteSource||Date.parse(quote.quoteRetrievedAt)<=Date.parse(order.time))continue;
    const orderCurrency=order.currency||quote.currency||'CNY';
    if(!isUsableReferenceFx(fxData,orderCurrency,now)){
      next={...next,orders:next.orders.map(item=>item.id===order.id?{...item,lastAttemptReason:'该币种参考汇率缺失或超过7天未更新；已阻止挂单成交。'}:item)};
      continue;
    }
    if (['港股','美股'].includes(order.market || quote.market)) {
      if (marketDate(now,quote.market)!==quote.quoteMarketDate) continue;
      const limit=Number(order.limitPrice), marketPrice=Number(quote.price);
      const triggered=order.side==='买入'?marketPrice<=limit:marketPrice>=limit;
      if (!triggered) continue;
      const remainingQty=Math.max(0,Number(order.remainingQty??order.qty)||0);
      if (!remainingQty) continue;
      const currency=order.currency||quote.currency||'CNY';
      const reservedCash={CNY:0,HKD:0,USD:0,...(next.reservedCash||{})};
      reservedCash[currency]=Math.max(0,(Number(reservedCash[currency])||0)-(Number(order.reservedAmount)||0));
      const withoutOrder={...next,orders:next.orders.filter(item=>item.id!==order.id),reservedCash};
      const result=executeSimulationTrade({
        account:withoutOrder,stock:{...quote,orderBook:null},side:order.side,
        quantity:remainingQty,orderType:'限价单',limitPrice:limit,
        fxRates,fxData,now
      });
      if (!result.ok) {
        next={...next,orders:next.orders.map(item=>item.id===order.id?{...item,lastAttemptReason:result.reason}:item)};
        continue;
      }
      const trades=[...result.account.trades];
      if(trades.length)trades[0]={...trades[0],orderId:order.id,orderType:'限价单',limitPrice:limit,executionMode:'简化参考报价触发',status:'模拟成交（参考报价触发）',requestedQty:remainingQty,unfilledQty:0};
      next={...result.account,orderHistory:[{...order,status:'已成交',filledAt:now.toISOString(),fillPrice:marketPrice,executionMode:'简化参考报价触发'},...(result.account.orderHistory||[])],trades};
      filled+=1;
      continue;
    }
    if (order.executionMode === '公开逐笔成交队列估算') {
      if (!quote.orderBook || marketDate(now,quote.market)!==quote.quoteMarketDate || !validateOrderBook(quote.orderBook, now, undefined, {securityId:quote.id,market:quote.market,marketDate:quote.quoteMarketDate}).valid) continue;
      const queue = consumeTradeQueue(order, quote.orderBook.trades || []);
      if (queue.filledQuantity <= 0) {
        next={...next,orders:next.orders.map(item=>item.id===order.id?{...item,queueAhead:queue.queueAhead,queueAheadBetter:queue.queueAheadBetter,queueAheadSame:queue.queueAheadSame,processedTradeIds:queue.processedTradeIds}:item)};
        continue;
      }
      const totalRemaining=Math.max(1,Number(order.remainingQty??order.qty)||1);
      const originalReserve=Number(order.reservedAmount)||0;
      const currency=order.currency||quote.currency;
      const reservedCash={CNY:0,HKD:0,USD:0,...(next.reservedCash||{})};
      reservedCash[currency]=Math.max(0,(Number(reservedCash[currency])||0)-originalReserve);
      const withoutOrder={...next,orders:next.orders.filter(item=>item.id!==order.id),reservedCash};
      const fillPrice=Number(order.limitPrice);
      const priorNotional=Number(order.filledNotional)||0;
      const priorCommission=Number(order.commissionPaid)||0;
      const fillNotional=queue.filledQuantity*fillPrice;
      const feeSettingsOverride=incrementalFeeSettings(next.feeSettings,currency,priorNotional,priorCommission,fillNotional);
      const result=executeSimulationTrade({account:withoutOrder,stock:{...quote,price:fillPrice,orderBook:null,partialFillExecution:true,executionTime:queue.fills.at(-1)?.time},side:order.side,quantity:queue.filledQuantity,orderType:'市价单',fxRates,fxData,now,feeSettingsOverride});
      if (!result.ok) {
        next={...next,orders:next.orders.map(item=>item.id===order.id?{...item,lastAttemptReason:result.reason,queueAhead:queue.queueAhead,queueAheadBetter:queue.queueAheadBetter,queueAheadSame:queue.queueAheadSame,processedTradeIds:queue.processedTradeIds}:item)};
        continue;
      }
      const residual=queue.remainingQuantity;
      const newFilledNotional=priorNotional+fillNotional;
      const newCommissionPaid=priorCommission+(Number(result.account.trades?.[0]?.feeBreakdown?.brokerage)||0);
      const residualFees=residual>0?calculateTradeFees({stock:{...quote,feeShareQuantity:residual},side:order.side,notional:residual*fillPrice,settings:incrementalFeeSettings(next.feeSettings,currency,newFilledNotional,newCommissionPaid,residual*fillPrice),tradeDate:now}).total:0;
      const remainingReserve=residual>0&&order.side==='买入'?residual*Number(order.limitPrice)+residualFees:0;
      const residualOrder=residual>0?{...order,qty:residual,remainingQty:residual,reservedAmount:remainingReserve,filledNotional:newFilledNotional,commissionPaid:newCommissionPaid,queueAhead:queue.queueAhead,queueAheadBetter:queue.queueAheadBetter,queueAheadSame:queue.queueAheadSame,processedTradeIds:queue.processedTradeIds,status:'部分成交，继续排队'}:null;
      const nextReserved={CNY:0,HKD:0,USD:0,...(result.account.reservedCash||{})};
      if(residualOrder&&order.side==='买入')nextReserved[currency]=(Number(nextReserved[currency])||0)+remainingReserve;
      const trades=[...result.account.trades];
      const queueMid=(Number(quote.orderBook.bids[0].price)+Number(quote.orderBook.asks[0].price))/2;
      const queueSlippage=queueMid>0?(order.side==='买入'?(fillPrice-queueMid):(queueMid-fillPrice))/queueMid*10000:null;
      if(trades.length)trades[0]={...trades[0],orderId:order.id,orderType:'限价单',limitPrice:fillPrice,executionMode:'逐笔成交队列模拟',status:'模拟成交（公开逐笔成交队列）',queueFills:queue.fills,requestedQty:totalRemaining,unfilledQty:residual,midPrice:queueMid,slippageBps:queueSlippage};
      next={...result.account,reservedCash:nextReserved,orders:residualOrder?[residualOrder,...(result.account.orders||[])]:result.account.orders,orderHistory:[{...order,qty:queue.filledQuantity,status:residual>0?'部分成交':'已成交',filledAt:now.toISOString(),fillPrice,queueFills:queue.fills},...(result.account.orderHistory||[])],trades};
      filled+=1;
      continue;
    }
    if (!quote.orderBook || marketDate(now,quote.market)!==quote.quoteMarketDate ||
        !validateOrderBook(quote.orderBook,now,undefined,{securityId:quote.id,market:quote.market,marketDate:quote.quoteMarketDate}).valid) continue;
    const remainingQty=Math.max(0,Number(order.remainingQty??order.qty)||0);
    const bookFill=walkOrderBook({book:quote.orderBook,side:order.side,quantity:remainingQty,limitPrice:Number(order.limitPrice)});
    if(bookFill.quantity<=0){
      const queueBreakdown=estimateQueueAheadBreakdown(quote.orderBook,order.side,Number(order.limitPrice));
      const queueAhead=queueBreakdown.total;
      const processedTradeIds=(quote.orderBook.trades||[]).map(trade=>trade.id);
      next={...next,orders:next.orders.map(item=>item.id===order.id?{...item,executionMode:'公开逐笔成交队列估算',queueAhead,queueAheadBetter:queueBreakdown.better,queueAheadSame:queueBreakdown.same,processedTradeIds,status:'已进入盘口队列，等待逐笔成交'}:item)};
      continue;
    }
    const currency=order.currency||quote.currency;
    const oldReserve=Number(order.reservedAmount)||0;
    const releaseReserve=order.side==='买入'&&remainingQty>0?oldReserve*(bookFill.quantity/remainingQty):0;
    const reservedWithoutOrder={CNY:0,HKD:0,USD:0,...(next.reservedCash||{})};
    reservedWithoutOrder[currency]=Math.max(0,(Number(reservedWithoutOrder[currency])||0)-oldReserve);
    const withoutOrder={...next,orders:next.orders.filter(item=>item.id!==order.id),reservedCash:reservedWithoutOrder};
    const priorNotional=Number(order.filledNotional)||0;
    const priorCommission=Number(order.commissionPaid)||0;
    const fillNotional=Number(bookFill.notional)||bookFill.vwap*bookFill.quantity;
    const feeSettingsOverride=incrementalFeeSettings(next.feeSettings,currency,priorNotional,priorCommission,fillNotional);
    const result=executeSimulationTrade({
      account:withoutOrder,
      stock:{...quote,price:bookFill.vwap,orderBook:null,partialFillExecution:true,executionTime:now.toISOString()},
      side:order.side,quantity:bookFill.quantity,orderType:'市价单',fxRates,fxData,now,feeSettingsOverride
    });
    if(!result.ok){
      next={...next,orders:next.orders.map(item=>item.id===order.id?{...item,lastAttemptReason:result.reason}:item)};
      continue;
    }
    const residual=remainingQty-bookFill.quantity;
    const newFilledNotional=priorNotional+fillNotional;
    const newCommissionPaid=priorCommission+(Number(result.account.trades?.[0]?.feeBreakdown?.brokerage)||0);
    const residualFee=residual>0?calculateTradeFees({
      stock:{...quote,feeShareQuantity:residual},side:order.side,notional:residual*Number(order.limitPrice),
      settings:incrementalFeeSettings(next.feeSettings,currency,newFilledNotional,newCommissionPaid,residual*Number(order.limitPrice)),tradeDate:now
    }).total:0;
    const newReserve=residual>0&&order.side==='买入'?residual*Number(order.limitPrice)+residualFee:0;
    const nextReserved={CNY:0,HKD:0,USD:0,...(result.account.reservedCash||{})};
    nextReserved[currency]=(Number(nextReserved[currency])||0)+newReserve;
    const residualOrder=residual>0?{...order,qty:residual,remainingQty:residual,reservedAmount:newReserve,filledNotional:newFilledNotional,commissionPaid:newCommissionPaid,executionMode:'公开逐笔成交队列估算',queueAhead:queue.queueAhead,queueAheadBetter:queue.queueAheadBetter,queueAheadSame:queue.queueAheadSame,processedTradeIds:(quote.orderBook.trades||[]).map(trade=>trade.id),status:'部分成交，继续等待盘口',lastAttemptReason:null}:null;
    const trades=[...result.account.trades];
    if(trades.length)trades[0]={...trades[0],orderId:order.id,orderType:'限价单',limitPrice:Number(order.limitPrice),requestedQty:remainingQty,unfilledQty:residual,executionMode:'真实公开五档盘口逐档撮合',depthFills:bookFill.fills,midPrice:bookFill.midPrice,slippageBps:bookFill.slippageBps,status:residual>0?'模拟部分成交':'模拟委托全部成交'};
    next={
      ...result.account,
      reservedCash:nextReserved,
      orders:residualOrder?[residualOrder,...(result.account.orders||[])]:result.account.orders,
      orderHistory:[{...order,qty:bookFill.quantity,status:residual>0?'部分成交':'已成交',filledAt:now.toISOString(),fillPrice:bookFill.vwap,depthFills:bookFill.fills,remainingQty:residual},...(result.account.orderHistory||[])],
      trades
    };
    filled+=1;
  }
  return {account:next,filled};
}
