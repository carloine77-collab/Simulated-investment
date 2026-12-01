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
