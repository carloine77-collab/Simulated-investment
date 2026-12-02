import { DEFAULT_FEE_SETTINGS } from './tradingLedger.js';
import { SECURITY_MASTER } from './marketData.js';
const securitiesBySymbol = new Map();
for (const security of SECURITY_MASTER) { const rows=securitiesBySymbol.get(security.symbol)||[]; rows.push(security); securitiesBySymbol.set(security.symbol,rows); }
const securityById = new Map(SECURITY_MASTER.map(s => [s.id, s]));
const resolveId = (value, record = {}) => { if (securityById.has(value)) return value; const candidates=securitiesBySymbol.get(value)||[]; const matches=candidates.filter(s=>(!record.exchangeCode||s.exchangeCode===record.exchangeCode)&&(!record.market||s.market===record.market)); return matches.length===1?matches[0].id:(candidates.length===1?candidates[0].id:'LEGACY:'+String(record.market||'UNKNOWN')+':'+String(value)); };

export const FALLBACK_FX = {CNY:1,HKD:0.91,USD:7.12};
export const starter = {
  cash:{CNY:100000,HKD:0,USD:0},pendingSettlements:[],settlementHistory:[],externalCashFlows:[],corporateActionHistory:[],feeSettings:DEFAULT_FEE_SETTINGS,positions:[],orders:[],orderHistory:[],trades:[],reservedCash:{CNY:0,HKD:0,USD:0},
  watchlist:['SSE:600519','HKEX:00700','NASDAQ:AAPL','NASDAQ:NVDA'],initialBase:100000,createdAt:new Date().toISOString()
};
export function normalizeAccount(value){
  if(!value||typeof value!=='object'||!value.cash||typeof value.cash!=='object')throw new Error('账户备份缺少现金账本');
  const cash={};
  for(const currency of ['CNY','HKD','USD']){const amount=Number(value.cash[currency]??0);if(!Number.isFinite(amount)||amount< -0.01)throw new Error('现金余额不是有效的非负数字：'+currency);cash[currency]=amount;}
  const positions=Array.isArray(value.positions)?value.positions.filter(p=>p&&typeof p.symbol==='string'&&Number.isFinite(Number(p.qty))&&Number(p.qty)>0&&Number.isFinite(Number(p.avg))&&Number(p.avg)>0&&Number.isFinite(Number(p.last))&&Number(p.last)>0).map(p=>({...p,securityId:resolveId(p.securityId||p.id||p.symbol,p),qty:Number(p.qty),avg:Number(p.avg),last:Number(p.last),costBasisCNY:p.costBasisCNY!=null&&Number.isFinite(Number(p.costBasisCNY))&&Number(p.costBasisCNY)>=0?Number(p.costBasisCNY):null,lots:Array.isArray(p.lots)?p.lots:[],legacyUntrackedQty:(Number.isFinite(Number(p.legacyUntrackedQty))&&!(Number(p.legacyUntrackedQty)===0&&(Array.isArray(p.lots)?p.lots.reduce((sum,lot)=>sum+Math.max(0,Number(lot.qty)||0),0):0)<Number(p.qty)))?Math.max(0,Number(p.legacyUntrackedQty)):Math.max(0,Number(p.qty)-(Array.isArray(p.lots)?p.lots.reduce((sum,lot)=>sum+Math.max(0,Number(lot.qty)||0),0):0))})):[];
  const trades=Array.isArray(value.trades)?value.trades.filter(t=>t&&typeof t.symbol==='string'&&Number.isFinite(Number(t.qty))&&Number.isFinite(Number(t.price))).map(t=>({...t,securityId:resolveId(t.securityId||t.idSecurity||t.symbol,t)})):[];
  const orders=Array.isArray(value.orders)?value.orders.filter(o=>o&&typeof o.symbol==='string'&&Number.isFinite(Number(o.qty))&&Number.isFinite(Number(o.limitPrice))).map(o=>({...o,securityId:resolveId(o.securityId||o.symbol,o)})):[];
  const orderHistory=Array.isArray(value.orderHistory)?value.orderHistory.filter(x=>x&&typeof x==='object'):[];
  const reservedCash={CNY:0,HKD:0,USD:0};
  for(const order of orders){if(order.side==='买入'){const currency=order.currency||'CNY';if(reservedCash[currency]!==undefined)reservedCash[currency]+=Math.max(0,Number(order.reservedAmount)||Number(order.qty)*Number(order.limitPrice)||0);}}
  const initialBase=Number(value.initialBase??starter.initialBase);
  if(!Number.isFinite(initialBase)||initialBase<=0)throw new Error('初始本金必须是大于零的有效数字');
  const pendingSettlements=Array.isArray(value.pendingSettlements)?value.pendingSettlements.filter(x=>x&&typeof x.id!=='undefined'&&['CNY','HKD','USD'].includes(x.currency)&&Number.isFinite(Number(x.amount))&&Number(x.amount)>=0&&/^\d{4}-\d{2}-\d{2}$/.test(String(x.settlementDate||''))).map(x=>({...x,amount:Number(x.amount)})):[];
  const settlementHistory=Array.isArray(value.settlementHistory)?value.settlementHistory.filter(x=>x&&typeof x.id!=='undefined'&&Number.isFinite(Number(x.amount))):[];
  const externalCashFlows=Array.isArray(value.externalCashFlows)?value.externalCashFlows.filter(x=>x&&x.id&&['入金','出金'].includes(x.type)&&['CNY','HKD','USD'].includes(x.currency)&&Number.isFinite(Number(x.amount))&&Number(x.amount)>0&&Number.isFinite(Number(x.amountCNY))&&Number(x.amountCNY)>0&&Number.isFinite(Date.parse(x.time))):[];
  const corporateActionHistory=Array.isArray(value.corporateActionHistory)?value.corporateActionHistory.filter(x=>x&&x.id&&x.securityId&&x.verified===true&&/^https:\/\//i.test(String(x.sourceUrl||''))):[];
  const feeSettings={...DEFAULT_FEE_SETTINGS,...(value.feeSettings||{})};
  for(const currency of ['CNY','HKD','USD']){
    const candidate=value.feeSettings?.[currency]||{};
    feeSettings[currency]={...DEFAULT_FEE_SETTINGS[currency],rate:Number.isFinite(Number(candidate.rate))&&Number(candidate.rate)>=0?Number(candidate.rate):DEFAULT_FEE_SETTINGS[currency].rate,min:Number.isFinite(Number(candidate.min))&&Number(candidate.min)>=0?Number(candidate.min):DEFAULT_FEE_SETTINGS[currency].min};
  }
  return {...starter,...value,cash,positions,trades,orders,orderHistory,reservedCash,pendingSettlements,settlementHistory,externalCashFlows,corporateActionHistory,feeSettings,storageRecoveryRequired:false,watchlist:Array.isArray(value.watchlist)?[...new Set(value.watchlist.filter(x=>typeof x==='string').map(value=>resolveId(value)))]:[...starter.watchlist],initialBase};
}
let accountRecoverySnapshot = null;
export function loadAccount(){
  try{
    const raw=localStorage.getItem('papertrade-account-v1');
    return raw?normalizeAccount(JSON.parse(raw)):{...starter,cash:{...starter.cash},positions:[],orders:[],trades:[],watchlist:[...starter.watchlist]};
  }catch(error){
    let raw=null;
    try{raw=localStorage.getItem('papertrade-account-v1');}catch{}
    accountRecoverySnapshot={raw,error:error?.message||'无法读取本地存档'};
    return {...starter,cash:{...starter.cash},positions:[],orders:[],trades:[],watchlist:[...starter.watchlist],storageRecoveryRequired:true};
  }
}

export function getAccountRecoverySnapshot(){ return accountRecoverySnapshot; }
export function clearAccountRecoverySnapshot(){ accountRecoverySnapshot = null; }
export function saveAccount(account){
  if(account?.storageRecoveryRequired) return false;
  const {storageRecoveryRequired,...persistable}=account;
  try { localStorage.setItem('papertrade-account-v1',JSON.stringify(persistable)); return true; }
  catch { return false; }
}

export function loadFxData(){
  try{
    const saved=JSON.parse(localStorage.getItem('papertrade-fx-v1')||'null');
    const rates=saved?.rates;
    if(saved?.rateConvention==='CNY_PER_UNIT'&&rates&&['CNY','HKD','USD'].every(c=>Number.isFinite(Number(rates[c]))&&Number(rates[c])>0)){
      return {...saved,rates:{CNY:1,HKD:Number(rates.HKD),USD:Number(rates.USD)}};
    }
  }catch{}
  return {rates:FALLBACK_FX,date:null,status:'demo',source:'内置示例汇率'};
}

export function createAccountBackup(account, learned = []) {
  if (!account || account.storageRecoveryRequired) throw new Error('账户存档尚未恢复，不能生成覆盖性备份。');
  return {
    format: 'papertrade-backup-v1',
    exportedAt: new Date().toISOString(),
    account,
    learned: Array.isArray(learned) ? learned : []
  };
}

export function restoreAccountBackup(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('备份文件格式无效。');
  const incoming = payload.account || payload;
  return {
    account: normalizeAccount(incoming),
    learned: Array.isArray(payload.learned) ? payload.learned.filter(x => typeof x === 'string') : []
  };
}
