import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSimulationTrade, matchPendingLimitOrders, expirePendingOrders, cancelPendingOrder } from './tradingEngine.js';

const now = new Date('2026-11-30T02:00:00.000Z'); // Monday, 10:00 Shanghai
const stock = {
  id:'SSE:600519', exchangeCode:'SSE', symbol:'600519', displaySymbol:'600519', name:'贵州茅台',
  market:'A股', currency:'CNY', exchange:'上交所',
  securityType:'EQUITY', lot:100, lotVerified:true, tickSize:0.01,
  price:100, prevClose:100, quoteMode:'snapshot', quoteMarketDate:'2026-11-30', quoteRetrievedAt:'2026-11-30T01:59:00.000Z', quoteSourceTimestamp:'2026-11-30T01:59:00.000Z', quoteFresh:true, quoteSource:'公开行情'
};
const validFxData={status:'reference',rateConvention:'CNY_PER_UNIT',rates:{CNY:1,HKD:0.91,USD:7.12},rateDates:{HKD:'2026-11-30',USD:'2026-11-30'}};
const account = () => ({
  cash:{CNY:100000,HKD:0,USD:0}, positions:[], orders:[], trades:[],
  pendingSettlements:[], feeSettings:{
    CNY:{rate:0.00025,min:5},HKD:{rate:0.00025,min:0},USD:{rate:0,min:0}
  }
});

test('trade engine rejects missing, demo, and stale quotes without changing account', () => {
  for (const quoteMode of ['demo','external','stale',undefined]) {
    const before=account();
    const result=executeSimulationTrade({account:before,stock:{...stock,quoteMode},side:'买入',quantity:100,now});
    assert.equal(result.ok,false);
    assert.equal(before.cash.CNY,100000);
    assert.equal(before.positions.length,0);
  }
});

test('buy transaction updates cash, position cost basis, lots and trade history', () => {
  const before=account();
  const result=executeSimulationTrade({
    account:before,stock,side:'买入',quantity:100,
    fxRates:{CNY:1,HKD:0.91,USD:7.12},now
  });
  assert.equal(result.ok,true);
  assert.equal(result.kind,'filled');
  assert.equal(result.account.positions[0].qty,100);
  assert.equal(result.account.positions[0].securityId,'SSE:600519');
  assert.equal(result.account.positions[0].lots.length,1);
  assert.equal(result.account.trades.length,1);
  assert.equal(result.account.trades[0].securityId,'SSE:600519');
  assert.ok(result.account.cash.CNY<100000);
  assert.equal(before.positions.length,0);
  assert.equal(before.cash.CNY,100000);
});

test('unmarketable limit order is recorded without reserving cash or changing positions', () => {
  const before=account();
  const result=executeSimulationTrade({
    account:before,stock,side:'买入',quantity:100,
    orderType:'限价单',limitPrice:99,now
  });
  assert.equal(result.ok,true);
  assert.equal(result.kind,'limit-order');
  assert.equal(result.account.orders.length,1);
  assert.equal(result.account.orders[0].securityId,'SSE:600519');
  assert.equal(result.account.positions.length,0);
  assert.equal(result.account.cash.CNY,100000);
});

test('insufficient cash rejects a trade atomically', () => {
  const before=account();
  before.cash.CNY=10;
  const result=executeSimulationTrade({account:before,stock,side:'买入',quantity:100,now});
  assert.equal(result.ok,false);
  assert.match(result.reason,/现金余额不足/);
  assert.equal(before.cash.CNY,10);
  assert.equal(before.trades.length,0);
});

test('trading engine independently rejects snapshot quotes older than the freshness window', () => {
  const before=account();
  const result=executeSimulationTrade({
    account:before,
    stock:{...stock,quoteRetrievedAt:'2026-11-20T00:00:00.000Z',quoteMarketDate:'2026-11-20'},
    side:'买入',quantity:100,now
  });
  assert.equal(result.ok,false);
  assert.match(result.reason,/有效期|过期/);
  assert.equal(before.cash.CNY,100000);
});

test('trading engine requires an exchange-qualified security ID and quote source', () => {
  const before=account();
  const noId=executeSimulationTrade({account:before,stock:{...stock,id:undefined,exchangeCode:undefined},side:'买入',quantity:100,now});
  assert.equal(noId.ok,false);
  assert.match(noId.reason,/唯一标识/);
  const noSource=executeSimulationTrade({account:before,stock:{...stock,quoteSource:''},side:'买入',quantity:100,now});
  assert.equal(noSource.ok,false);
  assert.match(noSource.reason,/来源/);
});

test('buy limit orders reserve cash and prevent over-committing the account', () => {
  const before=account();
  before.cash.CNY=10000;
  const first=executeSimulationTrade({account:before,stock,side:'买入',quantity:100,orderType:'限价单',limitPrice:99,now});
  assert.equal(first.ok,true);
  assert.ok(first.account.reservedCash.CNY>9900);
  const second=executeSimulationTrade({account:first.account,stock,side:'买入',quantity:100,orderType:'限价单',limitPrice:98,now:new Date(now.getTime()+1000)});
  assert.equal(second.ok,false);
  assert.match(second.reason,/可用现金不足/);
});

test('sell limit orders reserve available quantity against duplicate sell orders', () => {
  const before=account();
  before.positions=[{securityId:'SSE:600519',symbol:'600519',qty:100,avg:100,last:100,costBasisCNY:10000,lots:[{qty:100,acquiredAt:'2026-11-28T02:00:00.000Z'}],legacyUntrackedQty:0}];
  const first=executeSimulationTrade({account:before,stock,side:'卖出',quantity:100,orderType:'限价单',limitPrice:101,now});
  assert.equal(first.ok,true);
  const second=executeSimulationTrade({account:first.account,stock,side:'卖出',quantity:100,orderType:'限价单',limitPrice:102,now:new Date(now.getTime()+1000)});
  assert.equal(second.ok,false);
  assert.match(second.reason,/占用可卖数量/);
});

test('sell validation counts only the remaining quantity of a partially filled legacy order', () => {
  const before=account();
  before.positions=[{securityId:'SSE:600519',symbol:'600519',qty:200,avg:100,last:100,costBasisCNY:20000,lots:[{qty:200,acquiredAt:'2026-11-28T02:00:00.000Z'}],legacyUntrackedQty:0}];
  before.orders=[{id:'legacy-partial-sell',securityId:'SSE:600519',side:'卖出',qty:200,remainingQty:100,limitPrice:105,currency:'CNY'}];
  const result=executeSimulationTrade({account:before,stock,side:'卖出',quantity:100,orderType:'限价单',limitPrice:100,now});
  assert.equal(result.ok,true,result.reason);
  assert.equal(result.account.positions[0].qty,100);
  assert.equal(result.account.orders[0].remainingQty,100);
  assert.equal(result.account.trades[0].qty,100);
});

test('a last-trade price alone cannot fill a resting limit order without verified depth', () => {
  const pending=executeSimulationTrade({account:account(),stock,side:'买入',quantity:100,orderType:'限价单',limitPrice:99,now});
  const lowerQuote={...stock,price:98,quoteRetrievedAt:'2026-11-30T02:01:00.000Z'};
  const matched=matchPendingLimitOrders({account:pending.account,stocks:[lowerQuote],now:new Date('2026-11-30T02:02:00.000Z')});
  assert.equal(matched.filled,0);
  assert.equal(matched.account.orders.length,1);
  assert.equal(matched.account.trades.length,0);
  assert.ok(matched.account.reservedCash.CNY>0);
});

test('resting limit orders fill against verified opposing depth and preserve ledger balances', () => {
  const pending=executeSimulationTrade({account:account(),stock,side:'买入',quantity:100,orderType:'限价单',limitPrice:99,now});
  const quoteTime='2026-11-30T02:01:00.000Z';
  const depthQuote={...stock,price:99,quoteRetrievedAt:quoteTime,orderBook:{
    verified:true,securityId:'SSE:600519',market:'A股',marketDate:'2026-11-30',source:'test depth',sourceUrl:'https://example.com/depth',retrievedAt:quoteTime,sourceTimestamp:quoteTime,
    bids:[{price:98.97,quantity:500}],asks:[{price:98.99,quantity:100}]
  }};
  const matched=matchPendingLimitOrders({account:pending.account,stocks:[depthQuote],now:new Date('2026-11-30T02:01:10.000Z')});
  assert.equal(matched.filled,1);
  assert.equal(matched.account.orders.length,0);
  assert.equal(matched.account.positions[0].qty,100);
  assert.equal(matched.account.trades[0].price,98.99);
  assert.equal(matched.account.trades[0].executionMode,'真实公开五档盘口逐档撮合');
  assert.equal(matched.account.reservedCash.CNY,0);
});

test('A-share sale proceeds are immediately reusable while withdrawal remains T+1', () => {
  const before=account();
  before.positions=[{securityId:'SSE:600519',symbol:'600519',qty:100,avg:100,last:100,costBasisCNY:10000,lots:[{qty:100,acquiredAt:'2026-11-28T02:00:00.000Z'}],legacyUntrackedQty:0}];
  const result=executeSimulationTrade({account:before,stock,side:'卖出',quantity:100,now});
  assert.equal(result.ok,true);
  assert.ok(result.account.cash.CNY>100000);
  assert.equal(result.account.pendingSettlements[0].cashCredited,true);
  assert.equal(result.account.pendingSettlements[0].settlementDate,'2026-12-01');
});

test('limit orders cannot fill against a snapshot collected before the order was placed', () => {
  const pending=executeSimulationTrade({account:account(),stock,side:'买入',quantity:100,orderType:'限价单',limitPrice:99,now});
  const sameSnapshot={...stock,price:98,quoteRetrievedAt:'2026-11-30T01:59:00.000Z'};
  const matched=matchPendingLimitOrders({account:pending.account,stocks:[sameSnapshot],now:new Date('2026-11-30T02:02:00.000Z')});
  assert.equal(matched.filled,0);
  assert.equal(matched.account.orders.length,1);
  assert.equal(matched.account.trades.length,0);
});


test('verified depth market orders walk visible levels and cancel unfilled IOC remainder',()=>{
  const depthStock={id:'NASDAQ:AAPL',symbol:'AAPL',displaySymbol:'AAPL',name:'Apple',market:'美股',currency:'USD',exchange:'NASDAQ',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:0.01,price:100,quoteMode:'snapshot',quoteMarketDate:'2026-11-30',quoteRetrievedAt:'2026-11-30T14:59:59.000Z',quoteSourceTimestamp:'2026-11-30T14:59:59.000Z',quoteSource:'test',orderBook:{verified:true,securityId:'NASDAQ:AAPL',market:'美股',marketDate:'2026-11-30',source:'test L2',sourceUrl:'https://example.com/depth',retrievedAt:'2026-11-30T14:59:59.000Z',sourceTimestamp:'2026-11-30T14:59:58.900Z',bids:[{price:99.99,quantity:10}],asks:[{price:100.01,quantity:3},{price:100.02,quantity:2},{price:100.03,quantity:2}]}};
  const time=new Date('2026-11-30T15:00:00.000Z');
  const before=account();before.cash.USD=100000;
  const result=executeSimulationTrade({account:before,stock:depthStock,side:'买入',quantity:10,fxData:validFxData,now:time});
  assert.equal(result.ok,true);
  assert.equal(result.filledQuantity,7);
  assert.equal(result.remainingQuantity,3);
  assert.equal(result.account.positions[0].qty,7);
  assert.equal(result.account.trades[0].executionMode,'五档盘口逐档撮合');
  assert.equal(result.account.trades[0].depthFills.length,3);
  assert.ok(result.account.trades[0].slippageBps>0);
  assert.match(result.account.orderHistory[0].status,/余量撤销/);
});

test('limit order consumes executable depth then reserves only the unfilled remainder',()=>{
  const depthStock={id:'NASDAQ:AAPL',symbol:'AAPL',displaySymbol:'AAPL',name:'Apple',market:'美股',currency:'USD',exchange:'NASDAQ',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:0.01,price:100,quoteMode:'snapshot',quoteMarketDate:'2026-11-30',quoteRetrievedAt:'2026-11-30T14:59:59.000Z',quoteSourceTimestamp:'2026-11-30T14:59:59.000Z',quoteSource:'test',orderBook:{verified:true,securityId:'NASDAQ:AAPL',market:'美股',marketDate:'2026-11-30',source:'test L2',sourceUrl:'https://example.com/depth',retrievedAt:'2026-11-30T14:59:59.000Z',sourceTimestamp:'2026-11-30T14:59:58.900Z',bids:[{price:99.99,quantity:10}],asks:[{price:100.01,quantity:3},{price:100.02,quantity:2},{price:100.03,quantity:2}]}};
  const time=new Date('2026-11-30T15:00:00.000Z');
  const before=account();before.cash.USD=100000;
  const result=executeSimulationTrade({account:before,stock:depthStock,side:'买入',quantity:10,orderType:'限价单',limitPrice:100.02,fxData:validFxData,now:time});
  assert.equal(result.ok,true);
  assert.equal(result.filledQuantity,5);
  assert.equal(result.remainingQuantity,5);
  assert.equal(result.account.positions[0].qty,5);
  assert.equal(result.account.orders[0].remainingQty,5);
  assert.equal(result.account.orders[0].status,'部分成交，等待排队');
  assert.ok(result.account.reservedCash.USD>0);
});

test('depth snapshots older than 30 seconds are rejected for execution',()=>{
  const depthStock={...stock,market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1,price:100,quoteRetrievedAt:'2026-11-30T14:59:59.000Z',quoteSourceTimestamp:'2026-11-30T14:59:59.000Z',orderBook:{verified:true,securityId:'SSE:600519',market:'美股',marketDate:'2026-11-30',source:'test',sourceUrl:'https://example.com/depth',retrievedAt:'2026-11-30T14:59:00.000Z',sourceTimestamp:'2026-11-30T14:58:59.900Z',bids:[{price:99.9,quantity:100}],asks:[{price:100.1,quantity:100}]}};
  const result=executeSimulationTrade({account:account(),stock:depthStock,side:'买入',quantity:1,fxData:validFxData,now:new Date('2026-11-30T15:00:00.000Z')});
  assert.equal(result.ok,false);
  assert.match(result.reason,/30秒/);
});


test('resting limit order fills only after public prints consume estimated queue ahead',()=>{
  const time=new Date('2026-11-30T15:00:00.000Z');
  const depthStock={id:'NASDAQ:AAPL',symbol:'AAPL',displaySymbol:'AAPL',name:'Apple',market:'美股',currency:'USD',exchange:'NASDAQ',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:0.01,price:100,quoteMode:'snapshot',quoteMarketDate:'2026-11-30',quoteRetrievedAt:'2026-11-30T14:59:59.000Z',quoteSourceTimestamp:'2026-11-30T14:59:59.000Z',quoteSource:'test',orderBook:{verified:true,securityId:'NASDAQ:AAPL',market:'美股',marketDate:'2026-11-30',source:'test L2',sourceUrl:'https://example.com/depth',retrievedAt:'2026-11-30T14:59:59.000Z',sourceTimestamp:'2026-11-30T14:59:58.900Z',bids:[{price:99.99,quantity:10}],asks:[{price:100.01,quantity:20}]}};
  const before=account();before.cash.USD=100000;
  const pending=executeSimulationTrade({account:before,stock:depthStock,side:'买入',quantity:10,orderType:'限价单',limitPrice:99.99,fxData:validFxData,now:time});
  assert.equal(pending.ok,true);
  assert.equal(pending.account.orders[0].queueAhead,10);
  const nextQuote={...depthStock,price:100,quoteRetrievedAt:'2026-11-30T15:00:10.000Z',orderBook:{verified:true,securityId:'NASDAQ:AAPL',market:'美股',marketDate:'2026-11-30',source:'test L2',sourceUrl:'https://example.com/depth',retrievedAt:'2026-11-30T15:00:10.000Z',sourceTimestamp:'2026-11-30T15:00:10.000Z',bids:[{price:99.99,quantity:5}],asks:[{price:100.01,quantity:20}],trades:[{id:'t1',time:'2026-11-30T15:00:05.000Z',price:99.99,quantity:15,aggressorSide:'卖方主动'}]}};
  const matched=matchPendingLimitOrders({account:pending.account,stocks:[nextQuote],fxData:{status:'reference',rateConvention:'CNY_PER_UNIT',rates:{CNY:1,HKD:0.91,USD:7.12},rateDates:{HKD:'2026-11-30',USD:'2026-11-30'}},now:new Date('2026-11-30T15:00:11.000Z')});
  assert.equal(matched.filled,1);
  assert.equal(matched.account.positions[0].qty,5);
  assert.equal(matched.account.orders[0].remainingQty,5);
  assert.equal(matched.account.orders[0].queueAhead,0);
  assert.equal(matched.account.trades[0].executionMode,'逐笔成交队列模拟');
  assert.equal(matched.account.trades[0].unfilledQty,5);
  assert.equal(matched.account.trades[0].time,'2026-11-30T15:00:05.000Z');
  assert.equal(matched.account.reservedCash.USD,matched.account.orders[0].reservedAmount);
});


test('A-share board-lot order can be partially executed below one lot by the exchange book',()=>{
  const time=new Date('2026-11-30T02:00:00.000Z');
  const aShare={...stock,quoteRetrievedAt:'2026-11-30T01:59:59.000Z',prevCloseVerified:true,requireVerifiedPreviousClose:true,orderBook:{verified:true,securityId:'SSE:600519',market:'A股',marketDate:'2026-11-30',source:'test L2',sourceUrl:'https://example.com/depth',retrievedAt:'2026-11-30T01:59:59.000Z',sourceTimestamp:'2026-11-30T01:59:59.000Z',bids:[{price:99.99,quantity:100}],asks:[{price:100,quantity:50}]}};
  const result=executeSimulationTrade({account:account(),stock:aShare,side:'买入',quantity:100,now:time});
  assert.equal(result.ok,true);
  assert.equal(result.filledQuantity,50);
  assert.equal(result.account.positions[0].qty,50);
  assert.equal(result.remainingQuantity,50);
});


test('depth partial limit execution calculates fees using the trade timestamp',()=>{
  const time=new Date('2026-11-30T15:00:00.000Z');
  const depthStock={id:'NASDAQ:AAPL',symbol:'AAPL',displaySymbol:'AAPL',name:'Apple',market:'美股',currency:'USD',exchange:'NASDAQ',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:0.01,price:100,quoteMode:'snapshot',quoteMarketDate:'2026-11-30',quoteRetrievedAt:'2026-11-30T14:59:59.000Z',quoteSourceTimestamp:'2026-11-30T14:59:59.000Z',quoteSource:'test',orderBook:{verified:true,securityId:'NASDAQ:AAPL',market:'美股',marketDate:'2026-11-30',source:'test L2',sourceUrl:'https://example.com/depth',retrievedAt:'2026-11-30T14:59:59.000Z',sourceTimestamp:'2026-11-30T14:59:58.900Z',bids:[{price:99.99,quantity:10}],asks:[{price:100.01,quantity:3},{price:100.02,quantity:2}]}};
  const before=account();before.cash.USD=100000;
  const result=executeSimulationTrade({account:before,stock:depthStock,side:'买入',quantity:10,orderType:'限价单',limitPrice:100.02,fxData:validFxData,now:time});
  assert.equal(result.ok,true);
  assert.equal(result.filledQuantity,5);
  assert.equal(result.remainingQuantity,5);
  assert.equal(result.account.orders[0].remainingQty,5);
  assert.ok(Number.isFinite(result.account.orders[0].reservedAmount));
});


test('reference-price execution rejects a quote from a prior trading day without depth',()=>{
  const oldQuote={...stock,quoteMarketDate:'2026-11-28',quoteRetrievedAt:'2026-11-30T14:59:59.000Z',quoteSourceTimestamp:'2026-11-30T14:59:59.000Z'};
  const result=executeSimulationTrade({account:account(),stock:oldQuote,side:'买入',quantity:100,now:new Date('2026-11-30T15:00:00.000Z')});
  assert.equal(result.ok,false);
  assert.match(result.reason,/交易所行情日期过旧/);
});


test('depth execution rejects a fresh book from a different market date',()=>{
  const time=new Date('2026-11-30T15:00:00.000Z');
  const wrongDate={...stock,market:'美股',exchange:'NASDAQ',securityType:'EQUITY',lot:1,price:100,quoteMarketDate:'2026-11-30',quoteRetrievedAt:'2026-11-30T14:59:59.000Z',quoteSourceTimestamp:'2026-11-30T14:59:59.000Z',orderBook:{verified:true,securityId:'SSE:600519',market:'美股',marketDate:'2026-11-28',source:'test',sourceUrl:'https://example.com/depth',retrievedAt:'2026-11-30T14:59:59.000Z',sourceTimestamp:'2026-11-30T14:59:58.900Z',bids:[{price:99.9,quantity:100}],asks:[{price:100.1,quantity:100}]}};
  const result=executeSimulationTrade({account:account(),stock:wrongDate,side:'买入',quantity:1,now:time});
  assert.equal(result.ok,false);
  assert.match(result.reason,/盘口/);
});


test('partial limit fills charge the brokerage minimum once across the order lifecycle',()=>{
 const initial=executeSimulationTrade({
  account:account(),stock:{...stock,price:100.99,orderBook:{
   verified:true,securityId:'SSE:600519',market:'A股',marketDate:'2026-11-30',source:'test',sourceUrl:'https://example.com/book',retrievedAt:'2026-11-30T02:00:00.000Z',sourceTimestamp:'2026-11-30T02:00:00.000Z',
   bids:[{price:100.98,quantity:500}],asks:[{price:100.99,quantity:100}]
  }},
  side:'买入',quantity:200,orderType:'限价单',limitPrice:101,now
 });
 assert.equal(initial.ok,true);
 assert.equal(initial.filledQuantity,100);
 assert.equal(initial.account.orders[0].commissionPaid,5);
 const quote={...stock,price:101,quoteRetrievedAt:'2026-11-30T02:01:00.000Z',orderBook:{
  verified:true,securityId:'SSE:600519',market:'A股',marketDate:'2026-11-30',source:'test',sourceUrl:'https://example.com/book',retrievedAt:'2026-11-30T02:01:00.000Z',sourceTimestamp:'2026-11-30T02:01:00.000Z',
  bids:[{price:100.98,quantity:500}],asks:[{price:101.01,quantity:500}],
  trades:[{id:'t-1',time:'2026-11-30T02:01:05.000Z',price:101,quantity:100,aggressorSide:'卖方主动'}]
 }};
 const matched=matchPendingLimitOrders({account:initial.account,stocks:[quote],now:new Date('2026-11-30T02:01:10.000Z')});
 assert.equal(matched.filled,1);
 assert.equal(matched.account.orders.length,0);
 assert.equal(matched.account.positions[0].qty,200);
 const brokerage=matched.account.trades.reduce((sum,trade)=>sum+trade.feeBreakdown.brokerage,0);
 assert.equal(brokerage,5.05);
 assert.equal(matched.account.reservedCash.CNY,0);
});


test('limit orders submitted without depth join the visible queue once a valid book arrives',()=>{
 const pending=executeSimulationTrade({account:account(),stock,side:'买入',quantity:100,orderType:'限价单',limitPrice:99,now});
 assert.equal(pending.ok,true);
 const firstQuote={...stock,price:100,quoteRetrievedAt:'2026-11-30T02:01:00.000Z',orderBook:{
  verified:true,securityId:'SSE:600519',market:'A股',marketDate:'2026-11-30',source:'test',sourceUrl:'https://example.com/book',retrievedAt:'2026-11-30T02:01:00.000Z',sourceTimestamp:'2026-11-30T02:01:00.000Z',
  bids:[{price:99,quantity:500}],asks:[{price:100,quantity:500}],trades:[]
 }};
 const queued=matchPendingLimitOrders({account:pending.account,stocks:[firstQuote],now:new Date('2026-11-30T02:01:10.000Z')});
 assert.equal(queued.filled,0);
 assert.equal(queued.account.orders[0].executionMode,'公开逐笔成交队列估算');
 assert.equal(queued.account.orders[0].queueAhead,500);
 const nextQuote={...firstQuote,quoteRetrievedAt:'2026-11-30T02:02:00.000Z',orderBook:{
  ...firstQuote.orderBook,retrievedAt:'2026-11-30T02:02:00.000Z',sourceTimestamp:'2026-11-30T02:02:00.000Z',
  trades:[{id:'queue-trade-1',time:'2026-11-30T02:01:30.000Z',price:99,quantity:600,aggressorSide:'卖方主动'}]
 }};
 const filled=matchPendingLimitOrders({account:queued.account,stocks:[nextQuote],now:new Date('2026-11-30T02:02:10.000Z')});
 assert.equal(filled.filled,1);
 assert.equal(filled.account.orders.length,0);
 assert.equal(filled.account.positions[0].qty,100);
});


test('DAY orders expire on the next market date and release frozen cash',()=>{
 const pending=executeSimulationTrade({account:account(),stock,side:'买入',quantity:100,orderType:'限价单',limitPrice:90,now:new Date('2026-11-30T02:00:00.000Z')});
 assert.equal(pending.ok,true);
 assert.ok(pending.account.reservedCash.CNY>0);
 const expired=expirePendingOrders(pending.account,new Date('2026-12-01T02:00:00.000Z'));
 assert.equal(expired.orders.length,0);
 assert.equal(expired.reservedCash.CNY,0);
 assert.equal(expired.orderHistory[0].status,'已过期');
});

test('GTC orders do not expire automatically',()=>{
 const pending=executeSimulationTrade({account:account(),stock,side:'买入',quantity:100,orderType:'限价单',limitPrice:90,now:new Date('2026-11-30T02:00:00.000Z')});
 const gtc={...pending.account,orders:pending.account.orders.map(order=>({...order,timeInForce:'GTC'}))};
 const result=expirePendingOrders(gtc,new Date('2026-12-10T02:00:00.000Z'));
 assert.equal(result.orders.length,1);
});

test('B-share sale proceeds remain pending through the modeled T+3 settlement',()=>{
  const bShare={...stock,id:'SSE:900901',symbol:'900901',displaySymbol:'900901',name:'B股测试',securityType:'B_SHARE',currency:'USD',price:10,prevClose:10,quoteMarketDate:'2026-11-30',quoteRetrievedAt:'2026-11-30T01:59:00.000Z'};
  const before=account();
  before.cash.USD=1000;
  before.positions=[{securityId:'SSE:900901',symbol:'900901',qty:100,avg:9,last:10,costBasisCNY:6400,lots:[{qty:100,acquiredAt:'2026-11-25T02:00:00.000Z',settlementDate:'2026-11-30'}],legacyUntrackedQty:0}];
  const result=executeSimulationTrade({account:before,stock:bShare,side:'卖出',quantity:100,fxRates:{CNY:1,HKD:0.91,USD:7.12},fxData:validFxData,now});
  assert.equal(result.ok,true);
  assert.equal(result.account.pendingSettlements[0].cashCredited,false);
  assert.equal(result.account.cash.USD,1000);
  assert.equal(result.account.pendingSettlements[0].settlementDate,'2026-12-03');
});

test('DAY orders expire after the same-day market close, not at midnight',()=>{
  const pending={id:'day-order',securityId:'SSE:600519',side:'买入',symbol:'600519',market:'A股',qty:100,remainingQty:100,limitPrice:99,currency:'CNY',reservedAmount:9905,time:'2026-11-30T02:00:00.000Z',expireDate:'2026-11-30',timeInForce:'DAY'};
  const active=expirePendingOrders({...account(),cash:{CNY:100000,HKD:0,USD:0},orders:[pending]},new Date('2026-11-30T06:59:00Z'));
  assert.equal(active.orders.length,1);
  const expired=expirePendingOrders(active,new Date('2026-11-30T07:00:00Z'));
  assert.equal(expired.orders.length,0);
  assert.equal(expired.orderHistory[0].status,'已过期');
});

test('pending foreign-currency orders do not fill when the reference FX rate is stale or missing',()=>{
  const order={id:'usd-pending',securityId:'NASDAQ:AAPL',side:'买入',symbol:'AAPL',market:'美股',currency:'USD',qty:1,remainingQty:1,limitPrice:100,reservedAmount:100,time:'2026-11-30T14:59:00.000Z',timeInForce:'DAY',expireDate:'2026-11-30',executionMode:'公开逐笔成交队列估算',queueAhead:0,processedTradeIds:[]};
  const quote={id:'NASDAQ:AAPL',symbol:'AAPL',displaySymbol:'AAPL',name:'Apple',market:'美股',currency:'USD',price:100,quoteMode:'live',quoteLive:true,quoteFresh:true,quoteSource:'public quote',quoteRetrievedAt:'2026-11-30T15:00:05.000Z',quoteSourceTimestamp:'2026-11-30T15:00:04.000Z',quoteMarketDate:'2026-11-30',orderBook:{verified:true,securityId:'NASDAQ:AAPL',market:'美股',marketDate:'2026-11-30',source:'public depth',sourceUrl:'https://example.com/depth',retrievedAt:'2026-11-30T15:00:05.000Z',sourceTimestamp:'2026-11-30T15:00:04.000Z',bids:[{price:99.99,quantity:10}],asks:[{price:100.01,quantity:10}],trades:[{id:'print-1',time:'2026-11-30T15:00:01.000Z',price:100,quantity:5,aggressorSide:'卖方主动'}]}};
  const before=account();
  before.cash.USD=1000;
  before.reservedCash={CNY:0,HKD:0,USD:100};
  before.orders=[order];
  const now=new Date('2026-11-30T15:00:10.000Z');
  const result=matchPendingLimitOrders({account:before,stocks:[quote],fxRates:{CNY:1,HKD:0.91,USD:7.12},fxData:{status:'demo'},now});
  assert.equal(result.filled,0);
  assert.equal(result.account.orders.length,1);
  assert.match(result.account.orders[0].lastAttemptReason,/汇率/);
  assert.equal(result.account.positions.length,0);
});


test('foreign-currency trades require verified FX in the engine and use the recorded FX snapshot',()=>{
 const usdStock={id:'NASDAQ:AAPL',symbol:'AAPL',displaySymbol:'AAPL',name:'Apple',market:'美股',currency:'USD',exchange:'NASDAQ',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:0.01,price:100,prevClose:100,quoteMode:'snapshot',quoteMarketDate:'2026-11-30',quoteRetrievedAt:'2026-11-30T14:59:00.000Z',quoteSourceTimestamp:'2026-11-30T14:59:00.000Z',quoteFresh:true,quoteSource:'test quote'};
 const before=account();before.cash.USD=1000;
 const missing=executeSimulationTrade({account:before,stock:usdStock,side:'买入',quantity:1,orderType:'限价单',limitPrice:100,now:new Date('2026-11-30T15:00:00.000Z')});
 assert.equal(missing.ok,false);
 assert.match(missing.reason,/参考汇率/);
 assert.equal(before.cash.USD,1000);
 const fx={status:'reference',rateConvention:'CNY_PER_UNIT',rates:{CNY:1,HKD:0.92,USD:7.5},rateDates:{HKD:'2026-11-30',USD:'2026-11-30'}};
 const executed=executeSimulationTrade({account:before,stock:usdStock,side:'买入',quantity:1,orderType:'限价单',limitPrice:100,fxRates:{CNY:1,HKD:0.91,USD:99},fxData:fx,now:new Date('2026-11-30T15:00:00.000Z')});
 assert.equal(executed.ok,true);
 assert.equal(executed.account.positions[0].costBasisCNY,750);
 assert.equal(executed.account.trades[0].fxRateToCNY,7.5);
});


test('cancelling a partially filled buy order releases only the remaining reservation',()=>{
 const initial=executeSimulationTrade({
  account:account(),stock:{...stock,price:100.99,orderBook:{
   verified:true,securityId:'SSE:600519',market:'A股',marketDate:'2026-11-30',source:'test',sourceUrl:'https://example.com/book',retrievedAt:'2026-11-30T02:00:00.000Z',sourceTimestamp:'2026-11-30T02:00:00.000Z',
   bids:[{price:100.98,quantity:500}],asks:[{price:100.99,quantity:100}]
  }},
  side:'买入',quantity:200,orderType:'限价单',limitPrice:101,now
 });
 assert.equal(initial.ok,true);
 assert.equal(initial.filledQuantity,100);
 assert.equal(initial.account.orders[0].remainingQty,100);
 const cashAfterFill=initial.account.cash.CNY;
 const reservedBefore=initial.account.reservedCash.CNY;
 assert.ok(reservedBefore>0);
 const cancelled=cancelPendingOrder(initial.account,initial.account.orders[0].id,new Date(now.getTime()+1000));
 assert.equal(cancelled.ok,true);
 assert.equal(cancelled.account.orders.length,0);
 assert.equal(cancelled.account.reservedCash.CNY,0);
 assert.equal(cancelled.account.cash.CNY,cashAfterFill);
 assert.equal(cancelled.account.positions[0].qty,100);
 assert.equal(cancelled.account.trades.length,1);
 assert.equal(cancelled.account.orderHistory[0].status,'已撤销');
 assert.equal(cancelled.account.orderHistory[0].remainingQty,100);
});


test('execution rejects a missing provider timestamp even when the fetch time is recent',()=>{
 const before=account();
 const result=executeSimulationTrade({
  account:before,stock:{...stock,quoteSourceTimestamp:''},side:'买入',quantity:100,now
 });
 assert.equal(result.ok,false);
 assert.match(result.reason,/缺少行情源原始时间戳/);
 assert.equal(before.cash.CNY,100000);
 assert.equal(before.positions.length,0);
});

test('execution rejects provider timestamps older than 60 minutes',()=>{
 const before=account();
 const result=executeSimulationTrade({
  account:before,
  stock:{...stock,quoteRetrievedAt:now.toISOString(),quoteSourceTimestamp:new Date(now.getTime()-60*60*1000-1).toISOString()},
  side:'买入',quantity:100,now
 });
 assert.equal(result.ok,false);
 assert.match(result.reason,/超过60分钟有效期/);
 assert.equal(before.cash.CNY,100000);
});

test('a successful quote refresh restores eligibility and allows the normal buy path',()=>{
 const before=account();
 const refreshed={...stock,quoteMode:'snapshot',quoteFresh:true,quoteRetrievedAt:now.toISOString(),quoteSourceTimestamp:now.toISOString()};
 const result=executeSimulationTrade({
  account:before,stock:refreshed,side:'买入',quantity:100,now,
  fxRates:{CNY:1,HKD:0.91,USD:7.12}
 });
 assert.equal(result.ok,true);
 assert.equal(result.kind,'filled');
 assert.equal(result.account.positions[0].qty,100);
 assert.equal(result.account.trades.length,1);
});
