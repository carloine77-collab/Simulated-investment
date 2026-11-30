import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fetchMarketQuotes, searchMarketStocks } from './marketData.js';
import { classifySecurity, getSellableQuantity, consumeSellableLots, settlementDateFor, validateOrder, getMarketSession } from './marketRules.js';
import { DEFAULT_FEE_SETTINGS, calculateTradeFees, releaseMaturedSettlements, addPositionCostBasisCNY, reducePositionCostBasisCNY, getPositionUnrealizedPnlCNY } from './tradingLedger.js';
import { fetchReferenceRates } from './fxRates.js';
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

const INITIAL_STOCKS = [
  // A 股：普通股，按 100 股一手模拟
  {symbol:'600519',name:'贵州茅台',market:'A股',currency:'CNY',price:1468.20,change:1.32,sector:'白酒',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'上交所',desc:'高端白酒龙头企业。'},
  {symbol:'000001',name:'平安银行',market:'A股',currency:'CNY',price:11.42,change:-0.78,sector:'银行',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'深交所',desc:'全国性股份制商业银行。示例行情，非实时。'},
  {symbol:'300750',name:'宁德时代',market:'A股',currency:'CNY',price:238.60,change:2.16,sector:'电池',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'深交所',desc:'动力电池与储能系统供应商。示例行情，非实时。'},
  {symbol:'000333',name:'美的集团',market:'A股',currency:'CNY',price:0,change:0,sector:'家电',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'深交所',desc:'家电与智能制造企业。等待外部报价。'},
  {symbol:'000858',name:'五粮液',market:'A股',currency:'CNY',price:0,change:0,sector:'白酒',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'深交所',desc:'白酒生产与销售企业。等待外部报价。'},
  {symbol:'002594',name:'比亚迪',market:'A股',currency:'CNY',price:0,change:0,sector:'汽车',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'深交所',desc:'新能源汽车与电池制造商。等待外部报价。'},
  {symbol:'601318',name:'中国平安',market:'A股',currency:'CNY',price:0,change:0,sector:'保险',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'上交所',desc:'综合金融服务集团。等待外部报价。'},
  {symbol:'600036',name:'招商银行',market:'A股',currency:'CNY',price:0,change:0,sector:'银行',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'上交所',desc:'商业银行。等待外部报价。'},
  {symbol:'601899',name:'紫金矿业',market:'A股',currency:'CNY',price:0,change:0,sector:'有色金属',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'上交所',desc:'矿产资源开发企业。等待外部报价。'},
  {symbol:'601166',name:'兴业银行',market:'A股',currency:'CNY',price:0,change:0,sector:'银行',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'上交所',desc:'全国性股份制商业银行。等待外部报价。'},
  {symbol:'600900',name:'长江电力',market:'A股',currency:'CNY',price:0,change:0,sector:'电力',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'上交所',desc:'水电运营企业。等待外部报价。'},
  {symbol:'601398',name:'工商银行',market:'A股',currency:'CNY',price:0,change:0,sector:'银行',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'上交所',desc:'大型商业银行。等待外部报价。'},
  {symbol:'600030',name:'中信证券',market:'A股',currency:'CNY',price:0,change:0,sector:'证券',securityType:'EQUITY',lot:100,lotVerified:true,tickSize:0.01,exchange:'上交所',desc:'综合证券服务机构。等待外部报价。'},
  // 港股：报价可查询；各证券买卖单位尚未逐只核实，因此暂不开放买入
  {symbol:'00700',name:'腾讯控股',market:'港股',securityType:'EQUITY',lotVerified:false,tickSize:null,currency:'HKD',price:382.40,change:0.84,sector:'互联网',lot:null,exchange:'香港交易所',desc:'互联网与科技企业。买卖单位待核实。'},
  {symbol:'09988',name:'阿里巴巴-W',market:'港股',securityType:'EQUITY',lotVerified:false,tickSize:null,currency:'HKD',price:118.60,change:-1.24,sector:'互联网',lot:null,exchange:'香港交易所',desc:'电商与云计算企业。买卖单位待核实。'},
  {symbol:'03690',name:'美团-W',market:'港股',securityType:'EQUITY',lotVerified:false,tickSize:null,currency:'HKD',price:102.30,change:1.76,sector:'互联网',lot:null,exchange:'香港交易所',desc:'本地生活服务平台。买卖单位待核实。'},
  {symbol:'01810',name:'小米集团-W',market:'港股',currency:'HKD',price:0,change:0,sector:'消费电子',securityType:'EQUITY',lot:null,lotVerified:false,tickSize:null,exchange:'香港交易所',desc:'智能手机与智能硬件企业。买卖单位待核实。'},
  {symbol:'00941',name:'中国移动',market:'港股',currency:'HKD',price:0,change:0,sector:'电信',securityType:'EQUITY',lot:null,lotVerified:false,tickSize:null,exchange:'香港交易所',desc:'电信运营商。买卖单位待核实。'},
  {symbol:'00005',name:'汇丰控股',market:'港股',currency:'HKD',price:0,change:0,sector:'银行',securityType:'EQUITY',lot:null,lotVerified:false,tickSize:null,exchange:'香港交易所',desc:'国际银行与金融服务集团。买卖单位待核实。'},
  {symbol:'01211',name:'比亚迪股份',market:'港股',currency:'HKD',price:0,change:0,sector:'汽车',securityType:'EQUITY',lot:null,lotVerified:false,tickSize:null,exchange:'香港交易所',desc:'新能源汽车与电池制造商。买卖单位待核实。'},
  {symbol:'02318',name:'中国平安',market:'港股',currency:'HKD',price:0,change:0,sector:'保险',securityType:'EQUITY',lot:null,lotVerified:false,tickSize:null,exchange:'香港交易所',desc:'综合金融服务集团。买卖单位待核实。'},
  {symbol:'01024',name:'快手-W',market:'港股',currency:'HKD',price:0,change:0,sector:'互联网',securityType:'EQUITY',lot:null,lotVerified:false,tickSize:null,exchange:'香港交易所',desc:'短视频与内容平台。买卖单位待核实。'},
  {symbol:'09618',name:'京东集团-SW',market:'港股',currency:'HKD',price:0,change:0,sector:'电商',securityType:'EQUITY',lot:null,lotVerified:false,tickSize:null,exchange:'香港交易所',desc:'电商与物流服务企业。买卖单位待核实。'},
  {symbol:'09888',name:'百度集团-SW',market:'港股',currency:'HKD',price:0,change:0,sector:'互联网',securityType:'EQUITY',lot:null,lotVerified:false,tickSize:null,exchange:'香港交易所',desc:'互联网搜索与人工智能企业。买卖单位待核实。'},
  {symbol:'09626',name:'哔哩哔哩-W',market:'港股',currency:'HKD',price:0,change:0,sector:'传媒',securityType:'EQUITY',lot:null,lotVerified:false,tickSize:null,exchange:'香港交易所',desc:'视频与线上娱乐社区。买卖单位待核实。'},
  // 美股：普通股按 1 股模拟
  {symbol:'AAPL',name:'苹果',market:'美股',currency:'USD',price:271.40,change:0.62,sector:'科技',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'消费电子与软件服务公司。'},
  {symbol:'NVDA',name:'英伟达',market:'美股',currency:'USD',price:181.20,change:2.88,sector:'半导体',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'GPU 与人工智能计算平台供应商。'},
  {symbol:'MSFT',name:'微软',market:'美股',currency:'USD',price:512.70,change:-0.35,sector:'软件',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'软件、云服务与人工智能公司。'},
  {symbol:'TSLA',name:'特斯拉',market:'美股',currency:'USD',price:438.50,change:1.91,sector:'汽车',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'电动汽车与能源公司。'},
  {symbol:'AMZN',name:'亚马逊',market:'美股',currency:'USD',price:0,change:0,sector:'电商与云计算',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'电商与云计算服务商。等待外部报价。'},
  {symbol:'GOOGL',name:'谷歌-A',market:'美股',currency:'USD',price:0,change:0,sector:'互联网',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'互联网与数字广告企业。等待外部报价。'},
  {symbol:'META',name:'Meta',market:'美股',currency:'USD',price:0,change:0,sector:'互联网',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'社交平台与数字广告企业。等待外部报价。'},
  {symbol:'AMD',name:'超威半导体',market:'美股',currency:'USD',price:0,change:0,sector:'半导体',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'CPU 与 GPU 芯片设计企业。等待外部报价。'},
  {symbol:'AVGO',name:'博通',market:'美股',currency:'USD',price:0,change:0,sector:'半导体',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'半导体与基础设施软件企业。等待外部报价。'},
  {symbol:'JPM',name:'摩根大通',market:'美股',currency:'USD',price:0,change:0,sector:'银行',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NYSE',desc:'综合银行与金融服务机构。等待外部报价。'},
  {symbol:'NFLX',name:'奈飞',market:'美股',currency:'USD',price:0,change:0,sector:'传媒',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'流媒体娱乐服务商。等待外部报价。'},
  {symbol:'ORCL',name:'甲骨文',market:'美股',currency:'USD',price:0,change:0,sector:'软件',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NYSE',desc:'企业软件与云服务企业。等待外部报价。'},
  {symbol:'COST',name:'好市多',market:'美股',currency:'USD',price:0,change:0,sector:'零售',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NASDAQ',desc:'会员制仓储零售商。等待外部报价。'},
  {symbol:'DIS',name:'迪士尼',market:'美股',currency:'USD',price:0,change:0,sector:'传媒与娱乐',securityType:'EQUITY',lot:1,lotVerified:true,tickSize:null,exchange:'NYSE',desc:'娱乐与媒体集团。等待外部报价。'}
];
const FALLBACK_FX = {CNY:1,HKD:0.91,USD:7.12};
function providerSymbolForUi(stock){
  if(stock.providerSymbol)return stock.providerSymbol.toLowerCase();
  if(stock.market==='A股')return (String(stock.exchange||'').includes('上交所')?'sh':String(stock.exchange||'').includes('北交所')?'bj':'sz')+stock.symbol;
  if(stock.market==='港股')return 'hk'+String(stock.symbol).padStart(5,'0');
  return 'us'+stock.symbol;
}
const money = (n,c='CNY') => new Intl.NumberFormat('zh-CN',{style:'currency',currency:c,maximumFractionDigits:2}).format(Number(n)||0);
const pct = n => (n>0?'+':'')+Number(n||0).toFixed(2)+'%';
const fmt = n => new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(n||0);
const seedSeries = (price,change) => Array.from({length:24},(_,i)=>({t:String(i+1).padStart(2,'0')+':00',v:Number((price*(1-change/100+(i/23)*(change/100)+Math.sin(i*1.7)*0.0018)).toFixed(2))}));
const starter = {
  cash:{CNY:100000,HKD:0,USD:0},pendingSettlements:[],settlementHistory:[],feeSettings:DEFAULT_FEE_SETTINGS,positions:[],orders:[],trades:[],
  watchlist:['600519','00700','AAPL','NVDA'],initialBase:100000,createdAt:new Date().toISOString()
};
function normalizeAccount(value){
  if(!value||typeof value!=='object'||!value.cash||typeof value.cash!=='object')throw new Error('账户备份缺少现金账本');
  const cash={};
  for(const currency of ['CNY','HKD','USD']){const amount=Number(value.cash[currency]??0);if(!Number.isFinite(amount))throw new Error('现金余额不是有效数字：'+currency);cash[currency]=amount;}
  const positions=Array.isArray(value.positions)?value.positions.filter(p=>p&&typeof p.symbol==='string'&&Number.isFinite(Number(p.qty))&&Number(p.qty)>0&&Number.isFinite(Number(p.avg))&&Number(p.avg)>0&&Number.isFinite(Number(p.last))&&Number(p.last)>0).map(p=>({...p,qty:Number(p.qty),avg:Number(p.avg),last:Number(p.last),costBasisCNY:p.costBasisCNY!=null&&Number.isFinite(Number(p.costBasisCNY))&&Number(p.costBasisCNY)>=0?Number(p.costBasisCNY):null,lots:Array.isArray(p.lots)?p.lots:[],legacyUntrackedQty:Number.isFinite(Number(p.legacyUntrackedQty))?Math.max(0,Number(p.legacyUntrackedQty)):(Array.isArray(p.lots)?0:Number(p.qty))})):[];
  const trades=Array.isArray(value.trades)?value.trades.filter(t=>t&&typeof t.symbol==='string'&&Number.isFinite(Number(t.qty))&&Number.isFinite(Number(t.price))):[];
  const orders=Array.isArray(value.orders)?value.orders.filter(o=>o&&typeof o.symbol==='string'&&Number.isFinite(Number(o.qty))&&Number.isFinite(Number(o.limitPrice))):[];
  const initialBase=Number(value.initialBase??starter.initialBase);
  if(!Number.isFinite(initialBase)||initialBase<=0)throw new Error('初始本金必须是大于零的有效数字');
  const pendingSettlements=Array.isArray(value.pendingSettlements)?value.pendingSettlements.filter(x=>x&&typeof x.id!=='undefined'&&['CNY','HKD','USD'].includes(x.currency)&&Number.isFinite(Number(x.amount))&&Number(x.amount)>=0&&/^\d{4}-\d{2}-\d{2}$/.test(String(x.settlementDate||''))).map(x=>({...x,amount:Number(x.amount)})):[];
  const settlementHistory=Array.isArray(value.settlementHistory)?value.settlementHistory.filter(x=>x&&typeof x.id!=='undefined'&&Number.isFinite(Number(x.amount))):[];
  const feeSettings={...DEFAULT_FEE_SETTINGS,...(value.feeSettings||{})};
  for(const currency of ['CNY','HKD','USD']){
    const candidate=value.feeSettings?.[currency]||{};
    feeSettings[currency]={...DEFAULT_FEE_SETTINGS[currency],rate:Number.isFinite(Number(candidate.rate))&&Number(candidate.rate)>=0?Number(candidate.rate):DEFAULT_FEE_SETTINGS[currency].rate,min:Number.isFinite(Number(candidate.min))&&Number(candidate.min)>=0?Number(candidate.min):DEFAULT_FEE_SETTINGS[currency].min};
  }
  return {...starter,...value,cash,positions,trades,orders,pendingSettlements,settlementHistory,feeSettings,storageRecoveryRequired:false,watchlist:Array.isArray(value.watchlist)?[...new Set(value.watchlist.filter(x=>typeof x==='string'))]:[...starter.watchlist],initialBase};
}
let accountRecoverySnapshot = null;
function loadAccount(){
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
function loadFxData(){
  try{
    const saved=JSON.parse(localStorage.getItem('papertrade-fx-v1')||'null');
    const rates=saved?.rates;
    if(saved?.rateConvention==='CNY_PER_UNIT'&&rates&&['CNY','HKD','USD'].every(c=>Number.isFinite(Number(rates[c]))&&Number(rates[c])>0)){
      return {...saved,rates:{CNY:1,HKD:Number(rates.HKD),USD:Number(rates.USD)}};
    }
  }catch{}
  return {rates:FALLBACK_FX,date:null,status:'demo',source:'内置示例汇率'};
}
const navItems = [
  ['总览',LayoutDashboard],['行情中心',ChartNoAxesCombined],['自选股',Star],
  ['我的持仓',BriefcaseBusiness],['交易记录',History],['投资分析',TrendingUp],
  ['新手课堂',GraduationCap]
];
const marketHours = [
  {name:'A 股',time:'09:30–11:30 / 13:00–15:00',state:'按交易日历判断',tag:'CNY'},
  {name:'港股',time:'09:30–12:00 / 13:00–16:00',state:'按交易日历判断',tag:'HKD'},
  {name:'美股',time:'美东 09:30–16:00',state:'夏令时/冬令时不同',tag:'USD'}
];
function App(){
  const [account,setAccount]=useState(loadAccount);
  const [fxData,setFxData]=useState(loadFxData);
  const [tab,setTab]=useState('总览');
  const [market,setMarket]=useState('全部市场');
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState('600519');
  const [modal,setModal]=useState('');
  const [sideOpen,setSideOpen]=useState(false);
  const [tradeSide,setTradeSide]=useState('买入');
  const [quantity,setQuantity]=useState('100');
  const [orderType,setOrderType]=useState('市价单');
  const [limitPrice,setLimitPrice]=useState('');
  const [notice,setNotice]=useState('');
  const [learned,setLearned]=useState(()=>{try{const saved=JSON.parse(localStorage.getItem('papertrade-learned-v1')||'[]');return Array.isArray(saved)?saved:[];}catch{return [];}});
  const [stocks,setStocks]=useState(INITIAL_STOCKS);
  const [quoteStatus,setQuoteStatus]=useState({mode:'demo',updatedAt:null,source:'内置示例数据',error:''});
  const [quoteLoading,setQuoteLoading]=useState(false);
  const [searchLoading,setSearchLoading]=useState(false);
  const [searchMessage,setSearchMessage]=useState('');
  const searchRequestRef=useRef(0);
  const stocksRef=useRef(stocks);
  stocksRef.current=stocks;
  const quoteRequestRef=useRef(false);
  const quoteQueuedRef=useRef(false);
  const lastQuoteAttemptRef=useRef(0);
  const backupInputRef=useRef(null);
  const noticeTimerRef=useRef(null);
  const stock=stocks.find(s=>s.symbol===selected)||stocks[0];
  const tradeProfile=classifySecurity(stock);
  const tradePosition=account.positions.find(p=>p.symbol===stock.symbol);
  const tradeSellableQty=getSellableQuantity(tradePosition,stock,new Date());
  const tradeSession=getMarketSession(stock,new Date());
  useEffect(()=>{if(account.storageRecoveryRequired)return;try{const {storageRecoveryRequired,...persistable}=account;localStorage.setItem('papertrade-account-v1',JSON.stringify(persistable));}catch{setNotice('浏览器无法保存本地账户数据；请立即导出备份。');}},[account]);
  useEffect(()=>{setStocks(current=>{const missing=account.positions.filter(p=>!current.some(s=>s.symbol===p.symbol)).map(p=>({...p,name:p.name||p.symbol,price:p.last,change:0,quoteMode:'demo',quoteSource:'本地持仓记录',desc:'从本地账户恢复的持仓证券；请重新搜索以尝试取得外部行情。'}));return missing.length?[...current,...missing]:current;});},[account.positions]);
  useEffect(()=>{try{localStorage.setItem('papertrade-learned-v1',JSON.stringify(learned));}catch{}},[learned]);
  useEffect(()=>{
    const release=()=>setAccount(current=>releaseMaturedSettlements(current,new Date()));
    release();
    const timer=setInterval(release,60*1000);
    const onVisible=()=>{if(document.visibilityState==='visible')release();};
    document.addEventListener('visibilitychange',onVisible);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',onVisible);};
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
  const positionsValue=account.positions.reduce((sum,p)=>sum+p.qty*p.last*FX[p.currency],0);
  const availableCashValue=Object.entries(account.cash).reduce((sum,[c,v])=>sum+v*FX[c],0);
  const pendingCashValue=(account.pendingSettlements||[]).reduce((sum,item)=>sum+Number(item.amount||0)*FX[item.currency],0);
  const cashValue=availableCashValue+pendingCashValue;
  const total=positionsValue+cashValue;
  const pnl=account.positions.reduce((sum,p)=>sum+getPositionUnrealizedPnlCNY(p,FX[p.currency]),0);
  const totalReturn=(total-account.initialBase)/account.initialBase*100;
  const filtered=stocks.filter(s=>(market==='全部市场'||s.market===market)&&(s.symbol.toLowerCase().includes(query.toLowerCase())||s.name.toLowerCase().includes(query.toLowerCase())));
  const selectedSeries=useMemo(()=>seedSeries(stock.price,stock.change),[stock.symbol,stock.price,stock.change]);
  const watchStocks=stocks.filter(s=>account.watchlist.includes(s.symbol));
  const freshQuoteCount=stocks.filter(s=>s.quoteMode==='external').length;
  const staleQuoteCount=stocks.filter(s=>s.quoteMode==='stale').length;
  const fmtMoney=(n)=>money(n,'CNY');
  function flash(msg){setNotice(msg);if(noticeTimerRef.current)clearTimeout(noticeTimerRef.current);noticeTimerRef.current=setTimeout(()=>setNotice(''),3200);}
  function quoteTimeLabel(value){
    if(!value)return '时间未知';
    if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))return value+'（交易所当地时间）';
    const numeric=typeof value==='string'&&/^\d{10,13}$/.test(value)?Number(value):value;
    const date=new Date(typeof numeric==='number'&&numeric<1e12?numeric*1000:numeric);
    return Number.isNaN(date.getTime())?String(value):date.toLocaleString('zh-CN');
  }
  function quoteBannerText(){
    const counts=(staleQuoteCount?'；过期证券 '+staleQuoteCount+' 只':'')+(freshQuoteCount?'；可用外部报价 '+freshQuoteCount+' 只':'');
    const diagnostic=quoteStatus.error?' 诊断：'+quoteStatus.error:'';
    if(quoteStatus.mode==='external')return '数据由第三方接口提供，可能延迟；数据源时间：'+quoteTimeLabel(quoteStatus.updatedAt)+'。只有明确标记为外部且未过期的证券才允许模拟交易。'+counts;
    if(quoteStatus.mode==='stale')return '外部行情刷新失败或数据源标记过期，页面保留最后一次报价；旧报价不能用于新交易。'+diagnostic+counts;
    return '尚未取得外部报价，当前显示内置示例数据；演示价格不能用于模拟成交。'+diagnostic+counts;
  }
  async function refreshQuotes(){
    if(quoteRequestRef.current){quoteQueuedRef.current=true;return;}
    quoteRequestRef.current=true;
    lastQuoteAttemptRef.current=Date.now();
    setQuoteLoading(true);
    try{
      const result=await fetchMarketQuotes(stocksRef.current,fetch,{minIntervalMs:13_000,maxRetryWaitMs:60_000});
      if(!result.quotes.length)throw new Error('数据源没有返回可用报价');
      const bySymbol=new Map(result.quotes.map(q=>[q.symbol,q]));
      const failedSymbols=new Set(result.failedSymbols||[]);
      setStocks(current=>current.map(s=>{
        const q=bySymbol.get(s.symbol);
        if(!q||!Number.isFinite(q.price)||q.price<=0){
          return s.quoteMode==='external'?{...s,quoteMode:'stale',quoteError:failedSymbols.has(providerSymbolForUi(s))?(result.errors?.join('；')||'该批次行情请求失败'):'数据源未返回该证券报价'}:s;
        }
        return {
          ...s,
          price:q.price,
          change:Number.isFinite(q.changePercent)?q.changePercent:s.change,
          quoteTime:q.time||result.updatedAt||null,
          quoteSource:result.source,
          quoteMode:q.stale?'stale':'external',
          quoteStaleAgeSeconds:q.staleAgeSeconds,
          quoteError:q.staleReason||''
        };
      }));
      setAccount(current=>({...current,positions:current.positions.map(p=>{
        const q=bySymbol.get(p.symbol);
        return q&&!q.stale&&Number.isFinite(q.price)&&q.price>0?{...p,last:q.price}:p;
      })}));
      const hasStaleQuote=Boolean(result.stale)||result.quotes.some(q=>q.stale);
      const hasFailure=(result.errors||[]).length>0;
      const statusError=[
        ...(result.notFound?.length?['未找到：'+result.notFound.join('、')]:[]),
        ...(result.errors||[]),
        ...(result.diagnostics||[]).filter(d=>d.reason).map(d=>d.reason),
        ...(result.diagnostics||[]).filter(d=>d.staleAgeSeconds!=null).map(d=>'数据滞后 '+d.staleAgeSeconds+' 秒'),
        ...(result.diagnostics||[]).filter(d=>d.retryAfterSeconds!=null).map(d=>'服务建议等待 '+Math.ceil(d.retryAfterSeconds)+' 秒后重试')
      ];
      setQuoteStatus({mode:hasStaleQuote||hasFailure?'stale':'external',updatedAt:result.updatedAt||null,source:result.source,error:[...new Set(statusError)].join('；')});
      flash(hasStaleQuote||hasFailure?'部分行情已过期或刷新失败；只有成功更新的证券可以交易。':'外部报价已更新；请留意每只证券的报价时间。');
    }catch(error){
      setStocks(current=>current.map(s=>s.quoteMode==='external'?{...s,quoteMode:'stale',quoteError:error?.message||'行情刷新失败'}:s));
      setQuoteStatus(current=>({...current,mode:current.mode==='external'?'stale':current.mode,error:error?.message||'行情服务暂时不可用'}));
      flash('行情更新失败，保留已有报价；旧报价已禁止用于新交易。');
    }finally{
      quoteRequestRef.current=false;
      setQuoteLoading(false);
      if(quoteQueuedRef.current){quoteQueuedRef.current=false;Promise.resolve().then(()=>refreshQuotes());}
    }
  }
  function exportAccountBackup(){
    const payload={format:'papertrade-backup-v1',exportedAt:new Date().toISOString(),account,learned};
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
        const incoming=payload.account||payload;
        const normalized=normalizeAccount(incoming);
        accountRecoverySnapshot=null;
        setAccount(normalized);
        setLearned(Array.isArray(payload.learned)?payload.learned:[]);
        flash('账户备份已导入。');
      }catch(error){flash('导入失败：'+(error?.message||'备份文件无效'));}
      event.target.value='';
    };
    reader.readAsText(file);
  }
  useEffect(()=>{refreshQuotes();},[stocks.length]);
  useEffect(()=>{
    const timer=setInterval(()=>{if(document.visibilityState==='visible')refreshQuotes();},2*60*60*1000);
    return ()=>clearInterval(timer);
  },[]);
  useEffect(()=>{
    const onVisible=()=>{
      if(document.visibilityState!=='visible'||Date.now()-lastQuoteAttemptRef.current<5*60*1000)return;
      setStocks(current=>current.map(item=>item.quoteMode==='external'?{...item,quoteMode:'stale'}:item));
      setQuoteStatus(current=>({...current,mode:current.mode==='external'?'stale':current.mode}));
      refreshQuotes();
    };
    document.addEventListener('visibilitychange',onVisible);
    return ()=>document.removeEventListener('visibilitychange',onVisible);
  },[]);
  useEffect(()=>{
    const term=query.trim();
    if(term.length<2){setSearchLoading(false);setSearchMessage('');return;}
    const requestId=++searchRequestRef.current;
    const timer=setTimeout(async()=>{
      setSearchLoading(true);
      try{
        const results=await searchMarketStocks(term);
        if(requestId!==searchRequestRef.current)return;
        setStocks(current=>{
          const next=[...current];
          for(const result of results){
            const index=next.findIndex(item=>item.market===result.market&&(item.symbol===result.displaySymbol||item.providerSymbol===result.providerSymbol));
            if(index>=0)next[index]={...next[index],providerSymbol:result.providerSymbol,displaySymbol:result.displaySymbol};
            else next.push(result);
          }
          return next;
        });
        setSearchMessage(results.length?'在线搜索到 '+results.length+' 个证券结果。':'没有找到匹配的 A 股、港股或美股证券。');
      }catch(error){
        if(requestId===searchRequestRef.current)setSearchMessage('在线搜索暂不可用：'+(error?.message||'未知错误'));
      }finally{
        if(requestId===searchRequestRef.current)setSearchLoading(false);
      }
    },650);
    return ()=>{clearTimeout(timer);searchRequestRef.current+=1;};
  },[query]);
  function toggleWatch(symbol){setAccount(a=>({...a,watchlist:a.watchlist.includes(symbol)?a.watchlist.filter(x=>x!==symbol):[...a.watchlist,symbol]}));}
  function openTrade(side,s=stock){
    if(account.storageRecoveryRequired){flash('本地存档尚未恢复。请先导入有效备份，或下载原始存档后启用空账户。');return;}
    if(!Number.isFinite(Number(s.price))||Number(s.price)<=0){flash('该证券尚未取得有效报价，暂不能模拟交易。请先刷新行情。');return;}
    const profile=classifySecurity(s);
    if(!profile.isTradable){flash('证券类别尚未确认或不支持模拟交易，不能按普通股票规则处理。');return;}
    if(side==='买入'&&!profile.lotVerified){flash('该证券交易单位尚未核实，暂不允许模拟买入。');return;}
    if(s.quoteMode==='stale'){flash('该证券报价已过期，请刷新行情后再交易。');return;}
    if(s.quoteMode!=='external'){flash('该证券尚未取得有效外部报价，演示价格不能用于模拟交易。请先刷新行情。');return;}
    if(!stocksRef.current.some(item=>item.symbol===s.symbol))setStocks(current=>[...current,{...s,price:s.last||s.price||0,change:0,quoteMode:s.quoteMode||'demo',desc:s.desc||'从本地账户恢复的持仓证券。'}]);
    setSelected(s.symbol);setTradeSide(side);setQuantity(String(profile.lotSize||1));setLimitPrice(String(s.price.toFixed(2)));setOrderType('市价单');setModal('trade');
  }
  function executeTrade(){
    const now=new Date();
    const current=account.positions.find(p=>p.symbol===stock.symbol);
    const qty=Number(quantity),requestedPrice=orderType==='限价单'?Number(limitPrice):stock.price;
    const validation=validateOrder({stock,side:tradeSide,quantity:qty,price:requestedPrice,orderType,position:current,now});
    if(!validation.valid){flash(validation.reason);return;}
    if(!Number.isFinite(Number(stock.price))||Number(stock.price)<=0){flash('当前没有有效成交报价，已阻止模拟成交。');return;}
    if(stock.quoteMode==='stale'){flash('当前证券报价已过期，已阻止模拟成交。');return;}
    if(stock.quoteMode!=='external'){flash('当前证券没有有效外部报价，已阻止模拟成交。请先刷新行情。');return;}
    const marketable=orderType==='市价单'||(tradeSide==='买入'?requestedPrice>=stock.price:requestedPrice<=stock.price);
    if(!marketable){
      const order={id:Date.now(),side:tradeSide,symbol:stock.symbol,displaySymbol:stock.displaySymbol||stock.symbol,name:stock.name,market:stock.market,securityType:validation.profile.instrumentType,qty,limitPrice:requestedPrice,currency:stock.currency,time:now.toISOString(),status:'等待触发',settlementCycle:validation.profile.settlementLabel};
      setAccount(a=>({...a,orders:[order,...(a.orders||[])]}));
      setModal('');
      flash('限价委托已记录。当前系统不模拟自动撮合、队列优先级或部分成交。');
      return;
    }
    const price=stock.price;
    const notional=qty*price;
    const feeBreakdown=calculateTradeFees({stock:{...stock,securityType:validation.profile.instrumentType},side:tradeSide,notional,settings:account.feeSettings,tradeDate:now});
    const fee=feeBreakdown.total;
    const fxRateToCNY=FX[stock.currency]||1;
    const cost=notional+(tradeSide==='买入'?fee:-fee);
    const settlementDate=settlementDateFor(stock,now);
    if(tradeSide==='买入'){
      if(account.cash[stock.currency]<cost){flash('该币种现金余额不足。请先在换汇模块模拟兑换，或减少委托数量。');return;}
      setAccount(a=>{
        const old=a.positions.find(p=>p.symbol===stock.symbol);
        const newLot={id:Date.now(),qty,price,acquiredAt:now.toISOString(),settlementDate,fxRateToCNY,fxRateDate:fxData.rateDates?.[stock.currency]||fxData.date||null};
        const positions=old
          ?a.positions.map(p=>p.symbol===stock.symbol?{...p,avg:(p.avg*p.qty+price*qty+fee)/(p.qty+qty),costBasisCNY:addPositionCostBasisCNY(p,notional+fee,fxRateToCNY),qty:p.qty+qty,last:stock.price,lots:[...(p.lots||[]),newLot],legacyUntrackedQty:Number(p.legacyUntrackedQty)||0}:p)
          :[...a.positions,{symbol:stock.symbol,displaySymbol:stock.displaySymbol||stock.symbol,name:stock.name,market:stock.market,currency:stock.currency,securityType:validation.profile.instrumentType,exchange:stock.exchange,lot:validation.profile.lotSize,lotVerified:validation.profile.lotVerified,tickSize:validation.profile.tickSize,providerSymbol:stock.providerSymbol,qty,avg:price+fee/qty,costBasisCNY:addPositionCostBasisCNY(null,notional+fee,fxRateToCNY),last:stock.price,lots:[newLot],legacyUntrackedQty:0}];
        return {...a,cash:{...a.cash,[stock.currency]:a.cash[stock.currency]-cost},positions,trades:[{id:Date.now(),side:tradeSide,symbol:stock.symbol,displaySymbol:stock.displaySymbol||stock.symbol,name:stock.name,market:stock.market,securityType:validation.profile.instrumentType,qty,price,fee,feeBreakdown,notional,fxRateToCNY,fxRateDate:fxData.rateDates?.[stock.currency]||fxData.date||null,fxRateSource:fxData.source||'示例汇率',currency:stock.currency,time:now.toISOString(),settlementDate,sameDayRoundTrip:validation.profile.sameDayRoundTrip,status:stock.quoteMode==='external'?'模拟成交（外部报价）':'演示价格模拟成交'},...a.trades]};
      });
    }else{
      const consumed=consumeSellableLots(current,qty,stock,now);
      if(consumed.remainingUnconsumed>0){flash('可卖持仓批次不足，已阻止卖出。');return;}
      const saleNet=notional-fee;
      const costAllocation=reducePositionCostBasisCNY(current,qty,fxRateToCNY);
      if(saleNet<0){flash('本次费用高于卖出金额，请调整模拟佣金参数后再交易。');return;}
      const settlement={id:'settle-'+Date.now(),tradeId:Date.now(),symbol:stock.symbol,name:stock.name,market:stock.market,currency:stock.currency,amount:saleNet,tradeDate:now.toISOString(),settlementDate,status:'待交收'};
      setAccount(a=>({...a,pendingSettlements:[settlement,...(a.pendingSettlements||[])],positions:a.positions.map(p=>p.symbol===stock.symbol?{...p,qty:p.qty-qty,costBasisCNY:costAllocation.remainingCostBasisCNY,lots:consumed.lots,legacyUntrackedQty:consumed.legacyUntrackedQty}:p).filter(p=>p.qty>0),trades:[{id:settlement.tradeId,side:tradeSide,symbol:stock.symbol,displaySymbol:stock.displaySymbol||stock.symbol,name:stock.name,market:stock.market,securityType:validation.profile.instrumentType,qty,price,fee,feeBreakdown,notional,fxRateToCNY,fxRateDate:fxData.rateDates?.[stock.currency]||fxData.date||null,fxRateSource:fxData.source||'示例汇率',realizedPnlCNY:saleNet*fxRateToCNY-costAllocation.allocatedCostBasisCNY,costBasisAllocatedCNY:costAllocation.allocatedCostBasisCNY,currency:stock.currency,time:now.toISOString(),settlementDate,settlementAmount:saleNet,sameDayRoundTrip:validation.profile.sameDayRoundTrip,status:stock.quoteMode==='external'?'模拟成交（外部报价）':'演示价格模拟成交'},...a.trades]}));
    }
    setModal('');
    flash(tradeSide==='买入'?'买入已成交，费用已计入持仓成本。':'卖出已成交；净款 '+money(notional-fee,stock.currency)+' 已进入待交收资金，预计 '+settlementDate+' 可用（仅按周末估算）。');
  }
  function cancelOrder(id){setAccount(a=>({...a,orders:(a.orders||[]).filter(o=>o.id!==id)}));flash('委托已撤销。');}
  function exportUnparsedAccount(){
    const raw=accountRecoverySnapshot?.raw;
    if(raw==null){flash('浏览器未能读取原始存档内容。');return;}
    const url=URL.createObjectURL(new Blob([raw],{type:'application/json;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download='PaperTrade-原始损坏存档.txt';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function activateEmptyAccount(){
    if(!window.confirm('请确认已下载原始存档或不再需要旧数据。继续后将启用新的空白模拟账户。'))return;
    accountRecoverySnapshot=null;
    setAccount({...starter,cash:{...starter.cash},positions:[],orders:[],trades:[],watchlist:[...starter.watchlist],createdAt:new Date().toISOString()});
    flash('已启用新的模拟账户。');
  }
  function resetAccount(){if(account.storageRecoveryRequired){activateEmptyAccount();return;}if(!window.confirm('确定重置模拟账户？持仓、委托和交易记录将被清空。此操作不可撤销。'))return;setAccount({...starter,cash:{...starter.cash},positions:[],orders:[],trades:[],watchlist:[...starter.watchlist],createdAt:new Date().toISOString()});flash('模拟账户已重置。');}
  function exportTrades(){const rows=[['时间','方向','代码','名称','数量','价格','币种','费用','状态'],...account.trades.map(t=>[new Date(t.time).toLocaleString(),t.side,t.symbol,t.name,t.qty,t.price,t.currency,t.fee,t.status])];const csv='\uFEFF'+rows.map(r=>r.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='模拟交易记录.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  const changeColor=(v)=>v>=0?'positive':'negative';
  const Stat=({label,value,sub,good})=><div className="stat"><div className="muted small">{label}</div><div className="stat-value">{value}</div>{sub&&<div className={'small '+(good===undefined?'muted':good?'positive':'negative')}>{sub}</div>}</div>;
  const MarketPill=({name})=><span className={'market-pill '+(name==='A股'?'cn':name==='港股'?'hk':'us')}>{name}</span>;
  const StockRows=({items})=><div className="stock-list">{items.map(s=><button className={'stock-row '+(selected===s.symbol?'selected':'')} key={s.symbol} onClick={()=>{setSelected(s.symbol);setTab('行情中心');}}><div className="stock-main"><strong>{s.name}</strong><span className="muted small">{s.displaySymbol||s.symbol} · {s.sector}</span></div><MarketPill name={s.market}/><div className="stock-price"><strong>{money(s.price,s.currency)}</strong><span className={'small '+changeColor(s.change)}>{pct(s.change)}</span></div></button>)}</div>;
  return <div className="app-shell">
    <header className="topbar"><div className="brand"><div className="brand-mark"><CandlestickChart size={21}/></div><div><b>PaperTrade</b><span>模拟证券投资终端</span></div></div><button className="mobile-menu icon-btn" onClick={()=>setSideOpen(!sideOpen)}><Menu/></button><div className="top-search"><Search size={17}/><input value={query} onChange={e=>{setQuery(e.target.value);setTab('行情中心');}} placeholder="搜索股票名称 / 代码，例如 AAPL、腾讯控股"/></div><div className="top-actions"><span className="data-state"><i/>{quoteStatus.mode==='external'?(freshQuoteCount===stocks.length?'外部行情':'部分外部行情'):quoteStatus.mode==='stale'?'行情可能过期':'演示行情'}</span><button className="icon-btn" title="通知"><Bell size={18}/></button><button className="avatar" onClick={()=>setModal('settings')}>模</button></div></header>
    {account.storageRecoveryRequired&&<div className="notice-banner recovery-banner"><div><b>本地账户存档无法正常读取，已暂停自动保存</b><span>{accountRecoverySnapshot?.error||'存档格式异常'}。先下载原始文件，再导入其他备份或明确启用空账户；在此之前不会覆盖原存档。</span></div><button onClick={exportUnparsedAccount}>下载原始存档</button><button onClick={activateEmptyAccount}>启用空账户</button></div>}
    <div className="body-layout">
      <aside className={'sidebar '+(sideOpen?'open':'')}><div className="account-mini"><div className="muted small">模拟账户 · 总资产</div><div className="account-mini-value">{fmtMoney(total)}</div><div className={'small '+changeColor(pnl)}>{pnl>=0?'+':''}{fmtMoney(pnl)} 持仓浮动</div></div><div className="nav-label">投资工作台</div>{navItems.map(([label,Icon])=><button key={label} className={'nav-item '+(tab===label?'active':'')} onClick={()=>{setTab(label);setSideOpen(false);}}><Icon size={18}/>{label}{label==='自选股'&&<span className="nav-count">{account.watchlist.length}</span>}</button>)}<div className="sidebar-bottom"><div className="data-note"><ShieldCheck size={16}/><span>虚拟资金，不连接真实券商</span></div><button className="nav-item" onClick={()=>setModal('settings')}><Settings2 size={18}/>账户设置</button><button className="nav-item" onClick={()=>setTab('新手课堂')}><CircleHelp size={18}/>帮助与规则</button></div></aside>
      <main className="main-content">
        <div className="page-heading"><div><div className="eyebrow">PAPER INVESTMENT WORKSPACE</div><h1>{tab}</h1><p>{tab==='总览'?'跨市场观察账户资产、市场行情与投资动态。':tab==='行情中心'?'搜索并研究 A 股、港股和美股的证券信息。':tab==='新手课堂'?'从基础概念开始，理解市场、订单和风险。':'查看模拟账户数据与投资表现。'}</p></div><div className="heading-actions"><button className="btn secondary" onClick={()=>setModal('exchange')}><ArrowLeftRight size={16}/>模拟换汇</button><button className="btn primary" onClick={()=>openTrade('买入',stock)}><Plus size={16}/>买入股票</button></div></div>
        {tab==='总览'&&<><div className="notice-banner"><div className="notice-icon"><Activity size={19}/></div><div><b>{quoteStatus.mode==='external'?'已取得部分外部报价':quoteStatus.mode==='stale'?'行情数据可能过期':'当前使用演示行情'}</b><span>{quoteBannerText()}</span></div><button onClick={refreshQuotes} disabled={quoteLoading}>{quoteLoading?'更新中':'刷新行情'} <RefreshCw size={15}/></button></div>
          <section className="stats-grid"><Stat label="账户总资产（折合人民币）" value={fmtMoney(total)} sub={'初始本金 '+fmtMoney(account.initialBase)}/><Stat label="持仓市值" value={fmtMoney(positionsValue)} sub={account.positions.length+' 只证券'}/><Stat label="可用现金（折合人民币）" value={fmtMoney(availableCashValue)} sub={'CNY '+fmt(account.cash.CNY)+' · HKD '+fmt(account.cash.HKD)+' · USD '+fmt(account.cash.USD)+' · 待交收 '+fmtMoney(pendingCashValue)}/><Stat label="累计收益率" value={pct(totalReturn)} sub={(totalReturn>=0?'较初始本金增加 ':'较初始本金减少 ')+fmtMoney(Math.abs(total-account.initialBase))} good={totalReturn>=0}/></section>
          <div className="dashboard-grid"><section className="panel asset-panel"><div className="panel-head"><div><h2>资产概览</h2><span className="muted small">按当前报价估值 · {fxData.status==='reference'?'Frankfurter 参考汇率 '+fxData.date:fxData.status==='stale'?'参考汇率暂不可刷新':'示例汇率'}</span></div><button className="text-btn" onClick={()=>setTab('投资分析')}>资产分析 <ChevronDown size={14}/></button></div><div className="asset-chart-wrap"><div className="donut"><div><b>{account.positions.length}</b><span>持仓数量</span></div></div><div className="asset-legend"><div><i className="dot cash-dot"/><span>可用现金</span><b>{fmtMoney(availableCashValue)}</b></div><div><i className="dot cash-dot"/><span>待交收资金</span><b>{fmtMoney(pendingCashValue)}</b></div><div><i className="dot stock-dot"/><span>证券市值</span><b>{fmtMoney(positionsValue)}</b></div><div className="legend-total"><span>账户净资产</span><b>{fmtMoney(total)}</b></div></div></div><div className="currency-strip">{['CNY','HKD','USD'].map(c=><div key={c}><span className="muted small">{c} 现金</span><b>{money(account.cash[c],c)}</b></div>)}</div></section>
          <section className="panel market-panel"><div className="panel-head"><div><h2>全球市场</h2><span className="muted small">示例指数数据 · 非实时</span></div><Globe2 size={18} className="muted"/></div><div className="index-row"><div><b>上证指数</b><span className="muted small">000001 · SH</span></div><strong>3,892.45</strong><span className="positive">+0.48%</span></div><div className="index-row"><div><b>恒生指数</b><span className="muted small">HSI · HK</span></div><strong>25,612.80</strong><span className="negative">−0.21%</span></div><div className="index-row"><div><b>纳斯达克</b><span className="muted small">IXIC · US</span></div><strong>22,781.16</strong><span className="positive">+0.73%</span></div><div className="market-foot"><Clock3 size={14}/>市场状态需以交易所日历和实际行情源为准</div></section></div>
          <div className="dashboard-grid lower-grid"><section className="panel"><div className="panel-head"><div><h2>自选股</h2><span className="muted small">持续关注的证券</span></div><button className="text-btn" onClick={()=>setTab('自选股')}>全部自选 <ChevronDown size={14}/></button></div><StockRows items={watchStocks.slice(0,5)}/></section><section className="panel"><div className="panel-head"><div><h2>市场交易时间</h2><span className="muted small">当地交易所时间</span></div><CalendarDays size={18} className="muted"/></div>{marketHours.map(m=><div className="hours-row" key={m.name}><div><b>{m.name}</b><span className="muted small">{m.time}</span></div><span className="currency-tag">{m.tag}</span></div>)}</section></div><section className="panel settlement-panel"><div className="panel-head"><div><h2>待交收资金</h2><span className="muted small">净卖出款尚未转入可用现金</span></div><b>{fmtMoney(pendingCashValue)}</b></div>{(account.pendingSettlements||[]).length?<div className="table-wrap"><table><thead><tr><th>证券</th><th>市场</th><th>币种金额</th><th>预计可用日期</th></tr></thead><tbody>{account.pendingSettlements.map(item=><tr key={item.id}><td>{item.name||item.symbol}</td><td>{item.market}</td><td>{money(item.amount,item.currency)}</td><td>{item.settlementDate}</td></tr>)}</tbody></table></div>:<div className="empty-state compact">当前没有待交收卖出款。</div>}</section>
        </>}
        {(tab==='行情中心'||tab==='自选股')&&<div className="market-layout"><section className="panel market-table-panel"><div className="panel-head wrap-head"><div><h2>{tab==='自选股'?'我的自选':'证券行情'}</h2><span className="muted small">逐只证券标记来源、时间与有效状态</span></div><div className="filter-tools"><select value={market} onChange={e=>setMarket(e.target.value)}><option>全部市场</option><option>A股</option><option>港股</option><option>美股</option></select><span className="muted small">{filtered.length} 个结果</span></div></div>{tab==='行情中心'&&<div className="market-tabs">{['全部市场','A股','港股','美股'].map(m=><button className={market===m?'active':''} onClick={()=>setMarket(m)} key={m}>{m}</button>)}</div>}{query.trim().length>=2&&<div className="search-feedback small muted">{searchLoading?'正在搜索全部市场证券…':searchMessage}</div>}<StockRows items={(tab==='自选股'?watchStocks:filtered)}/>{(tab==='自选股'?watchStocks:filtered).length===0&&<div className="empty-state"><Star size={26}/><b>还没有自选股票</b><span>在行情中心点击星标即可加入自选。</span></div>}</section><section className="panel detail-panel"><div className="panel-head"><div><span className="muted small">证券详情 · {stock.quoteMode==='external'?'外部报价':stock.quoteMode==='stale'?'过期报价':'演示报价'}</span><h2>{stock.name}</h2><span className="muted small">{stock.displaySymbol||stock.symbol} · {stock.exchange}</span></div><button className={'icon-btn '+(account.watchlist.includes(stock.symbol)?'starred':'')} onClick={()=>toggleWatch(stock.symbol)}><Star size={18} fill={account.watchlist.includes(stock.symbol)?'currentColor':'none'}/></button></div><div className="detail-price"><b>{money(stock.price,stock.currency)}</b><span className={changeColor(stock.change)}>{pct(stock.change)} 今日涨跌</span></div><div className="quote-meta small muted">来源：{stock.quoteSource||'内置示例数据'} · 状态：{stock.quoteMode==='external'?'外部报价（可能延迟）':stock.quoteMode==='stale'?'过期，不可交易':'演示数据，不可交易'} · 行情时间：{quoteTimeLabel(stock.quoteTime)}</div><div className="chart-period"><button className="active" disabled>走势示意</button><span className="muted small">非历史分时 / K 线数据</span></div><div className="price-chart"><ResponsiveContainer width="100%" height="100%"><AreaChart data={selectedSeries}><defs><linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#2878d0" stopOpacity={0.2}/><stop offset="95%" stopColor="#2878d0" stopOpacity={0}/></linearGradient></defs><CartesianGrid strokeDasharray="3 3" stroke="#edf0f3"/><XAxis dataKey="t" tick={{fontSize:10,fill:'#929aa5'}} interval={5}/><YAxis domain={['dataMin','dataMax']} tick={{fontSize:10,fill:'#929aa5'}} width={54}/><Tooltip formatter={v=>money(v,stock.currency)}/><Area type="monotone" dataKey="v" stroke="#2878d0" fill="url(#priceFill)" strokeWidth={2} isAnimationActive={false}/></AreaChart></ResponsiveContainer></div><div className="detail-meta"><div><span>市场</span><b>{stock.market}</b></div><div><span>行业</span><b>{stock.sector}</b></div><div><span>交易单位</span><b>{tradeProfile.lotVerified?tradeProfile.lotSize+' 股':'未核实'}</b></div><div><span>计价货币</span><b>{stock.currency}</b></div></div><p className="stock-desc">{stock.desc}</p><div className="trade-actions"><button className="btn buy-btn" onClick={()=>openTrade('买入',stock)}>买入</button><button className="btn sell-btn" onClick={()=>openTrade('卖出',stock)}>卖出</button></div></section></div>}
        {tab==='我的持仓'&&<section className="panel"><div className="panel-head"><div><h2>持仓明细</h2><span className="muted small">当前持有的模拟证券</span></div><button className="btn secondary" onClick={()=>setTab('行情中心')}>查找证券</button></div>{account.positions.length?<div className="table-wrap"><table><thead><tr><th>证券</th><th>市场</th><th>持仓数量</th><th>可卖数量</th><th>成本价</th><th>最新价</th><th>持仓市值</th><th>浮动盈亏（人民币）</th><th>操作</th></tr></thead><tbody>{account.positions.map(p=>{const s=stocks.find(x=>x.symbol===p.symbol);const positionStock=s||p;const sellable=getSellableQuantity(p,positionStock,new Date());const gain=getPositionUnrealizedPnlCNY(p,FX[p.currency]);return <tr key={p.symbol}><td><b>{p.name}</b><span className="muted small block">{p.displaySymbol||p.symbol}</span></td><td><MarketPill name={p.market}/></td><td>{fmt(p.qty)}</td><td>{fmt(sellable)}</td><td>{money(p.avg,p.currency)}</td><td>{money(p.last,p.currency)}</td><td>{money(p.last*p.qty,p.currency)}</td><td className={changeColor(gain)}>{money(gain,'CNY')}</td><td><button className="text-btn" onClick={()=>openTrade('卖出',positionStock)}>卖出</button></td></tr>})}</tbody></table></div>:<div className="empty-state"><BriefcaseBusiness size={28}/><b>暂无持仓</b><span>前往行情中心选择证券，使用虚拟资金进行第一笔模拟交易。</span><button className="btn primary" onClick={()=>setTab('行情中心')}>浏览股票</button></div>}</section>}
        {tab==='交易记录'&&<section className="panel"><div className="panel-head"><div><h2>委托与成交记录</h2><span className="muted small">所有模拟交易均保存在本设备浏览器</span></div><button className="btn secondary" onClick={exportTrades}><History size={15}/>导出 CSV</button></div>{account.trades.length?<div className="table-wrap"><table><thead><tr><th>时间</th><th>方向</th><th>证券</th><th>数量</th><th>成交价</th><th>费用</th><th>状态</th></tr></thead><tbody>{account.trades.map(t=><tr key={t.id}><td>{new Date(t.time).toLocaleString()}</td><td><span className={t.side==='买入'?'positive':'negative'}>{t.side}</span></td><td><b>{t.name}</b><span className="muted small block">{t.displaySymbol||t.symbol}</span></td><td>{fmt(t.qty)}</td><td>{money(t.price,t.currency)}</td><td><b>{money(t.fee,t.currency)}</b>{t.feeBreakdown&&<span className="muted small block">{[['brokerage','佣金'],['sfcLevy','SFC'],['afrcLevy','AFRC'],['exchangeTrading','交易费'],['transfer','过户费'],['stampDuty','印花税']].filter(([key])=>Number(t.feeBreakdown[key])>0).map(([key,label])=>label+' '+money(t.feeBreakdown[key],t.currency)).join(' · ')}</span>}</td><td><span className="status-tag">{t.status}</span></td></tr>)}</tbody></table></div>:<div className="empty-state"><History size={28}/><b>还没有交易记录</b><span>模拟买入或卖出后，成交记录会显示在这里。</span></div>}{(account.orders||[]).length>0&&<div className="pending-orders"><div className="panel-head"><h2>未触发限价委托</h2><span className="muted small">限价委托只作记录，不会自动撮合</span></div><div className="table-wrap"><table><thead><tr><th>委托时间</th><th>方向</th><th>证券</th><th>数量</th><th>限价</th><th>状态</th><th>操作</th></tr></thead><tbody>{account.orders.map(o=><tr key={o.id}><td>{new Date(o.time).toLocaleString()}</td><td>{o.side}</td><td><b>{o.name}</b><span className="muted small block">{o.displaySymbol||o.symbol}</span></td><td>{fmt(o.qty)}</td><td>{money(o.limitPrice,o.currency)}</td><td><span className="status-tag">{o.status}</span></td><td><button className="text-btn" onClick={()=>cancelOrder(o.id)}>撤单</button></td></tr>)}</tbody></table></div></div>}</section>}
        {tab==='投资分析'&&<><section className="stats-grid"><Stat label="账户净资产" value={fmtMoney(total)}/><Stat label="累计盈亏" value={fmtMoney(total-account.initialBase)} good={total>=account.initialBase}/><Stat label="持仓浮动盈亏" value={fmtMoney(pnl)} good={pnl>=0}/><Stat label="交易次数" value={String(account.trades.length)} sub="包含买入与卖出"/></section><div className="dashboard-grid"><section className="panel"><div className="panel-head"><h2>资产构成</h2><span className="muted small">人民币折算</span></div><div className="analysis-bars">{[{n:'可用现金',v:availableCashValue},{n:'待交收资金',v:pendingCashValue},{n:'证券持仓',v:positionsValue}].map(x=><div key={x.n}><div className="bar-label"><span>{x.n}</span><b>{fmtMoney(x.v)}</b></div><div className="bar-track"><i style={{width:(total?x.v/total*100:0)+'%'}}/></div></div>)}</div></section><section className="panel"><div className="panel-head"><h2>市场敞口</h2></div>{['A股','港股','美股'].map(m=>{const v=account.positions.filter(p=>p.market===m).reduce((s,p)=>s+p.qty*p.last*FX[p.currency],0);return <div className="index-row" key={m}><b>{m}</b><strong>{fmtMoney(v)}</strong><span className="muted">{total?pct(v/total*100):'0.00%'}</span></div>})}</section></div><section className="panel"><div className="panel-head"><h2>持仓贡献</h2></div>{account.positions.length?<div className="table-wrap"><table><thead><tr><th>证券</th><th>数量</th><th>成本金额</th><th>当前市值</th><th>浮动盈亏（人民币折算）</th></tr></thead><tbody>{account.positions.map(p=><tr key={p.symbol}><td>{p.name} <span className="muted small">{p.displaySymbol||p.symbol}</span></td><td>{p.qty}</td><td>{money(p.avg*p.qty,p.currency)}</td><td>{money(p.last*p.qty,p.currency)}</td><td className={changeColor(getPositionUnrealizedPnlCNY(p,FX[p.currency]))}>{money(getPositionUnrealizedPnlCNY(p,FX[p.currency]),'CNY')}</td></tr>)}</tbody></table></div>:<div className="empty-state compact">建立持仓后，这里将显示收益贡献。</div>}</section></>}
        {tab==='新手课堂'&&<><div className="learn-hero"><div><div className="eyebrow">INVESTING BASICS</div><h2>先理解规则，再开始交易。</h2><p>模拟交易用于熟悉市场机制，不代表真实交易结果，也不能消除投资风险。</p></div><div className="learn-hero-icon"><BookOpen size={42}/></div></div><div className="lesson-grid">{[{id:'stock',n:'股票是什么？',d:'股票代表公司所有权的一部分。买入股票后，你持有相应数量的股份，价格会随市场供求和公司经营预期波动。',tag:'基础概念'},{id:'order',n:'市价单与限价单',d:'市价单希望尽快按可获得的市场价格成交，但成交价可能变化。限价单指定最高买入价或最低卖出价，但不保证成交。',tag:'交易机制'},{id:'risk',n:'为什么会亏损？',d:'股价可能下跌，汇率也会改变跨市场资产的人民币价值。集中持仓、杠杆、流动性不足和情绪化交易都会放大风险。',tag:'风险管理'},{id:'currency',n:'三个市场的货币',d:'A 股通常以人民币计价，港股以港币计价，美股以美元计价。跨市场投资需要理解换汇成本和汇率波动。',tag:'跨市场投资'},{id:'lot',n:'什么是交易单位？',d:'A 股普通股票通常以 100 股为一手；港股每只证券的买卖单位可能不同；美股通常按股交易，部分券商支持碎股。具体规则以市场及产品为准。',tag:'市场规则'},{id:'portfolio',n:'什么是分散投资？',d:'把资金分配到不同公司、行业和市场，可以降低单一资产对组合的影响，但不能保证盈利，也不能消除系统性风险。',tag:'组合管理'},{id:'fees',n:'买卖股票要付哪些费用？',d:'交易可能产生券商佣金、交易所规费、印花税及结算费用。收费项目和费率因市场、券商及证券类别而异；本系统目前只使用示例费率，不是实际费用账单。',tag:'交易成本'},{id:'settlement',n:'成交后资金何时可用？',d:'成交、证券交收、资金可再次投资和资金可提取是不同概念。A 股普通股票通常不能在买入当日卖出；不同市场和产品的交收规则不同。本系统尚未完整模拟交收周期。',tag:'交收制度'},{id:'index-etf',n:'指数与 ETF 有什么区别？',d:'指数是衡量一组证券表现的指标，本身不能直接买卖；ETF 是基金产品，通常在交易所交易。ETF 的投资范围、费用、交易单位和日内回转规则需要逐只核实。',tag:'证券类型'},{id:'cost',n:'持仓成本和浮动盈亏怎么看？',d:'持仓成本用于衡量当前价格相对买入成本的变化；卖出后形成已实现盈亏。账户总资产还会受现金、手续费和汇率变化影响，因此不等于持仓浮动盈亏。',tag:'账户分析'},{id:'quotes',n:'行情数字和走势图可信吗？',d:'必须查看报价来源、行情时间和延迟状态。本系统的第三方报价可能延迟，内置示例价格和示意曲线不是实际行情或历史 K 线，不能据此判断真实市场走势。',tag:'数据识读'}].map((l,i)=><article className="lesson-card" key={l.id}><div className="lesson-top"><span className="lesson-number">0{i+1}</span><span className="lesson-tag">{l.tag}</span></div><h3>{l.n}</h3><p>{l.d}</p><button className={'lesson-check '+(learned.includes(l.id)?'done':'')} onClick={()=>setLearned(a=>a.includes(l.id)?a.filter(x=>x!==l.id):[...a,l.id])}>{learned.includes(l.id)?'已完成学习':'标记为已学'}</button></article>)}</div><section className="panel rule-panel"><div className="panel-head"><h2>三个市场的关键差异</h2><span className="muted small">概览，非完整交易所规则</span></div><div className="table-wrap"><table><thead><tr><th>市场</th><th>常见计价货币</th><th>交易时段（当地时间）</th><th>需要特别注意</th></tr></thead><tbody><tr><td><MarketPill name="A股"/></td><td>CNY</td><td>09:30–11:30、13:00–15:00</td><td>涨跌幅限制、整手、T+1 等规则视证券类别而异</td></tr><tr><td><MarketPill name="港股"/></td><td>HKD</td><td>09:30–12:00、13:00–16:00</td><td>每只证券买卖单位不同，结算与费用结构不同</td></tr><tr><td><MarketPill name="美股"/></td><td>USD</td><td>美东 09:30–16:00</td><td>夏令时、冬令时、盘前盘后及碎股规则</td></tr></tbody></table></div></section></>}
        <footer className="page-footer"><span>PaperTrade · 个人模拟投资学习工具</span><span>不构成投资建议 · 当前报价均为演示数据</span></footer>
      </main>
    </div>
    {modal==='trade'&&<div className="modal-backdrop" onClick={()=>setModal('')}><div className="modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><div><span className="muted small">模拟证券委托</span><h2>{tradeSide} {stock.name}</h2></div><button className="icon-btn" onClick={()=>setModal('')}><X/></button></div><div className="trade-stock-line"><MarketPill name={stock.market}/><span>{stock.symbol}</span><b>{money(stock.price,stock.currency)}</b><span className={changeColor(stock.change)}>{pct(stock.change)}</span></div><div className="rule-summary"><span>类别：{tradeProfile.instrumentType}</span><span>{stock.market==='A股'?(tradeProfile.instrumentType==='B_SHARE'?'T+1 可卖 · T+3 交收':tradeProfile.sameDayRoundTrip?'允许当日回转':'T+1 可卖') : stock.market==='港股'?'T+2 交收 · 可当日卖出':'T+1 交收 · 可当日卖出'}</span><span>可卖数量：{tradeSellableQty} 股</span><span>时段：{tradeSession.label}</span>{tradePosition?.legacyUntrackedQty>0&&<span>旧持仓日期未记录，按已交收持仓兼容处理</span>}</div><div className="form-row"><label>委托方向</label><div className="segmented"><button className={tradeSide==='买入'?'buy-selected':''} onClick={()=>setTradeSide('买入')}>买入</button><button className={tradeSide==='卖出'?'sell-selected':''} onClick={()=>setTradeSide('卖出')}>卖出</button></div></div><div className="form-row"><label>订单类型</label><select value={orderType} onChange={e=>setOrderType(e.target.value)}><option>市价单</option><option>限价单</option></select></div>{orderType==='限价单'&&<div className="form-row"><label>委托价格（{stock.currency}）</label><input type="number" min="0" step="0.01" value={limitPrice} onChange={e=>setLimitPrice(e.target.value)}/></div>}<div className="form-row"><label>委托数量（股）</label><input type="number" min="1" value={quantity} onChange={e=>setQuantity(e.target.value)}/><span className="muted small">交易单位：{tradeProfile.lotVerified?tradeProfile.lotSize+' 股':'未核实'}</span></div><div className="order-estimate"><div><span>预计成交金额</span><b>{money((Number(quantity)||0)*(orderType==='限价单'?Number(limitPrice)||0:stock.price),stock.currency)}</b></div><div><span>预计费用（含佣金与适用规费/税费）</span><b>{money(calculateTradeFees({stock:{...stock,securityType:tradeProfile.instrumentType},side:tradeSide,notional:(Number(quantity)||0)*(orderType==='限价单'?Number(limitPrice)||0:stock.price),settings:account.feeSettings,tradeDate:new Date()}).total,stock.currency)}</b></div></div><div className="risk-hint"><ShieldCheck size={16}/><span>这是虚拟交易。佣金按账户参数模拟，部分产品费用尚未纳入；报价可能延迟，不模拟真实盘口、滑点、部分成交或交易所队列优先级。</span></div><button className={'btn submit-trade '+(tradeSide==='买入'?'buy-btn':'sell-btn')} onClick={executeTrade}>确认{tradeSide}</button></div></div>}
    {modal==='exchange'&&<ExchangeModal account={account} setAccount={setAccount} fxRates={FX} fxData={fxData} onClose={()=>setModal('')} flash={flash}/>}
    {modal==='settings'&&<div className="modal-backdrop" onClick={()=>setModal('')}><div className="modal settings-modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><h2>账户设置</h2><button className="icon-btn" onClick={()=>setModal('')}><X/></button></div><div className="setting-item"><div><b>虚拟初始本金</b><span className="muted small">当前初始基准：{fmtMoney(account.initialBase)}</span></div><button className="btn secondary" onClick={()=>{const v=window.prompt('输入新的人民币初始本金',String(account.initialBase));const next=Number(v);if(v!==null&&Number.isFinite(next)&&next>0){const delta=next-account.initialBase;if(account.cash.CNY+delta<0){flash('减少本金的金额不能超过当前人民币现金余额。');return;}setAccount(a=>({...a,initialBase:next,cash:{...a.cash,CNY:a.cash.CNY+delta}}));flash('初始本金已调整，人民币现金同步调整。');}}}>调整本金</button></div><div className="setting-item"><div><b>模拟券商佣金</b><span className="muted small">佣金并非交易所统一费率；当前参数是可编辑的模拟假设</span></div><div className="backup-actions">{['CNY','HKD','USD'].map(c=><button key={c} className="btn secondary" onClick={()=>{const current=account.feeSettings[c];const rate=window.prompt(c+' 佣金费率（百分比，例如 0.025 表示 0.025%）',String(current.rate*100));if(rate===null)return;const min=window.prompt(c+' 单笔最低佣金（'+c+'）',String(current.min));if(min===null)return;const r=Number(rate),m=Number(min);if(!Number.isFinite(r)||r<0||!Number.isFinite(m)||m<0){flash('费率和最低佣金必须是非负数字。');return;}setAccount(a=>({...a,feeSettings:{...a.feeSettings,[c]:{rate:r/100,min:m}}}));flash(c+' 模拟佣金参数已更新。');}}>{c} 参数</button>)}</div></div><div className="setting-item"><div><b>汇率数据</b><span className="muted small">{fxData.source||'示例数据'} · {fxData.date||'无数据日期'} · {fxData.status==='reference'?'参考汇率已更新':fxData.status==='stale'?'使用缓存/旧汇率':'示例汇率'}</span></div><button className="btn secondary" onClick={async()=>{try{const result=await fetchReferenceRates();setFxData(result);try{localStorage.setItem('papertrade-fx-v1',JSON.stringify(result));}catch{}flash('参考汇率已更新。');}catch(e){flash('汇率更新失败：'+(e.message||'未知错误'));}}}>刷新汇率</button></div><div className="setting-item"><div><b>导出交易记录</b><span className="muted small">下载 CSV 文件</span></div><button className="btn secondary" onClick={exportTrades}>导出</button></div><div className="setting-item"><div><b>账户备份</b><span className="muted small">导出或从 JSON 文件恢复现金、持仓、自选与交易记录</span></div><div className="backup-actions"><button className="btn secondary" onClick={exportAccountBackup}>导出备份</button><button className="btn secondary" onClick={()=>backupInputRef.current?.click()}>导入备份</button><input ref={backupInputRef} type="file" accept="application/json,.json" onChange={importAccountBackup} hidden/></div></div><div className="setting-item"><div><b>重置模拟账户</b><span className="muted small">清空现金变动、持仓和交易记录</span></div><button className="btn danger" onClick={resetAccount}>重置账户</button></div><div className="risk-hint"><ShieldCheck size={16}/><span>账户数据保存在当前浏览器本地。清理浏览器数据可能导致记录丢失。</span></div></div></div>}
    {notice&&<div className="toast">{notice}</div>}
  </div>;
}
function ExchangeModal({account,setAccount,fxRates,fxData,onClose,flash}){
 const [from,setFrom]=useState('CNY'),[to,setTo]=useState('USD'),[amount,setAmount]=useState('1000');
 const received=Number(amount)*fxRates[from]/fxRates[to];const conversionFeeRate=0.001;const netReceived=received*(1-conversionFeeRate);
 function exchange(){const n=Number(amount);if(!n||n<=0||from===to||account.cash[from]<n||!Number.isFinite(received)){flash('请检查兑换金额、币种及可用余额。');return;}const fee=n*conversionFeeRate;setAccount(a=>({...a,cash:{...a.cash,[from]:a.cash[from]-n,[to]:a.cash[to]+(n-fee)*fxRates[from]/fxRates[to]}}));onClose();flash('模拟换汇已完成；使用 '+(fxData.date||'缓存/示例日期')+' 参考汇率，另扣 0.1% 模拟换汇费。');}
 return <div className="modal-backdrop" onClick={onClose}><div className="modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><div><span className="muted small">跨市场资金管理</span><h2>模拟换汇</h2></div><button className="icon-btn" onClick={onClose}><X/></button></div><div className="form-row"><label>转出币种</label><select value={from} onChange={e=>setFrom(e.target.value)}>{['CNY','HKD','USD'].map(c=><option key={c}>{c}</option>)}</select><span className="muted small">可用 {money(account.cash[from],from)}</span></div><div className="form-row"><label>兑换金额</label><input type="number" value={amount} onChange={e=>setAmount(e.target.value)}/></div><div className="exchange-switch"><ArrowLeftRight/></div><div className="form-row"><label>转入币种</label><select value={to} onChange={e=>setTo(e.target.value)}>{['CNY','HKD','USD'].map(c=><option key={c}>{c}</option>)}</select></div><div className="exchange-result"><span>预计到账（扣除 0.1% 模拟换汇费）</span><b>{money(netReceived,to)}</b><small>{fxData.source||'内置示例汇率'} · 汇率日期：{fxData.date||'未取得'} · 1 {from} = {(fxRates[from]/fxRates[to]).toFixed(6)} {to}。参考汇率非实时成交价。</small></div><button className="btn primary submit-trade" onClick={exchange}>确认模拟兑换</button></div></div>;
}
export default App;
