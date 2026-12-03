import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getInitialStocks, getSnapshotStatus, searchMarketStocks, hasUsableSnapshotQuote, getQuoteFreshness, getSecurityState } from './marketData.js';
import { auditSecurityMaster } from './securityAudit.js';
import { executeSimulationTrade, matchPendingLimitOrders, expirePendingOrders, cancelPendingOrder } from './tradingEngine.js';
import { starter, loadAccount, loadFxData, saveAccount, getAccountRecoverySnapshot, clearAccountRecoverySnapshot, createAccountBackup, restoreAccountBackup, FALLBACK_FX } from './accountStore.js';
import { classifySecurity, getSellableQuantity, getMarketSession } from './marketRules.js';
import { DEFAULT_FEE_SETTINGS, calculateTradeFees, releaseMaturedSettlements, getPositionUnrealizedPnlCNY, reconcileAccountLedger, auditAccountLedger } from './tradingLedger.js';
import { fetchReferenceRates, isUsableReferenceFx } from './fxRates.js';
import { recordExternalCashFlow, calculateMoneyWeightedReturn } from './performance.js';
import { applyCorporateAction } from './corporateActions.js';
import { hasUsableLiveQuote } from './liveQuotes.js';
import {
  Activity, ArrowDownRight, ArrowUpRight, Bell, BookOpen, BriefcaseBusiness,
  ChartNoAxesCombined, ChevronDown, CircleHelp, Clock3, Globe2, LayoutDashboard,
  ListFilter, Menu, Plus, Search, Settings2, ShieldCheck, Star, Wallet,
  X, ArrowLeftRight, CircleDollarSign, GraduationCap, History, RefreshCw,
  TrendingUp, CandlestickChart, Newspaper, CalendarDays, SlidersHorizontal
} from 'lucide-react';
import {
  Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
  BarChart, Bar
} from 'recharts';

const INITIAL_STOCKS = getInitialStocks();
const INITIAL_QUOTE_STATUS = getSnapshotStatus();
const SECURITY_AUDIT = auditSecurityMaster(INITIAL_STOCKS);
const money = (n,c='CNY') => new Intl.NumberFormat('zh-CN',{style:'currency',currency:c,maximumFractionDigits:2}).format(Number(n)||0);
const pct = n => (n>0?'+':'')+Number(n||0).toFixed(2)+'%';
const fmt = n => new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(n||0);
const navItems = [
  ['总览',LayoutDashboard],['行情中心',ChartNoAxesCombined],['自选股',Star],
  ['我的持仓',BriefcaseBusiness],['交易记录',History],['投资分析',TrendingUp],
];
const marketHours = [
  {name:'A 股',time:'09:30–11:30 / 13:00–14:57（收盘集合竞价至15:00）',state:'按交易日历判断',tag:'CNY'},
  {name:'港股',time:'09:30–12:00 / 13:00–16:00',state:'按交易日历判断',tag:'HKD'},
  {name:'美股',time:'美东 09:30–16:00',state:'夏令时/冬令时不同',tag:'USD'}
];
function App(){
  const [account,setAccountState]=useState(()=>loadAccount());
  const setAccount=updater=>setAccountState(current=>{
    const next=typeof updater==='function'?updater(current):updater;
    return !next||next===current?current:reconcileAccountLedger(next);
  });
  const [fxData,setFxData]=useState(loadFxData);
  const [tab,setTab]=useState('总览');
  const [market,setMarket]=useState('全部市场');
  const [securityTypeFilter,setSecurityTypeFilter]=useState('全部类型');
  const [industryFilter,setIndustryFilter]=useState('全部行业');
  const [sectorFilter,setSectorFilter]=useState('全部板块');
  const [changeFilter,setChangeFilter]=useState('全部涨跌幅');
  const [volumeFilter,setVolumeFilter]=useState('全部成交量');
  const [listingStatusFilter,setListingStatusFilter]=useState('全部状态');
  const [page,setPage]=useState(1);
  const pageSize=100;
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState('SSE:601318');
  const [modal,setModal]=useState('');
  const [sideOpen,setSideOpen]=useState(false);
  const [tradeSide,setTradeSide]=useState('买入');
  const [quantity,setQuantity]=useState('100');
  const [orderType,setOrderType]=useState('市价单');
  const [limitPrice,setLimitPrice]=useState('');
  const [notice,setNotice]=useState('');
  const [learned,setLearned]=useState(()=>{try{const saved=JSON.parse(localStorage.getItem('papertrade-learned-v1')||'[]');return Array.isArray(saved)?saved:[];}catch{return [];}});
  const [guidedOpen,setGuidedOpen]=useState(false),[guidedStep,setGuidedStep]=useState(0),[guidedMarket,setGuidedMarket]=useState('美股'),[guidedQty,setGuidedQty]=useState(10),[guidedQuiz,setGuidedQuiz]=useState(''),[guidedOrderState,setGuidedOrderState]=useState('pending');
  const [guidedComplete,setGuidedComplete]=useState(()=>localStorage.getItem('papertrade-guided-tutorial-v1')==='done');
  useEffect(()=>{if(!guidedComplete){const timer=window.setTimeout(()=>setGuidedOpen(true),650);return ()=>window.clearTimeout(timer);}},[guidedComplete]);
  useEffect(()=>{if(!guidedOpen)return;const steps=[['总览','account-overview'],['总览','market-nav'],['行情中心','search'],['行情中心','quote-detail'],['我的持仓','holdings-nav'],['我的持仓','buy-action'],['投资分析','analysis-nav'],['交易记录','history-nav'],['总览','account-safety'],['总览',null]];const [nextTab,target]=steps[guidedStep]||steps[0];setTab(nextTab);document.querySelectorAll('.guide-focus').forEach(node=>node.classList.remove('guide-focus'));if(target){const node=document.querySelector('[data-guide="'+target+'"]');if(node)node.classList.add('guide-focus');}return ()=>document.querySelectorAll('.guide-focus').forEach(node=>node.classList.remove('guide-focus'));},[guidedOpen,guidedStep,tab]);
  const [stocks,setStocks]=useState(INITIAL_STOCKS);
  const [quoteStatus,setQuoteStatus]=useState(INITIAL_QUOTE_STATUS);
  const [chartPeriod,setChartPeriod]=useState('日K');
  const [cashFlowType,setCashFlowType]=useState('入金');
  const [cashFlowAmount,setCashFlowAmount]=useState('1000');
  const [cashFlowCurrency,setCashFlowCurrency]=useState('CNY');
  const [searchMessage,setSearchMessage]=useState('');
  const backupInputRef=useRef(null);
  const noticeTimerRef=useRef(null);
  const stock=stocks.find(s=>s.id===selected||s.symbol===selected)||stocks[0];
  const tradeProfile=classifySecurity(stock);
  const tradePosition=account.positions.find(p=>(p.securityId||p.id)===stock.id);
  const tradeSellableQty=getSellableQuantity(tradePosition,stock,new Date());
  const tradeSession=getMarketSession(stock,new Date());
  useEffect(()=>{if(account.storageRecoveryRequired)return;if(!saveAccount(account))setNotice('浏览器无法保存本地账户数据；请立即导出备份。');},[account]);
    useEffect(()=>{setStocks(current=>{const missing=account.positions.filter(p=>!current.some(s=>s.id===(p.securityId||p.symbol)||s.symbol===p.symbol)).map(p=>({...p,id:p.securityId||'LOCAL:'+p.symbol,name:p.name||p.symbol,price:0,change:null,quoteMode:'missing',quoteSource:'本地持仓记录',securityType:'UNKNOWN',tradable:false,lotVerified:false,industry:'未分类',sector:'未分类',desc:'从本地账户恢复的持仓证券；请在证券主数据库中核对其上市状态。'}));return missing.length?[...current,...missing]:current;});},[account.positions]);
  useEffect(()=>{try{localStorage.setItem('papertrade-learned-v1',JSON.stringify(learned));}catch{}},[learned]);
  const pendingExpiryKey=account.orders.map(order=>order.id+':'+(order.expireDate||order.timeInForce||'DAY')).join('|');
  useEffect(()=>{
    if(!account.orders.length)return;
    const expire=()=>setAccount(current=>expirePendingOrders(current,new Date()));
    expire();
    const timer=window.setInterval(expire,60_000);
    return ()=>window.clearInterval(timer);
  },[pendingExpiryKey]);

  useEffect(()=>{
    const release=()=>setAccount(current=>releaseMaturedSettlements(current,new Date()));
    release();
    const timer=setInterval(release,60*1000);
    const onVisible=()=>{if(document.visibilityState==='visible')release();};
    document.addEventListener('visibilitychange',onVisible);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',onVisible);};
  },[]);
  useEffect(()=>{
    const refreshFreshness=()=>{
      const now=new Date();
      setStocks(current=>current.map(item=>{
        if(!item.quoteRetrievedAt||!['snapshot','stale'].includes(item.quoteMode))return item;
        const fresh=getQuoteFreshness({market:item.market,marketDate:item.quoteMarketDate,retrievedAt:item.quoteRetrievedAt,sourceTimestamp:item.quoteSourceTimestamp},now).fresh;
        const next={...item,quoteFresh:fresh,quoteMode:fresh?'snapshot':'stale'};
        return {...next,securityState:getSecurityState(next,now)};
      }));
      setQuoteStatus(getSnapshotStatus(now));
    };
    const timer=setInterval(refreshFreshness,60*1000);
    return ()=>clearInterval(timer);
  },[]);
  useEffect(()=>{
    let active=true;
    const load=async()=>{
      try{
        const result=await fetchReferenceRates();
        if(!active)return;
        setFxData(result);
        try{localStorage.setItem('papertrade-fx-v1',JSON.stringify(result));}catch{}
      }catch(error){
        if(!active)return;
        setFxData(current=>({...current,status:current.status==='reference'?'stale':current.status,error:error?.message||'汇率服务暂不可用'}));
      }
    };
    load();
    const timer=setInterval(load,6*60*60*1000);
    return ()=>{active=false;clearInterval(timer);};
  },[]);
  const FX={...FALLBACK_FX,...(fxData.rates||{})};
  const ledgerAudit=auditAccountLedger(account);
  const currenciesToValue=new Set([
    ...account.positions.map(position=>position.currency||'CNY'),
    ...Object.entries(account.cash||{}).filter(([,amount])=>Number(amount)>0).map(([currency])=>currency),
    ...(account.pendingSettlements||[]).filter(item=>item.cashCredited!==true&&Number(item.amount)>0).map(item=>item.currency)
  ]);
  const fxValuationReliable=[...currenciesToValue].every(currency=>isUsableReferenceFx(fxData,currency));
  useEffect(()=>{
    if(account.storageRecoveryRequired)return;
    let changed=false;
    const positions=account.positions.map(position=>{
      const quote=stocks.find(item=>item.id===(position.securityId||position.id));
      if(!quote||(!hasUsableSnapshotQuote(quote)&&!hasUsableLiveQuote(quote))||Number(position.last)===Number(quote.price))return position;
      changed=true;
      return {...position,last:quote.price,markToMarketAt:quote.quoteRetrievedAt};
    });
    const markedAccount=changed?{...account,positions}:account;
    const result=matchPendingLimitOrders({account:markedAccount,stocks:stocks.filter(item=>item.quoteMode==='snapshot'),fxRates:FX,fxData,now:new Date()});
    if(result.account!==account){setAccount(result.account);if(result.filled)flash('新行情触发 '+result.filled+' 笔限价委托，已按快照价格模拟成交。');}
  },[stocks]);
  const positionsValue=account.positions.reduce((sum,p)=>sum+p.qty*p.last*FX[p.currency],0);
  const cashBalanceValue=Object.entries(account.cash).reduce((sum,[c,v])=>sum+v*FX[c],0);
  const reservedCashValue=Object.entries(account.reservedCash||{}).reduce((sum,[c,v])=>sum+(Number(v)||0)*FX[c],0);
  const availableCashValue=Math.max(0,cashBalanceValue-reservedCashValue);
  const pendingCashCNYValue=(account.pendingSettlements||[]).filter(item=>item.cashCredited!==true).reduce((sum,item)=>sum+Number(item.amount||0)*FX[item.currency],0);
  const pendingCashValue=pendingCashCNYValue;
  const cashValue=cashBalanceValue+pendingCashValue;
  const total=positionsValue+cashValue;
  const pnl=account.positions.reduce((sum,p)=>sum+getPositionUnrealizedPnlCNY(p,FX[p.currency]),0);
  const moneyWeightedReturn=fxValuationReliable?calculateMoneyWeightedReturn({
    initialBase:account.initialBase,createdAt:account.createdAt,externalCashFlows:account.externalCashFlows||[],currentValue:total,now:new Date()
  }):null;
  const cumulativeProfit=fxValuationReliable?(moneyWeightedReturn?.profitCNY??((account.externalCashFlows||[]).length?null:total-account.initialBase)):null;
  const returnCapital=account.initialBase+(moneyWeightedReturn?.netContributionsCNY||0);
  const totalReturn=fxValuationReliable&&moneyWeightedReturn&&returnCapital>0?cumulativeProfit/returnCapital*100:null;
  const normalizedQuery=query.trim().toLocaleLowerCase();
  const filtered=stocks.filter(s=>(market==='全部市场'||s.market===market)&&(securityTypeFilter==='全部类型'||s.securityType===securityTypeFilter)&&(industryFilter==='全部行业'||(s.industry||'未分类')===industryFilter)&&(sectorFilter==='全部板块'||(s.sector||'未分类')===sectorFilter)&&(listingStatusFilter==='全部状态'||s.listingStatus===listingStatusFilter)&&(changeFilter==='全部涨跌幅'||(changeFilter==='上涨'&&Number(s.change)>0)||(changeFilter==='下跌'&&Number(s.change)<0)||(changeFilter==='涨幅≥5%'&&Number(s.change)>=5)||(changeFilter==='跌幅≤-5%'&&Number(s.change)<=-5))&&(volumeFilter==='全部成交量'||(volumeFilter==='有成交量'&&Number(s.volume)>0)||(volumeFilter==='≥100万股'&&Number(s.volume)>=1000000)||(volumeFilter==='≥1000万股'&&Number(s.volume)>=10000000))&&(!normalizedQuery||s.symbol.toLocaleLowerCase().includes(normalizedQuery)||s.name.toLocaleLowerCase().includes(normalizedQuery)||s.exchange.toLocaleLowerCase().includes(normalizedQuery)));
  const prioritizedFiltered=[...filtered].sort((a,b)=>{
    const aTradable=getSecurityState(a).trading.eligible;
    const bTradable=getSecurityState(b).trading.eligible;
    if(aTradable!==bTradable)return aTradable?-1:1;
    const aHasChange=a.change!=null&&Number.isFinite(Number(a.change));
    const bHasChange=b.change!=null&&Number.isFinite(Number(b.change));
    if(aHasChange!==bHasChange)return aHasChange?-1:1;
    return 0;
  });
  const pageCount=Math.max(1,Math.ceil(prioritizedFiltered.length/pageSize));
  const safePage=Math.min(page,pageCount);
  const pageStocks=prioritizedFiltered.slice((safePage-1)*pageSize,safePage*pageSize);
  const selectedSeries=useMemo(()=>chartPeriod==='分时'?(stock.intradaySource&&Array.isArray(stock.intraday)?stock.intraday.map(item=>({t:item.label,v:Number(item.price)})).filter(item=>Number.isFinite(item.v)):[]):(stock.historySource&&Array.isArray(stock.history)?stock.history.map(item=>({t:item.date,v:Number(item.close)})).filter(item=>Number.isFinite(item.v)):[]),[stock.symbol,stock.price,stock.history,stock.intraday,stock.historySource,stock.intradaySource,chartPeriod]);
  const quoteCandle=useMemo(()=>{
    const open=Number(stock.open),high=Number(stock.high),low=Number(stock.low),close=Number(stock.price);
    if(![open,high,low,close].every(value=>Number.isFinite(value)&&value>0))return null;
    const top=Math.max(open,high,low,close),bottom=Math.min(open,high,low,close),span=top-bottom||Math.max(close*0.01,0.01);
    const y=value=>18+(top-value)/span*124;
    return {open,high:top,low:bottom,close,yHigh:y(top),yLow:y(bottom),yOpen:y(open),yClose:y(close),up:close>=open};
  },[stock.open,stock.high,stock.low,stock.price]);
  const watchStocks=stocks.filter(s=>account.watchlist.includes(s.id));

  const freshQuoteCount=stocks.filter(s=>hasUsableSnapshotQuote(s)).length;
  const staleQuoteCount=stocks.filter(s=>s.quoteMode==='stale').length;
  const missingQuoteCount=Math.max(0,stocks.length-freshQuoteCount-staleQuoteCount);
  const availableSecurityTypes=useMemo(()=>[...new Map(stocks.map(s=>[s.securityType,s.securityTypeLabel||s.securityType])).entries()].sort((a,b)=>String(a[1]).localeCompare(String(b[1]))),[stocks]);
  const availableIndustries=useMemo(()=>[...new Set(stocks.map(s=>s.industry||'未分类'))].sort(),[stocks]);
  const availableSectors=useMemo(()=>[...new Set(stocks.map(s=>s.sector||'未分类'))].sort(),[stocks]);
  const fmtMoney=(n)=>money(n,'CNY');
  function flash(msg){setNotice(msg);if(noticeTimerRef.current)clearTimeout(noticeTimerRef.current);noticeTimerRef.current=setTimeout(()=>setNotice(''),3200);}
  function quoteTimeLabel(value){
    if(!value)return '时间未知';
    if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value))return value+'（交易日；接口未提供盘中时分）';
    if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))return value+'（交易所当地时间）';
    const numeric=typeof value==='string'&&/^\d{10,13}$/.test(value)?Number(value):value;
    const date=new Date(typeof numeric==='number'&&numeric<1e12?numeric*1000:numeric);
    return Number.isNaN(date.getTime())?String(value):date.toLocaleString('zh-CN');
  }
  function quoteBannerText(){
    const marketUpdates=['A股','港股','美股'].map(m=>{const x=quoteStatus.marketUpdates?.[m];return x?m+' '+x.freshCount+'/'+x.total+' 有效，更新 '+quoteTimeLabel(x.latestRetrievedAt):m+' 暂无行情';}).join('；');
    const coverage='证券目录 '+stocks.length.toLocaleString('zh-CN')+' 只；有效行情 '+freshQuoteCount.toLocaleString('zh-CN')+' 只；过期行情 '+staleQuoteCount.toLocaleString('zh-CN')+' 只；缺少行情 '+missingQuoteCount.toLocaleString('zh-CN')+' 只。'+marketUpdates+'；历史快照归档 '+(quoteStatus.archiveCount||0)+' 份；有效五档盘口 '+(quoteStatus.depthCount||0)+' 只；港股交易单位已核验 '+(quoteStatus.hkLotVerifiedCount||0)+'/'+(quoteStatus.hkLotTotalCount||0)+' 只；VCM适用性已核验 '+(quoteStatus.vcmEligibilityKnownCount||0)+'/'+(quoteStatus.vcmTotalCount||0)+' 只（适用 '+(quoteStatus.vcmApplicableCount||0)+' 只）；适用VCM实时状态已核验 '+(quoteStatus.vcmVerifiedCount||0)+' 只；LULD状态已核验 '+(quoteStatus.luldVerifiedCount||0)+'/'+(quoteStatus.luldTotalCount||0)+' 只；IPO日期已核验 '+(quoteStatus.ipoVerifiedCount||0)+'/'+(quoteStatus.ipoTotalCount||0)+' 只；IPO上市日期未核验 '+(quoteStatus.ipoStatusUnverifiedCount??SECURITY_AUDIT.ipoStatusUnverifiedCount??0)+' 只。数据库审计：重复 ID '+SECURITY_AUDIT.duplicateIdGroups.length+' 组；交易所归属异常 '+SECURITY_AUDIT.exchangeMismatchCount+' 条；交易单位待核验/异常 '+SECURITY_AUDIT.invalidOrUnverifiedLotCount+' 条（其中未核实却标记可交易 '+SECURITY_AUDIT.tradableLotConflictCount+' 条）；名称格式异常 '+SECURITY_AUDIT.suspiciousNameCount+' 条；未填必需字段 '+SECURITY_AUDIT.missingRequiredCount+' 条；证券类型 '+Object.keys(SECURITY_AUDIT.typeCounts).length+' 类。'+SECURITY_AUDIT.statusCoverageWarning;
    const validationNote=quoteStatus.validation?.valid===false?' 快照校验提示：'+(quoteStatus.validation.errors||[]).slice(0,3).join('；'):'';
    if(quoteStatus.mode==='snapshot')return '证券目录日期：'+(quoteStatus.masterUpdatedAt||'未知')+'；使用本地行情快照；交易所行情日期：'+(quoteStatus.marketDate||'未标注')+'；快照生成时间：'+quoteTimeLabel(quoteStatus.updatedAt)+'；最近成功采集：'+quoteTimeLabel(quoteStatus.lastAttemptAt||quoteStatus.updatedAt)+'；来源：'+(quoteStatus.source||'未注明')+'。'+coverage+validationNote;
    return '证券目录日期：'+(quoteStatus.masterUpdatedAt||'未知')+'；证券主数据库已载入，但尚无有效人工行情快照。未取得有效报价的证券不会显示虚构价格，也不能模拟成交。'+coverage+validationNote;
  }
  function refreshQuotes(){
    const now=new Date();
    setStocks(current=>current.map(item=>{
      if(!item.quoteRetrievedAt||!['snapshot','stale'].includes(item.quoteMode))return item;
      const fresh=getQuoteFreshness({market:item.market,marketDate:item.quoteMarketDate,retrievedAt:item.quoteRetrievedAt,sourceTimestamp:item.quoteSourceTimestamp},now).fresh;
      const next={...item,quoteFresh:fresh,quoteMode:fresh?'snapshot':'stale'};
      return {...next,securityState:getSecurityState(next,now)};
    }));
    setQuoteStatus(getSnapshotStatus(now));
    flash('已重新检查本地行情快照；如需更新报价，请替换项目中的 market-snapshot.json 并重新部署。');
  }
  function exportAccountBackup(){
    const payload=createAccountBackup(account,learned);
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json;charset=utf-8'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=url;a.download='PaperTrade-账户备份.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function importAccountBackup(event){
    const file=event.target.files?.[0];if(!file)return;
    const reader=new FileReader();
    reader.onload=()=>{
      try{
        const payload=JSON.parse(String(reader.result||''));
        const restored=restoreAccountBackup(payload);
        clearAccountRecoverySnapshot();
        setAccount(restored.account);
        setLearned(restored.learned);
        flash('账户备份已导入。');
      }catch(error){flash('导入失败：'+(error?.message||'备份文件无效'));}
      event.target.value='';
    };
    reader.readAsText(file);
  }
  useEffect(()=>{setPage(1);},[market,query,securityTypeFilter,industryFilter,sectorFilter,changeFilter,volumeFilter,listingStatusFilter]);
  useEffect(()=>{
    const term=query.trim();
    if(!term){setSearchMessage('');return;}
    const results=searchMarketStocks(term,{limit:2000});
    setSearchMessage('本地证券主数据库匹配到 '+results.length.toLocaleString('zh-CN')+' 个结果。'+(results.length===2000?'搜索结果已达到单次显示上限，请增加关键词精度。':''));
  },[query]);
  function toggleWatch(securityId){setAccount(a=>({...a,watchlist:a.watchlist.includes(securityId)?a.watchlist.filter(x=>x!==securityId):[...a.watchlist,securityId]}));}
  function openCashFlow(type){
    setCashFlowType(type);
    setCashFlowAmount('1000');
    setCashFlowCurrency('CNY');
    setModal('cashflow');
  }
  function submitCashFlow(){
    const currency=cashFlowCurrency;
    if(!isUsableReferenceFx(fxData,currency,new Date())){flash(currency+'参考汇率缺失或过期，不能登记该币种资金流水。');return;}
    const result=recordExternalCashFlow(account,{
      id:'cash-'+Date.now()+'-'+Math.random().toString(36).slice(2,8),
      type:cashFlowType,amount:cashFlowAmount,currency,fxRateToCNY:FX[currency],time:new Date().toISOString()
    });
    if(!result.ok){flash(result.reason);return;}
    setAccount(result.account);
    setModal('');
    flash(cashFlowType+'已记入账户资金流水。');
  }
  function registerCorporateAction(){
    if(!account.positions.length){flash('当前没有持仓可登记公司行动。');return;}
    const identifier=window.prompt('输入持仓证券代码或唯一标识（例如 600519 或 SSE:600519）');
    if(identifier===null)return;
    const position=account.positions.find(item=>item.securityId===identifier||item.symbol===identifier||item.displaySymbol===identifier);
    if(!position){flash('没有找到对应持仓。');return;}
    const type=window.prompt('公司行动类型：split（拆股）、stock_dividend（送股）、cash_dividend（现金分红）','cash_dividend');
    if(!['split','stock_dividend','cash_dividend'].includes(type||'')){flash('公司行动类型无效。');return;}
    const effectiveDate=window.prompt('生效/除权日期（YYYY-MM-DD）',new Date().toISOString().slice(0,10));
    if(effectiveDate===null)return;
    const sourceUrl=window.prompt('交易所或发行人官方公告 HTTPS 链接');
    if(sourceUrl===null)return;
    if(!window.confirm('请确认你已核对该官方公告中的公司行动、比例和日期。确认后将写入账户账本，且不可重复入账。'))return;
    const action={id:[position.securityId,type,effectiveDate].join(':'),securityId:position.securityId,type,effectiveDate,sourceUrl,verified:true};
    if(type==='split'){
      const ratio=window.prompt('拆股后每 1 股旧股对应的新股数量，例如 2 表示 1 拆 2','2');
      if(ratio===null)return;
      action.newSharesPerOldShare=Number(ratio);
    }else if(type==='stock_dividend'){
      const ratio=window.prompt('每 1 股旧股额外送股数量，例如 0.2 表示每 10 股送 2 股','0.1');
      if(ratio===null)return;
      action.additionalSharesPerOldShare=Number(ratio);
    }else{
      const perShare=window.prompt('每股现金分红金额（'+position.currency+'）','1');
      if(perShare===null)return;
      const eligible=window.prompt('本次实际享有分红的持股数量',String(position.qty));
      if(eligible===null)return;
      const paymentDate=window.prompt('股息到账日期（YYYY-MM-DD）',effectiveDate);
      if(paymentDate===null)return;
      action.amountPerShare=Number(perShare);
      action.eligibleQuantity=Number(eligible);
      action.paymentDate=paymentDate;
    }
    const result=applyCorporateAction(account,action,new Date());
    if(!result.ok){flash(result.reason);return;}
    setAccount(result.account);
    flash('公司行动已入账；请核对账户批次和现金流水。');
  }
  function openTrade(side,s=stock){
    if(account.storageRecoveryRequired){flash('本地存档尚未恢复。请先导入有效备份，或下载原始存档后启用空账户。');return;}
    setSelected(s.id);
    if(!hasUsableSnapshotQuote(s)){flash('该证券没有未过期且带原始行情时间戳的本地快照；更新本地快照后才能交易。');return;}
    const profile=classifySecurity(s);
    if(!profile.isTradable){flash('证券类别尚未确认或不支持模拟交易，不能按普通股票规则处理。');return;}
    if(side==='买入'&&!profile.lotVerified){flash('该证券交易单位尚未核实，暂不允许模拟买入。');return;}
    setTradeSide(side);setQuantity(String(profile.lotSize||1));setLimitPrice(String(s.price.toFixed(2)));setOrderType(['港股','美股'].includes(s.market)?'限价单':(s.orderBook?'市价单':'限价单'));setModal('trade');
  }
  function executeTrade(){
    if(!hasUsableSnapshotQuote(stock)){flash('当前本地行情快照已过期或缺少原始时间戳，已阻止模拟成交。请更新本地快照后重试。');return;}
    const currency=stock.currency||(stock.market==='A股'?'CNY':stock.market==='港股'?'HKD':'USD');
    if(!isUsableReferenceFx(fxData,currency,new Date())){flash(currency+'参考汇率缺失或超过7天未更新，已阻止跨币种交易。');return;}
    const marketableLimit=orderType==='限价单'&&(tradeSide==='买入'?Number(limitPrice)>=Number(stock.price):Number(limitPrice)<=Number(stock.price));
    const simplifiedMarket=['港股','美股'].includes(stock.market);
    if(!stock.orderBook&&!simplifiedMarket&&(orderType==='市价单'||marketableLimit)){flash('该证券没有可核验的实时五档盘口。无盘口时不能模拟市价成交或可立即成交的限价单；可改为非立即成交的限价委托。');return;}
    if(simplifiedMarket&&orderType!=='限价单'){flash('港股和美股当前只支持简化限价模拟。');return;}
    const result=executeSimulationTrade({
      account,stock,side:tradeSide,quantity,
      orderType,limitPrice,fxRates:FX,fxData,now:new Date()
    });
    if(!result.ok){flash(result.reason);return;}
    setAccount(result.account);
    setModal('');
    flash(result.message);
  }
  function cancelOrder(id){setAccount(a=>cancelPendingOrder(a,id,new Date()).account||a);flash('委托已撤销；剩余冻结资金已释放。');}
  function exportUnparsedAccount(){
    const raw=getAccountRecoverySnapshot()?.raw;
    if(raw==null){flash('浏览器未能读取原始存档内容。');return;}
    const url=URL.createObjectURL(new Blob([raw],{type:'application/json;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download='PaperTrade-原始损坏存档.txt';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function activateEmptyAccount(){
    if(!window.confirm('请确认已下载原始存档或不再需要旧数据。继续后将启用新的空白模拟账户。'))return;
    clearAccountRecoverySnapshot();
    setAccount({...starter,cash:{...starter.cash},positions:[],orders:[],trades:[],watchlist:[...starter.watchlist],createdAt:new Date().toISOString()});
    flash('已启用新的模拟账户。');
  }
  function resetAccount(){if(account.storageRecoveryRequired){activateEmptyAccount();return;}if(!window.confirm('确定重置模拟账户？持仓、委托和交易记录将被清空。此操作不可撤销。'))return;setAccount({...starter,cash:{...starter.cash},positions:[],orders:[],trades:[],watchlist:[...starter.watchlist],createdAt:new Date().toISOString()});flash('模拟账户已重置。');}
  function exportMissingQuoteReport(){
    const rows=[['证券唯一ID','代码','名称','市场','交易所','行情状态','原因'],...stocks.filter(item=>item.quoteMode!=='snapshot').map(item=>[item.id,item.symbol,item.name,item.market,item.exchange,item.quoteMode==='stale'?'过期':'缺失',item.quoteStaleReason||'未采集到有效报价'])];
    const csv='\uFEFF'+rows.map(row=>row.map(value=>'"'+String(value??'').replaceAll('"','""')+'"').join(',')).join('\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download='行情缺失与过期报告.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function exportTrades(){const rows=[['时间','方向','证券唯一ID','代码','名称','数量','价格','币种','费用','状态'],...account.trades.map(t=>[new Date(t.time).toLocaleString(),t.side,t.securityId||'',t.symbol,t.name,t.qty,t.price,t.currency,t.fee,t.status])];const csv='\uFEFF'+rows.map(r=>r.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='模拟交易记录.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  const changeColor=(v)=>v>=0?'positive':'negative';
  const Stat=({label,value,sub,good})=><div className="stat"><div className="muted small">{label}</div><div className="stat-value">{value}</div>{sub&&<div className={'small '+(good===undefined?'muted':good?'positive':'negative')}>{sub}</div>}</div>;
  const MarketPill=({name})=><span className={'market-pill '+(name==='A股'?'cn':name==='港股'?'hk':'us')}>{name}</span>;
  const StockRows=({items})=><div className="stock-list">{items.map(s=><button className={'stock-row '+(selected===s.id||selected===s.symbol?'selected':'')} key={s.id||s.symbol} onClick={()=>{setSelected(s.id);setTab('行情中心');}}><div className="stock-main"><strong>{s.name}</strong><span className="muted small">{s.displaySymbol||s.symbol} · {s.industry||'行业未分类'} · {s.securityTypeLabel||s.securityType}</span></div><MarketPill name={s.market}/><div className="stock-price"><strong>{s.price>0?money(s.price,s.currency):'—'}</strong><span className={'small '+changeColor(s.change)}>{s.change==null?'—':pct(s.change)}</span></div></button>)}</div>;
  const gQty=Math.max(1,Math.min(50,Number(guidedQty)||1)),gBuy=gQty*25+1,gAfterBuy=1000-gBuy,gSellQty=Math.min(4,gQty),gSell=gSellQty*27-1.08,gAfterSell=gAfterBuy+gSell;
  function openGuidedTutorial(){setGuidedStep(0);setGuidedQuiz('');setGuidedQty(10);setGuidedOrderState('pending');setGuidedOpen(true);}
  function finishGuidedTutorial(){localStorage.setItem('papertrade-guided-tutorial-v1','done');setGuidedComplete(true);setGuidedOpen(false);setGuidedStep(0);}
  return <div className="app-shell">
    <header className="topbar"><div className="brand"><div className="brand-mark"><CandlestickChart size={21}/></div><div><b>PaperTrade</b><span>模拟证券投资终端</span></div></div><button className="mobile-menu icon-btn" onClick={()=>setSideOpen(!sideOpen)}><Menu/></button><div className="top-search" data-guide="search"><Search size={17}/><input value={query} onChange={e=>{setQuery(e.target.value);setTab('行情中心');}} placeholder="搜索股票名称 / 代码，例如 AAPL、腾讯控股"/></div><div className="top-actions"><span className="data-state"><i/>{hasUsableSnapshotQuote(stock)?'本地快照有效':quoteStatus.mode==='snapshot'?'本地快照已载入':'行情待更新'}</span><button className="icon-btn" title="通知"><Bell size={18}/></button><button className="avatar" onClick={()=>setModal('settings')}>模</button></div></header>
    {account.storageRecoveryRequired&&<div className="notice-banner recovery-banner"><div><b>本地账户存档无法正常读取，已暂停自动保存</b><span>{getAccountRecoverySnapshot()?.error||'存档格式异常'}。先下载原始文件，再导入其他备份或明确启用空账户；在此之前不会覆盖原存档。</span></div><button onClick={exportUnparsedAccount}>下载原始存档</button><button onClick={activateEmptyAccount}>启用空账户</button></div>}
    <div className="body-layout">
      <aside className={'sidebar '+(sideOpen?'open':'')}><div className="account-mini" data-guide="account-overview"><div className="muted small">模拟账户 · 总资产</div><div className="account-mini-value">{fmtMoney(total)}</div><div className={'small '+changeColor(pnl)}>{pnl>=0?'+':''}{fmtMoney(pnl)} 持仓浮动</div></div><div className="nav-label">投资工作台</div>{navItems.map(([label,Icon])=><button key={label} data-guide={label==='行情中心'?'market-nav':label==='我的持仓'?'holdings-nav':label==='交易记录'?'history-nav':label==='投资分析'?'analysis-nav':undefined} className={'nav-item '+(tab===label?'active':'')} onClick={()=>{setTab(label);setSideOpen(false);}}><Icon size={18}/>{label}{label==='自选股'&&<span className="nav-count">{account.watchlist.length}</span>}</button>)}<div className="sidebar-bottom"><div className="data-note" data-guide="account-safety"><ShieldCheck size={16}/><span>虚拟资金，不连接真实券商；行情使用本地快照</span></div><button className="nav-item" onClick={()=>setModal('settings')}><Settings2 size={18}/>账户设置</button></div></aside>
      <main className="main-content">
      {!ledgerAudit.valid&&!account.storageRecoveryRequired&&<div className="notice-banner ledger-warning"><div><b>账户账本校验发现不一致</b><span>{ledgerAudit.errors.slice(0,4).join('；')}</span></div></div>}
      {!fxValuationReliable&&<div className="notice-banner ledger-warning"><div><b>外币资产估值不可靠</b><span>港币/美元参考汇率缺失或已过期。当前人民币折算值仅供参考，收益率暂不计算；请在账户设置中刷新参考汇率。</span></div></div>}
        <div className="page-heading"><div><div className="eyebrow">PAPER INVESTMENT WORKSPACE</div><h1>{tab}</h1><p>{tab==='总览'?'跨市场观察账户资产、市场行情与投资动态。':tab==='行情中心'?'搜索并研究 A 股、港股和美股的证券信息。':tab==='新手课堂'?'从基础概念开始，理解市场、订单和风险。':'查看模拟账户数据与投资表现。'}</p></div><div className="heading-actions"><button className="btn secondary" onClick={()=>setModal('exchange')}><ArrowLeftRight size={16}/>模拟换汇</button><button className="btn primary" onClick={()=>openTrade('买入',stock)}><Plus size={16}/>买入股票</button></div></div>
        {tab==='总览'&&<><div className="notice-banner"><div className="notice-icon"><Activity size={19}/></div><div><b>{quoteStatus.mode==='snapshot'?'已载入本地行情快照':'行情快照尚未更新'}</b><span>{quoteBannerText()}</span></div><button onClick={refreshQuotes}>重新检查本地快照 <RefreshCw size={15}/></button><button onClick={exportMissingQuoteReport}>导出缺失报告</button></div>
          <section className="stats-grid"><Stat label="账户总资产（折合人民币）" value={fmtMoney(total)} sub={'初始本金 '+fmtMoney(account.initialBase)}/><Stat label="持仓市值" value={fmtMoney(positionsValue)} sub={account.positions.length+' 只证券；行情未更新时沿用上次估值'}/><Stat label="可用现金（折合人民币）" value={fmtMoney(availableCashValue)} sub={'CNY '+fmt(account.cash.CNY)+' · HKD '+fmt(account.cash.HKD)+' · USD '+fmt(account.cash.USD)+' · 待交收 '+fmtMoney(pendingCashValue)}/><Stat label="累计收益率" value={totalReturn==null?'—':pct(totalReturn)} sub={totalReturn==null?'外币持仓汇率过期或为示例值，暂不计算可靠收益率':(totalReturn>=0?'较初始本金增加 ':'较初始本金减少 ')+fmtMoney(Math.abs(total-account.initialBase))} good={totalReturn==null?undefined:totalReturn>=0}/></section>
          <div className="dashboard-grid"><section className="panel asset-panel"><div className="panel-head"><div><h2>资产概览</h2><span className="muted small">按当前报价估值 · {fxData.status==='reference'?'Frankfurter 参考汇率 '+fxData.date:fxData.status==='stale'?'参考汇率暂不可刷新':'示例汇率'}</span></div><button className="text-btn" onClick={()=>setTab('投资分析')}>资产分析 <ChevronDown size={14}/></button></div><div className="asset-chart-wrap"><div className="donut"><div><b>{account.positions.length}</b><span>持仓数量</span></div></div><div className="asset-legend"><div><i className="dot cash-dot"/><span>可用现金</span><b>{fmtMoney(availableCashValue)}</b></div><div><i className="dot cash-dot"/><span>待交收资金</span><b>{fmtMoney(pendingCashValue)}</b></div><div><i className="dot stock-dot"/><span>证券市值</span><b>{fmtMoney(positionsValue)}</b></div><div className="legend-total"><span>账户净资产</span><b>{fmtMoney(total)}</b></div></div></div><div className="currency-strip">{['CNY','HKD','USD'].map(c=><div key={c}><span className="muted small">{c} 现金</span><b>{money(account.cash[c],c)}</b></div>)}</div></section>
          <section className="panel market-panel"><div className="panel-head"><div><h2>全球市场</h2><span className="muted small">指数快照待更新 · 不显示演示价格</span></div><Globe2 size={18} className="muted"/></div><div className="index-row"><div><b>上证综合指数</b><span className="muted small">000001 · SH</span></div><strong>—</strong><span className="muted">待采集</span></div><div className="index-row"><div><b>恒生指数</b><span className="muted small">HSI · HK</span></div><strong>—</strong><span className="muted">待采集</span></div><div className="index-row"><div><b>纳斯达克综合指数</b><span className="muted small">IXIC · US</span></div><strong>—</strong><span className="muted">待采集</span></div><div className="market-foot"><Clock3 size={14}/>市场状态需以交易所日历和实际行情源为准</div></section></div>
          <div className="dashboard-grid lower-grid"><section className="panel"><div className="panel-head"><div><h2>自选股</h2><span className="muted small">持续关注的证券</span></div><button className="text-btn" onClick={()=>setTab('自选股')}>全部自选 <ChevronDown size={14}/></button></div><StockRows items={watchStocks.slice(0,5)}/></section><section className="panel"><div className="panel-head"><div><h2>市场交易时间</h2><span className="muted small">当地交易所时间</span></div><CalendarDays size={18} className="muted"/></div>{marketHours.map(m=><div className="hours-row" key={m.name}><div><b>{m.name}</b><span className="muted small">{m.time}</span></div><span className="currency-tag">{m.tag}</span></div>)}</section></div><section className="panel settlement-panel"><div className="panel-head"><div><h2>待交收资金</h2><span className="muted small">港美股卖出款待交收；A股卖出款可即时再投资、T+1可转出</span></div><b>{fmtMoney(pendingCashValue)}</b></div>{(account.pendingSettlements||[]).length?<div className="table-wrap"><table><thead><tr><th>证券</th><th>市场</th><th>币种金额</th><th>预计可用日期</th></tr></thead><tbody>{account.pendingSettlements.map(item=><tr key={item.id}><td>{item.name||item.symbol}</td><td>{item.market}</td><td>{money(item.amount,item.currency)}</td><td>{item.cashCredited?'已计入可用资金，待转出':item.settlementDate}</td></tr>)}</tbody></table></div>:<div className="empty-state compact">当前没有待交收卖出款。</div>}</section>
        </>}
        {(tab==='行情中心'||tab==='自选股')&&<div className="market-layout"><section className="panel market-table-panel"><div className="panel-head wrap-head"><div><h2>{tab==='自选股'?'我的自选':'证券行情'}</h2><span className="muted small">证券主目录 {stocks.length.toLocaleString('zh-CN')} 条 · 目录日期 {quoteStatus.masterUpdatedAt||'未知'} · 行业/板块分类待补齐</span></div><div className="filter-tools"><select value={market} onChange={e=>setMarket(e.target.value)}><option>全部市场</option><option>A股</option><option>港股</option><option>美股</option></select><select value={securityTypeFilter} onChange={e=>setSecurityTypeFilter(e.target.value)}><option>全部类型</option>{availableSecurityTypes.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select><select value={industryFilter} onChange={e=>setIndustryFilter(e.target.value)}><option>全部行业</option>{availableIndustries.map(value=><option key={value} value={value}>{value}</option>)}</select><select value={sectorFilter} onChange={e=>setSectorFilter(e.target.value)}><option>全部板块</option>{availableSectors.map(value=><option key={value} value={value}>{value}</option>)}</select><select value={changeFilter} onChange={e=>setChangeFilter(e.target.value)}><option>全部涨跌幅</option><option>上涨</option><option>下跌</option><option>涨幅≥5%</option><option>跌幅≤-5%</option></select><select value={volumeFilter} onChange={e=>setVolumeFilter(e.target.value)}><option>全部成交量</option><option>有成交量</option><option>≥100万股</option><option>≥1000万股</option></select><select value={listingStatusFilter} onChange={e=>setListingStatusFilter(e.target.value)}><option>全部状态</option><option value="LISTED">上市中</option><option value="DELISTED">已退市</option></select><span className="muted small">{filtered.length.toLocaleString('zh-CN')} 个结果</span></div></div>{tab==='行情中心'&&<div className="market-tabs">{['全部市场','A股','港股','美股'].map(m=><button className={market===m?'active':''} onClick={()=>setMarket(m)} key={m}>{m}</button>)}</div>}{query.trim().length>=2&&<div className="search-feedback small muted">{searchMessage}</div>}<StockRows items={tab==='自选股'?watchStocks:pageStocks}/>{tab==='行情中心'&&<div className="pagination"><button className="btn secondary" disabled={safePage<=1} onClick={()=>setPage(p=>Math.max(1,p-1))}>上一页</button><span>第 {safePage} / {pageCount} 页 · 每页 {pageSize} 只</span><button className="btn secondary" disabled={safePage>=pageCount} onClick={()=>setPage(p=>Math.min(pageCount,p+1))}>下一页</button></div>}{(tab==='自选股'?watchStocks:filtered).length===0&&<div className="empty-state"><Star size={26}/><b>{tab==='自选股'?'还没有自选证券':'没有匹配的证券'}</b><span>{tab==='自选股'?'在行情中心点击星标即可加入自选。':'调整市场、行业、板块、证券类型、涨跌幅或成交量筛选条件。'}</span></div>}</section><section className="panel detail-panel" data-guide="quote-detail"><div className="panel-head"><div><span className="muted small">证券详情 · {stock.quoteMode==='unsupported'?'行情源暂不支持':stock.quoteMode==='snapshot'?(hasUsableSnapshotQuote(stock)?'有效本地快照':'快照时间未核验'):stock.quoteMode==='stale'?'过期快照':'无行情'}</span><h2>{stock.name}</h2><span className="muted small">{stock.displaySymbol||stock.symbol} · {stock.exchange}</span></div><button className="text-btn" onClick={refreshQuotes}>重新检查快照</button><button className={'icon-btn '+(account.watchlist.includes(stock.id)?'starred':'')} onClick={()=>toggleWatch(stock.id)}><Star size={18} fill={account.watchlist.includes(stock.id)?'currentColor':'none'}/></button></div><div className="detail-price"><b>{stock.price>0?money(stock.price,stock.currency):'—'}</b><span className={changeColor(stock.change)}>{stock.change==null?'涨跌幅待采集':pct(stock.change)+' 今日涨跌'}</span></div><div className="quote-meta small muted">市场：{stock.market} · 来源：{stock.quoteSourceUrl?<a href={stock.quoteSourceUrl} target="_blank" rel="noreferrer">{stock.quoteSource||quoteStatus.source||"行情来源"}</a>:(stock.quoteSource||quoteStatus.source||"尚未采集")} · 行情源时点：{quoteTimeLabel(stock.quoteSourceTimestamp)} · 报价时点：{stock.quoteMarketTime||"未提供"} · 状态：{stock.quoteMode==="unsupported"?"行情源暂不支持，不可交易":stock.quoteMode==="snapshot"?(hasUsableSnapshotQuote(stock)?"有效快照（非实时）":"快照时间未核验，不可交易"):stock.quoteMode==="stale"?"过期快照，不可交易":"暂无行情，不可交易"} · 交易所行情日期：{stock.quoteMarketDate||quoteStatus.marketDate||"未采集"} · 本地采集时间：{quoteTimeLabel(stock.quoteRetrievedAt)}</div><div className="quote-meta small muted">交易资格：{stock.securityState?.trading?.eligible?'符合基础交易资格':'不可交易'} · {(stock.securityState?.trading?.reasons||[]).join('；')||'基础资格已核验；成交仍需有效五档盘口'} </div><div className="quote-meta small muted">{stock.market==='A股'?'前收盘价：'+(stock.prevCloseVerified?'已核验（'+(String(stock.prevCloseMethod||'').includes('source-reported')?'来源涨跌额反算':stock.prevCloseMethod||'来源数据')+'）':'未核验，暂不可按普通股票规则交易')+' · IPO状态：'+(stock.ipoStatus||'未核验')+' · 上市日期：'+(stock.ipoListingDate||'未核验')+' · 日期来源：'+(stock.ipoSource||'未核验')+(stock.ipoSourceType==='secondary-public-market-data'?'（公开二级市场数据）':''):stock.market==='港股'?(stock.vcmEligibilityVerified?(stock.vcmApplicable===false?'VCM：不适用（HKEX名单已核验）':stock.vcm?.ruleVerified?'VCM：适用，实时状态已提供':'VCM：适用，实时监控未核验，暂停模拟交易'):'VCM适用性未核验，暂停模拟交易'):stock.market==='美股'?'LULD状态：'+(stock.luld?.ruleVerified?stock.luld.status:'未核验，暂停模拟交易'):''}</div>{stock.orderBook?<div className="panel order-book-panel"><div className="panel-head"><div><h3>五档盘口</h3><span className="muted small">来源：<a href={stock.orderBook.sourceUrl} target="_blank" rel="noreferrer">{stock.orderBook.source}</a> · 采集：{stock.orderBook.retrievedAt} · 仅代表该时点可见聚合深度</span></div><span className="status-tag">盘口已核验</span></div><div className="table-wrap"><table><thead><tr><th>买盘档位</th><th>买价</th><th>买量</th><th>卖盘档位</th><th>卖价</th><th>卖量</th></tr></thead><tbody>{Array.from({length:5},(_,i)=><tr key={i}><td>{stock.orderBook.bids[i]?'买'+(i+1):'—'}</td><td>{stock.orderBook.bids[i]?money(stock.orderBook.bids[i].price,stock.currency):'—'}</td><td>{stock.orderBook.bids[i]?fmt(stock.orderBook.bids[i].quantity):'—'}</td><td>{stock.orderBook.asks[i]?'卖'+(i+1):'—'}</td><td>{stock.orderBook.asks[i]?money(stock.orderBook.asks[i].price,stock.currency):'—'}</td><td>{stock.orderBook.asks[i]?fmt(stock.orderBook.asks[i].quantity):'—'}</td></tr>)}</tbody></table></div><span className="muted small">模拟撮合按可见档位逐档消耗；未覆盖隐藏订单、其他场所流动性和真实交易所队列。</span></div>:<div className="empty-state compact">尚无可核实的实时五档盘口。当前价格为公开行情快照，不代表可立即成交的买卖价格；未取得盘口时不模拟滑点或部分成交。</div>}<div className="chart-period"><button className={chartPeriod==='分时'?'active':''} onClick={()=>setChartPeriod('分时')}>分时</button><button className={chartPeriod==='日K'?'active':''} onClick={()=>setChartPeriod('日K')}>日K</button><span className="muted small">{selectedSeries.length?(chartPeriod==='分时'?(stock.intradaySource||'公开分时数据'):(stock.historySource||'公开历史K线')):'等待行情源返回数据'}</span></div>{selectedSeries.length?<div className="price-chart"><ResponsiveContainer width="100%" height="100%"><AreaChart data={selectedSeries}><defs><linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#2878d0" stopOpacity={0.2}/><stop offset="95%" stopColor="#2878d0" stopOpacity={0}/></linearGradient></defs><CartesianGrid strokeDasharray="3 3" stroke="#edf0f3"/><XAxis dataKey="t" tick={{fontSize:10,fill:'#929aa5'}} interval="preserveStartEnd"/><YAxis domain={['dataMin','dataMax']} tick={{fontSize:10,fill:'#929aa5'}} width={54}/><Tooltip formatter={v=>money(v,stock.currency)}/><Area type="monotone" dataKey="v" stroke="#2878d0" fill="url(#priceFill)" strokeWidth={2} isAnimationActive={false}/></AreaChart></ResponsiveContainer></div>:quoteCandle?<div className="price-chart quote-candle-chart"><svg viewBox="0 0 600 180" role="img" aria-label="当日开盘、最高、最低和最新价格区间"><line x1="300" y1={quoteCandle.yHigh} x2="300" y2={quoteCandle.yLow} stroke={quoteCandle.up?'#c84b4b':'#23856d'} strokeWidth="3"/><line x1="245" y1={quoteCandle.yOpen} x2="300" y2={quoteCandle.yOpen} stroke="#64748b" strokeWidth="3"/><line x1="300" y1={quoteCandle.yClose} x2="355" y2={quoteCandle.yClose} stroke={quoteCandle.up?'#c84b4b':'#23856d'} strokeWidth="3"/><text x="30" y="24" fill="#64748b" fontSize="13">最高 {money(quoteCandle.high,stock.currency)}</text><text x="30" y="164" fill="#64748b" fontSize="13">最低 {money(quoteCandle.low,stock.currency)}</text><text x="390" y={Math.max(24,Math.min(154,quoteCandle.yOpen+4))} fill="#64748b" fontSize="13">开盘 {money(quoteCandle.open,stock.currency)}</text><text x="390" y={Math.max(24,Math.min(154,quoteCandle.yClose+4))} fill={quoteCandle.up?'#c84b4b':'#23856d'} fontSize="13">最新 {money(quoteCandle.close,stock.currency)}</text></svg><span className="muted small">当日 OHLC 价格区间 · 仅一根日内价格柱，不代表历史走势</span></div>:<div className="empty-state compact">缺少历史价格及当日 OHLC 数据，暂时无法绘图。</div>}<div className="detail-meta"><div><span>市场</span><b>{stock.market}</b></div><div><span>行业</span><b>{stock.sector}</b></div><div><span>交易单位</span><b>{tradeProfile.lotVerified?tradeProfile.lotSize+' 股':'未核实'}</b></div><div><span>计价货币</span><b>{stock.currency}</b></div></div><p className="stock-desc">{stock.desc}</p><div className="trade-actions"><button className="btn buy-btn" data-guide="buy-action" onClick={()=>openTrade('买入',stock)}>买入</button><button className="btn sell-btn" onClick={()=>openTrade('卖出',stock)}>卖出</button></div></section></div>}
        {tab==='我的持仓'&&<section className="panel"><div className="panel-head"><div><h2>持仓明细</h2><span className="muted small">行情未更新时，价格与盈亏沿用上次报价记录</span></div><button className="btn secondary" onClick={()=>setTab('行情中心')}>查找证券</button></div>{account.positions.length?<div className="table-wrap"><table><thead><tr><th>证券</th><th>市场</th><th>持仓数量</th><th>可卖数量</th><th>成本价</th><th>最新/上次价</th><th>估值市值</th><th>浮动盈亏（人民币）</th><th>操作</th></tr></thead><tbody>{account.positions.map(p=>{const s=stocks.find(x=>x.id===(p.securityId||p.symbol))||(!p.securityId?stocks.find(x=>x.symbol===p.symbol):null);const positionStock=s||p;const hasCurrentQuote=hasUsableSnapshotQuote(positionStock)||hasUsableLiveQuote(positionStock);const valuationPrice=hasCurrentQuote?positionStock.price:p.last;const sellable=getSellableQuantity(p,positionStock,new Date());const gain=getPositionUnrealizedPnlCNY(p,FX[p.currency]);return <tr key={p.securityId||p.symbol}><td><b>{p.name}</b><span className="muted small block">{p.displaySymbol||p.symbol} · {p.securityId||'旧持仓待识别'}</span></td><td><MarketPill name={p.market}/></td><td>{fmt(p.qty)}</td><td>{fmt(sellable)}</td><td>{money(p.avg,p.currency)}</td><td>{hasCurrentQuote?money(valuationPrice,p.currency):'上次 '+money(valuationPrice,p.currency)}</td><td>{money(valuationPrice*p.qty,p.currency)}</td><td className={changeColor(gain)}>{money(gain,'CNY')}</td><td><button className="text-btn" onClick={()=>openTrade('卖出',positionStock)}>卖出</button></td></tr>})}</tbody></table></div>:<div className="empty-state"><BriefcaseBusiness size={28}/><b>暂无持仓</b><span>前往行情中心选择证券，使用虚拟资金进行第一笔模拟交易。</span><button className="btn primary" onClick={()=>setTab('行情中心')}>浏览股票</button></div>}</section>}
        {tab==='交易记录'&&<section className="panel"><div className="panel-head"><div><h2>委托与成交记录</h2><span className="muted small">所有模拟交易均保存在本设备浏览器</span></div><button className="btn secondary" onClick={exportTrades}><History size={15}/>导出 CSV</button></div>{account.trades.length?<div className="table-wrap"><table><thead><tr><th>时间</th><th>方向</th><th>证券</th><th>数量</th><th>成交价</th><th>费用</th><th>状态</th></tr></thead><tbody>{account.trades.map(t=><tr key={t.id}><td>{new Date(t.time).toLocaleString()}</td><td><span className={t.side==='买入'?'positive':'negative'}>{t.side}</span></td><td><b>{t.name}</b><span className="muted small block">{t.displaySymbol||t.symbol} · {t.securityId||'旧记录待识别'}</span></td><td>{fmt(t.qty)}</td><td>{money(t.price,t.currency)}</td><td><b>{money(t.fee,t.currency)}</b>{t.feeBreakdown&&<span className="muted small block">{[['brokerage','佣金'],['sfcLevy','SFC'],['afrcLevy','AFRC'],['exchangeTrading','交易费'],['hksccSettlement','HKSCC结算'],['secSection31','SEC 31'],['finraTaf','FINRA TAF'],['transfer','过户费'],['stampDuty','印花税']].filter(([key])=>Number(t.feeBreakdown[key])>0).map(([key,label])=>label+' '+money(t.feeBreakdown[key],t.currency)).join(' · ')}</span>}{t.executionMode&&<span className="muted small block">{t.executionMode}{t.slippageBps!=null?' · 相对盘口中间价滑点 '+Number(t.slippageBps).toFixed(2)+' bp':''}{t.unfilledQty>0?' · 未成交 '+fmt(t.unfilledQty)+' 股':''}</span>}</td><td><span className="status-tag">{t.status}</span></td></tr>)}</tbody></table></div>:<div className="empty-state"><History size={28}/><b>还没有交易记录</b><span>模拟买入或卖出后，成交记录会显示在这里。</span></div>}{(account.orders||[]).length>0&&<div className="pending-orders"><div className="panel-head"><h2>等待触发的限价委托</h2><span className="muted small">委托证券获得新报价与逐笔成交时检查；无有效盘口或成交记录时保持未成交</span></div><div className="table-wrap"><table><thead><tr><th>委托时间</th><th>方向</th><th>证券</th><th>数量</th><th>限价</th><th>状态</th><th>操作</th></tr></thead><tbody>{account.orders.map(o=><tr key={o.id}><td>{new Date(o.time).toLocaleString()}</td><td>{o.side}</td><td><b>{o.name}</b><span className="muted small block">{o.displaySymbol||o.symbol} · {o.securityId||'旧委托待识别'}</span></td><td>{fmt(o.qty)}</td><td>{money(o.limitPrice,o.currency)}{o.queueAhead!=null&&<span className="muted small block">前方可见队列约 {fmt(o.queueAhead)} 股</span>}</td><td><span className="status-tag">{o.status}</span></td><td><button className="text-btn" onClick={()=>cancelOrder(o.id)}>撤单</button></td></tr>)}</tbody></table></div></div>}</section>}
        {tab==='投资分析'&&<><section className="stats-grid"><Stat label="账户净资产" value={fmtMoney(total)}/><Stat label="累计盈亏" value={cumulativeProfit==null?'—':fmtMoney(cumulativeProfit)} good={cumulativeProfit==null?undefined:cumulativeProfit>=0}/><Stat label="持仓浮动盈亏" value={fmtMoney(pnl)} good={pnl>=0}/><Stat label="交易次数" value={String(account.trades.length)} sub="包含买入与卖出"/><Stat label="资金流调整年化收益" value={moneyWeightedReturn?pct(moneyWeightedReturn.annualizedReturn*100):"—"} sub={moneyWeightedReturn?"已计入入金、出金及当前净资产":"汇率或账户时间数据不足，暂无法计算"}/></section><div className="dashboard-grid"><section className="panel"><div className="panel-head"><h2>资产构成</h2><span className="muted small">人民币折算</span></div><div className="analysis-bars">{[{n:'可用现金',v:availableCashValue},{n:'委托冻结资金',v:reservedCashValue},{n:'待交收资金',v:pendingCashValue},{n:'证券持仓',v:positionsValue}].map(x=><div key={x.n}><div className="bar-label"><span>{x.n}</span><b>{fmtMoney(x.v)}</b></div><div className="bar-track"><i style={{width:(total?x.v/total*100:0)+'%'}}/></div></div>)}</div></section><section className="panel"><div className="panel-head"><h2>市场敞口</h2></div>{['A股','港股','美股'].map(m=>{const v=account.positions.filter(p=>p.market===m).reduce((s,p)=>s+p.qty*p.last*FX[p.currency],0);return <div className="index-row" key={m}><b>{m}</b><strong>{fmtMoney(v)}</strong><span className="muted">{total?pct(v/total*100):'0.00%'}</span></div>})}</section></div><section className="panel"><div className="panel-head"><h2>持仓贡献</h2></div>{account.positions.length?<div className="table-wrap"><table><thead><tr><th>证券</th><th>数量</th><th>成本金额</th><th>当前市值</th><th>浮动盈亏（人民币折算）</th></tr></thead><tbody>{account.positions.map(p=><tr key={p.symbol}><td>{p.name} <span className="muted small">{p.displaySymbol||p.symbol}</span></td><td>{p.qty}</td><td>{money(p.avg*p.qty,p.currency)}</td><td>{money(p.last*p.qty,p.currency)}</td><td className={changeColor(getPositionUnrealizedPnlCNY(p,FX[p.currency]))}>{money(getPositionUnrealizedPnlCNY(p,FX[p.currency]),'CNY')}</td></tr>)}</tbody></table></div>:<div className="empty-state compact">建立持仓后，这里将显示收益贡献。</div>}</section><section className="panel"><div className="panel-head"><h2>外部资金与公司行动流水</h2><span className="muted small">入金/出金用于收益核算；公司行动按已核对公告登记</span></div>{(account.externalCashFlows||[]).length>0&&<div className="table-wrap"><table><thead><tr><th>时间</th><th>类型</th><th>金额</th><th>人民币折算</th><th>备注</th></tr></thead><tbody>{account.externalCashFlows.map(flow=><tr key={flow.id}><td>{new Date(flow.time).toLocaleString()}</td><td>{flow.type}</td><td>{money(flow.amount,flow.currency)}</td><td>{money(flow.amountCNY,'CNY')}</td><td>{flow.note||'外部资金流'}</td></tr>)}</tbody></table></div>}{(account.corporateActionHistory||[]).length>0&&<div className="table-wrap"><table><thead><tr><th>生效日期</th><th>证券</th><th>公司行动</th><th>入账结果</th><th>来源</th></tr></thead><tbody>{account.corporateActionHistory.map(action=><tr key={action.id}><td>{action.effectiveDate}</td><td>{action.securityId}</td><td>{action.type==='cash_dividend'?'现金分红':action.type==='stock_dividend'?'送股':'拆股'}</td><td>{action.type==='cash_dividend'?money(action.amount,action.currency):'新持仓 '+fmt(action.newQuantity)}</td><td><a href={action.sourceUrl} target="_blank" rel="noreferrer">公告来源</a></td></tr>)}</tbody></table></div>}{!(account.externalCashFlows||[]).length&&!(account.corporateActionHistory||[]).length&&<div className="empty-state compact">尚无外部资金或公司行动记录；可在账户设置中登记。</div>}</section></>}
        {tab==='新手课堂'&&<><div className="learn-hero"><div><div className="eyebrow">INVESTING BASICS</div><h2>先理解规则，再开始交易。</h2><p>模拟交易用于熟悉市场机制，不代表真实交易结果，也不能消除投资风险。</p><div className="guided-hero-actions"><button className="btn primary" onClick={openGuidedTutorial}><GraduationCap size={16}/>{guidedComplete?'重新进行新手训练':'开始新手训练'}</button><span className="small muted">约 8 分钟 · 互动演练 · 不修改正式账户</span></div></div><div className="learn-hero-icon"><BookOpen size={42}/></div></div><div className="lesson-grid">{[{id:'stock',n:'股票是什么？',d:'股票代表公司所有权的一部分。买入股票后，你持有相应数量的股份，价格会随市场供求和公司经营预期波动。',tag:'基础概念'},{id:'order',n:'市价单与限价单',d:'市价单希望尽快按可获得的市场价格成交，但成交价可能变化。限价单指定最高买入价或最低卖出价，但不保证成交。',tag:'交易机制'},{id:'risk',n:'为什么会亏损？',d:'股价可能下跌，汇率也会改变跨市场资产的人民币价值。集中持仓、杠杆、流动性不足和情绪化交易都会放大风险。',tag:'风险管理'},{id:'currency',n:'三个市场的货币',d:'A 股通常以人民币计价，港股以港币计价，美股以美元计价。跨市场投资需要理解换汇成本和汇率波动。',tag:'跨市场投资'},{id:'lot',n:'什么是交易单位？',d:'A 股普通股票通常以 100 股为一手；港股每只证券的买卖单位可能不同；美股通常按股交易，部分券商支持碎股。具体规则以市场及产品为准。',tag:'市场规则'},{id:'portfolio',n:'什么是分散投资？',d:'把资金分配到不同公司、行业和市场，可以降低单一资产对组合的影响，但不能保证盈利，也不能消除系统性风险。',tag:'组合管理'},{id:'fees',n:'买卖股票要付哪些费用？',d:'交易可能产生券商佣金、交易所规费、印花税及结算费用。系统按 2026 年公开费率估算港股 HKSCC 结算费及美股 SEC Section 31；FINRA TAF 按 2026 年第四季度暂停安排计算。券商是否转嫁、最低收费和取整方式不同，结果仍不是实际费用账单。',tag:'交易成本'},{id:'settlement',n:'成交后资金何时可用？',d:'成交、证券交收、资金可再次投资和资金可提取是不同概念。A 股普通股票通常不能在买入当日卖出；不同市场和产品的交收规则不同。本系统尚未完整模拟交收周期。',tag:'交收制度'},{id:'index-etf',n:'指数与 ETF 有什么区别？',d:'指数是衡量一组证券表现的指标，本身不能直接买卖；ETF 是基金产品，通常在交易所交易。ETF 的投资范围、费用、交易单位和日内回转规则需要逐只核实。',tag:'证券类型'},{id:'cost',n:'持仓成本和浮动盈亏怎么看？',d:'持仓成本用于衡量当前价格相对买入成本的变化；卖出后形成已实现盈亏。账户总资产还会受现金、手续费和汇率变化影响，因此不等于持仓浮动盈亏。',tag:'账户分析'},{id:'quotes',n:'行情数字和走势图可信吗？',d:'必须查看报价来源、行情时间和延迟状态。本系统的第三方报价可能延迟，内置示例价格和示意曲线不是实际行情或历史 K 线，不能据此判断真实市场走势。',tag:'数据识读'}].map((l,i)=><article className="lesson-card" key={l.id}><div className="lesson-top"><span className="lesson-number">0{i+1}</span><span className="lesson-tag">{l.tag}</span></div><h3>{l.n}</h3><p>{l.d}</p><button className={'lesson-check '+(learned.includes(l.id)?'done':'')} onClick={()=>setLearned(a=>a.includes(l.id)?a.filter(x=>x!==l.id):[...a,l.id])}>{learned.includes(l.id)?'已完成学习':'标记为已学'}</button></article>)}</div><section className="panel rule-panel"><div className="panel-head"><h2>三个市场的关键差异</h2><span className="muted small">概览，非完整交易所规则</span></div><div className="table-wrap"><table><thead><tr><th>市场</th><th>常见计价货币</th><th>交易时段（当地时间）</th><th>需要特别注意</th></tr></thead><tbody><tr><td><MarketPill name="A股"/></td><td>CNY</td><td>09:30–11:30、13:00–15:00</td><td>涨跌幅限制、整手、T+1 等规则视证券类别而异</td></tr><tr><td><MarketPill name="港股"/></td><td>HKD</td><td>09:30–12:00、13:00–16:00</td><td>每只证券买卖单位不同，结算与费用结构不同</td></tr><tr><td><MarketPill name="美股"/></td><td>USD</td><td>美东 09:30–16:00</td><td>夏令时、冬令时、盘前盘后及碎股规则</td></tr></tbody></table></div></section></>}
        <footer className="page-footer"><span>PaperTrade · 个人模拟投资学习工具</span><span>不构成投资建议 · 行情来自本地快照；不保证实时；未取得报价的证券不显示虚假价格</span></footer>
      </main>
    </div>

    {guidedOpen&&<div className="guided-backdrop" role="dialog" aria-label="界面操作引导"><section className="guided-window"><header className="guided-header"><div><span className="eyebrow">PAPERTRADE · FIRST MISSION</span><h2>新手训练营</h2></div><button className="icon-btn" onClick={()=>setGuidedOpen(false)}><X/></button></header><div className="guided-progress"><div className="guided-progress-track"><i style={{width:((guidedStep+1)/10*100)+'%'}}/></div><b>{guidedStep+1} / 10</b></div><div className="guided-body"><aside className="guided-steps">{['认识账户','选择市场','寻找证券与读行情','模拟买入','查看持仓','模拟卖出','账户页面','委托与撤单','安全检查','训练完成'].map((v,i)=><div key={v} className={'guided-step '+(i===guidedStep?'active':i<guidedStep?'passed':'')}><span>{i<guidedStep?'✓':String(i+1).padStart(2,'0')}</span>{v}</div>)}</aside><main className="guided-content">
{guidedStep===0&&<><span className="guided-kicker">MISSION 01 · START</span><h3>欢迎来到模拟交易训练营</h3><p>这个网站让你用虚拟资金练习股票买卖。它不连接真实券商，不会动用真实资金。你可以研究 A 股、港股和美股，搜索证券、观察行情、建立持仓、管理委托并复盘交易。</p><div className="guided-info-grid"><div><b>三地市场</b><span>A 股 · 港股 · 美股</span></div><div><b>模拟账本</b><span>现金 · 持仓 · 委托 · 成交</span></div><div><b>本地保存</b><span>数据保存在当前浏览器</span></div></div><div className="guided-note">下面的买卖练习使用虚构证券和独立教学账本，不会改动你的正式账户。</div></>}
{guidedStep===1&&<><span className="guided-kicker">MISSION 02 · MARKETS</span><h3>选择一个市场，认识三种货币</h3><p>不同市场的交易时间、计价货币、交易单位和结算规则不同。选一个作为本次演练背景。</p><div className="guided-market-picks">{[{n:'A股',c:'人民币 CNY',d:'普通股票通常有整手与 T+1 规则'},{n:'港股',c:'港币 HKD',d:'逐证券核对买卖单位与 VCM 状态'},{n:'美股',c:'美元 USD',d:'注意美东交易时段、LULD 与汇率'}].map(m=><button key={m.n} className={guidedMarket===m.n?'selected':''} onClick={()=>setGuidedMarket(m.n)}><b>{m.n}</b><span>{m.c}</span><small>{m.d}</small></button>)}</div></>}
{guidedStep===2&&<><span className="guided-kicker">MISSION 03 · SEARCH</span><h3>如何找到一只股票？</h3><p>网站顶部搜索框可以按公司名称或证券代码查找。进入“行情中心”后，还可以按市场、证券类型、行业和上市状态筛选。点击列表中的证券，右侧会出现详情。</p><div className="guided-security"><div><span className="market-pill us">{guidedMarket}</span><h4>Orbit Labs <small>（虚构教学证券）</small></h4><span className="muted small">ORBT · DEMO:ORBT</span></div><div className="guided-demo-price"><b>$25.00</b><span>教学假设价格</span></div></div><div className="guided-quote-card"><div className="guided-quote-title">一条报价必须看清四件事</div><div><span>市场</span><b>{guidedMarket} · {guidedMarket==='A股'?'CNY':guidedMarket==='港股'?'HKD':'USD'}</b></div><div><span>数据来源</span><b>行情提供方名称（不是交易所背书）</b></div><div><span>行情源时间</span><b>提供方给出的报价时间</b></div><div><span>本地采集时间</span><b>系统实际取得这条报价的时间</b></div><div className="guided-quote-rule"><b>有效期：60 分钟</b><span>超过 60 分钟、缺少行情源时间戳，或来源时间晚于采集时间，均不可成交。采集时间更新不等于旧行情变新。</span></div></div><div className="guided-note">在真实证券详情里，先确认市场、来源、行情源时间、采集时间和状态。显示“过期 / 缺失 / 暂不支持”时，不要下单。</div></>}
{guidedStep===3&&<><span className="guided-kicker">MISSION 04 · BUY</span><h3>完成第一笔模拟买入</h3><p>真实下单时要核对证券、方向、订单类型、数量、预计金额和费用。现在调整教学买入数量，观察扣款如何变化。</p><div className="guided-ticket"><div className="guided-ticket-head"><b>买入 · ORBT</b><span>教学价格 $25.00</span></div><label>买入数量 <strong>{gQty} 股</strong></label><input type="range" min="1" max="50" value={gQty} onChange={e=>setGuidedQty(Number(e.target.value))}/><div className="guided-ticket-line"><span>证券金额</span><b>{money(gQty*25,'USD')}</b></div><div className="guided-ticket-line"><span>教学费用</span><b>$1.00</b></div><div className="guided-ticket-line emphasis"><span>买入扣款</span><b>{money(gBuy,'USD')}</b></div><div className="guided-note">这是独立的教学沙盒。调整数量只改变本页演示金额，不会提交真实委托，也不会修改正式账户。</div></div></>}
{guidedStep===4&&<><span className="guided-kicker">MISSION 05 · POSITION</span><h3>买入之后，现金和持仓怎样变化？</h3><div className="guided-ledger"><div><span>买入前现金</span><b>$1,000.00</b></div><div><span>买入扣款（含费用）</span><b>{money(gBuy,'USD')}</b></div><div><span>买入后现金</span><b>{money(gAfterBuy,'USD')}</b></div><div><span>持仓数量</span><b>{gQty} 股</b></div><div><span>教学估值</span><b>{money(gQty*25,'USD')}</b></div><div className="emphasis"><span>扣除教学费用后的账户合计</span><b>{money(gAfterBuy+gQty*25,'USD')}</b></div></div><p>“可用现金”可能小于现金总额，因为未成交委托会冻结资金。持仓浮动盈亏则比较当前估值与持仓成本，并不等于已经落袋的利润。</p></>}
{guidedStep===5&&<><span className="guided-kicker">MISSION 06 · SELL</span><h3>卖出部分持仓</h3><p>卖出会减少持仓，并把扣除模拟费用后的净收入记入现金或待交收资金。以下演示卖出最多 4 股。</p><div className="guided-ledger"><div><span>卖出数量</span><b>{gSellQty} 股</b></div><div><span>教学成交价</span><b>$27.00</b></div><div><span>卖出毛额</span><b>{money(gSellQty*27,'USD')}</b></div><div><span>教学费用</span><b>$1.08</b></div><div><span>卖出净收入（扣费后）</span><b>{money(gSell,'USD')}</b></div><div className="emphasis"><span>剩余持仓</span><b>{gQty-gSellQty} 股</b></div><div><span>卖出后现金</span><b>{money(gAfterSell,'USD')}</b></div></div><div className="guided-note">不同市场的卖出资金交收时间不同。成交记录会保留买卖方向、数量、价格、费用和状态；撤销未成交委托会释放剩余冻结资金。</div></>}
{guidedStep===6&&<><span className="guided-kicker">MISSION 07 · WORKSPACE</span><h3>网站每个页面分别做什么？</h3><div className="guided-nav-map">{[{n:'总览',d:'看账户总资产、现金、持仓和市场摘要'},{n:'行情中心',d:'搜索证券、筛选市场、查看报价详情'},{n:'自选股',d:'保存想持续观察的证券'},{n:'我的持仓',d:'看数量、成本、可卖数量和浮动盈亏'},{n:'交易记录',d:'查委托、成交、费用与撤单'},{n:'投资分析',d:'看资产构成、市场敞口和收益'},{n:'新手课堂',d:'回顾概念、规则和风险'}].map(v=><div key={v.n}><b>{v.n}</b><span>{v.d}</span></div>)}</div><div className="guided-note">账户设置里可以入金/出金、模拟换汇、调整佣金参数和导出备份。账户只保存在当前浏览器；建议定期导出 JSON 文件。</div></>}
{guidedStep===8&&<><span className="guided-kicker">FINAL CHECK · SAFETY</span><h3>最后一道检查：行情过期时怎么办？</h3><p>行情中心显示某只股票有价格，但状态明确标记为“过期快照，不可交易”。你应该怎么做？</p><div className="guided-quiz">{[{v:'a',t:'继续按屏幕上的旧价格买入'},{v:'b',t:'停止下单，等待有效快照并核对报价来源与时间'},{v:'c',t:'把旧报价当作实时行情'}].map(v=><button key={v.v} className={guidedQuiz===v.v?'chosen':''} onClick={()=>setGuidedQuiz(v.v)}>{v.t}</button>)}</div>{guidedQuiz==='b'?<div className="guided-correct">正确。没有可信的有效报价，就没有可靠的模拟成交依据。</div>:guidedQuiz&&<div className="guided-incorrect">不正确。模拟交易也必须使用可信报价，不能用旧价格制造虚假成交。</div>}<div className="guided-note">模拟器能帮助你理解交易流程和账本，不会预测未来收益，也不能完全复现真实市场的流动性、滑点和交易心理。</div></>}
{guidedStep===7&&<><span className="guided-kicker">MISSION 08 · ORDER LIFECYCLE</span><h3>委托不等于成交：试着改变订单状态</h3><p>限价单可能暂时没有对手盘，因此留在未成交委托中。符合盘口和成交队列条件时，系统可能模拟全部或部分成交；撤单则结束未成交部分，并释放对应冻结资金。</p><div className="guided-order-tabs">{[{v:'pending',t:'未成交挂单'},{v:'partial',t:'部分成交'},{v:'cancelled',t:'撤单完成'}].map(x=><button key={x.v} className={guidedOrderState===x.v?'selected':''} onClick={()=>setGuidedOrderState(x.v)}>{x.t}</button>)}</div><div className="guided-order-demo"><div className="guided-order-head"><b>ORBT · 买入限价单</b><span className={'guided-order-status '+guidedOrderState}>{guidedOrderState==='pending'?'等待成交':guidedOrderState==='partial'?'部分成交':'已撤销'}</span></div>{guidedOrderState==='pending'?<><div><span>委托数量</span><b>10 股</b></div><div><span>已成交</span><b>0 股</b></div><div><span>冻结资金（示意）</span><b>$251.00</b></div><p>价格没有达到你的限价，订单继续等待。你可以在“交易记录”里查看未成交委托。</p></>:guidedOrderState==='partial'?<><div><span>原委托数量</span><b>10 股</b></div><div><span>已成交</span><b>4 股</b></div><div><span>剩余委托</span><b>6 股</b></div><div><span>账本处理</span><b>已成交 4 股入账；剩余部分继续冻结</b></div><p>部分成交不是“全部买入”。检查已成交数量和剩余数量，不能把两者混为一谈。</p></>:<><div><span>已成交</span><b>0 股</b></div><div><span>撤销数量</span><b>10 股</b></div><div><span>冻结资金</span><b>$0.00（已释放）</b></div><p>撤单只取消尚未成交的部分；已经成交的部分不会被撤销，需要另行卖出。</p></>}</div><div className="guided-note">这里是订单状态教学演示，不会提交订单。网站的真实委托与成交记录以“交易记录”页面和账户账本为准。</div></>}
{guidedStep===9&&<><span className="guided-kicker">MISSION COMPLETE</span><h3>新手训练完成</h3><p>你已经走过选择市场、搜索证券、检查行情、买入、查看持仓、卖出和复盘账户的基本流程。</p><div className="guided-complete-card"><b>训练完成 · +100 XP</b><span>学习进度已记录；正式账户现金、持仓和交易记录没有变化。</span></div><div className="guided-note">真正开始操作前，先在行情中心确认报价有效、交易资格与交易单位已核验。系统拒绝交易时，不要绕过限制。</div></>}
</main></div><footer className="guided-footer"><span>教学沙盒 · 不写入正式账户</span><div>{guidedStep>0&&guidedStep<9&&<button className="btn secondary" onClick={()=>setGuidedStep(s=>Math.max(0,s-1))}>上一步</button>}{guidedStep===8?<button className="btn primary" disabled={guidedQuiz!=='b'} onClick={()=>setGuidedStep(9)}>完成安全检查</button>:guidedStep===9?<button className="btn primary" onClick={finishGuidedTutorial}>结束训练</button>:guidedStep===3?<button className="btn primary" onClick={()=>setGuidedStep(4)}>模拟买入并查看账本</button>:guidedStep===5?<button className="btn primary" onClick={()=>setGuidedStep(6)}>模拟卖出并继续</button>:<button className="btn primary" onClick={()=>setGuidedStep(s=>Math.min(9,s+1))}>继续 →</button>}</div></footer></section></div>}
    {modal==='trade'&&<div className="modal-backdrop" onClick={()=>setModal('')}><div className="modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><div><span className="muted small">模拟证券委托</span><h2>{tradeSide} {stock.name}</h2></div><button className="icon-btn" onClick={()=>setModal('')}><X/></button></div><div className="trade-stock-line"><MarketPill name={stock.market}/><span>{stock.symbol}</span><b>{money(stock.price,stock.currency)}</b><span className={changeColor(stock.change)}>{pct(stock.change)}</span></div><div className="rule-summary"><span>类别：{tradeProfile.instrumentType}</span><span>{stock.market==='A股'?(tradeProfile.instrumentType==='B_SHARE'?'T+1 可卖 · T+3 交收':tradeProfile.sameDayRoundTrip?'允许当日回转':'T+1 可卖') : stock.market==='港股'?'T+2 交收 · 可当日卖出':'T+1 交收 · 可当日卖出'}</span><span>可卖数量：{tradeSellableQty} 股</span><span>时段：{tradeSession.label}</span><span>盘口：{stock.orderBook?(stock.orderBook.depthComplete?'双边五档':'买 '+(stock.orderBook.levelCount?.bids??stock.orderBook.bids?.length??0)+' 档 / 卖 '+(stock.orderBook.levelCount?.asks??stock.orderBook.asks?.length??0)+' 档'):'无有效盘口'}</span>{tradePosition?.legacyUntrackedQty>0&&<span>旧持仓日期未记录，按已交收持仓兼容处理</span>}</div><div className="form-row"><label>委托方向</label><div className="segmented"><button className={tradeSide==='买入'?'buy-selected':''} onClick={()=>setTradeSide('买入')}>买入</button><button className={tradeSide==='卖出'?'sell-selected':''} onClick={()=>setTradeSide('卖出')}>卖出</button></div></div><div className="form-row"><label>订单类型</label><select value={orderType} onChange={e=>setOrderType(e.target.value)}>{['港股','美股'].includes(stock.market)?<option>限价单</option>:<><option>市价单</option><option>限价单</option></>}</select></div>{orderType==='限价单'&&<div className="form-row"><label>委托价格（{stock.currency}）</label><input type="number" min="0" step="0.01" value={limitPrice} onChange={e=>setLimitPrice(e.target.value)}/></div>}<div className="form-row"><label>委托数量（股）</label><input type="number" min="1" value={quantity} onChange={e=>setQuantity(e.target.value)}/><span className="muted small">交易单位：{tradeProfile.lotVerified?tradeProfile.lotSize+' 股':'未核实'}</span></div><div className="order-estimate"><div><span>预计成交金额</span><b>{money((Number(quantity)||0)*(orderType==='限价单'?Number(limitPrice)||0:stock.price),stock.currency)}</b></div><div><span>预计费用（含佣金与适用规费/税费）</span><b>{money(calculateTradeFees({stock:{...stock,securityType:tradeProfile.instrumentType},side:tradeSide,notional:(Number(quantity)||0)*(orderType==='限价单'?Number(limitPrice)||0:stock.price),settings:account.feeSettings,tradeDate:new Date()}).total,stock.currency)}</b></div></div><div className="risk-hint"><ShieldCheck size={16}/><span>这是虚拟交易。港股和美股采用简化限价模式：按有效公开报价模拟，不使用五档盘口，也不模拟实时 VCM/LULD 动态风控；A 股仍按原有盘口和交易规则处理。委托可能不会成交。</span></div><button className={'btn submit-trade '+(tradeSide==='买入'?'buy-btn':'sell-btn')} onClick={executeTrade}>确认{tradeSide}</button></div></div>}
    {modal==='cashflow'&&<div className="modal-backdrop" onClick={()=>setModal('')}><div className="modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><div><span className="muted small">账户资金账本</span><h2>{cashFlowType}</h2></div><button className="icon-btn" onClick={()=>setModal('')}>×</button></div><div className="form-row"><label>资金方向</label><select value={cashFlowType} onChange={e=>setCashFlowType(e.target.value)}><option>入金</option><option>出金</option></select></div><div className="form-row"><label>币种</label><select value={cashFlowCurrency} onChange={e=>setCashFlowCurrency(e.target.value)}>{['CNY','HKD','USD'].map(currency=><option key={currency}>{currency}</option>)}</select></div><div className="form-row"><label>金额</label><input type="number" min="0" step="0.01" value={cashFlowAmount} onChange={e=>setCashFlowAmount(e.target.value)}/><span className="muted small">可用余额：{money(Math.max(0,(account.cash[cashFlowCurrency]||0)-(account.reservedCash?.[cashFlowCurrency]||0)),cashFlowCurrency)}</span></div><div className="risk-hint"><ShieldCheck size={16}/><span>资金流水只改变模拟现金，不会伪装成证券交易。外币流水按录入时的有效参考汇率折算并保留原币金额。</span></div><button className="btn primary submit-trade" onClick={submitCashFlow}>确认{cashFlowType}</button></div></div>}
    {modal==='exchange'&&<ExchangeModal account={account} setAccount={setAccount} fxRates={FX} fxData={fxData} onClose={()=>setModal('')} flash={flash}/>}
    {modal==='settings'&&<div className="modal-backdrop" onClick={()=>setModal('')}><div className="modal settings-modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><h2>账户设置</h2><button className="icon-btn" onClick={()=>setModal('')}><X/></button></div><div className="setting-item"><div><b>虚拟初始本金</b><span className="muted small">当前初始基准：{fmtMoney(account.initialBase)}</span></div><button className="btn secondary" onClick={()=>{const v=window.prompt('输入新的人民币初始本金',String(account.initialBase));const next=Number(v);if(v!==null&&Number.isFinite(next)&&next>0){const delta=next-account.initialBase;if(account.trades.length||account.externalCashFlows?.length||account.positions.length||account.orders.length){flash('账户开始交易后不能修改初始本金；请使用入金/出金记录外部资金变动。');return;}if(account.cash.CNY+delta<0){flash('减少本金的金额不能超过当前人民币现金余额。');return;}setAccount(a=>({...a,initialBase:next,cash:{...a.cash,CNY:a.cash.CNY+delta}}));flash('初始本金已调整，人民币现金同步调整。');}}}>调整本金</button></div><div className="setting-item"><div><b>外部资金流水</b><span className="muted small">入金和出金会独立记录，并用于资金流调整收益计算</span></div><div className="backup-actions"><button className="btn secondary" onClick={()=>openCashFlow('入金')}>入金</button><button className="btn secondary" onClick={()=>openCashFlow('出金')}>出金</button></div></div><div className="setting-item"><div><b>公司行动登记</b><span className="muted small">根据已核对的交易所/发行人公告，登记拆股、送股和现金分红</span></div><button className="btn secondary" onClick={registerCorporateAction}>登记公司行动</button></div><div className="setting-item"><div><b>模拟券商佣金</b><span className="muted small">佣金并非交易所统一费率；当前参数是可编辑的模拟假设</span></div><div className="backup-actions">{['CNY','HKD','USD'].map(c=><button key={c} className="btn secondary" onClick={()=>{const current=account.feeSettings[c];const rate=window.prompt(c+' 佣金费率（百分比，例如 0.025 表示 0.025%）',String(current.rate*100));if(rate===null)return;const min=window.prompt(c+' 单笔最低佣金（'+c+'）',String(current.min));if(min===null)return;const r=Number(rate),m=Number(min);if(!Number.isFinite(r)||r<0||!Number.isFinite(m)||m<0){flash('费率和最低佣金必须是非负数字。');return;}setAccount(a=>({...a,feeSettings:{...a.feeSettings,[c]:{rate:r/100,min:m}}}));flash(c+' 模拟佣金参数已更新。');}}>{c} 参数</button>)}</div></div><div className="setting-item"><div><b>汇率数据</b><span className="muted small">{fxData.source||'示例数据'} · {fxData.date||'无数据日期'} · {fxData.status==='reference'?'参考汇率已更新':fxData.status==='stale'?'使用缓存/旧汇率':'示例汇率'}</span></div><button className="btn secondary" onClick={async()=>{try{const result=await fetchReferenceRates();setFxData(result);try{localStorage.setItem('papertrade-fx-v1',JSON.stringify(result));}catch{}flash('参考汇率已更新。');}catch(e){flash('汇率更新失败：'+(e.message||'未知错误'));}}}>刷新汇率</button></div><div className="setting-item"><div><b>导出交易记录</b><span className="muted small">下载 CSV 文件</span></div><button className="btn secondary" onClick={exportTrades}>导出</button></div><div className="setting-item"><div><b>账户备份</b><span className="muted small">导出或从 JSON 文件恢复现金、持仓、自选与交易记录</span></div><div className="backup-actions"><button className="btn secondary" onClick={exportAccountBackup}>导出备份</button><button className="btn secondary" onClick={()=>backupInputRef.current?.click()}>导入备份</button><input ref={backupInputRef} type="file" accept="application/json,.json" onChange={importAccountBackup} hidden/></div></div><div className="setting-item"><div><b>重置模拟账户</b><span className="muted small">清空现金变动、持仓和交易记录</span></div><button className="btn danger" onClick={resetAccount}>重置账户</button></div><div className="risk-hint"><ShieldCheck size={16}/><span>账户数据保存在当前浏览器本地。清理浏览器数据可能导致记录丢失。</span></div></div></div>}
    {notice&&<div className="toast">{notice}</div>}
  </div>;
}
function ExchangeModal({account,setAccount,fxRates,fxData,onClose,flash}){
 const [from,setFrom]=useState('CNY'),[to,setTo]=useState('USD'),[amount,setAmount]=useState('1000');
 const fxUsable=isUsableReferenceFx(fxData,from,new Date())&&isUsableReferenceFx(fxData,to,new Date());
 const received=fxUsable?Number(amount)*fxRates[from]/fxRates[to]:NaN;const conversionFeeRate=0.001;const netReceived=received*(1-conversionFeeRate);
 function exchange(){const n=Number(amount);if(!fxUsable||!n||n<=0||from===to||account.cash[from]-Number(account.reservedCash?.[from]||0)<n||!Number.isFinite(received)){flash('请检查兑换金额、币种及可用余额。');return;}const fee=n*conversionFeeRate;setAccount(a=>({...a,cash:{...a.cash,[from]:a.cash[from]-n,[to]:a.cash[to]+(n-fee)*fxRates[from]/fxRates[to]}}));onClose();flash('模拟换汇已完成；使用 '+(fxData.date||'缓存/示例日期')+' 参考汇率，另扣 0.1% 模拟换汇费。');}
 return <div className="modal-backdrop" onClick={onClose}><div className="modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><div><span className="muted small">跨市场资金管理</span><h2>模拟换汇</h2></div><button className="icon-btn" onClick={onClose}><X/></button></div><div className="form-row"><label>转出币种</label><select value={from} onChange={e=>setFrom(e.target.value)}>{['CNY','HKD','USD'].map(c=><option key={c}>{c}</option>)}</select><span className="muted small">可用 {money(account.cash[from],from)}</span></div><div className="form-row"><label>兑换金额</label><input type="number" value={amount} onChange={e=>setAmount(e.target.value)}/></div><div className="exchange-switch"><ArrowLeftRight/></div><div className="form-row"><label>转入币种</label><select value={to} onChange={e=>setTo(e.target.value)}>{['CNY','HKD','USD'].map(c=><option key={c}>{c}</option>)}</select></div><div className="exchange-result"><span>预计到账（扣除 0.1% 模拟换汇费）</span><b>{fxUsable?money(netReceived,to):'—'}</b><small>{fxUsable?(fxData.source||'参考汇率')+' · 汇率日期：'+(fxData.date||'未取得')+' · 1 '+from+' = '+(fxRates[from]/fxRates[to]).toFixed(6)+' '+to+'。参考汇率非实时成交价。':'缺少有效参考汇率；当前仅展示示例汇率，不能执行换汇。'}</small></div><button className="btn primary submit-trade" onClick={exchange} disabled={!fxUsable}>确认模拟兑换</button></div></div>;
}
export default App;
