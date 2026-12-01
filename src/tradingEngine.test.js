import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSimulationTrade } from './tradingEngine.js';

const now = new Date('2026-11-30T02:00:00.000Z'); // Monday, 10:00 Shanghai
const stock = {
  id:'SSE:600519', exchangeCode:'SSE', symbol:'600519', displaySymbol:'600519', name:'贵州茅台',
  market:'A股', currency:'CNY', exchange:'上交所',
  securityType:'EQUITY', lot:100, lotVerified:true, tickSize:0.01,
  price:100, quoteMode:'snapshot', quoteMarketDate:'2026-11-30', quoteRetrievedAt:'2026-11-30T01:59:00.000Z', quoteFresh:true, quoteSource:'公开行情'
};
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
