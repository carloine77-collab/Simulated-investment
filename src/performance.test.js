import test from 'node:test';
import assert from 'node:assert/strict';
import { recordExternalCashFlow, calculateMoneyWeightedReturn } from './performance.js';

const account=()=>({cash:{CNY:10000,HKD:0,USD:0},reservedCash:{CNY:2000,HKD:0,USD:0},externalCashFlows:[]});

test('cash deposits and withdrawals are recorded as external flows',()=>{
 const deposited=recordExternalCashFlow(account(),{id:'deposit-1',type:'入金',amount:5000,currency:'CNY'});
 assert.equal(deposited.ok,true);
 assert.equal(deposited.account.cash.CNY,15000);
 const withdrawn=recordExternalCashFlow(deposited.account,{id:'withdraw-1',type:'出金',amount:1000,currency:'CNY'});
 assert.equal(withdrawn.account.cash.CNY,14000);
 assert.equal(withdrawn.account.externalCashFlows.length,2);
});

test('withdrawals cannot consume cash reserved for open orders',()=>{
 const result=recordExternalCashFlow(account(),{id:'withdraw-1',type:'出金',amount:8500,currency:'CNY'});
 assert.equal(result.ok,false);
 assert.match(result.reason,/冻结资金/);
});

test('money-weighted return accounts for dated external cash flows',()=>{
 const result=calculateMoneyWeightedReturn({
  initialBase:10000,createdAt:'2026-01-01T00:00:00Z',
  externalCashFlows:[{type:'入金',amountCNY:5000,time:'2026-07-01T00:00:00Z'}],
  currentValue:17000,now:new Date('2027-01-01T00:00:00Z')
 });
 assert.ok(result);
 assert.ok(result.annualizedReturn>0);
 assert.equal(result.netContributionsCNY,5000);
 assert.equal(result.profitCNY,2000);
});

test('money-weighted return refuses external flows without a trusted CNY conversion',()=>{
 const result=calculateMoneyWeightedReturn({
  initialBase:10000,createdAt:'2026-01-01T00:00:00Z',
  externalCashFlows:[{type:'入金',amount:100,currency:'USD',amountCNY:null,time:'2026-07-01T00:00:00Z'}],
  currentValue:11000,now:new Date('2027-01-01T00:00:00Z')
 });
 assert.equal(result,null);
});
