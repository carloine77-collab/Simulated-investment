const ENDPOINT = 'https://api.frankfurter.dev/v2/rates?base=CNY&quotes=CNY,HKD,USD';

export async function fetchReferenceRates(fetcher = fetch) {
  const response = await fetcher(ENDPOINT, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('Frankfurter 汇率服务返回 HTTP ' + response.status);
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows.length) throw new Error('汇率服务没有返回汇率记录');
  const latestByQuote = {};
  for (const row of rows) {
    const quote = String(row?.quote || '').toUpperCase();
    const rate = Number(row?.rate);
    const date = String(row?.date || '');
    if (!['CNY','HKD','USD'].includes(quote) || !Number.isFinite(rate) || rate <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (!latestByQuote[quote] || date > latestByQuote[quote].date) latestByQuote[quote] = { rate, date };
  }
  const hkd = latestByQuote.HKD?.rate;
  const usd = latestByQuote.USD?.rate;
  if (!Number.isFinite(hkd) || hkd <= 0 || !Number.isFinite(usd) || usd <= 0) {
    throw new Error('汇率服务未提供有效的 CNY/HKD/USD 交叉汇率');
  }
  const dates = { HKD: latestByQuote.HKD.date, USD: latestByQuote.USD.date };
  const valuationDate = dates.HKD < dates.USD ? dates.HKD : dates.USD;
  return {
    rates: { CNY: 1, HKD: 1 / hkd, USD: 1 / usd },
    rateConvention: 'CNY_PER_UNIT',
    schemaVersion: 2,
    date: valuationDate,
    rateDates: dates,
    status: 'reference',
    source: 'Frankfurter v2（多家中央银行及官方来源的参考汇率；已换算为每单位外币折合人民币）',
    base: 'CNY'
  };
}


export function isUsableReferenceFx(fxData, currency, now = new Date(), maxAgeDays = 7) {
  if (currency === 'CNY') return true;
  if (!['HKD','USD'].includes(currency) || fxData?.status !== 'reference' || fxData?.rateConvention !== 'CNY_PER_UNIT') return false;
  const rate = Number(fxData?.rates?.[currency]);
  const date = String(fxData?.rateDates?.[currency] || '');
  if (!Number.isFinite(rate) || rate <= 0 || !/^\\d{4}-\\d{2}-\\d{2}$/.test(date)) return false;
  const observed = Date.parse(date + 'T00:00:00Z');
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (!Number.isFinite(observed) || !Number.isFinite(current)) return false;
  const age = current - observed;
  return age >= -86_400_000 && age <= maxAgeDays * 86_400_000;
}
