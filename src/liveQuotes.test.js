import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEastmoneySecid, parseEastmoneyQuote, hasUsableLiveQuote, getPriorityQuoteTargets, parseEastmoneyTrades, parseEastmoneyKlines, parseEastmoneyTrends } from './liveQuotes.js';

test('resolves Eastmoney market identifiers for all supported exchanges', () => {
  assert.equal(resolveEastmoneySecid({exchangeCode:'SSE',symbol:'600519'}).secid,'1.600519');
  assert.equal(resolveEastmoneySecid({exchangeCode:'SZSE',symbol:'300750'}).secid,'0.300750');
  assert.equal(resolveEastmoneySecid({exchangeCode:'HKEX',symbol:'700'}).secid,'116.00700');
  assert.equal(resolveEastmoneySecid({exchangeCode:'NASDAQ',symbol:'NVDA'}).secid,'105.NVDA');
  assert.equal(resolveEastmoneySecid({exchangeCode:'NYSE',symbol:'JPM'}).secid,'106.JPM');
  assert.equal(resolveEastmoneySecid({exchangeCode:'UNKNOWN',symbol:'X'}),null);
  assert.equal(resolveEastmoneySecid({exchangeCode:'BSE',symbol:'920025'}),null);
  assert.equal(resolveEastmoneySecid({exchangeCode:'AMEX',symbol:'SPY'}),null);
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

test('prioritizes held and watched securities without duplicating, refreshing the selected quote, or over-polling', () => {
  const now = new Date('2026-12-02T15:00:00.000Z');
  const stocks = [
    {id:'NASDAQ:AAPL',symbol:'AAPL',exchangeCode:'NASDAQ',quoteMode:'live',quoteRetrievedAt:new Date(now-20_000).toISOString()},
    {id:'NASDAQ:NVDA',symbol:'NVDA',exchangeCode:'NASDAQ'},
    {id:'SSE:600519',symbol:'600519',exchangeCode:'SSE'},
    {id:'HKEX:00700',symbol:'00700',exchangeCode:'HKEX'}
  ];
  const targets = getPriorityQuoteTargets({
    stocks,
    positions:[{securityId:'NASDAQ:AAPL'},{securityId:'NASDAQ:NVDA'}],
    watchlist:['NASDAQ:NVDA','SSE:600519','HKEX:00700'],
    selectedId:'HKEX:00700',
    max:3,
    now
  });
  assert.deepEqual(targets.map(stock=>stock.id),['NASDAQ:NVDA','SSE:600519']);
});

test('priority quote refresh rotates through a long portfolio and skips recently fetched quotes', () => {
  const now = new Date('2026-12-02T15:00:00.000Z');
  const stocks = ['AAPL','NVDA','MSFT','AMZN','META'].map(symbol=>({
    id:'NASDAQ:'+symbol,symbol,exchangeCode:'NASDAQ'
  }));
  const first = getPriorityQuoteTargets({stocks,watchlist:stocks.map(stock=>stock.id),max:2,offset:0,now});
  const second = getPriorityQuoteTargets({stocks,watchlist:stocks.map(stock=>stock.id),max:2,offset:2,now});
  assert.deepEqual(first.map(stock=>stock.symbol),['AAPL','NVDA']);
  assert.deepEqual(second.map(stock=>stock.symbol),['MSFT','AMZN']);
  const cooled = stocks.map((stock,index)=>index<2?{...stock,quoteMode:'live',quoteRetrievedAt:new Date(now-20_000).toISOString()}:stock);
  const afterFetch = getPriorityQuoteTargets({stocks:cooled,watchlist:cooled.map(stock=>stock.id),max:2,offset:0,now});
  assert.deepEqual(afterFetch.map(stock=>stock.symbol),['MSFT','AMZN']);
});


test('pending orders are first-class quote targets and zero batch size performs no work', () => {
  const stocks = ['AAPL','NVDA','MSFT'].map(symbol=>({
    id:'NASDAQ:'+symbol,symbol,exchangeCode:'NASDAQ'
  }));
  const targets = getPriorityQuoteTargets({
    stocks,
    pendingOrders:[{securityId:'NASDAQ:NVDA'}],
    positions:[{securityId:'NASDAQ:MSFT'}],
    watchlist:['NASDAQ:AAPL'],
    max:2
  });
  assert.deepEqual(targets.map(stock=>stock.symbol),['NVDA','MSFT']);
  assert.deepEqual(getPriorityQuoteTargets({stocks,watchlist:['NASDAQ:AAPL'],max:0}),[]);
});


test('parses five-level public depth and normalizes mainland lots to shares', () => {
  const stock = {id:'SSE:600519',symbol:'600519',market:'A股',exchangeCode:'SSE'};
  const now = new Date('2026-12-02T07:00:10.000Z');
  const row = {f43:'100',f57:'600519',f60:'99',f86:'20261202150000',f170:'1.01'};
  for (let i=0;i<5;i++) {
    row['f'+[19,17,15,13,11][i]] = String(99.99-i*0.01);
    row['f'+[20,18,16,14,12][i]] = String(10+i);
    row['f'+[39,37,35,33,31][i]] = String(100.01+i*0.01);
    row['f'+[40,38,36,34,32][i]] = String(20+i);
  }
  const quote = parseEastmoneyQuote(stock,row,now);
  assert.equal(quote.orderBook.bids.length,5);
  assert.equal(quote.orderBook.asks.length,5);
  assert.equal(quote.orderBook.bids[0].quantity,1000);
  assert.equal(quote.orderBook.asks[4].quantity,2400);
  assert.equal(quote.orderBook.depthComplete,true);
  assert.equal(quote.orderBook.rawQuantityUnit,'手（已换算为股）');
});

test('Hong Kong and US public depth quantities remain in shares', () => {
  for (const stock of [
    {id:'HKEX:00700',symbol:'00700',market:'港股',exchangeCode:'HKEX'},
    {id:'NASDAQ:AAPL',symbol:'AAPL',market:'美股',exchangeCode:'NASDAQ'}
  ]) {
    const now = new Date('2026-12-02T07:00:10.000Z');
    const row = {f43:'100',f57:stock.symbol,f60:'99',f86:stock.market==='美股'?'20261202020000':'20261202150000',f170:'1.01'};
    for (const [index,[bidPrice,bidQty,askPrice,askQty]] of [
      [0,['f19','f20','f39','f40']],
      [1,['f17','f18','f37','f38']],
      [2,['f15','f16','f35','f36']],
      [3,['f13','f14','f33','f34']],
      [4,['f11','f12','f31','f32']]
    ]) {
      row[bidPrice]=String(99.99-index*0.01);row[bidQty]='25';
      row[askPrice]=String(100.01+index*0.01);row[askQty]='30';
    }
    const quote=parseEastmoneyQuote(stock,row,now);
    assert.equal(quote.orderBook.bids[0].quantity,25);
    assert.equal(quote.orderBook.asks[0].quantity,30);
  }
});



test('does not accept a partial depth book for simulated execution', () => {
  const stock={id:'NASDAQ:AAPL',symbol:'AAPL',market:'美股',exchangeCode:'NASDAQ'};
  const now=new Date('2026-12-02T07:00:10.000Z');
  const row={f43:'100',f57:'AAPL',f60:'99',f86:'20261202020000',f170:'1.01'};
  for(const [index,pair] of [['f19','f20'],['f17','f18'],['f15','f16'],['f13','f14'],['f11','f12']].entries()){
    row[pair[0]]=String(99.99-index*0.01);row[pair[1]]='10';
  }
  for(const [index,pair] of [['f39','f40'],['f37','f38'],['f35','f36'],['f33','f34'],['f31','f32']].entries()){
    row[pair[0]]=String(100.01+index*0.01);row[pair[1]]='10';
  }
  row.f11=''; row.f12='';
  const quote=parseEastmoneyQuote(stock,row,now);
  assert.equal(quote.orderBook,null);
  assert.equal(quote.orderBookStatus.valid,false);
});

test('rejects crossed or unordered public depth rather than labeling it verified', () => {
  const stock={id:'NASDAQ:AAPL',symbol:'AAPL',market:'美股',exchangeCode:'NASDAQ'};
  const now=new Date('2026-12-02T07:00:10.000Z');
  const row={f43:'100',f57:'AAPL',f60:'99',f86:'20261202020000',f170:'1.01'};
  for(const [index,pair] of [['f19','f20'],['f17','f18'],['f15','f16'],['f13','f14'],['f11','f12']].entries()){
    row[pair[0]]=String(99.99-index*0.01);row[pair[1]]='10';
  }
  for(const [index,pair] of [['f39','f40'],['f37','f38'],['f35','f36'],['f33','f34'],['f31','f32']].entries()){
    row[pair[0]]=String(100.01+index*0.01);row[pair[1]]='10';
  }
  row.f19='100.02';
  const quote=parseEastmoneyQuote(stock,row,now);
  assert.equal(quote.orderBook,null);
  assert.equal(quote.orderBookStatus.valid,false);
});


test('rejects empty gaps inside five-level depth and unsafe quantities', () => {
  const stock={id:'NASDAQ:AAPL',symbol:'AAPL',market:'美股',exchangeCode:'NASDAQ'};
  const now=new Date('2026-12-02T07:00:10.000Z');
  const makeRow=()=> {
    const row={f43:'100',f57:'AAPL',f60:'99',f86:'20261202020000',f170:'1.01'};
    for(const [index,pair] of [['f19','f20'],['f17','f18'],['f15','f16'],['f13','f14'],['f11','f12']].entries()){
      row[pair[0]]=String(99.99-index*0.01);row[pair[1]]='10';
    }
    for(const [index,pair] of [['f39','f40'],['f37','f38'],['f35','f36'],['f33','f34'],['f31','f32']].entries()){
      row[pair[0]]=String(100.01+index*0.01);row[pair[1]]='10';
    }
    return row;
  };
  const gapRow=makeRow();
  gapRow.f15='';
  const gapQuote=parseEastmoneyQuote(stock,gapRow,now);
  assert.equal(gapQuote.orderBook,null);
  assert.ok(gapQuote.orderBookStatus.errors.includes('盘口档位存在空档，不能视为连续五档深度'));

  const unsafeRow=makeRow();
  unsafeRow.f20='9007199254740992';
  const unsafeQuote=parseEastmoneyQuote(stock,unsafeRow,now);
  assert.equal(unsafeQuote.orderBook,null);
  assert.ok(unsafeQuote.orderBookStatus.errors.includes('盘口档位存在空档，不能视为连续五档深度'));
});


test('parses source-timestamped trade prints and normalizes A-share lot volume', () => {
  const stock={id:'SSE:600519',symbol:'600519',market:'A股',exchangeCode:'SSE'};
  const rows=[
    '14:59:58,100.01,3,2,1',
    '14:59:59,100.02,2,1,2',
    '14:59:59,100.02,2,1,0'
  ];
  const trades=parseEastmoneyTrades(stock,rows,'2026-12-02',new Date('2026-12-02T07:00:00Z'));
  assert.equal(trades.length,2);
  assert.equal(trades[0].quantity,300);
  assert.equal(trades[0].aggressorSide,'买方主动');
  assert.equal(trades[1].quantity,200);
  assert.equal(trades[1].aggressorSide,'卖方主动');
});

test('does not collapse multiple identical public trade prints into one execution',()=>{
  const stock={id:'NASDAQ:AAPL',symbol:'AAPL',market:'美股',exchangeCode:'NASDAQ'};
  const rows=[
    '09:59:59,100.02,200,20004,1',
    '09:59:59,100.02,200,20004,1'
  ];
  const trades=parseEastmoneyTrades(stock,rows,'2026-12-02',new Date('2026-12-02T15:00:00Z'));
  assert.equal(trades.length,2);
  assert.notEqual(trades[0].id,trades[1].id);
  assert.equal(trades[0].quantity+trades[1].quantity,400);
});

test('parses daily OHLCV bars and timezone-aware intraday trends', () => {
  const bars=parseEastmoneyKlines(['2026-12-01,100,102,103,99,123,456000,4,2,2,1']);
  assert.equal(bars.length,1);
  assert.equal(bars[0].open,100);
  assert.equal(bars[0].close,102);
  assert.equal(bars[0].volume,123);
  const stock={id:'NASDAQ:AAPL',symbol:'AAPL',market:'美股',exchangeCode:'NASDAQ'};
  const trends=parseEastmoneyTrends(stock,['2026-12-02 09:30,100,10,1000']);
  assert.equal(trends.length,1);
  assert.equal(trends[0].price,100);
  assert.equal(trends[0].time,'2026-12-02T14:30:00.000Z');
});


test('pending-order targets refresh trade prints even when the quote itself is recent',()=>{
 const now=new Date('2026-12-02T15:00:00Z');
 const stock={id:'NASDAQ:AAPL',symbol:'AAPL',exchangeCode:'NASDAQ',quoteMode:'live',quoteRetrievedAt:new Date(now-10_000).toISOString()};
 const pending=[{securityId:'NASDAQ:AAPL'}];
 assert.equal(getPriorityQuoteTargets({stocks:[stock],pendingOrders:pending,max:1,now}).length,1);
 const withRecentTape={...stock,orderBook:{tradesRetrievedAt:new Date(now-10_000).toISOString(),trades:[]}};
 assert.equal(getPriorityQuoteTargets({stocks:[withRecentTape],pendingOrders:pending,max:1,now}).length,0);
});



test('Eastmoney quote parsing is disabled for BSE and AMEX pending independent providers', () => {
  for (const stock of [
    { id:'BSE:920025', symbol:'920025', market:'A股', exchangeCode:'BSE' },
    { id:'AMEX:SPY', symbol:'SPY', market:'美股', exchangeCode:'AMEX' }
  ]) {
    assert.throws(() => parseEastmoneyQuote(stock, { f57:stock.symbol, f43:'100', f60:'99', f86:'20261202100000', f170:'1' }), /无法识别证券对应的东方财富市场代码/);
  }
});
