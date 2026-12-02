const MARKET_CONTROL_MAX_AGE_MS = 30_000;
const ALLOWED_VCM_SOURCES = new Set(["HKEX OMD-C"]);
const ALLOWED_LULD_SOURCES = new Set(["CTA SIP", "UTP SIP"]);

function parseTimestamp(value) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function validateEnvelope(raw, { now, securityId, marketDate, source, allowedSources, entitlementVerified }) {
  if (!raw || typeof raw !== "object") return "缺少官方市场控制数据";
  if (entitlementVerified !== true) return "未确认官方数据订阅及使用授权";
  if (!allowedSources.has(source)) return "数据来源不是受支持的官方市场数据通道";
  if (raw.securityId !== securityId) return "证券唯一标识不匹配";
  if (raw.marketDate !== marketDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(raw.marketDate || ""))) return "市场交易日期不匹配";
  const sourceTimestamp = parseTimestamp(raw.sourceTimestamp);
  if (sourceTimestamp == null) return "缺少有效的源端时间戳";
  const age = now.getTime() - sourceTimestamp;
  if (age < -5_000 || age > MARKET_CONTROL_MAX_AGE_MS) return "官方市场控制数据超过30秒有效期或时间位于未来";
  return "";
}

/** Normalize an already-decoded HKEX OMD-C VCM state; never infer missing state. */
export function adaptHkexVcmState(raw, {
  now = new Date(), securityId, marketDate, source = "HKEX OMD-C", entitlementVerified = false
} = {}) {
  const error = validateEnvelope(raw, { now, securityId, marketDate, source, allowedSources: ALLOWED_VCM_SOURCES, entitlementVerified });
  if (error) return { valid: false, state: null, reason: error };
  if (typeof raw.applicable !== "boolean") return { valid: false, state: null, reason: "缺少逐证券 VCM 适用状态" };
  if (raw.applicable && typeof raw.monitoring !== "boolean") return { valid: false, state: null, reason: "缺少 VCM 监控状态" };
  if (raw.monitoring === true && (!(Number(raw.referencePrice5mAgo) > 0) || ![10, 15, 20].includes(Number(raw.thresholdPct)))) {
    return { valid: false, state: null, reason: "VCM 五分钟前参考价或阈值无效" };
  }
  if (raw.coolingOffUntil != null && parseTimestamp(raw.coolingOffUntil) == null) return { valid: false, state: null, reason: "VCM 冷静期结束时间无效" };
  return { valid: true, reason: "", state: {
    ...raw, securityId, marketDate, source,
    sourceTimestamp: new Date(Date.parse(raw.sourceTimestamp)).toISOString(),
    retrievedAt: now.toISOString(), ruleVerified: true
  }};
}

/** Normalize an already-decoded CTA/UTP SIP LULD state; bands must come from the feed. */
export function adaptUsLuldState(raw, {
  now = new Date(), securityId, marketDate, source, entitlementVerified = false
} = {}) {
  const error = validateEnvelope(raw, { now, securityId, marketDate, source, allowedSources: ALLOWED_LULD_SOURCES, entitlementVerified });
  if (error) return { valid: false, state: null, reason: error };
  if (!["normal", "banded", "paused"].includes(raw.status)) return { valid: false, state: null, reason: "缺少有效的 LULD 状态" };
  if (raw.status === "banded" && (!(Number(raw.lowerBand) > 0) || !(Number(raw.upperBand) > Number(raw.lowerBand)))) {
    return { valid: false, state: null, reason: "LULD 上下价格带无效" };
  }
  return { valid: true, reason: "", state: {
    ...raw, securityId, marketDate, source,
    sourceTimestamp: new Date(Date.parse(raw.sourceTimestamp)).toISOString(),
    retrievedAt: now.toISOString(), ruleVerified: true
  }};
}
