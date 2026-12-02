import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAccount, createAccountBackup, restoreAccountBackup } from './accountStore.js';

const base = {
  cash:{CNY:1000,HKD:0,USD:0}, positions:[], orders:[], trades:[],
  initialBase:1000, watchlist:['600519']
};

test('account normalization preserves the account ledger and fills missing collections', () => {
  const normalized=normalizeAccount(base);
  assert.equal(normalized.cash.CNY,1000);
  assert.deepEqual(normalized.watchlist,['SSE:600519']);
  assert.deepEqual(normalized.pendingSettlements,[]);
  assert.deepEqual(normalized.trades,[]);
});

test('backup round-trip restores account and learning progress', () => {
  const payload=createAccountBackup(normalizeAccount(base),['stock','fees']);
  const restored=restoreAccountBackup(JSON.parse(JSON.stringify(payload)));
  assert.equal(restored.account.cash.CNY,1000);
  assert.deepEqual(restored.learned,['stock','fees']);
});

test('invalid account backup is rejected rather than silently replaced', () => {
  assert.throws(()=>restoreAccountBackup({account:{cash:{CNY:'not-a-number'}}}),/现金余额/);
});

test('legacy symbol references migrate to exchange-qualified security IDs', () => {
  const legacy = normalizeAccount({
    ...base,
    positions:[{symbol:'600519',name:'贵州茅台',market:'A股',currency:'CNY',qty:100,avg:100,last:110}],
    trades:[{id:1,symbol:'600519',name:'贵州茅台',market:'A股',qty:100,price:100}],
    orders:[{id:2,symbol:'600519',name:'贵州茅台',market:'A股',side:'买入',qty:100,limitPrice:100}]
  });
  assert.equal(legacy.positions[0].securityId,'SSE:600519');
  assert.equal(legacy.trades[0].securityId,'SSE:600519');
  assert.equal(legacy.orders[0].securityId,'SSE:600519');
  assert.equal(legacy.watchlist[0],'SSE:600519');
});

test('legacy pending buy orders reconstruct reserved buying power', () => {
  const normalized=normalizeAccount({...base,orders:[{id:'legacy-buy',securityId:'SSE:600519',symbol:'600519',side:'买入',qty:100,limitPrice:99,currency:'CNY'}]});
  assert.equal(normalized.reservedCash.CNY,9900);
  assert.equal(normalized.orderHistory.length,0);
});


test('account normalization preserves valid cash flow and corporate action ledgers',()=>{
 const normalized=normalizeAccount({...base,
  externalCashFlows:[{id:'deposit-1',type:'入金',amount:100,amountCNY:100,currency:'CNY',time:'2026-12-01T00:00:00Z'}],
  corporateActionHistory:[{id:'split-1',securityId:'SSE:600519',verified:true,sourceUrl:'https://www.sse.com.cn/'}]
 });
 assert.equal(normalized.externalCashFlows.length,1);
 assert.equal(normalized.corporateActionHistory.length,1);
});

test('negative cash balances are rejected during account restoration',()=>{
 assert.throws(()=>normalizeAccount({...base,cash:{CNY:-1,HKD:0,USD:0}}),/非负数字/);
});


test('legacy positions reconstruct untracked quantity from missing or partial lot history',()=>{
 const noLots=normalizeAccount({...base,positions:[{symbol:'600519',market:'A股',currency:'CNY',qty:100,avg:10,last:11}]});
 assert.equal(noLots.positions[0].legacyUntrackedQty,100);
 const partialLots=normalizeAccount({...base,positions:[{symbol:'600519',market:'A股',currency:'CNY',qty:100,avg:10,last:11,lots:[{qty:40}]}]});
 assert.equal(partialLots.positions[0].legacyUntrackedQty,60);
});


test('malformed ledger entries are rejected instead of silently discarded',()=>{
  assert.throws(()=>normalizeAccount({...base,trades:[{symbol:'600519',qty:100,price:'bad'}]}),/成交记录.*停止恢复/);
  assert.throws(()=>normalizeAccount({...base,positions:[{symbol:'600519',qty:0,avg:10,last:11}]}),/持仓记录.*停止恢复/);
  assert.throws(()=>normalizeAccount({...base,orders:[{symbol:'600519',side:'买入',qty:100,limitPrice:0}]}),/未成交委托.*停止恢复/);
  assert.throws(()=>normalizeAccount({...base,pendingSettlements:[{id:'bad',currency:'CNY',amount:100,settlementDate:'invalid'}]}),/待交收记录.*停止恢复/);
});

test('normalization preserves every valid ledger entry without filtering history',()=>{
  const normalized=normalizeAccount({...base,
    trades:[{id:'trade-1',symbol:'600519',qty:100,price:10}],
    orders:[{id:'order-1',symbol:'600519',side:'买入',qty:100,limitPrice:9,currency:'CNY'}],
    pendingSettlements:[{id:'settle-1',currency:'HKD',amount:50,settlementDate:'2026-12-04'}]
  });
  assert.equal(normalized.trades.length,1);
  assert.equal(normalized.orders.length,1);
  assert.equal(normalized.pendingSettlements.length,1);
  assert.equal(normalized.reservedCash.CNY,900);
});
