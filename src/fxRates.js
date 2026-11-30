const ENDPOINT = 'https://api.frankfurter.dev/v1/latest?base=CNY&symbols=HKD,USD';

export async function fetchReferenceRates(fetcher = fetch) {
  const response = await fetcher(ENDPOINT, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('Frankfurter 汇率服务返回 HTTP ' + response.status);
  const payload = await response.json();
  const hkd = Number(payload?.rates?.HKD);
  const usd = Number(payload?.rates?.USD);
  if (!Number.isFinite(hkd) || hkd <= 0 || !Number.isFinite(usd) || usd <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(String(payload?.date || ''))) {
    throw new Error('汇率服务返回的数据不完整');
  }
  return {
    rates: { CNY: 1, HKD: hkd, USD: usd },
    date: payload.date,
    status: 'reference',
    source: 'Frankfurter（中央银行参考汇率汇总）',
    base: 'CNY'
  };
}
