import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchMarketQuotes, searchMarketStocks } from './marketData.js';

test('quote requests are split into batches of at most 30 symbols', async () => {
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
