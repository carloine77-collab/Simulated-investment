import test from 'node:test';
import assert from 'node:assert/strict';
import { validateOrderBook, walkOrderBook, estimateQueueAhead, estimateQueueAheadBreakdown, consumeTradeQueue } from './orderBook.js';

const now = new Date('2026-12-01T10:00:00.000Z');
const book = {
  verified:true, securityId:'NASDAQ:AAPL', market:'美股', marketDate:'2026-12-01', source:'测试交易所深度快照', sourceUrl:'https://example.com/depth', retrievedAt:'2026-12-01T09:59:59.000Z', sourceTimestamp:'2026-12-01T09:59:58.900Z',
  bids:[{price:99.9,quantity:100},{price:99.8,quantity:200},{price:99.7,quantity:300}],
  asks:[{price:100.1,quantity:50},{price:100.2,quantity:100},{price:100.3,quantity:200}]
};

test('validates verified, fresh, correctly ordered five-level book snapshots',()=>{
  assert.equal(validateOrderBook(book,now).valid,true);
  assert.equal(validateOrderBook({...book,retrievedAt:'2026-12-01T09:59:00.000Z'},now).valid,false);
  assert.equal(validateOrderBook({...book,bids:[...book.bids].reverse()},now).valid,false);
  assert.equal(validateOrderBook({...book,verified:false},now).valid,false);
});

test('walks ask and bid levels and computes partial fills, VWAP and slippage',()=>{
  const buy=walkOrderBook({book,side:'买入',quantity:120});
  assert.equal(buy.quantity,120);
  assert.equal(buy.remaining,0);
  assert.equal(buy.fills.length,2);
  assert.equal(buy.vwap,(50*100.1+70*100.2)/120);
  assert.ok(buy.slippageBps>0);
  const sell=walkOrderBook({book,side:'卖出',quantity:150});
  assert.equal(sell.quantity,150);
  assert.equal(sell.fills.length,2);
  assert.ok(sell.slippageBps>0);
});

test('limit price prevents walking beyond the specified price and preserves residual quantity',()=>{
  const result=walkOrderBook({book,side:'买入',quantity:200,limitPrice:100.2});
  assert.equal(result.quantity,150);
  assert.equal(result.remaining,50);
  assert.equal(result.fills.length,2);
});

test('queue estimate includes better-priced and same-price displayed volume',()=>{
  assert.equal(estimateQueueAhead(book,'买入',99.8),300);
  assert.equal(estimateQueueAhead(book,'卖出',100.2),150);
  assert.equal(estimateQueueAhead(book,'买入',99.85),100);
  assert.equal(estimateQueueAhead(book,'卖出',100.15),50);
});

test('rejects stale source timestamps despite a recent local retrieval time',()=>{
  const stale={...book,retrievedAt:now.toISOString(),sourceTimestamp:'2026-12-01T09:50:00.000Z'};
  assert.equal(validateOrderBook(stale,now).valid,false);
});

test('queue advances only on later prints at limit with opposite aggressor side',()=>{
  const order={side:'买入',limitPrice:99.9,qty:100,remainingQty:100,queueAhead:60,time:'2026-12-01T09:59:00.000Z'};
  const trades=[
    {id:'old',time:'2026-12-01T09:58:00.000Z',price:99.9,quantity:100,aggressorSide:'卖方主动'},
    {id:'wrong',time:'2026-12-01T09:59:10.000Z',price:99.9,quantity:100,aggressorSide:'买方主动'},
    {id:'t1',time:'2026-12-01T09:59:20.000Z',price:99.9,quantity:80,aggressorSide:'卖方主动'},
    {id:'t2',time:'2026-12-01T09:59:30.000Z',price:99.9,quantity:50,aggressorSide:'卖方主动'}
  ];
  const result=consumeTradeQueue(order,trades);
  assert.equal(result.queueAhead,0);
  assert.equal(result.filledQuantity,70);
  assert.equal(result.remainingQuantity,30);
  assert.deepEqual(result.fills.map(x=>x.tradeId),['t1','t2']);
  const repeated=consumeTradeQueue({...order,queueAhead:result.queueAhead,remainingQty:result.remainingQuantity,processedTradeIds:result.processedTradeIds},trades);
  assert.equal(repeated.filledQuantity,0);
});


test('rejects order books for another security and duplicate trade identifiers',()=>{
  assert.equal(validateOrderBook({...book,securityId:'NYSE:V'},now,undefined,{securityId:'NASDAQ:AAPL',market:'美股'}).valid,false);
  const duplicateTrades=[
    {id:'dup',time:'2026-12-01T09:59:59.000Z',price:100,quantity:10,aggressorSide:'卖方主动'},
    {id:'dup',time:'2026-12-01T09:59:59.000Z',price:100,quantity:10,aggressorSide:'卖方主动'}
  ];
  assert.equal(validateOrderBook({...book,trades:duplicateTrades},now).valid,false);
});


test('rejects a book whose market date differs from the associated quote date',()=>{
  assert.equal(validateOrderBook(book,now,undefined,{securityId:'NASDAQ:AAPL',market:'美股',marketDate:'2026-11-30'}).valid,false);
});

test('better-priced executions consume only the better-price queue before same-price fills',()=>{
  const breakdown=estimateQueueAheadBreakdown(book,'买入',99.85);
  assert.deepEqual(breakdown,{better:100,same:0,total:100});
  const order={side:'买入',limitPrice:99.85,qty:100,remainingQty:100,queueAhead:100,queueAheadBetter:100,queueAheadSame:0,time:'2026-12-01T09:59:00.000Z'};
  const result=consumeTradeQueue(order,[
    {id:'better-print',time:'2026-12-01T09:59:10.000Z',price:99.9,quantity:100,aggressorSide:'卖方主动'},
    {id:'at-limit-print',time:'2026-12-01T09:59:20.000Z',price:99.85,quantity:40,aggressorSide:'卖方主动'}
  ]);
  assert.equal(result.queueAheadBetter,0);
  assert.equal(result.filledQuantity,40);
  assert.equal(result.remainingQuantity,60);
});
