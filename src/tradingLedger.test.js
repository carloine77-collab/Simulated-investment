import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTradeFees, releaseMaturedSettlements, getPendingSettlementTotal, DEFAULT_FEE_SETTINGS, addPositionCostBasisCNY, reducePositionCostBasisCNY, getPositionUnrealizedPnlCNY, reconcileAccountLedger, auditAccountLedger } from './tradingLedger.js';

test('A-share equity stamp duty applies only on sell side', () => {
  const stock={market:'A股',currency:'CNY',securityType:'EQUITY'};
  const buy=calculateTradeFees({stock,side:'买入',notional:10000});
  const sell=calculateTradeFees({stock,side:'卖出',notional:10000});
  assert.equal(buy.stampDuty,0);
  assert.equal(sell.stampDuty,5);
  assert.equal(buy.brokerage,5);
});

test('A-share equity transfer fee is charged on both sides', () => {
  const stock={market:'A股',currency:'CNY',securityType:'EQUITY'};
  const buy=calculateTradeFees({stock,side:'买入',notional:10000});
  const sell=calculateTradeFees({stock,side:'卖出',notional:10000});
  assert.equal(buy.transfer,0.1);
  assert.equal(sell.transfer,0.1);
});

test('A-share ETF does not inherit stock stamp duty', () => {
  const stock={market:'A股',currency:'CNY',securityType:'EQUITY_ETF'};
  const sell=calculateTradeFees({stock,side:'卖出',notional:10000});
  assert.equal(sell.stampDuty,0);
});

test('Hong Kong statutory levies and stamp duty are calculated per side', () => {
  const stock={market:'港股',currency:'HKD',securityType:'EQUITY'};
  const fees=calculateTradeFees({stock,side:'买入',notional:10000});
  assert.equal(fees.sfcLevy,0.27);
  assert.equal(fees.afrcLevy,0.02);
  assert.equal(fees.exchangeTrading,0.57);
  assert.equal(fees.stampDuty,10);
});

test('Hong Kong ETF without verified stamp duty eligibility is not charged stock stamp duty', () => {
  const stock={market:'港股',currency:'HKD',securityType:'EQUITY_ETF'};
  assert.equal(calculateTradeFees({stock,side:'买入',notional:10000}).stampDuty,0);
});

test('US broker commission is configurable and no unsupported universal regulatory fee is assumed', () => {
  const stock={market:'美股',currency:'USD',securityType:'EQUITY'};
  const fees=calculateTradeFees({stock,side:'卖出',notional:1000,settings:{...DEFAULT_FEE_SETTINGS,USD:{rate:0.001,min:0}}});
  assert.equal(fees.brokerage,1);
  assert.equal(fees.usRegulatory,0);
});

test('matured settlement proceeds move from pending to available cash', () => {
  const account={cash:{CNY:100,HKD:0,USD:0},pendingSettlements:[{id:'x',market:'A股',currency:'CNY',amount:50,settlementDate:'2026-11-30'}],settlementHistory:[]};
  const next=releaseMaturedSettlements(account,new Date('2026-11-30T04:00:00Z'));
  assert.equal(next.cash.CNY,150);
  assert.equal(next.pendingSettlements.length,0);
  assert.equal(next.settlementHistory[0].status,'已交收');
});

test('future settlement remains unavailable', () => {
  const account={cash:{CNY:100,HKD:0,USD:0},pendingSettlements:[{id:'x',market:'A股',currency:'CNY',amount:50,settlementDate:'2026-12-01'}],settlementHistory:[]};
  const next=releaseMaturedSettlements(account,new Date('2026-11-30T04:00:00Z'));
  assert.equal(next.cash.CNY,100);
  assert.equal(next.pendingSettlements.length,1);
});

test('CNY cost basis records the FX rate at purchase', () => {
  const basis=addPositionCostBasisCNY(null,100,7);
  assert.equal(basis,700);
});

test('partial sale allocates average CNY cost basis and preserves the remainder', () => {
  const result=reducePositionCostBasisCNY({qty:10,costBasisCNY:700},4,7);
  assert.equal(result.allocatedCostBasisCNY,280);
  assert.equal(result.remainingCostBasisCNY,420);
});

test('unrealized CNY PnL includes FX movement since purchase', () => {
  const pnl=getPositionUnrealizedPnlCNY({qty:10,last:12,costBasisCNY:700},7.5);
  assert.equal(pnl,200);
});

test('null legacy cost basis falls back to the stored average cost', () => {
  const position={qty:10,avg:10,last:12,costBasisCNY:null};
  assert.equal(getPositionUnrealizedPnlCNY(position,7),140);
  const sold=reducePositionCostBasisCNY(position,4,7);
  assert.equal(sold.allocatedCostBasisCNY,280);
  assert.equal(sold.remainingCostBasisCNY,420);
});

test('null legacy basis is migrated when a new purchase is added', () => {
  const position={qty:10,avg:10,costBasisCNY:null};
  assert.equal(addPositionCostBasisCNY(position,100,7),1400);
});

test('A-share proceeds already credited to cash are not double-counted at T+1 release', () => {
  const account={cash:{CNY:150,HKD:0,USD:0},pendingSettlements:[{id:'a-share-sale',market:'A股',currency:'CNY',amount:50,settlementDate:'2026-12-01',cashCredited:true}],settlementHistory:[]};
  assert.equal(getPendingSettlementTotal(account),0);
  const next=releaseMaturedSettlements(account,new Date('2026-12-01T04:00:00Z'));
  assert.equal(next.cash.CNY,150);
  assert.equal(next.pendingSettlements.length,0);
  assert.equal(next.settlementHistory[0].status,'已交收');
});


test('Hong Kong HKSCC stock settlement fee is charged per side at 0.0042%', () => {
  const fees=calculateTradeFees({stock:{market:'港股',currency:'HKD',securityType:'EQUITY'},side:'买入',notional:10000});
  assert.equal(fees.hksccSettlement,0.42);
  assert.equal(fees.model,'papertrade-fees-v2');
});

test('US Section 31 estimate applies to covered equity sells after 2026-04-04 only', () => {
  const stock={market:'美股',currency:'USD',securityType:'EQUITY',feeShareQuantity:100};
  const sell=calculateTradeFees({stock,side:'卖出',notional:10000,tradeDate:new Date('2026-12-01T12:00:00Z')});
  const buy=calculateTradeFees({stock,side:'买入',notional:10000,tradeDate:new Date('2026-12-01T12:00:00Z')});
  assert.equal(sell.secSection31,0.21);
  assert.equal(sell.finraTaf,0);
  assert.equal(buy.secSection31,0);
  assert.equal(buy.finraTaf,0);
});

test('FINRA equity TAF pause is date-aware and resumes in 2027', () => {
  const stock={market:'美股',currency:'USD',securityType:'EQUITY',feeShareQuantity:1000};
  const paused=calculateTradeFees({stock,side:'卖出',notional:10000,tradeDate:new Date('2026-11-15T12:00:00Z')});
  const resumed=calculateTradeFees({stock,side:'卖出',notional:10000,tradeDate:new Date('2027-01-04T12:00:00Z')});
  assert.equal(paused.finraTaf,0);
  assert.equal(resumed.finraTaf,0.2);
});


test('account reconciliation rebuilds frozen cash from remaining open buy orders', () => {
  const account={cash:{CNY:10000,HKD:0,USD:0},reservedCash:{CNY:999,HKD:0,USD:0},orders:[
    {id:'a',side:'买入',currency:'CNY',qty:100,remainingQty:40,limitPrice:10,reservedAmount:405},
    {id:'b',side:'买入',currency:'USD',qty:2,limitPrice:50,reservedAmount:101},
    {id:'c',side:'卖出',currency:'CNY',qty:100,limitPrice:20}
  ]};
  const reconciled=reconcileAccountLedger(account);
  assert.equal(reconciled.reservedCash.CNY,405);
  assert.equal(reconciled.reservedCash.USD,101);
  assert.equal(reconciled.reservedCash.HKD,0);
  assert.equal(reconcileAccountLedger(reconciled),reconciled);
});

test('ledger audit detects cash, position-lot and reserved-order mismatches', () => {
  const account={
    cash:{CNY:1000,HKD:0,USD:0},
    reservedCash:{CNY:0,HKD:0,USD:0},
    positions:[{securityId:'SSE:600519',qty:100,avg:10,last:10,lots:[{qty:80}],legacyUntrackedQty:0}],
    orders:[{id:'buy-1',side:'买入',currency:'CNY',qty:100,remainingQty:100,limitPrice:10,reservedAmount:1000}],
    pendingSettlements:[]
  };
  const result=auditAccountLedger(account);
  assert.equal(result.valid,false);
  assert.ok(result.errors.some(error=>error.includes('持仓数量与批次账本')));
  assert.ok(result.errors.some(error=>error.includes('冻结资金与未成交买单')));
});

test('ledger audit accepts a reconciled account with matched lots and reservations', () => {
  const account={
    cash:{CNY:5000,HKD:0,USD:0},
    reservedCash:{CNY:1000,HKD:0,USD:0},
    positions:[{securityId:'SSE:600519',qty:100,avg:10,last:11,costBasisCNY:1000,lots:[{qty:100}],legacyUntrackedQty:0}],
    orders:[{id:'buy-1',side:'买入',currency:'CNY',qty:100,remainingQty:100,limitPrice:10,reservedAmount:1000}],
    pendingSettlements:[{id:'settle-1',currency:'CNY',amount:50,settlementDate:'2026-12-03'}]
  };
  assert.equal(auditAccountLedger(account).valid,true);
});


test('zero legacy reserve falls back to remaining order notional',()=>{
 const reconciled=reconcileAccountLedger({cash:{CNY:10000,HKD:0,USD:0},reservedCash:{CNY:0,HKD:0,USD:0},orders:[
  {id:'legacy-buy',side:'买入',currency:'CNY',qty:100,remainingQty:50,limitPrice:20,reservedAmount:0}
 ]});
 assert.equal(reconciled.reservedCash.CNY,1000);
});


test('ledger audit detects duplicate and malformed trade history entries',()=>{
 const base={cash:{CNY:1000,HKD:0,USD:0},reservedCash:{CNY:0,HKD:0,USD:0},positions:[],orders:[],pendingSettlements:[],trades:[
  {id:'trade-1',symbol:'600519',qty:100,price:10,currency:'CNY',fee:5},
  {id:'trade-1',symbol:'00005',qty:100,price:10,currency:'HKD',fee:0}
 ]};
 const duplicate=auditAccountLedger(base);
 assert.ok(duplicate.errors.some(error=>error.includes('重复成交编号')));
 const malformed=auditAccountLedger({...base,trades:[{id:'bad',symbol:'600519',qty:0,price:10,currency:'CNY',fee:-1}]});
 assert.ok(malformed.errors.some(error=>error.includes('成交记录字段无效')));
 assert.ok(malformed.errors.some(error=>error.includes('成交费用无效')));
});
