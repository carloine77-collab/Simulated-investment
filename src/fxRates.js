const ENDPOINT = 'https://api.frankfurter.dev/v2/rates?base=CNY&quotes=CNY,HKD,USD';

export async function fetchReferenceRates(fetcher = fetch) {
  const response = await fetcher(ENDPOINT, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('Frankfurter 汇率服务返回 HTTP ' + response.status);
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows.length) throw new Error('汇率服务没有返回汇率记录');
  const latestDate = rows.reduce((latest, row) => row.date > latest ? row.date : latest, '');
  const latest = rows.filter(row => row.date === latestDate && row.base === 'CNY');
  const rates = Object.fromEntries(latest.map(row => [String(row.quote).toUpperCase(), Number(row.rate)]));
  const hkd = rates.HKD;
  const usd = rates.USD;
  if (!Number.isFinite(hkd) || hkd <= 0 || !Number.isFinite(usd) || usd <= 0 || !/^\\d{4}-\\d{2}-\\d{2}$/.test(latestDate)) {
    throw new Error('汇率服务未提供有效的 CNY/HKD/USD 交叉汇率');
  }
  return {
    rates: { CNY: 1, HKD: hkd, USD: usd },
    date: latestDate,
    status: 'reference',
    source: 'Frankfurter v2（多家中央银行及官方来源的参考汇率汇总）',
    base: 'CNY'
  };
}
