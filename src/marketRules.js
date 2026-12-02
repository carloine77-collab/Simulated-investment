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
    market === 'A股' ? 0.01 : market === '美股' ? 0.01 : null;

  return {
    market, exchange, instrumentType, isTradable, sameDayRoundTrip, roundTripBasis,
    resaleDays, settlementDays, settlementLabel: 'T+' + settlementDays,
    lotSize, lotVerified, tickSize,
    tickVerified: Number(stock.tickSize) > 0 || market === '美股' || market === '港股',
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

export function isDayOrderExpired(market, orderDate, now = new Date()) {
  if (!MARKET_TIMEZONES[market] || !/^\d{4}-\d{2}-\d{2}$/.test(String(orderDate || ''))) return true;
  const today = marketDate(now, market);
  if (today > orderDate) return true;
  if (today < orderDate) return false;
  const zone = MARKET_TIMEZONES[market];
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
  const minutes = Number(values.hour) * 60 + Number(values.minute);
  const closeMinute = market === 'A股' ? 15 * 60
    : market === '港股' ? (MARKET_HALF_DAYS['港股'].has(today) ? 12 * 60 : 16 * 60)
    : (MARKET_HALF_DAYS['美股'].has(today) ? 13 * 60 : 16 * 60);
  return minutes >= closeMinute;
}

const MARKET_HOLIDAYS = {
  'A股': new Set([
    '2026-01-01','2026-01-02','2026-02-16','2026-02-17','2026-02-18','2026-02-19','2026-02-20','2026-02-23','2026-04-06','2026-05-01','2026-05-04','2026-05-05','2026-06-19','2026-09-25','2026-10-01','2026-10-02','2026-10-05','2026-10-06','2026-10-07',
    '2027-01-01','2027-02-05','2027-02-08','2027-02-09','2027-02-10','2027-02-11','2027-02-12','2027-04-05','2027-05-03','2027-05-04','2027-05-05','2027-06-09','2027-09-15','2027-10-01','2027-10-04','2027-10-05','2027-10-06','2027-10-07'
  ]),
  '港股': new Set([
    '2026-01-01','2026-02-17','2026-02-18','2026-02-19','2026-04-03','2026-04-06','2026-04-07','2026-05-01','2026-05-25','2026-06-19','2026-07-01','2026-10-01','2026-10-19','2026-12-25',
    '2027-01-01','2027-02-08','2027-02-09','2027-03-26','2027-03-29','2027-04-05','2027-05-13','2027-06-09','2027-07-01','2027-09-16','2027-10-01','2027-10-08','2027-12-27'
  ]),
  '美股': new Set([
    '2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25',
    '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24',
    '2028-01-17','2028-02-21','2028-04-14','2028-05-29','2028-06-19','2028-07-04','2028-09-04','2028-11-23','2028-12-25'
  ])
};
const MARKET_HALF_DAYS = {
  '港股': new Set(['2026-02-16','2026-12-24','2026-12-31','2027-02-05','2027-12-24','2027-12-31']),
  '美股': new Set(['2026-11-27','2026-12-24','2027-11-26','2028-07-03','2028-11-24'])
};
const SUPPORTED_CALENDAR_YEARS = {
  'A股': new Set(['2026','2027']),
  '港股': new Set(['2026','2027']),
  '美股': new Set(['2026','2027','2028'])
};

function isMarketBusinessDay(dateString, market) {
  const [year,month,day]=dateString.split('-').map(Number);
  const weekday=new Date(Date.UTC(year,month-1,day,12)).getUTCDay();
  if(weekday===0||weekday===6)return false;
  return !(MARKET_HOLIDAYS[market]?.has(dateString));
}

function addBusinessDays(dateString, days, market='A股') {
  const [year, month, day] = dateString.split('-').map(Number);
  const cursor = new Date(Date.UTC(year, month - 1, day, 12));
  let remaining = days;
  while (remaining > 0) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const key=cursor.toISOString().slice(0,10);
    if (isMarketBusinessDay(key,market)) remaining -= 1;
  }
  return cursor.toISOString().slice(0, 10);
}

export function settlementDateFor(stock, tradeTime = new Date()) {
  const profile = classifySecurity(stock);
  return addBusinessDays(marketDate(tradeTime, profile.market), profile.settlementDays, profile.market);
}

function lotIsSettled(lot, profile, now) {
  if (!lot?.acquiredAt) return false;
  const acquired = new Date(lot.acquiredAt);
  if (Number.isNaN(acquired.getTime())) return false;
  const acquiredDate = marketDate(acquired, profile.market);
  const eligibleDate = addBusinessDays(acquiredDate, profile.resaleDays, profile.market);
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
  const date = marketDate(now,profile.market);
  if (!SUPPORTED_CALENDAR_YEARS[profile.market]?.has(date.slice(0,4))) return { isOpen:false, timezone:zone, label:'交易日历未覆盖', reason:'当前市场尚未加载 '+date.slice(0,4)+' 年经核验的交易日历；未知年份禁止下单。', calendarNote:'未知年份一律禁止下单，不按普通周一至周五推定开市。', date };
  if (!weekday) return { isOpen:false, timezone:zone, label:'休市', reason:'周末休市', date };
  if (MARKET_HOLIDAYS[profile.market]?.has(date)) return { isOpen:false, timezone:zone, label:'节假日休市', reason:'交易所公布的 '+date.slice(0,4)+' 年休市日', date };
  const minutes = Number(values.hour) * 60 + Number(values.minute);
  let windows = [];
  if (profile.market === 'A股') windows = [[570,690],[780,897]];
  if (profile.market === '港股') windows = MARKET_HALF_DAYS['港股'].has(date) ? [[570,720]] : [[570,720],[780,960]];
  if (profile.market === '美股') windows = [[570,MARKET_HALF_DAYS['美股'].has(date)?780:960]];
  const isOpen = windows.some(([start,end]) => minutes >= start && minutes < end);
  return {
    isOpen, timezone:zone, label:isOpen?'连续交易时段':'非连续交易时段',
    reason:isOpen?'市场连续交易中':'当前时间不在该市场连续交易时段',
    calendarNote: '已加载 '+date.slice(0,4)+' 年公开交易所节假日；未模拟临时停市及个股停牌',
    date
  };
}

export function getPriceTick(stock={},price=stock.price) {
  if(Number(stock.tickSize)>0)return Number(stock.tickSize);
  if(stock.market==='A股'||stock.market==='美股')return 0.01;
  if(stock.market==='港股'){
    const p=Number(price);
    if(!Number.isFinite(p)||p<=0)return null;
    if(p<0.25)return 0.001;
    if(p<0.5)return 0.005;
    if(p<10)return 0.01;
    if(p<20)return 0.02;
    if(p<100)return 0.05;
    if(p<200)return 0.1;
    if(p<500)return 0.2;
    if(p<1000)return 0.5;
    if(p<2000)return 1;
    if(p<5000)return 2;
    return 5;
  }
  return null;
}

export function isAshareIpoPriceLimitExempt(stock={}, now=new Date()) {
  if (stock.market !== 'A股' || stock.ipoRuleVerified !== true) return false;
  if (!stock.ipoListingDate) return stock.ipoFirstFiveTradingDays === true;
  const start=String(stock.ipoListingDate);
  const today=marketDate(now,'A股');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || today<start) return false;
  const cursor=new Date(start+'T12:00:00Z');
  const end=new Date(today+'T12:00:00Z');
  let tradingDays=0;
  while(cursor<=end && tradingDays<=5) {
    const key=cursor.toISOString().slice(0,10);
    if(isMarketBusinessDay(key,'A股')) tradingDays+=1;
    if(key===today) break;
    cursor.setUTCDate(cursor.getUTCDate()+1);
  }
  return tradingDays>=1 && tradingDays<=5;
}

export function getDailyPriceLimitPct(stock={}, now=new Date()) {
  if (stock.market !== 'A股' || stock.priceLimitExempt === true || isAshareIpoPriceLimitExempt(stock,now)) return null;
  if (Number.isFinite(Number(stock.priceLimitPct)) && stock.priceLimitPct > 0) return Number(stock.priceLimitPct);
  const code=String(stock.displaySymbol||stock.symbol||'').replace(/^\D+/,'');
  const name=String(stock.name||'');
  if (/^(\*?ST|ST\s)/i.test(name)) return 5;
  if (stock.exchangeCode==='BSE' || /^(4|8|92)/.test(code)) return 30;
  if (/^(300|301|688|689)/.test(code)) return 20;
  if (['EQUITY','B_SHARE'].includes(normalizeType(stock.securityType))) return 10;
  return null;
}

export function getDailyPriceLimitBand(stock={}, prevClose=stock.prevClose, now=new Date()) {
  const pct=getDailyPriceLimitPct(stock,now);
  const previous=Number(prevClose);
  if (pct==null || !Number.isFinite(previous) || previous<=0) return null;
  const tick=Number(stock.tickSize)>0?Number(stock.tickSize):0.01;
  const round=value=>Math.round(value/tick)*tick;
  return { pct, lower:round(previous*(1-pct/100)), upper:round(previous*(1+pct/100)) };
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
  const priceBand=getDailyPriceLimitBand(stock,stock.prevClose,now);
  const ipoDateVerified=stock.ipoRuleVerified===true && /^\d{4}-\d{2}-\d{2}$/.test(String(stock.ipoListingDate||''));
  if(profile.market==='A股' && stock.requireVerifiedIpoStatus===true && !(stock.ipoRuleVerified===true && /^\d{4}-\d{2}-\d{2}$/.test(String(stock.ipoListingDate||'')))) return { valid:false, reason:'该A股上市日期/IPO首五个交易日状态尚未逐证券核验，暂不允许模拟成交。', profile, session, sellableQty };
  if(profile.market==='A股' && stock.requireVerifiedPreviousClose===true && stock.prevCloseVerified!==true && !isAshareIpoPriceLimitExempt(stock,now) && stock.priceLimitExempt!==true) return { valid:false, reason:'A股前收盘价来源未经核验，无法可靠计算涨跌停价格范围。', profile, session, sellableQty };
  if(profile.market==='A股' && ['EQUITY','B_SHARE'].includes(profile.instrumentType) && stock.priceLimitExempt!==true && !isAshareIpoPriceLimitExempt(stock,now) && !priceBand) return { valid:false, reason:'缺少前收盘价，无法核验 A 股涨跌停价格范围。', profile, session, sellableQty };
  if(priceBand && (Number(stock.price)<priceBand.lower-1e-8 || Number(stock.price)>priceBand.upper+1e-8 || px<priceBand.lower-1e-8 || px>priceBand.upper+1e-8)) return { valid:false, reason:'价格超出当日涨跌停范围 '+priceBand.lower.toFixed(2)+'—'+priceBand.upper.toFixed(2)+'。', profile, session, sellableQty };
  if (profile.market === '港股' && stock.requireMarketControlVerification === true) {
    const controlTime=Date.parse(stock.vcm?.retrievedAt);
    if (!(stock.vcm?.ruleVerified === true && typeof stock.vcm?.applicable === 'boolean' && stock.vcm?.securityId === (stock.id || stock.securityId) && typeof stock.vcm?.source === 'string' && stock.vcm.source.trim() && /^\\d{4}-\\d{2}-\\d{2}$/.test(String(stock.vcm?.marketDate||'')) && stock.vcm.marketDate === marketDate(now, '港股') && Number.isFinite(Date.parse(stock.vcm?.sourceTimestamp)) && Date.parse(stock.vcm.sourceTimestamp) <= controlTime + 5_000 && controlTime - Date.parse(stock.vcm.sourceTimestamp) <= 30_000) || !Number.isFinite(controlTime) || now.getTime()-controlTime>30_000 || controlTime-now.getTime()>5_000) return { valid:false, reason:'港股 VCM 适用状态或监控数据未经核实/已过期，暂不允许模拟成交。', profile, session, sellableQty };
  }
  if (profile.market === '港股' && stock.vcm?.applicable === true && typeof stock.vcm?.monitoring !== 'boolean') return { valid:false, reason:'港股 VCM 监控状态缺失，暂不允许模拟成交。', profile, session, sellableQty };
  if (profile.market === '港股' && stock.vcm?.coolingOffUntil != null && !Number.isFinite(Date.parse(stock.vcm.coolingOffUntil))) return { valid:false, reason:'港股 VCM 冷静期结束时间无效，暂不允许模拟成交。', profile, session, sellableQty };
  if (profile.market === '港股' && stock.vcm?.applicable === true && stock.vcm?.coolingOffUntil && Date.parse(stock.vcm.coolingOffUntil)>now.getTime()) return { valid:false, reason:'港股 VCM 正处于五分钟冷静期，暂不允许模拟成交。', profile, session, sellableQty };
  if (profile.market === '港股' && stock.vcm?.applicable === true && stock.vcm?.monitoring === true) {
    const reference = Number(stock.vcm.referencePrice5mAgo);
    const threshold = Number(stock.vcm.thresholdPct);
    if (!Number.isFinite(reference) || reference <= 0 || ![10,15,20].includes(threshold) || stock.vcm.ruleVerified !== true) return { valid:false, reason:'港股 VCM 适用状态或五分钟前参考价未经核实，暂不允许按动态波动控制规则模拟成交。', profile, session, sellableQty };
    const lower = reference * (1 - threshold / 100);
    const upper = reference * (1 + threshold / 100);
    if (px < lower - 1e-8 || px > upper + 1e-8 || Number(stock.price) < lower - 1e-8 || Number(stock.price) > upper + 1e-8) return { valid:false, reason:'委托价格超出港股 VCM 动态价格范围 '+lower.toFixed(3)+'—'+upper.toFixed(3)+'。', profile, session, sellableQty };
  }
  if (profile.market === '美股' && stock.requireMarketControlVerification === true) {
    const controlTime=Date.parse(stock.luld?.retrievedAt);
    if (!(stock.luld?.ruleVerified === true && ['normal','banded','paused'].includes(stock.luld?.status) && stock.luld?.securityId === (stock.id || stock.securityId) && typeof stock.luld?.source === 'string' && stock.luld.source.trim() && /^\\d{4}-\\d{2}-\\d{2}$/.test(String(stock.luld?.marketDate||'')) && stock.luld.marketDate === marketDate(now, '美股') && Number.isFinite(Date.parse(stock.luld?.sourceTimestamp)) && Date.parse(stock.luld.sourceTimestamp) <= controlTime + 5_000 && controlTime - Date.parse(stock.luld.sourceTimestamp) <= 30_000) || !Number.isFinite(controlTime) || now.getTime()-controlTime>30_000 || controlTime-now.getTime()>5_000) return { valid:false, reason:'美股 LULD 实时状态未经核实/已过期，暂不允许模拟成交。', profile, session, sellableQty };
  }
  if (profile.market === '美股' && stock.luld?.status === 'paused') return { valid:false, reason:'该证券处于 LULD 交易暂停状态，暂不允许模拟成交。', profile, session, sellableQty };
  if (profile.market === '美股' && stock.luld?.status === 'banded') {
    const lower = Number(stock.luld.lowerBand), upper = Number(stock.luld.upperBand);
    if (stock.luld.ruleVerified !== true || !Number.isFinite(lower) || !Number.isFinite(upper) || lower <= 0 || upper <= lower) return { valid:false, reason:'美股 LULD 价格带数据无效或未经核实，暂不允许模拟成交。', profile, session, sellableQty };
    if (px < lower - 1e-8 || px > upper + 1e-8 || Number(stock.price) < lower - 1e-8 || Number(stock.price) > upper + 1e-8) return { valid:false, reason:'委托价格超出美股 LULD 动态价格带 '+lower.toFixed(2)+'—'+upper.toFixed(2)+'。', profile, session, sellableQty };
  }
  if (profile.market === 'A股' && stock.partialFillExecution !== true && profile.lotSize && qty % profile.lotSize !== 0 && !(side === '卖出' && qty === sellableQty && qty === (Number(position?.qty) || 0))) {
    return { valid: false, reason: 'A 股买入须按 100 股整数倍；卖出零股须一次性卖出全部已持有且可卖的余股。', profile, session, sellableQty };
  }
  if (profile.market === '港股' && stock.partialFillExecution !== true && !legacyHKFullClose && (!profile.lotVerified || !profile.lotSize || qty % profile.lotSize !== 0)) {
    return { valid: false, reason: '港股必须按该证券已核实的每手买卖单位委托；旧持仓单位未核实时仅允许一次性全部卖出。', profile, session, sellableQty };
  }
  if (profile.market === '美股' && qty % 1 !== 0) return { valid: false, reason: '当前模拟账户仅支持整数股，不支持碎股委托。', profile, session, sellableQty };
  if (orderType === '限价单') {
    if (!Number.isFinite(px) || px <= 0) return { valid: false, reason: '限价必须是大于零的有效数字。', profile, session, sellableQty };
    const tickSize=getPriceTick(stock,px);
    if (!tickSize) return { valid: false, reason: '该证券价格最小变动单位尚未核实，暂不支持限价委托。', profile, session, sellableQty };
    const steps = px / tickSize;
    if (Math.abs(steps - Math.round(steps)) > 1e-7) return { valid: false, reason: '委托价格必须符合最小变动单位 ' + tickSize + '。', profile, session, sellableQty };
  }
  if (!session.isOpen) return { valid: false, reason: '当前不在该市场连续交易时段（' + session.label + '）。' + session.calendarNote, profile, session, sellableQty };
  return { valid: true, profile, session, sellableQty };
}
