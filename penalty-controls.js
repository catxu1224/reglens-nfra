const metricBox=document.createElement('div');metricBox.className='penalty-controls panel';metricBox.innerHTML=`<label>统计口径 <select id="countDimension"><option value="row">处罚条目</option><option value="ticket">罚单（日期＋机构＋金额归并）</option></select></label><span id="countDimensionNote" role="status">每条处罚对象记录分别统计</span>`;
document.getElementById('nfraWorkspace').prepend(metricBox);
const amountBox=document.createElement('div');amountBox.className='penalty-amount-controls';amountBox.innerHTML=`<label>最低金额（万元）<input id="amountMin" type="number" min="0" step="any" placeholder="不限"></label><label>最高金额（万元）<input id="amountMax" type="number" min="0" step="any" placeholder="不限"></label><label>金额排名<select id="amountTop"><option value="0">全部</option><option value="10">Top 10</option><option value="20">Top 20</option><option value="50">Top 50</option><option value="100">Top 100</option></select></label><button id="clearAmount" type="button" class="ghost-btn">清除金额筛选</button><span id="amountFilterNote" role="status"></span>`;
document.querySelector('#detailsView .detail-filters').append(amountBox);
const metricStyle=document.createElement('style');metricStyle.textContent='.penalty-controls,.penalty-amount-controls{display:flex;align-items:end;flex-wrap:wrap;gap:16px;padding:16px}.penalty-controls{margin:12px 0}.penalty-amount-controls{grid-column:1/-1;width:100%;padding:8px 0}.penalty-controls label,.penalty-amount-controls label{display:flex;flex-direction:column;gap:6px;font-size:13px}.penalty-controls select,.penalty-amount-controls input,.penalty-amount-controls select{min-height:38px;padding:8px 12px;border:1px solid #cbd5cf;border-radius:8px;background:#fff;color:#24382e}.penalty-amount-controls input{width:160px}.penalty-controls span,.penalty-amount-controls span{font-size:12px;color:#62776a;max-width:680px}';document.head.append(metricStyle);
const selectedRowsBeforeTickets=selectedRows;
selectedRows=function(){const rows=selectedRowsBeforeTickets();return document.getElementById('countDimension').value==='ticket'?PenaltyMetrics.ticketRows(rows):rows};
const applyDetailBeforeAmounts=applyDetail;
applyDetail=function(){
 const aggregateRows=filtered;
 try{filtered=aggregateRows.flatMap(r=>r._ticketMembers||[r]);applyDetailBeforeAmounts()}finally{filtered=aggregateRows}
 const opts={min:document.getElementById('amountMin').value,max:document.getElementById('amountMax').value,top:Number(document.getElementById('amountTop').value)};
 const ticketMode=document.getElementById('countDimension').value==='ticket';const ranked=PenaltyMetrics.amountRows(ticketMode?PenaltyMetrics.ticketRows(detailFiltered):detailFiltered,opts);detailFiltered=ticketMode?ranked.flatMap(r=>r._ticketMembers||[r]):ranked;detailPage=1;renderDetailTable();if(ticketMode)document.getElementById('detailSummary').textContent=`共 ${ranked.length.toLocaleString()} 张罚单 · ${detailFiltered.length.toLocaleString()} 条处罚对象记录`;
 document.getElementById('amountFilterNote').textContent=(opts.min!==''&&opts.max!==''&&Number(opts.min)>Number(opts.max))?'最低金额不能大于最高金额':(opts.min!==''||opts.max!==''||opts.top)?'先按当前条件筛选，再按金额取 Top；金额未知的记录不参与。Top 按当前统计口径选取。':'';
};
document.getElementById('countDimension').addEventListener('change',()=>{
 const ticket=document.getElementById('countDimension').value==='ticket';
 document.getElementById('countDimensionNote').textContent=ticket?'同日期、同机构（含分支）、同金额视作一张罚单，金额只累计一次；缺字段保持独立。明细仍展示原始条目。':'每条处罚对象记录分别统计';
 document.getElementById('kpiRecords').parentElement.querySelector('.kpi-label').textContent=ticket?'罚单数':'处罚条目';document.querySelector('.trend-legend span:first-child').lastChild.textContent=ticket?'罚单':'处罚条目';apply();
});
const audienceCountsBeforeTickets=renderAudienceCounts;
renderAudienceCounts=function(rows){if(document.getElementById('countDimension').value!=='ticket')return audienceCountsBeforeTickets(rows);let institution=0,person=0;for(const r of rows){const members=r._ticketMembers||[r];if(members.some(x=>x.audience==='机构'))institution++;if(members.some(x=>x.audience==='个人'))person++}document.getElementById('institutionCount').textContent=institution.toLocaleString();document.getElementById('personCount').textContent=person.toLocaleString();document.getElementById('audienceUnknown').textContent='机构/个人为涉及该对象的罚单数，同一罚单可能同时计入两类，不可相加。'};
for(const id of ['amountMin','amountMax','amountTop'])document.getElementById(id).addEventListener('input',applyDetail);
function clearAmountControls(){document.getElementById('amountMin').value='';document.getElementById('amountMax').value='';document.getElementById('amountTop').value='0'}
document.getElementById('clearAmount').addEventListener('click',()=>{clearAmountControls();applyDetail()});
document.getElementById('resetBtn').addEventListener('click',()=>{clearAmountControls();applyDetail()});
if(records.length)apply();
