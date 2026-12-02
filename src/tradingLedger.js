export const DEFAULT_FEE_SETTINGS = {
  CNY: { rate: 0.00025, min: 5 },
  HKD: { rate: 0.00025, min: 0 },
  USD: { rate: 0, min: 0 }
};

const roundCent = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const isShare = stock => ['EQUITY','B_SHARE','ADR','REIT','PREFERRED'].includes(String(stock?.securityType || '').toUpperCase());

export function calculateTradeFees({ stock, side, notional, settings = DEFAULT_FEE_SETTINGS, tradeDate = new Date() }) {
  const amount = Math.max(0, Number(notional) || 0);
  const currency = stock?.currency || (stock?.market === 'A股' ? 'CNY' : stock?.market === '港股' ? 'HKD' : 'USD');
  const broker = settings?.[currency] || DEFAULT_FEE_SETTINGS[currency] || { rate: 0, min: 0 };
  const brokerage = amount > 0 ? Math.max(Number(broker.min) || 0, amount * (Number(broker.rate) || 0)) : 0;
  const fees = { brokerage: roundCent(brokerage), exchangeTrading: 0, sfcLevy: 0, afrcLevy: 0, hksccSettlement: 0, stampDuty: 0, transfer: 0, secSection31: 0, finraTaf: 0, usRegulatory: 0 };
  const type = String(stock?.securityType || '').toUpperCase();

  if (stock?.market === 'A股') {
    // SSE/SZSE stock trading handling and regulatory fees are treated as included in broker commission.
    // ChinaClear transfer fee is separately charged to both sides for A-share equity trades.
    if (type === 'EQUITY') fees.transfer = roundCent(amount * 0.00001);
    if (side === '卖出' && isShare(stock)) fees.stampDuty = roundCent(amount * 0.0005);
  } else if (stock?.market === '港股') {
    fees.sfcLevy = roundCent(amount * 0.000027);
    fees.afrcLevy = roundCent(amount * 0.0000015);
    fees.exchangeTrading = roundCent(amount * 0.0000565);
    const stampEligible = stock?.stampDutyEligible === true || (stock?.stampDutyEligible == null && ['EQUITY','ADR','REIT','PREFERRED'].includes(type));
    if (stampEligible) fees.stampDuty = Math.ceil(amount * 0.001 - 1e-9);
    // HKSCC stock settlement fee: 0.0042% per side; no minimum/maximum since June 2025.
    fees.hksccSettlement = roundCent(amount * 0.000042);
  }
  if (stock?.market === '美股' && isShare(stock)) {
    const date = tradeDate instanceof Date ? tradeDate : new Date(tradeDate);
    const dateKey = Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
    // SEC Section 31: $20.60 per $1m of covered sales, effective 2026-04-04.
    // Brokers may absorb or pass this through; this simulator models a pass-through estimate.
    if (side === '卖出' && dateKey >= '2026-04-04') fees.secSection31 = roundCent(amount * 0.0000206);
    // FINRA equity TAF was temporarily paused 2026-10-01 through 2026-12-31.
    // The published 2026 rate resumes 2027-01-01: $0.000195/share, max $9.79 per trade.
    if (side === '卖出' && dateKey >= '2026-01-01' && !(dateKey >= '2026-10-01' && dateKey <= '2026-12-31')) {
      fees.finraTaf = roundCent(Math.min(9.79, Math.max(0, Number(stock?.feeShareQuantity) || 0) * 0.000195));
    }
  }
  fees.total = roundCent(Object.entries(fees).filter(([key]) => key !== 'total').reduce((sum, [, value]) => sum + value, 0));
  fees.currency = currency;
  fees.notional = roundCent(amount);
  fees.shareQuantity = Math.max(0, Number(stock?.feeShareQuantity) || 0);
  fees.side = side;
  fees.model = 'papertrade-fees-v2';
  fees.note = stock?.market === 'A股' && isShare(stock)
    ? '佣金为可配置模拟券商参数；A股股票交易经手费/证管费按交易所说明视为包含在佣金内；A股股票双向计过户费，卖出股票计印花税。'
    : stock?.market === 'A股'
      ? '佣金为可配置模拟券商参数；ETF/基金交易经手费按产品类别不同，本版尚未逐类纳入。'
      : stock?.market === '港股'
      ? '佣金为可配置模拟券商参数；已计 SFC、AFRC、交易费、HKSCC 股票结算费及适用印花税。经纪商可能另收平台费，印花税豁免证券仍须逐项核实。'
      : '佣金为可配置模拟券商参数；卖出估算计入 SEC Section 31（2026-04-04 起）及 FINRA TAF（2026-10-01 至 12-31 暂停，2027-01-01 起按现行费率恢复）。券商是否转嫁、最低收费和取整方式存在差异。';
  return fees;
}

export function getPendingSettlementTotal(account) {
  return (account?.pendingSettlements || []).filter(item=>item.cashCredited!==true).reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
}

export function releaseMaturedSettlements(account, now = new Date()) {
  const pending = Array.isArray(account?.pendingSettlements) ? account.pendingSettlements : [];
  if (!pending.length) return account;
  const ready = [];
  const waiting = [];
  for (const item of pending) {
    const zone = item.market === '港股' ? 'Asia/Hong_Kong' : item.market === '美股' ? 'America/New_York' : 'Asia/Shanghai';
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const dateParts = Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
    const today = dateParts.year + '-' + dateParts.month + '-' + dateParts.day;
    (today >= item.settlementDate ? ready : waiting).push(item);
  }
  if (!ready.length) return account;
  const cash = { ...account.cash };
  for (const item of ready) if(item.cashCredited!==true) cash[item.currency] = (Number(cash[item.currency]) || 0) + Number(item.amount);
  return {
    ...account,
    cash,
    pendingSettlements: waiting,
    settlementHistory: [...ready.map(item => ({ ...item, status: '已交收', releasedAt: now.toISOString() })), ...(account.settlementHistory || [])]
  };
}

export function addPositionCostBasisCNY(position, purchaseCost, fxRate) {
  const qty = Number(position?.qty) || 0;
  const existing = position?.costBasisCNY != null && Number.isFinite(Number(position.costBasisCNY)) && Number(position.costBasisCNY) >= 0
    ? Number(position.costBasisCNY)
    : (Number(position?.avg) || 0) * qty * (Number(fxRate) || 1);
  return Math.round((existing + Number(purchaseCost) * (Number(fxRate) || 1) + Number.EPSILON) * 100) / 100;
}

export function reducePositionCostBasisCNY(position, soldQty, fxRate) {
  const qty = Math.max(0, Number(position?.qty) || 0);
  const basis = position?.costBasisCNY != null && Number.isFinite(Number(position.costBasisCNY)) && Number(position.costBasisCNY) >= 0
    ? Number(position.costBasisCNY)
    : (Number(position?.avg) || 0) * qty * (Number(fxRate) || 1);
  const ratio = qty > 0 ? Math.min(1, Math.max(0, Number(soldQty) || 0) / qty) : 0;
  const allocatedCostBasisCNY = Math.round((basis * ratio + Number.EPSILON) * 100) / 100;
  return {
    allocatedCostBasisCNY,
    remainingCostBasisCNY: Math.round((Math.max(0, basis - allocatedCostBasisCNY) + Number.EPSILON) * 100) / 100
  };
}

export function getPositionUnrealizedPnlCNY(position, fxRate) {
  if (!position) return 0;
  const marketValue = (Number(position.qty) || 0) * (Number(position.last) || 0) * (Number(fxRate) || 1);
  const basis = position.costBasisCNY != null && Number.isFinite(Number(position.costBasisCNY)) && Number(position.costBasisCNY) >= 0
    ? Number(position.costBasisCNY)
    : (Number(position.avg) || 0) * (Number(position.qty) || 0) * (Number(fxRate) || 1);
  return marketValue - basis;
}


export function reconcileAccountLedger(account) {
  if (!account || typeof account !== 'object') return account;
  const reservedCash = { CNY: 0, HKD: 0, USD: 0 };
  for (const order of Array.isArray(account.orders) ? account.orders : []) {
    if (order?.side !== '买入') continue;
    const currency = order.currency || 'CNY';
    if (!(currency in reservedCash)) continue;
    const remaining = Math.max(0, Number(order.remainingQty ?? order.qty) || 0);
    const limitPrice = Math.max(0, Number(order.limitPrice) || 0);
    const reserve = Number.isFinite(Number(order.reservedAmount)) && Number(order.reservedAmount) > 0
      ? Number(order.reservedAmount)
      : remaining * limitPrice;
    reservedCash[currency] += reserve;
  }
  const current = account.reservedCash || {};
  if (['CNY','HKD','USD'].every(currency => Math.abs((Number(current[currency]) || 0) - reservedCash[currency]) < 0.005)) return account;
  return { ...account, reservedCash };
}

export function auditAccountLedger(account, tolerance = 0.01) {
  const errors = [];
  if (!account || typeof account !== 'object') return { valid: false, errors: ['账户对象缺失'] };
  const currencies = ['CNY','HKD','USD'];
  for (const currency of currencies) {
    const cash = Number(account.cash?.[currency] ?? 0);
    const reserved = Number(account.reservedCash?.[currency] ?? 0);
    if (!Number.isFinite(cash) || cash < -tolerance) errors.push(currency + '现金余额无效或为负数');
    if (!Number.isFinite(reserved) || reserved < -tolerance) errors.push(currency + '冻结资金无效或为负数');
    if (Number.isFinite(cash) && Number.isFinite(reserved) && reserved > cash + tolerance) errors.push(currency + '冻结资金超过现金余额');
  }
  const tradeIds = new Set();
  for (const trade of Array.isArray(account.trades) ? account.trades : []) {
    const id = trade?.id;
    if (id != null && tradeIds.has(id)) errors.push('重复成交编号：' + id);
    if (id != null) tradeIds.add(id);
    if (!trade || typeof trade.symbol !== 'string' || !Number.isFinite(Number(trade.qty)) || Number(trade.qty) <= 0 || !Number.isFinite(Number(trade.price)) || Number(trade.price) <= 0) errors.push('成交记录字段无效：' + String(id ?? trade?.symbol ?? '未知记录'));
    if (trade?.currency && !currencies.includes(trade.currency)) errors.push('成交记录币种无效：' + String(id ?? trade.symbol));
    if (trade?.fee != null && (!Number.isFinite(Number(trade.fee)) || Number(trade.fee) < 0)) errors.push('成交费用无效：' + String(id ?? trade.symbol));
  }
  const positionIds = new Set();
  for (const position of Array.isArray(account.positions) ? account.positions : []) {
    const id = position.securityId || position.id || position.symbol;
    if (positionIds.has(id)) errors.push('重复持仓：' + id);
    positionIds.add(id);
    const quantity = Number(position.qty);
    if (!Number.isFinite(quantity) || quantity <= 0) errors.push('持仓数量无效：' + id);
    const trackedLots = (Array.isArray(position.lots) ? position.lots : []).reduce((sum, lot) => sum + Math.max(0, Number(lot.qty) || 0), 0);
    const legacy = Math.max(0, Number(position.legacyUntrackedQty) || 0);
    if (Number.isFinite(quantity) && Math.abs(trackedLots + legacy - quantity) > tolerance) errors.push('持仓数量与批次账本不一致：' + id);
    if (position.costBasisCNY != null && (!Number.isFinite(Number(position.costBasisCNY)) || Number(position.costBasisCNY) < -tolerance)) errors.push('持仓人民币成本基础无效：' + id);
  }
  const orderIds = new Set();
  const expectedReserved = { CNY: 0, HKD: 0, USD: 0 };
  for (const order of Array.isArray(account.orders) ? account.orders : []) {
    if (!order?.id || orderIds.has(order.id)) errors.push('委托编号缺失或重复：' + String(order?.id || ''));
    orderIds.add(order?.id);
    const quantity = Number(order.remainingQty ?? order.qty);
    const price = Number(order.limitPrice);
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(price) || price <= 0) errors.push('未成交委托数量或价格无效：' + String(order?.id || ''));
    if (order.side === '买入') {
      const currency = order.currency || 'CNY';
      if (!(currency in expectedReserved)) errors.push('委托币种不受支持：' + currency);
      else expectedReserved[currency] += Number.isFinite(Number(order.reservedAmount)) && Number(order.reservedAmount) > 0
        ? Number(order.reservedAmount) : Math.max(0, quantity) * Math.max(0, price);
    }
  }
  for (const currency of currencies) {
    if (Math.abs(expectedReserved[currency] - (Number(account.reservedCash?.[currency]) || 0)) > tolerance) errors.push(currency + '冻结资金与未成交买单不一致');
  }
  const reservedSellBySecurity=new Map();
  for(const order of Array.isArray(account.orders)?account.orders:[]){
    if(order?.side!=='卖出')continue;
    const id=order.securityId||order.id;
    reservedSellBySecurity.set(id,(reservedSellBySecurity.get(id)||0)+Math.max(0,Number(order.remainingQty??order.qty)||0));
  }
  for(const [id,quantity] of reservedSellBySecurity){
    const position=(account.positions||[]).find(item=>(item.securityId||item.id)===id);
    if(!position||quantity>Number(position.qty)+tolerance)errors.push('未成交卖出委托占用数量超过持仓：'+id);
  }
  const settlementIds = new Set();
  for (const item of Array.isArray(account.pendingSettlements) ? account.pendingSettlements : []) {
    if (!item?.id || settlementIds.has(item.id)) errors.push('待交收记录编号缺失或重复：' + String(item?.id || ''));
    settlementIds.add(item?.id);
    if (!Number.isFinite(Number(item.amount)) || Number(item.amount) < 0) errors.push('待交收金额无效：' + String(item?.id || ''));
  }
  const flowIds=new Set();
  for(const flow of Array.isArray(account.externalCashFlows)?account.externalCashFlows:[]){
    if(!flow?.id||flowIds.has(flow.id))errors.push('资金流水编号缺失或重复：'+String(flow?.id||''));
    flowIds.add(flow?.id);
    if(!['入金','出金'].includes(flow.type)||!['CNY','HKD','USD'].includes(flow.currency)||!(Number(flow.amount)>0)||!(Number(flow.amountCNY)>0)||!Number.isFinite(Date.parse(flow.time||'')))errors.push('外部资金流水字段无效：'+String(flow?.id||''));
  }
  const actionIds=new Set();
  for(const action of Array.isArray(account.corporateActionHistory)?account.corporateActionHistory:[]){
    if(!action?.id||actionIds.has(action.id))errors.push('公司行动编号缺失或重复：'+String(action?.id||''));
    actionIds.add(action?.id);
  }
  return { valid: errors.length === 0, errors };
}
