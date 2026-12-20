(function(root){
 const absent=v=>v==null||['','—','-','未识别','待核实','未知'].includes(String(v).trim());
 const normal=v=>String(v??'').normalize('NFKC').replace(/\s+/g,'');
 function knownAmount(r){return !absent(r.raw?.['处罚金额'])&&Number.isFinite(r.amount)&&r.amount>=0}
 function ticketRows(rows){
  const groups=new Map();const result=[];
  for(const r of rows){
   const unit=r.raw?.['被处罚单位（公司）'];const branch=r.raw?.['被处罚单位（分行）']||'';
   if(absent(unit)||!/^\d{4}-\d{2}-\d{2}$/.test(r.published||'')||!knownAmount(r)){result.push({...r,_ticketMembers:[r]});continue}
   const key=JSON.stringify([r.published,normal(unit)+normal(branch),Math.round(r.amount*100)]);
   if(!groups.has(key)){const g={...r,_ticketMembers:[r]};groups.set(key,g);result.push(g)}else{
    const g=groups.get(key);g._ticketMembers.push(r);
    if(r.audience==='机构'&&g.audience!=='机构'){const members=g._ticketMembers;Object.assign(g,r);g._ticketMembers=members}
   }
  }
  for(const g of result)for(const f of ['risk','cause'])g[f]=[...new Set(g._ticketMembers.map(r=>r[f]).filter(Boolean))].join('、');
  return result;
 }
 function amountRows(rows,{min='',max='',top=0}={}){
  const bounded=min!==''||max!=='';const low=min===''?0:Number(min)*10000;const high=max===''?Infinity:Number(max)*10000;
  if((min!==''&&(!Number.isFinite(low)||low<0))||(max!==''&&(!Number.isFinite(high)||high<0))||low>high)return [];
  let out=rows.filter(r=>(!bounded&&!top)||knownAmount(r)&&r.amount>=low&&r.amount<=high);
  if(Number(top)>0)out=[...out].sort((a,b)=>b.amount-a.amount||String(a.raw?.source_key||a.index).localeCompare(String(b.raw?.source_key||b.index))).slice(0,Math.floor(Number(top)));
  return out;
 }
 root.PenaltyMetrics={ticketRows,amountRows,knownAmount};
})(globalThis);
