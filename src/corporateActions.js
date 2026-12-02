export function applyCorporateAction(account, action, now = new Date()) {
  const current=now instanceof Date?now:new Date(now);
  if(!account||typeof account!=='object')return {ok:false,reason:'账户账本无效。'};
  if(!action?.id||!action.securityId||!action.effectiveDate||!action.verified||!/^https:\/\//i.test(String(action.sourceUrl||'')))return {ok:false,reason:'公司行动必须包含唯一编号、证券、日期、已核验确认和 HTTPS 公告来源。'};
  if(!/^\d{4}-\d{2}-\d{2}$/.test(action.effectiveDate)||Date.parse(action.effectiveDate+'T00:00:00Z')>current.getTime())return {ok:false,reason:'公司行动生效日期无效或尚未到达。'};
  const history=Array.isArray(account.corporateActionHistory)?account.corporateActionHistory:[];
  if(history.some(item=>item.id===action.id))return {ok:false,reason:'该公司行动已经入账，不能重复处理。'};
  const index=(account.positions||[]).findIndex(position=>(position.securityId||position.id)===action.securityId);
  if(index<0)return {ok:false,reason:'账户中不存在该证券持仓，无法自动调整公司行动。'};
  const positions=[...account.positions];
  const position={...positions[index]};
  const currency=position.currency||'CNY';
  if(!['CNY','HKD','USD'].includes(currency))return {ok:false,reason:'公司行动币种不受支持。'};
  let next={...account,positions,corporateActionHistory:history};
  if(action.type==='split'||action.type==='stock_dividend'){
    const ratio=action.type==='split'?Number(action.newSharesPerOldShare):1+Number(action.additionalSharesPerOldShare);
    if(!Number.isFinite(ratio)||ratio<=0)return {ok:false,reason:'拆股或送股比例必须为正数。'};
    const newQty=Number(position.qty)*ratio;
    const lots=(Array.isArray(position.lots)?position.lots:[]).map(lot=>({...lot,qty:Number(lot.qty)*ratio,price:Number(lot.price||position.avg)/ratio}));
    const legacy=Number(position.legacyUntrackedQty)||0;
    if(Math.abs(newQty-Math.round(newQty))>1e-8||lots.some(lot=>Math.abs(lot.qty-Math.round(lot.qty))>1e-8)||Math.abs(legacy*ratio-Math.round(legacy*ratio))>1e-8)return {ok:false,reason:'拆股后产生碎股；当前账户批次账本尚不支持现金结算碎股，请先核对公司行动比例。'};
    positions[index]={...position,qty:Math.round(newQty),avg:Number(position.avg)/ratio,last:Number(position.last)/ratio,lots,legacyUntrackedQty:Math.round(legacy*ratio),corporateActionAdjustedAt:current.toISOString()};
    next={...next,positions,corporateActionHistory:[{...action,appliedAt:current.toISOString(),ratio,newQuantity:Math.round(newQty)},...history]};
  }else if(action.type==='cash_dividend'){
    const perShare=Number(action.amountPerShare);
    const eligible=Number(action.eligibleQuantity);
    if(!Number.isFinite(perShare)||perShare<=0||!Number.isFinite(eligible)||eligible<=0||eligible>Number(position.qty))return {ok:false,reason:'每股股息或当前可登记股数无效。'};
    const amount=perShare*eligible;
    const paymentDate=String(action.paymentDate||action.effectiveDate);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate))return {ok:false,reason:'股息支付日期无效。'};
    const pendingSettlements=[...(account.pendingSettlements||[])];
    const cash={CNY:0,HKD:0,USD:0,...account.cash};
    const cashCredited=paymentDate<=current.toISOString().slice(0,10);
    if(cashCredited)cash[currency]=(Number(cash[currency])||0)+amount;
    else pendingSettlements.unshift({id:'corp-dividend:'+action.id,securityId:action.securityId,market:position.market,currency,amount,settlementDate:paymentDate,cashCredited:false,type:'现金分红',sourceUrl:action.sourceUrl});
    next={...account,cash,pendingSettlements,corporateActionHistory:[{...action,appliedAt:current.toISOString(),eligibleQuantity:eligible,amount,currency,cashCredited},...history]};
  }else return {ok:false,reason:'暂不支持该公司行动类型。'};
  return {ok:true,account:next};
}
