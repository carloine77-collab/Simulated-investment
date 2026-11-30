const A_SHARE_INTRADAY_TYPES = new Set([
  'BOND_ETF',
  'MONEY_MARKET_FUND',
  'GOLD_ETF',
  'COMMODITY_FUTURES_ETF',
  'CROSS_BORDER_ETF',
  'CROSS_BORDER_LOF',
  'WARRANT'
]);

const MARKET_TIMEZONES = {
  'A股': 'Asia/Shanghai',
  '港股': 'Asia/Hong_Kong',
  '美股': 'America/New_York'
};

function normalizeType(value) {
  const raw = String(value || '').trim().toUpperCase();
  const aliases = {
    '股票': 'EQUITY', 'A股': 'EQUITY', '普通股': 'EQUITY', 'STOCK': 'EQUITY',
    'ETF': 'EQUITY_ETF', '股票ETF': 'EQUITY_ETF', '权益ETF': 'EQUITY_ETF',
    '债券ETF': 'BOND_ETF', '债券型ETF': 'BOND_ETF', '债券交易型开放式指数基金': 'BOND_ETF',
    '货币ETF': 'MONEY_MARKET_FUND', '货币市场基金': 'MONEY_MARKET_FUND', '交易型货币市场基金': 'MONEY_MARKET_FUND',
    '黄金ETF': 'GOLD_ETF', '黄金交易型开放式证券投资基金': 'GOLD_ETF', '商品期货ETF': 'COMMODITY_FUTURES_ETF', '商品期货交易型开放式指数基金': 'COMMODITY_FUTURES_ETF',
    '跨境ETF': 'CROSS_BORDER_ETF', '跨境交易型开放式指数基金': 'CROSS_BORDER_ETF', '跨境LOF': 'CROSS_BORDER_LOF', '跨境上市开放式基金': 'CROSS_BORDER_LOF',
    '权证': 'WARRANT', 'B股': 'B_SHARE', '债券': 'BOND', '指数': 'INDEX',
    '基金': 'FUND', '期货': 'FUTURE', '未分类': 'UNKNOWN'
  };
  return aliases[raw] || ([
    'EQUITY','EQUITY_ETF','BOND_ETF','MONEY_MARKET_FUND','GOLD_ETF',
    'COMMODITY_FUTURES_ETF','CROSS_BORDER_ETF','CROSS_BORDER_LOF',
    'WARRANT','B_SHARE','BOND','INDEX','FUND','FUTURE','ADR','REIT','PREFERRED','RIGHT','UNIT','UNKNOWN'
  ].includes(raw) ? raw : 'UNKNOWN');
}

export function classifySecurity(stock = {}) {
  const market = stock.market;
  const code = String(stock.displaySymbol || stock.symbol || '').replace(/^\D+/, '');
  let instrumentType = normalizeType(stock.securityType);
  const hasTypeMetadata = stock.securityType != null && String(stock.securityType).trim() !== '';

  if (market === 'A股' && /^(200|900)/.test(code)) instrumentType = 'B_SHARE';
  else if (!hasTypeMetadata && instrumentType === 'UNKNOWN') {
    if (market === 'A股') instrumentType = 'EQUITY';
    else if ((market === '港股' || market === '美股') && stock.tradable !== false && stock.securityType == null) instrumentType = 'EQUITY';
  }

  const exchange = String(stock.exchange || '');
  const isSSE = market === 'A股' && exchange.includes('上交所');
  let sameDayRoundTrip = market === '港股' || market === '美股';
  let roundTripBasis = market === '港股' ? '港股现货可日内买卖；T+2 是交收周期' :
    market === '美股' ? '美股现货可日内买卖；T+1 是交收周期' : '未获当日回转资格';

  if (market === 'A股') {
    sameDayRoundTrip = false;
    if (isSSE && A_SHARE_INTRADAY_TYPES.has(instrumentType)) {
      sameDayRoundTrip = instrumentType !== 'CROSS_BORDER_ETF' && instrumentType !== 'CROSS_BORDER_LOF'
        ? true : stock.underlyingIntradayEligible === true;
      roundTripBasis = sameDayRoundTrip
        ? '上交所规则列明的当日回转品种'
        : '跨境产品须核实跟踪标的是否允许当日回转';
    } else if (stock.sameDayRoundTripEligible === true && stock.roundTripRuleVerified === true) {
      sameDayRoundTrip = true;
      roundTripBasis = '证券级已核实回转资格';
    }
  }

  const isTradable = stock.tradable !== false && ['EQUITY','EQUITY_ETF','BOND_ETF','MONEY_MARKET_FUND','GOLD_ETF',
    'COMMODITY_FUTURES_ETF','CROSS_BORDER_ETF','CROSS_BORDER_LOF','WARRANT','B_SHARE','ADR','REIT','PREFERRED','FUND'].includes(instrumentType);

  const resaleDays = instrumentType === 'B_SHARE' ? 1 : market === '港股' || market === '美股' ? 0 : 1;
  const settlementDays = instrumentType === 'B_SHARE' ? 3 : market === '港股' ? 2 : 1;
  const lotSize = Number.isInteger(Number(stock.lot)) && Number(stock.lot) > 0 ? Number(stock.lot) : null;
  const lotVerified = market === '港股' ? stock.lotVerified === true :
    market === 'A股' ? (stock.lotVerified !== false && lotSize !== null) :
    market === '美股' ? stock.lotVerified !== false && lotSize === 1 : false;
  const tickSize = Number(stock.tickSize) > 0 ? Number(stock.tickSize) :
    market === 'A股' && instrumentType === 'EQUITY' ? 0.01 : null;

  return {
    market, exchange, instrumentType, isTradable, sameDayRoundTrip, roundTripBasis,
    resaleDays, settlementDays, settlementLabel: 'T+' + settlementDays,
    lotSize, lotVerified, tickSize,
    tickVerified: Number(stock.tickSize) > 0,
    timezone: MARKET_TIMEZONES[market] || null
  };
}

function dateParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date);
  return Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
}

export function marketDate(date = new Date(), market = 'A股') {
  const zone = MARKET_TIMEZONES[market] || 'Asia/Shanghai';
  const p = dateParts(date, zone);
  return p.year + '-' + p.month + '-' + p.day;
}

function addBusinessDays(dateString, days) {
  const [year, month, day] = dateString.split('-').map(Number);
  const cursor = new Date(Date.UTC(year, month - 1, day, 12));
  let remaining = days;
  while (remaining > 0) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) remaining -= 1;
  }
  return cursor.toISOString().slice(0, 10);
}

export function settlementDateFor(stock, tradeTime = new Date()) {
  const profile = classifySecurity(stock);
  return addBusinessDays(marketDate(tradeTime, profile.market), profile.settlementDays);
}

function lotIsSettled(lot, profile, now) {
  if (!lot?.acquiredAt) return false;
  const acquired = new Date(lot.acquiredAt);
  if (Number.isNaN(acquired.getTime())) return false;
  const acquiredDate = marketDate(acquired, profile.market);
  const eligibleDate = addBusinessDays(acquiredDate, profile.resaleDays);
  return marketDate(now, profile.market) >= eligibleDate;
}

export function getSellableQuantity(position, stock, now = new Date()) {
  if (!position) return 0;
  const profile = classifySecurity(stock);
  if (!profile.isTradable) return 0;
  if (profile.sameDayRoundTrip) return Number(position.qty) || 0;

  const lots = Array.isArray(position.lots) ? position.lots : [];
  const settledLots = lots.reduce((sum, lot) => sum + (lotIsSettled(lot, profile, now) ? Number(lot.qty) || 0 : 0), 0);
  // Legacy positions did not store acquisition dates. Preserve them as previously held,
  // but expose the assumption so the UI can disclose the migration limitation.
  const legacyQty = Math.max(0, Number(position.legacyUntrackedQty) || 0);
  return Math.min(Number(position.qty) || 0, legacyQty + settledLots);
}

export function consumeSellableLots(position, quantity, stock, now = new Date()) {
  const profile = classifySecurity(stock);
  let remaining = quantity;
  let legacyUntrackedQty = Math.max(0, Number(position.legacyUntrackedQty) || 0);
  const legacyUsed = Math.min(legacyUntrackedQty, remaining);
  legacyUntrackedQty -= legacyUsed;
  remaining -= legacyUsed;

  const lots = (Array.isArray(position.lots) ? position.lots : [])
    .map(lot => ({ ...lot }))
    .sort((a, b) => new Date(a.acquiredAt || 0) - new Date(b.acquiredAt || 0));

  for (const lot of lots) {
    if (remaining <= 0) break;
    if (!profile.sameDayRoundTrip && !lotIsSettled(lot, profile, now)) continue;
    const available = Math.max(0, Number(lot.qty) || 0);
    const used = Math.min(available, remaining);
    lot.qty = available - used;
    remaining -= used;
  }
  return {
    legacyUntrackedQty,
    lots: lots.filter(lot => lot.qty > 0),
    remainingUnconsumed: remaining
  };
}

export function getMarketSession(stock, now = new Date()) {
  const profile = classifySecurity(stock);
  const zone = profile.timezone;
  if (!zone) return { isOpen: false, label: '市场未知', reason: '无法识别交易市场' };
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
  const weekday = !['Sat','Sun'].includes(values.weekday);
  const minutes = Number(values.hour) * 60 + Number(values.minute);
  let windows = [];
  if (profile.market === 'A股') windows = [[570, 690], [780, 897]];
  if (profile.market === '港股') windows = [[570, 720], [780, 960]];
  if (profile.market === '美股') windows = [[570, 960]];
  const isOpen = weekday && windows.some(([start, end]) => minutes >= start && minutes < end);
  return {
    isOpen,
    timezone: zone,
    label: isOpen ? '连续交易时段' : '非连续交易时段',
    reason: weekday ? '当前时间不在连续交易时段' : '周末休市',
    calendarNote: '仅按周末和常规时段判断；未接入交易所节假日、临时休市及停牌日历'
  };
}

export function validateOrder({ stock, side, quantity, price, orderType = '市价单', position, now = new Date() }) {
  const profile = classifySecurity(stock);
  const qty = Number(quantity);
  const px = Number(price);
  const session = getMarketSession(stock, now);
  const sellableQty = getSellableQuantity(position, stock, now);

  if (!Number.isFinite(px) || px <= 0) return { valid: false, reason: '当前证券没有有效成交价格。', profile, session, sellableQty };
  if (!profile.isTradable) return { valid: false, reason: '证券类别未确认或不支持模拟交易。', profile, session, sellableQty };
  if (!Number.isInteger(qty) || qty <= 0) return { valid: false, reason: '委托数量必须是正整数。', profile, session, sellableQty };
  const legacyHKFullClose = profile.market === '港股' && side === '卖出' && position && qty === Number(position.qty) && !profile.lotVerified;
  if (!profile.lotVerified && !legacyHKFullClose) return { valid: false, reason: '该证券交易单位尚未核实，暂不允许模拟成交；旧港股持仓仅允许一次性全部卖出。', profile, session, sellableQty };
  if (side === '卖出' && qty > sellableQty) return { valid: false, reason: '当前可卖数量为 ' + sellableQty + ' 股；未交收的买入证券不能卖出。', profile, session, sellableQty };
  if (side === '卖出' && qty > (Number(position?.qty) || 0)) return { valid: false, reason: '持仓数量不足。', profile, session, sellableQty };
  if (profile.market === 'A股' && profile.lotSize && qty % profile.lotSize !== 0 && !(side === '卖出' && qty === sellableQty && qty === (Number(position?.qty) || 0))) {
    return { valid: false, reason: 'A 股买入须按 100 股整数倍；卖出零股须一次性卖出全部已持有且可卖的余股。', profile, session, sellableQty };
  }
  if (profile.market === '港股' && !legacyHKFullClose && (!profile.lotVerified || !profile.lotSize || qty % profile.lotSize !== 0)) {
    return { valid: false, reason: '港股必须按该证券已核实的每手买卖单位委托；旧持仓单位未核实时仅允许一次性全部卖出。', profile, session, sellableQty };
  }
  if (profile.market === '美股' && qty % 1 !== 0) return { valid: false, reason: '当前模拟账户仅支持整数股，不支持碎股委托。', profile, session, sellableQty };
  if (orderType === '限价单') {
    if (!Number.isFinite(px) || px <= 0) return { valid: false, reason: '限价必须是大于零的有效数字。', profile, session, sellableQty };
    if (!profile.tickSize) return { valid: false, reason: '该证券价格最小变动单位尚未核实，暂不支持限价委托。', profile, session, sellableQty };
    const steps = px / profile.tickSize;
    if (Math.abs(steps - Math.round(steps)) > 1e-7) return { valid: false, reason: '委托价格必须符合最小变动单位 ' + profile.tickSize + '。', profile, session, sellableQty };
  }
  if (!session.isOpen) return { valid: false, reason: '当前不在该市场连续交易时段（' + session.label + '）。' + session.calendarNote, profile, session, sellableQty };
  return { valid: true, profile, session, sellableQty };
}
