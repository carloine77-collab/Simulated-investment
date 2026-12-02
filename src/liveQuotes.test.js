import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEastmoneySecid, parseEastmoneyQuote, hasUsableLiveQuote } from './liveQuotes.js';

test('resolves Eastmoney market identifiers for all supported exchanges', () => {
  assert.equal(resolveEastmoneySecid({exchangeCode:'SSE',symbol:'600519'}).secid,'1.600519');
  assert.equal(resolveEastmoneySecid({exchangeCode:'SZSE',symbol:'300750'}).secid,'0.300750');
  assert.equal(resolveEastmoneySecid({exchangeCode:'BSE',symbol:'920025'}).secid,'0.920025');
  assert.equal(resolveEastmoneySecid({exchangeCode:'HKEX',symbol:'700'}).secid,'116.00700');
  assert.equal(resolveEastmoneySecid({exchangeCode:'NASDAQ',symbol:'NVDA'}).secid,'105.NVDA');
  assert.equal(resolveEastmoneySecid({exchangeCode:'NYSE',symbol:'JPM'}).secid,'106.JPM');
  assert.equal(resolveEastmoneySecid({exchangeCode:'AMEX',symbol:'SPY'}).secid,'107.SPY');
  assert.equal(resolveEastmoneySecid({exchangeCode:'UNKNOWN',symbol:'X'}),null);
});

test('parses a source-timestamped quote without inventing a timestamp', () => {
  const sourceTime = Date.UTC(2026, 11, 2, 7, 0, 0);
  const retrievedAt = new Date(sourceTime + 10_000);
  const quote = parseEastmoneyQuote(
    {id:'SSE:600519',symbol:'600519',market:'A股',exchangeCode:'SSE'},
    {f43:'1500.5',f44:'1510',f45:'1490',f46:'1495',f47:'12345',f48:'1234567',f57:'600519',f60:'1485',f86:String(sourceTime/1000),f170:'1.04'},
    retrievedAt
  );
  assert.equal(quote.price,1500.5);
  assert.equal(quote.change,1.04);
  assert.equal(quote.quoteMarketDate,'2026-12-02');
  assert.equal(quote.quoteMode,'live');
  assert.equal(quote.quoteFresh,true);
  assert.equal(quote.prevCloseVerified,true);
  assert.equal(hasUsableLiveQuote(quote,retrievedAt),true);
});

test('rejects a mismatched security and an invalid or stale source timestamp', () => {
  const now = new Date(Date.UTC(2026, 11, 2, 7, 0, 0));
  const stock = {id:'NASDAQ:NVDA',symbol:'NVDA',market:'美股',exchangeCode:'NASDAQ'};
  assert.throws(() => parseEastmoneyQuote(stock,{f43:'100',f57:'AAPL',f60:'99',f86:String(now.getTime()/1000),f170:'1'},now),/代码/);
  const stale = parseEastmoneyQuote(stock,{f43:'100',f57:'NVDA',f60:'99',f86:String((now.getTime()-180_000)/1000),f170:'1'},now);
  assert.equal(stale.quoteFresh,false);
  assert.equal(hasUsableLiveQuote(stale,now),false);
  assert.throws(() => parseEastmoneyQuote(stock,{f43:'100',f57:'NVDA',f60:'99',f170:'1'},now),/更新时间/);
});
