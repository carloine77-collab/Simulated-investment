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
  const requireRows=(field)=>{
    const rows=value[field]??[];
    if(!Array.isArray(rows))throw new Error('账户账本字段格式无效：'+field+' 必须是数组');
    if(rows.some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw new Error('账户账本包含无效记录：'+field+'；为避免静默丢账，已停止恢复');
    return rows;
  };
  const positions=requireRows('positions').map((p,index)=>{
    if(typeof p.symbol!=='string'||!p.symbol.trim()||!Number.isFinite(Number(p.qty))||Number(p.qty)<=0||!Number.isFinite(Number(p.avg))||Number(p.avg)<=0||!Number.isFinite(Number(p.last))||Number(p.last)<=0)throw new Error('持仓记录 '+(index+1)+' 字段无效；为避免静默丢账，已停止恢复');
    if(p.costBasisCNY!=null&&(!Number.isFinite(Number(p.costBasisCNY))||Number(p.costBasisCNY)<0))throw new Error('持仓人民币成本基础无效：'+p.symbol);
    if(p.lots!=null&&!Array.isArray(p.lots))throw new Error('持仓批次账本格式无效：'+p.symbol);
    const lotQty=(Array.isArray(p.lots)?p.lots:[]).reduce((sum,lot)=>sum+Math.max(0,Number(lot?.qty)||0),0);
    const legacy=Number(p.legacyUntrackedQty);
    return {...p,securityId:resolveId(p.securityId||p.id||p.symbol,p),qty:Number(p.qty),avg:Number(p.avg),last:Number(p.last),costBasisCNY:p.costBasisCNY!=null?Number(p.costBasisCNY):null,lots:Array.isArray(p.lots)?p.lots:[],legacyUntrackedQty:Number.isFinite(legacy)&&!(legacy===0&&lotQty<Number(p.qty))?Math.max(0,legacy):Math.max(0,Number(p.qty)-lotQty)};
  });
  const trades=requireRows('trades').map((t,index)=>{
    if(typeof t.symbol!=='string'||!t.symbol.trim()||!Number.isFinite(Number(t.qty))||Number(t.qty)<=0||!Number.isFinite(Number(t.price))||Number(t.price)<=0)throw new Error('成交记录 '+(index+1)+' 字段无效；为避免静默丢账，已停止恢复');
    return {...t,securityId:resolveId(t.securityId||t.idSecurity||t.symbol,t)};
  });
  const orders=requireRows('orders').map((o,index)=>{
    if(typeof o.symbol!=='string'||!o.symbol.trim()||!['买入','卖出'].includes(o.side)||!Number.isFinite(Number(o.qty))||Number(o.qty)<=0||!Number.isFinite(Number(o.limitPrice))||Number(o.limitPrice)<=0)throw new Error('未成交委托 '+(index+1)+' 字段无效；为避免静默丢账，已停止恢复');
    return {...o,securityId:resolveId(o.securityId||o.symbol,o)};
  });
  const orderHistory=requireRows('orderHistory');
  const reservedCash={CNY:0,HKD:0,USD:0};
  for(const order of orders){if(order.side==='买入'){const currency=order.currency||'CNY';if(reservedCash[currency]!==undefined)reservedCash[currency]+=Math.max(0,Number(order.reservedAmount)||Number(order.qty)*Number(order.limitPrice)||0);}}
  const initialBase=Number(value.initialBase??starter.initialBase);
  if(!Number.isFinite(initialBase)||initialBase<=0)throw new Error('初始本金必须是大于零的有效数字');
  const pendingSettlements=requireRows('pendingSettlements').map((x,index)=>{
    if(x.id==null||!['CNY','HKD','USD'].includes(x.currency)||!Number.isFinite(Number(x.amount))||Number(x.amount)<0||!/^\\d{4}-\\d{2}-\\d{2}$/.test(String(x.settlementDate||'')))throw new Error('待交收记录 '+(index+1)+' 字段无效；为避免静默丢账，已停止恢复');
    return {...x,amount:Number(x.amount)};
  });
  const settlementHistory=requireRows('settlementHistory').map((x,index)=>{
    if(x.id==null||!['CNY','HKD','USD'].includes(x.currency)||!Number.isFinite(Number(x.amount)))throw new Error('已交收记录 '+(index+1)+' 字段无效；为避免静默丢账，已停止恢复');
    return {...x,amount:Number(x.amount)};
  });
  const externalCashFlows=requireRows('externalCashFlows').map((x,index)=>{
    if(!x.id||!['入金','出金'].includes(x.type)||!['CNY','HKD','USD'].includes(x.currency)||!Number.isFinite(Number(x.amount))||Number(x.amount)<=0||!Number.isFinite(Number(x.amountCNY))||Number(x.amountCNY)<=0||!Number.isFinite(Date.parse(x.time)))throw new Error('外部资金流水 '+(index+1)+' 字段无效；为避免静默丢账，已停止恢复');
    return x;
  });
  const corporateActionHistory=requireRows('corporateActionHistory').map((x,index)=>{
    if(!x.id||!x.securityId||x.verified!==true||!/^https:\\/\\//i.test(String(x.sourceUrl||'')))throw new Error('公司行动记录 '+(index+1)+' 缺少核验信息；为避免静默丢账，已停止恢复');
    return x;
  });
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
