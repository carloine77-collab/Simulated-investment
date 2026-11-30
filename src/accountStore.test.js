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
  assert.deepEqual(normalized.watchlist,['600519']);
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
