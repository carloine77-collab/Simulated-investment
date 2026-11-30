import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchMarketQuotes, searchMarketStocks } from './marketData.js';

test('quote requests are split into batches of at most five symbols', async () => {
  const stocks=Array.from({length:31},(_,i)=>{
    const code=String(600000+i);
    return {symbol:code,market:'A股',exchange:'上交所',providerSymbol:'sh'+code};
  });
  const batchSizes=[];
  const fakeFetch=async url=>{
    const symbols=new URL(url).searchParams.get('code').split(',');
    batchSizes.push(symbols.length);
    return {ok:true,json:async()=>({code:0,data:{quotes:symbols.map(symbol=>({symbol,price:10,changePercent:0}))}})};
  };
  const result=await fetchMarketQuotes(stocks,fakeFetch);
  assert.deepEqual(batchSizes,[5,5,5,5,5,5,1]);
  assert.equal(result.quotes.length,31);
  assert.equal(result.quotes[30].price,10);
});

test('one failed quote batch marks the combined response stale without discarding successful quotes', async () => {
  const stocks=Array.from({length:31},(_,i)=>{
    const code=String(600000+i);
    return {symbol:code,market:'A股',exchange:'上交所',providerSymbol:'sh'+code};
  });
  let calls=0;
  const fakeFetch=async url=>{
    calls++;
    if(calls===2)throw new Error('temporary outage');
    const symbols=new URL(url).searchParams.get('code').split(',');
    return {ok:true,json:async()=>({code:0,data:{quotes:symbols.map(symbol=>({symbol,price:10}))}})};
  };
  const result=await fetchMarketQuotes(stocks,fakeFetch);
  assert.equal(result.quotes.length,26);
  assert.equal(result.stale,true);
  assert.match(result.errors[0],/temporary outage/);
});

test('search recognizes A-share and B-share provider type names', async () => {
  const fakeFetch=async()=>({ok:true,json:async()=>({code:0,data:[
    {symbol:'sh600519',code:'600519',name:'贵州茅台',typeName:'A股'},
    {symbol:'sh900901',code:'900901',name:'B股样本',typeName:'B股',lotSize:100}
  ]})});
  const results=await searchMarketStocks('测试',fakeFetch);
  assert.equal(results[0].securityType,'EQUITY');
  assert.equal(results[0].tradable,true);
  assert.equal(results[1].securityType,'B_SHARE');
  assert.equal(results[1].currency,'USD');
  assert.equal(results[1].lotVerified,true);
});

test('legacy Beijing-exchange holdings use the bj quote prefix', async () => {
  let requested='';
  const fakeFetch=async url=>{
    requested=new URL(url).searchParams.get('code');
    return {ok:true,json:async()=>({code:0,data:{quotes:[{symbol:'bj430047',price:12.3}]}})};
  };
  const result=await fetchMarketQuotes([{symbol:'430047',market:'A股',exchange:'北交所'}],fakeFetch);
  assert.equal(requested,'bj430047');
  assert.equal(result.quotes[0].price,12.3);
});


test('AshareAPI historical rows select the newest quote and derive change from prior close', async () => {
  const fakeFetch=async url=>{
    assert.equal(new URL(url).origin,'https://api.ashareapi.com');
    assert.equal(new URL(url).pathname,'/v1/quote');
    return {ok:true,json:async()=>({ok:true,data:[
      {symbol:'sh600519',date:'2026-11-27',last:'1472.36'},
      {symbol:'sh600519',date:'2026-11-30',last:'1465.50'},
      {symbol:'sh600519',date:'2026-11-26',last:'1469.00'}
    ]})};
  };
  const result=await fetchMarketQuotes([{symbol:'600519',market:'A股',exchange:'上交所'}],fakeFetch);
  assert.equal(result.quotes.length,1);
  assert.equal(result.quotes[0].price,1465.5);
  assert.equal(result.quotes[0].prevClose,1472.36);
  assert.ok(Math.abs(result.quotes[0].changePercent-((1465.5/1472.36-1)*100))<1e-10);
  assert.equal(result.quotes[0].time,'2026-11-30');
});


test('stale and degraded provider metadata is retained per quote with diagnostics', async () => {
  const stocks=[
    {symbol:'600519',market:'A股',exchange:'上交所',providerSymbol:'sh600519'},
    {symbol:'000001',market:'A股',exchange:'深交所',providerSymbol:'sz000001'}
  ];
  const fakeFetch=async()=>({ok:true,json:async()=>({
    ok:true,stale:true,degraded:true,stale_age_s:420,reason:'upstream cache is old',
    data:[
      {symbol:'sh600519',date:'2026-11-30',last:'1465.50'},
      {symbol:'sz000001',date:'2026-11-30',last:'11.20'}
    ]
  })});
  const result=await fetchMarketQuotes(stocks,fakeFetch);
  assert.equal(result.stale,true);
  assert.equal(result.quotes.length,2);
  assert.ok(result.quotes.every(q=>q.stale));
  assert.ok(result.quotes.every(q=>q.staleAgeSeconds===420));
  assert.equal(result.diagnostics[0].reason,'upstream cache is old');
});

test('failed batch identifies only its own symbols while preserving other batch quotes', async () => {
  const stocks=Array.from({length:6},(_,i)=>({
    symbol:String(600000+i),market:'A股',exchange:'上交所',
    providerSymbol:'sh'+String(600000+i)
  }));
  let calls=0;
  const fakeFetch=async url=>{
    calls++;
    if(calls===2)return {ok:false,status:429,json:async()=>({message:'rate limit'})};
    const symbols=new URL(url).searchParams.get('code').split(',');
    return {ok:true,json:async()=>({ok:true,data:symbols.map(symbol=>({symbol,date:'2026-11-30',last:'10'}))})};
  };
  const result=await fetchMarketQuotes(stocks,fakeFetch, {maxRetryWaitMs:0});
  assert.equal(result.quotes.length,5);
  assert.deepEqual(result.failedSymbols,['sh600005']);
  assert.equal(result.quotes.every(q=>!q.stale),true);
  assert.match(result.errors[0],/HTTP 429/);
});


test('degraded quote response waits for retry_after_s and retries once', async () => {
  let calls=0;
  const waits=[];
  const fakeFetch=async url=>{
    calls++;
    const symbols=new URL(url).searchParams.get('code').split(',');
    if(calls===1)return {ok:true,json:async()=>({
      ok:true,degraded:true,reason:'temporarily_unavailable',retry_after_s:2,
      data:[{symbol:symbols[0],date:'2026-11-30',last:'10'}]
    })};
    return {ok:true,json:async()=>({ok:true,data:[
      {symbol:symbols[0],date:'2026-11-30',last:'11'}
    ]})};
  };
  const result=await fetchMarketQuotes([
    {symbol:'600519',market:'A股',exchange:'上交所',providerSymbol:'sh600519'}
  ],fakeFetch,{sleep:async ms=>waits.push(ms)});
  assert.equal(calls,2);
  assert.deepEqual(waits,[2000]);
  assert.equal(result.quotes[0].price,11);
  assert.equal(result.quotes[0].stale,false);
  assert.equal(result.diagnostics.length,0);
});

test('HTTP 429 honors Retry-After and retries only once', async () => {
  let calls=0;
  const waits=[];
  const fakeFetch=async url=>{
    calls++;
    if(calls===1)return {
      ok:false,status:429,
      headers:{get:name=>name==='Retry-After'?'3':null},
      json:async()=>({message:'rate limit'})
    };
    return {ok:true,json:async()=>({ok:true,data:[
      {symbol:'sh600519',date:'2026-11-30',last:'10'}
    ]})};
  };
  const result=await fetchMarketQuotes([
    {symbol:'600519',market:'A股',exchange:'上交所',providerSymbol:'sh600519'}
  ],fakeFetch,{sleep:async ms=>waits.push(ms)});
  assert.equal(calls,2);
  assert.deepEqual(waits,[3000]);
  assert.equal(result.quotes[0].price,10);
});

test('long provider retry_after_s is surfaced without blocking the page for minutes', async () => {
  let calls=0;
  const fakeFetch=async url=>{
    calls++;
    return {ok:true,json:async()=>({
      ok:true,degraded:true,reason:'temporarily_unavailable',retry_after_s:240,
      data:[{symbol:'sh600519',date:'2026-11-30',last:'10'}]
    })};
  };
  const result=await fetchMarketQuotes([
    {symbol:'600519',market:'A股',exchange:'上交所',providerSymbol:'sh600519'}
  ],fakeFetch,{maxRetryWaitMs:60_000});
  assert.equal(calls,1);
  assert.equal(result.quotes[0].stale,true);
  assert.equal(result.diagnostics[0].retryAfterSeconds,240);
});


test('quotes distinguish market date from local retrieval time and unknown intraday delay', async () => {
  const result=await fetchMarketQuotes([
    {symbol:'600519',market:'A股',exchange:'上交所',providerSymbol:'sh600519'}
  ],async()=>({ok:true,json:async()=>({ok:true,data:[
    {symbol:'sh600519',date:'2026-11-30',last:'100'}
  ]})}));
  const quote=result.quotes[0];
  assert.equal(quote.marketDate,'2026-11-30');
  assert.equal(quote.marketTime,null);
  assert.equal(quote.timestampPrecision,'date');
  assert.equal(quote.marketTimezone,'Asia/Shanghai');
  assert.equal(quote.delaySeconds,null);
  assert.ok(Number.isFinite(Date.parse(quote.retrievedAt)));
  assert.equal(quote.source,'AshareAPI（免费匿名行情，约 5 分钟缓存）');
});
