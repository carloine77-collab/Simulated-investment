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
    const symbols=new URL(url).searchParams.get('symbols').split(',');
    batchSizes.push(symbols.length);
    return {ok:true,json:async()=>({code:0,data:{quotes:symbols.map(symbol=>({symbol,price:10,changePercent:0}))}})};
  };
  const result=await fetchMarketQuotes(stocks,fakeFetch);
  assert.deepEqual(batchSizes,[30,1]);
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
    const symbols=new URL(url).searchParams.get('symbols').split(',');
    return {ok:true,json:async()=>({code:0,data:{quotes:symbols.map(symbol=>({symbol,price:10}))}})};
  };
  const result=await fetchMarketQuotes(stocks,fakeFetch);
  assert.equal(result.quotes.length,30);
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
    requested=new URL(url).searchParams.get('symbols');
    return {ok:true,json:async()=>({code:0,data:{quotes:[{symbol:'bj430047',price:12.3}]}})};
  };
  const result=await fetchMarketQuotes([{symbol:'430047',market:'A股',exchange:'北交所'}],fakeFetch);
  assert.equal(requested,'bj430047');
  assert.equal(result.quotes[0].price,12.3);
});
