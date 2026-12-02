import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCorporateAction } from './corporateActions.js';

const baseAccount=()=>({cash:{CNY:1000,HKD:0,USD:0},positions:[{securityId:'SSE:600519',symbol:'600519',market:'A股',currency:'CNY',qty:100,avg:100,last:120,costBasisCNY:10000,lots:[{qty:100,price:100,acquiredAt:'2026-01-01T00:00:00Z'}],legacyUntrackedQty:0}],pendingSettlements:[],corporateActionHistory:[]});
const verified={verified:true,sourceUrl:'https://www.sse.com.cn/disclosure/listedinfo/announcement/'};

test('verified stock split adjusts quantity and per-share cost without changing total basis',()=>{
 const result=applyCorporateAction(baseAccount(),{...verified,id:'split-1',securityId:'SSE:600519',type:'split',newSharesPerOldShare:2,effectiveDate:'2026-12-01'},new Date('2026-12-02T00:00:00Z'));
 assert.equal(result.ok,true);
 assert.equal(result.account.positions[0].qty,200);
 assert.equal(result.account.positions[0].avg,50);
 assert.equal(result.account.positions[0].costBasisCNY,10000);
 assert.equal(result.account.positions[0].lots[0].qty,200);
});

test('cash dividends are credited immediately or scheduled for payment date',()=>{
 const future=applyCorporateAction(baseAccount(),{...verified,id:'div-1',securityId:'SSE:600519',type:'cash_dividend',amountPerShare:2,eligibleQuantity:100,effectiveDate:'2026-12-01',paymentDate:'2026-12-10'},new Date('2026-12-02T00:00:00Z'));
 assert.equal(future.ok,true);
 assert.equal(future.account.cash.CNY,1000);
 assert.equal(future.account.pendingSettlements[0].amount,200);
 const paid=applyCorporateAction(baseAccount(),{...verified,id:'div-2',securityId:'SSE:600519',type:'cash_dividend',amountPerShare:2,eligibleQuantity:100,effectiveDate:'2026-12-01',paymentDate:'2026-12-02'},new Date('2026-12-02T00:00:00Z'));
 assert.equal(paid.account.cash.CNY,1200);
});

test('company action ingestion is idempotent and requires explicit source verification',()=>{
 const account=baseAccount();
 const action={...verified,id:'split-3',securityId:'SSE:600519',type:'split',newSharesPerOldShare:2,effectiveDate:'2026-12-01'};
 const once=applyCorporateAction(account,action,new Date('2026-12-02T00:00:00Z'));
 const twice=applyCorporateAction(once.account,action,new Date('2026-12-02T00:00:00Z'));
 assert.equal(twice.ok,false);
 assert.match(twice.reason,/已经入账/);
 const unverified=applyCorporateAction(account,{...action,verified:false},new Date('2026-12-02T00:00:00Z'));
 assert.equal(unverified.ok,false);
});
