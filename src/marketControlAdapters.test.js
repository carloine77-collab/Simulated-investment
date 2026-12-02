import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptHkexVcmState, adaptUsLuldState } from './marketControlAdapters.js';

const now = new Date('2026-12-03T15:00:00.000Z');

test('HKEX VCM adapter accepts only fresh, authorized, security-matched source state', () => {
  const raw = { securityId:'HKEX:00700', marketDate:'2026-12-03', sourceTimestamp:'2026-12-03T14:59:59.000Z', applicable:true, monitoring:true, referencePrice5mAgo:100, thresholdPct:10 };
  const accepted = adaptHkexVcmState(raw, { now, securityId:'HKEX:00700', marketDate:'2026-12-03', entitlementVerified:true });
  assert.equal(accepted.valid, true);
  assert.equal(accepted.state.ruleVerified, true);
  assert.equal(accepted.state.retrievedAt, now.toISOString());
  assert.equal(adaptHkexVcmState(raw, { now, securityId:'HKEX:00700', marketDate:'2026-12-03' }).valid, false);
  assert.equal(adaptHkexVcmState(raw, { now, securityId:'HKEX:00001', marketDate:'2026-12-03', entitlementVerified:true }).valid, false);
});

test('HKEX VCM adapter does not invent applicability or monitoring state', () => {
  const result = adaptHkexVcmState({ securityId:'HKEX:00700', marketDate:'2026-12-03', sourceTimestamp:now.toISOString() }, { now, securityId:'HKEX:00700', marketDate:'2026-12-03', entitlementVerified:true });
  assert.equal(result.valid, false);
  assert.match(result.reason, /适用状态/);
});

test('US LULD adapter accepts only fresh SIP status and valid dynamic bands', () => {
  const raw = { securityId:'NYSE:XYZ', marketDate:'2026-12-03', sourceTimestamp:'2026-12-03T14:59:59.000Z', status:'banded', lowerBand:9.5, upperBand:10.5 };
  const result = adaptUsLuldState(raw, { now, securityId:'NYSE:XYZ', marketDate:'2026-12-03', source:'CTA SIP', entitlementVerified:true });
  assert.equal(result.valid, true);
  assert.equal(result.state.ruleVerified, true);
  assert.equal(adaptUsLuldState(raw, { now, securityId:'NYSE:XYZ', marketDate:'2026-12-03', source:'public web quote', entitlementVerified:true }).valid, false);
});

test('US LULD adapter rejects missing, stale and malformed dynamic state', () => {
  const base = { securityId:'NASDAQ:AAPL', marketDate:'2026-12-03', sourceTimestamp:now.toISOString(), status:'banded', lowerBand:101, upperBand:100 };
  const options = { now, securityId:'NASDAQ:AAPL', marketDate:'2026-12-03', source:'UTP SIP', entitlementVerified:true };
  assert.equal(adaptUsLuldState(base, options).valid, false);
  assert.equal(adaptUsLuldState({ ...base, upperBand:102, sourceTimestamp:'2026-12-03T14:59:00.000Z' }, options).valid, false);
  assert.equal(adaptUsLuldState({ ...base, upperBand:102, status:'unknown' }, options).valid, false);
});
