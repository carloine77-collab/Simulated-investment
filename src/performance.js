export function recordExternalCashFlow(account,{id,type,amount,currency='CNY',fxRateToCNY=1,time=new Date().toISOString(),note=''}={}) {
  if(!account||!['入金','出金'].includes(type)||!id||!['CNY','HKD','USD'].includes(currency))return {ok:false,reason:'资金流水字段无效。'};
  const value=Number(amount),rate=Number(fxRateToCNY);
  if(!Number.isFinite(value)||value<=0||!Number.isFinite(rate)||rate<=0)return {ok:false,reason:'金额和入账汇率必须为正数。'};
  const cash={CNY:0,HKD:0,USD:0,...account.cash};
  const reserved=Number(account.reservedCash?.[currency])||0;
  if(type==='出金'&&value>Number(cash[currency]||0)-reserved+1e-8)return {ok:false,reason:'出金金额超过该币种可用现金，不能动用委托冻结资金。'};
  if((account.externalCashFlows||[]).some(item=>item.id===id))return {ok:false,reason:'资金流水编号重复。'};
  cash[currency]=(Number(cash[currency])||0)+(type==='入金'?value:-value);
  const flow={id,type,amount:value,currency,fxRateToCNY:rate,amountCNY:value*rate,time,note:String(note||'')};
  return {ok:true,account:{...account,cash,externalCashFlows:[flow,...(account.externalCashFlows||[])]},flow};
}

export function calculateMoneyWeightedReturn({initialBase,createdAt,externalCashFlows=[],currentValue,now=new Date()}={}) {
  const initial=Number(initialBase),value=Number(currentValue);
  const start=Date.parse(createdAt||'');
  const end=now instanceof Date?now.getTime():new Date(now).getTime();
  if(!(initial>0)||!(value>=0)||!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return null;
  const flows=[{time:start,amount:-initial}];
  for(const flow of externalCashFlows||[]){
    const time=Date.parse(flow.time||'');
    const amount=Number(flow.amountCNY);
    if(!Number.isFinite(time)||time<start||time>end||!Number.isFinite(amount)||amount<=0)return null;
    flows.push({time,amount:flow.type==='入金'?-amount:amount});
  }
  flows.push({time:end,amount:value});
  flows.sort((a,b)=>a.time-b.time);
  if(flows[0].amount>=0||flows.at(-1).amount<=0)return null;
  const base=flows[0].time;
  const npv=rate=>flows.reduce((sum,flow)=>sum+flow.amount/Math.pow(1+rate,(flow.time-base)/31_557_600_000),0);
  let low=-0.9999,high=100,lowValue=npv(low),highValue=npv(high);
  if(!Number.isFinite(lowValue)||!Number.isFinite(highValue)||lowValue*highValue>0)return null;
  for(let i=0;i<160;i++){
    const mid=(low+high)/2,midValue=npv(mid);
    if(Math.abs(midValue)<0.000001){low=high=mid;break;}
    if(lowValue*midValue<=0){high=mid;highValue=midValue;}else{low=mid;lowValue=midValue;}
  }
  const annualizedReturn=(low+high)/2;
  const netContributions=flows.slice(1,-1).reduce((sum,flow)=>sum-flow.amount,0);
  return {annualizedReturn,profitCNY:value-initial-netContributions,netContributionsCNY:netContributions,cashFlowCount:flows.length-2,periodDays:(end-start)/86_400_000};
}
