import test from 'node:test';
import assert from 'node:assert/strict';
import { SECURITY_MASTER } from './marketData.js';
import { auditSecurityMaster } from './securityAudit.js';

test('security master audit reports all 15,545 records and unique exchange-qualified IDs', () => {
  const report = auditSecurityMaster();
  assert.equal(report.total, 15545);
  assert.equal(report.uniqueSecurityIds, 15545);
  assert.equal(report.duplicateIdGroups.length, 0);
  assert.equal(report.duplicateExchangeSymbolGroups.length, 0);
  assert.deepEqual(report.marketCounts, { 'A股': 4967, '港股': 3211, '美股': 7367 });
  assert.equal(report.ipoStatusUnverifiedCount, Math.max(0, report.ipoTotalCount - report.ipoVerifiedCount));
  assert.ok(report.ipoVerifiedCount >= 29);
  assert.equal(report.statusCounts.UPCOMING, 1);
  assert.equal(report.exchangeMismatchCount, 0);
  assert.equal(report.statusCoverageWarning, '');
});

test('security master contains a unique ID for every row', () => {
  assert.ok(SECURITY_MASTER.every(item => typeof item.id === 'string' && item.id.includes(':')));
});

test('audit flags unknown listing status, unverified tradability and missing lot sizes', () => {
  const report = auditSecurityMaster([
    { id: 'X:1', symbol: '1', name: 'Valid', exchangeCode: 'SSE', market: 'A股', currency: 'CNY', exchange: '上交所', securityType: 'EQUITY', listingStatus: 'UNKNOWN', lot: 0, lotVerified: false, tradable: true }
  ]);
  assert.equal(report.missingRequiredCount, 0);
  assert.equal(report.exchangeMismatchCount, 0);
  assert.equal(report.invalidOrUnverifiedLotCount, 1);
  assert.equal(report.tradableLotConflictCount, 1);
  assert.equal(report.statusCounts.UNKNOWN, 1);
});
