if(location.protocol==='file:'){location.replace('http://localhost:4173/reglens');}
const REGULATOR=(['pboc','safe'].includes(new URLSearchParams(location.search).get('regulator'))?new URLSearchParams(location.search).get('regulator'):'nfra');
const SOURCE='/api/penalties?regulator='+REGULATOR;
const DATA_START='2024-01-01';
function todayChina(){const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());const get=type=>parts.find(part=>part.type===type).value;return `${get('year')}-${get('month')}-${get('day')}`}
const $=s=>document.querySelector(s);
let records=[], filtered=[], detailFiltered=[], page=1, detailPage=1, pageSize=8, geoFeatures=[];
const fieldAliases={company:['被处罚单位（公司）','公司','party_name'],branch:['被处罚单位（分行）','分行'],person:['被处罚个人'],audience:['处罚对象'],institutionType:['机构类型','银行类型'],sector:['机构大类'],decisionNo:['文号','决定书文号'],region:['地区'],authority:['处罚机关','决定机关','机关'],violation:['违法违规事实','违法违规行为','violation_text'],decision:['处罚决定','处罚内容','penalty_text'],legal:['处罚依据','legal_basis'],amount:['处罚金额'],published:['发布时间','发布日期','published_date'],risk:['合规风险点'],type:['处罚类型'],cause:['处罚案由'],url:['处罚书url','notice_url'],updated:['update_time']};
const provinceNames=['北京','天津','河北','山西','内蒙古','辽宁','吉林','黑龙江','上海','江苏','浙江','安徽','福建','江西','山东','河南','湖北','湖南','广东','广西','海南','重庆','四川','贵州','云南','西藏','陕西','甘肃','青海','宁夏','新疆'];
const mapPos={北京:[72,22],天津:[78,28],河北:[70,34],山西:[60,39],内蒙古:[50,19],辽宁:[84,25],吉林:[91,19],黑龙江:[96,11],上海:[80,54],江苏:[74,48],浙江:[77,59],安徽:[68,52],福建:[77,70],江西:[66,68],山东:[73,39],河南:[61,49],湖北:[58,61],湖南:[56,71],广东:[65,84],广西:[53,84],海南:[55,96],重庆:[48,65],四川:[39,67],贵州:[45,79],云南:[34,84],西藏:[18,77],陕西:[47,48],甘肃:[34,43],青海:[24,58],宁夏:[40,42],新疆:[8,35]};
const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function parseCSVText(text){const rows=[];let row=[],field='',quoted=false;for(let i=0;i<text.length;i++){const ch=text[i];if(quoted){if(ch==='"'&&text[i+1]==='"'){field+='"';i++}else if(ch==='"')quoted=false;else field+=ch}else if(ch==='"'&&field==='')quoted=true;else if(ch===','){row.push(field);field=''}else if(ch==='\n'){row.push(field);rows.push(row);row=[];field=''}else if(ch==='\r'&&text[i+1]==='\n'){}else field+=ch}if(field!==''||row.length){row.push(field);rows.push(row)}const head=(rows.shift()||[]).map(x=>x.replace(/^\ufeff/,''));return rows.filter(r=>r.some(v=>v!=='')).map(r=>Object.fromEntries(head.map((k,i)=>[k,r[i]??''])))}
function decodeCsv(buf){const u8=new Uint8Array(buf);let utf=new TextDecoder('utf-8').decode(u8);if((utf.match(/�/g)||[]).length>2)utf=new TextDecoder('gb18030').decode(u8);return utf}
function pick(row,names){for(const n of names){if(Object.prototype.hasOwnProperty.call(row,n)&&String(row[n]||'').trim())return String(row[n]).trim()}return ''}
function inferType(r){const s=(r.company+' '+r.branch+' '+r.violation).toLowerCase();if(/银行|支行|农商|信用社/.test(s))return '银行';if(/保险|人寿|财产险|再保险/.test(s))return '保险';if(/信托/.test(s))return '信托';if(/证券|基金|期货/.test(s))return '证券及资管';if(/消费金融|融资租赁|金融租赁|资产管理/.test(s))return '非银金融';return '其他'}
function inferRegion(r){const s=r.region+' '+r.authority+' '+r.company+' '+r.branch;for(const p of provinceNames){if(s.includes(p))return p+(p==='北京'||p==='天津'||p==='上海'||p==='重庆'?'市':'省')}return '其他/未识别'}
function inferTypeOfPenalty(r){if(r.type)return r.type;const s=r.decision+' '+r.violation;if(/禁止|撤销|吊销|取消/.test(s))return '资格/业务限制';if(/没收/.test(s))return '没收违法所得';if(/警告/.test(s)&&/罚款/.test(s))return '警告、罚款';if(/警告/.test(s))return '警告';if(/罚款|罚没/.test(s))return '罚款';return '其他'}
function inferRisk(r){if(r.risk)return r.risk;const s=r.violation+' '+r.decision;const out=[];if(/数据|报送|报告|报表|信息科技|系统/.test(s))out.push('数据与科技');if(/贷款|授信|信贷|贷后|资金/.test(s))out.push('信贷管理');if(/保险|保单|条款|费率|核保|理赔/.test(s))out.push('保险业务');if(/公司治理|董事|股东|关联交易/.test(s))out.push('公司治理');if(/消费者|投诉|销售|适当性/.test(s))out.push('消费者保护');return out.join('、')||'其他/待研判'}
function inferCause(r){if(r.cause)return r.cause;const s=r.violation+' '+r.decision;const out=[];if(/不准确|不真实|虚假|编制虚假/.test(s))out.push('数据/资料不真实');if(/不到位|不审慎|不尽职|不规范/.test(s))out.push('审慎经营不到位');if(/挪用|套取|回流/.test(s))out.push('资金使用违规');if(/未按规定|违反|超出/.test(s))out.push('违反监管规定');return out.join('、')||'其他案由'}
function parseMoney(v){if(typeof v==='number')return v;const s=String(v||'').replace(/,/g,'');const n=s.match(/[0-9]+(?:\.[0-9]+)?/);if(!n)return 0;const x=Number(n[0]);return /亿/.test(s)?x*1e8:/万/.test(s)?x*1e4:x}
function normalize(row,i){const r={raw:row,company:pick(row,fieldAliases.company),branch:pick(row,fieldAliases.branch),person:pick(row,fieldAliases.person),audience:pick(row,fieldAliases.audience),institutionType:pick(row,fieldAliases.institutionType),sector:pick(row,fieldAliases.sector),decisionNo:pick(row,fieldAliases.decisionNo),region:pick(row,fieldAliases.region),authority:pick(row,fieldAliases.authority),violation:pick(row,fieldAliases.violation),decision:pick(row,fieldAliases.decision),legal:pick(row,fieldAliases.legal),amount:parseMoney(pick(row,fieldAliases.amount)),published:pick(row,fieldAliases.published),risk:pick(row,fieldAliases.risk),type:pick(row,fieldAliases.type),cause:pick(row,fieldAliases.cause),url:pick(row,fieldAliases.url),updated:pick(row,fieldAliases.updated),index:i};r.company=r.company||r.branch||r.person||'未标注当事人';r.institutionType=r.institutionType||inferType(r);r.region=inferRegion(r);r.type=inferTypeOfPenalty(r);r.risk=inferRisk(r);r.cause=inferCause(r);r.search=Object.values(row).join(' ').toLowerCase();return r}
function money(n){return n>=1e8?(n/1e8).toFixed(2)+'亿':n>=1e4?(n/1e4).toFixed(1)+'万':Math.round(n).toLocaleString()+'元'}
function uniq(field,rows=records){return [...new Set(rows.map(r=>r[field]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'))}
function fillSelect(id,values,first){const el=$(id);el.innerHTML=`<option value="all">${first}</option>`+values.map(v=>`<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('')}
function refreshFilters(){fillSelect('#periodFilter',uniq('published').map(d=>d.slice(0,7)).filter(Boolean),'全部已采集');fillSelect('#institutionFilter',uniq('institutionType'),'全部机构');fillSelect('#regionFilter',uniq('region'),'全部地区');fillSelect('#penaltyTypeFilter',uniq('type'),'全部类型');fillSelect('#riskFilter',uniq('risk'),'全部风险点');fillSelect('#causeFilter',uniq('cause'),'全部案由');const max=records.map(r=>r.published).filter(Boolean).sort().pop()||'—';$('#asOfLabel').textContent=`共 ${records.length.toLocaleString()} 条 · 更新至 ${max}`}
function selectedRows(){const p=$('#periodFilter').value,i=$('#institutionFilter').value,g=$('#regionFilter').value,t=$('#penaltyTypeFilter').value;return records.filter(r=>(p==='all'||r.published.startsWith(p))&&(i==='all'||r.institutionType===i)&&(g==='all'||r.region===g)&&(t==='all'||r.type===t))}
function apply(){filtered=selectedRows();page=1;renderDashboard();applyDetail()}
function renderDashboard(){const rows=filtered,total=rows.length,amount=rows.reduce((s,r)=>s+r.amount,0);$('#kpiRecords').textContent=total.toLocaleString();$('#kpiAmount').textContent=amount?money(amount):'待解析';const knownAmounts=REGULATOR==='safe'?rows.filter(r=>String(r.raw['处罚金额']??'').trim()!=='').length:total;$('#kpiAverage').textContent=amount&&knownAmounts?money(amount/knownAmounts):'—';if(REGULATOR==='safe'){$('#kpiAmount').parentElement.querySelector('.kpi-foot').textContent=`已知金额 ${knownAmounts}/${total} 条；未知金额不计入`;$('#kpiAverage').parentElement.querySelector('.kpi-foot').textContent='仅按已知金额记录计算';}renderInstitutionSummary(rows);renderAuthoritySummary(rows);renderAudienceCounts(rows);renderMap(rows);renderRiskCloud(rows);renderBubbles(rows);renderInsights(rows);drawTrend(rows)}
function countBy(rows,key){const c={};rows.forEach(r=>{const vals=tokens(r[key]||'其他');(vals.length?vals:['其他']).forEach(v=>c[v]=(c[v]||0)+1)});return Object.entries(c).sort((a,b)=>b[1]-a[1])}
function renderBars(sel,arr,limit=6){const max=arr[0]?.[1]||1;$(sel).innerHTML=arr.slice(0,limit).map(([n,v])=>`<div class="theme-row"><span>${escapeHtml(n)}</span><div class="bar-track"><div class="bar-fill" style="width:${v/max*100}%"></div></div><span class="theme-count">${v}</span></div>`).join('')||'<p class="subtitle">暂无匹配数据</p>'}
function renderRanks(rows){const arr=countBy(rows,'authority');$('#authorityRank').innerHTML=arr.slice(0,8).map(([n,v],i)=>`<div class="rank-row"><span class="rank-number">${String(i+1).padStart(2,'0')}</span><span class="rank-name">${escapeHtml(n)}</span><span class="rank-value">${v} 条</span></div>`).join('')||'<p class="subtitle">暂无匹配数据</p>'}
function shortProvince(name){return String(name||'').replace(/特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|省|市/g,'')}
function geoPath(geometry,project){const drawRing=ring=>ring.map((pt,i)=>`${i?'L':'M'}${project(pt)[0].toFixed(2)},${project(pt)[1].toFixed(2)}`).join('')+'Z';if(!geometry)return'';if(geometry.type==='Polygon')return geometry.coordinates.map(drawRing).join('');if(geometry.type==='MultiPolygon')return geometry.coordinates.flat().map(drawRing).join('');return''}
function renderMap(rows){const counts={};rows.forEach(r=>counts[shortProvince(r.region)]=(counts[shortProvince(r.region)]||0)+1);const max=Math.max(...Object.values(counts),1);const top=Object.entries(counts).sort((a,b)=>b[1]-a[1])[0];$('#mapTopLabel').textContent=top?`最高：${top[0]} ${top[1]} 条`:'';if(!geoFeatures.length){const dots=provinceNames.map(p=>{const label=p+(p==='北京'||p==='天津'||p==='上海'||p==='重庆'?'市':'省');const v=counts[p]||counts[shortProvince(label)]||0;const [x,y]=mapPos[p];const size=5+Math.sqrt(v/Math.max(max,1))*15;return `<g class="map-dot"><circle cx="${x}" cy="${y}" r="${size.toFixed(1)}" fill="#77aa84"></circle><text x="${x}" y="${y+3}" text-anchor="middle">${p}</text></g>`}).join('');$('#chinaMap').innerHTML=`<svg viewBox="0 0 110 108"><path class="china-outline" d="M8 35 L18 25 32 20 46 10 61 13 75 7 96 13 102 26 94 35 99 48 91 58 86 71 75 75 70 91 57 100 44 93 31 97 22 84 13 73 18 59 7 49Z"></path>${dots}</svg>`;return}const all=geoFeatures.flatMap(f=>{const c=f.geometry?.coordinates||[];return f.geometry?.type==='Polygon'?c.flat(1):c.flat(2)}).flat();const lons=all.map(p=>p[0]),lats=all.map(p=>p[1]),minLon=Math.min(...lons),maxLon=Math.max(...lons),minLat=Math.min(...lats),maxLat=Math.max(...lats),project=([lon,lat])=>[(lon-minLon)/(maxLon-minLon)*100,(maxLat-lat)/(maxLat-minLat)*72];const shapes=geoFeatures.map(f=>{const name=f.properties?.name||'',key=shortProvince(name),v=counts[key]||0,color=v?`hsl(${150-Math.round(v/max*75)}, ${48+Math.round(v/max*20)}%, ${48-Math.round(v/max*15)}%)`:'#e4eee6';const center=f.properties?.centroid||f.properties?.center;const xy=center?project(center):[0,0];return `<g class="map-region" data-region="${escapeHtml(key)}"><path d="${geoPath(f.geometry,project)}" fill="${color}" stroke="#fff" stroke-width=".22"></path>${center?`<text x="${xy[0].toFixed(2)}" y="${xy[1].toFixed(2)}" text-anchor="middle">${escapeHtml(key)}</text>`:''}<title>${escapeHtml(name)}：${v} 条</title></g>`}).join('');$('#chinaMap').innerHTML=`<svg viewBox="0 0 100 72" role="img" aria-label="中国省级处罚热力图">${shapes}</svg><div class="map-legend"><span>少</span><i></i><i></i><i></i><i></i><span>多</span></div>`}
function renderBubbles(rows){
  const combos=new Map();
  rows.forEach(row=>{
    const institution=row.institutionType||'未识别';
    for(const risk of new Set(tokens(row.risk||'未识别'))){
      const key=JSON.stringify([risk,institution]);
      combos.set(key,(combos.get(key)||0)+1);
    }
  });
  const arr=[...combos].sort((a,b)=>b[1]-a[1]).slice(0,18);
  const risks=[...new Set(arr.map(([key])=>JSON.parse(key)[0]))];
  const institutions=[...new Set(arr.map(([key])=>JSON.parse(key)[1]))];
  const max=Math.max(1,...arr.map(([,count])=>count));
  const H=410,L=175,R=24,T=25,B=145,W=Math.max(950,L+R+risks.length*125);
  const x=(name)=>(L+(risks.indexOf(name)+.5)*(W-L-R)/Math.max(1,risks.length));
  const y=(name)=>(T+(institutions.indexOf(name)+.5)*(H-T-B)/Math.max(1,institutions.length));
  const marks=arr.map(([key,count])=>{
    const [risk,institution]=JSON.parse(key),radius=8+Math.sqrt(count/max)*22;
    return `<g class="bubble" data-risk="${escapeHtml(risk)}" data-institution="${escapeHtml(institution)}"><circle cx="${x(risk)}" cy="${y(institution)}" r="${radius}" fill="#176b4d" opacity=".78"></circle><text x="${x(risk)}" y="${y(institution)+3}" text-anchor="middle">${count}</text><title>${escapeHtml(risk)} × ${escapeHtml(institution)}：${count} 条</title></g>`;
  }).join('');
  const xlabels=risks.map(name=>`<text x="${x(name)}" y="${H-B+14}" transform="rotate(-45 ${x(name)} ${H-B+14})" text-anchor="end"><title>${escapeHtml(name)}</title>${escapeHtml(name.length>16?name.slice(0,15)+'…':name)}</text>`).join('');
  const ylabels=institutions.map(name=>`<text x="${L-10}" y="${y(name)+3}" text-anchor="end">${escapeHtml(name)}</text>`).join('');
  $('#bubbleChart').innerHTML=`<svg viewBox="0 0 ${W} ${H}" style="width:${W}px;min-width:100%;height:100%" role="img" aria-label="合规风险点与机构类型气泡图"><line x1="${L}" y1="${T}" x2="${L}" y2="${H-B}" class="axis"></line><line x1="${L}" y1="${H-B}" x2="${W-R}" y2="${H-B}" class="axis"></line>${marks}${xlabels}${ylabels}<text x="${W/2}" y="${H-8}" text-anchor="middle" class="axis-title">合规风险点</text><text x="20" y="${H/2}" transform="rotate(-90 20 ${H/2})" text-anchor="middle" class="axis-title">机构类型</text></svg>`;
  document.querySelectorAll('.bubble').forEach(el=>el.addEventListener('click',()=>{
    filterState.institutionFilter.clear();filterState.institutionFilter.add(el.dataset.institution);
    filterState.riskFilter.clear();filterState.riskFilter.add(el.dataset.risk);
    buildFilter('institutionFilter',sectorInstitutionOptions());
    buildFilter('riskFilter',TAXONOMY.risk);
    apply();showView('details');
  }));
}
function renderInsights(rows){const top=countBy(rows,'risk')[0],region=countBy(rows,'region')[0],type=countBy(rows,'type')[0];$('#insights').innerHTML=[`当前筛选共 <b>${rows.length}</b> 条处罚，最高频合规风险点为 <b>${escapeHtml(top?.[0]||'暂无')}</b>（${top?.[1]||0} 条）。`,`地区上，<b>${escapeHtml(region?.[0]||'暂无')}</b> 处罚最多（${region?.[1]||0} 条）；机构类型集中在 <b>${escapeHtml(countBy(rows,'institutionType')[0]?.[0]||'暂无')}</b>。`,`处罚类型中 <b>${escapeHtml(type?.[0]||'暂无')}</b> 占比最高。分类字段为空的记录已用规则标签标识，适合在“数据质量”中复核。`].map((x,i)=>`<div class="insight"><strong>0${i+1}</strong><span>${x}</span></div>`).join('')}
function drawTrend(rows){const canvas=$('#trendChart'),ctx=canvas.getContext('2d'),W=canvas.clientWidth||700,H=canvas.clientHeight||215,dpr=window.devicePixelRatio||1;canvas.width=W*dpr;canvas.height=H*dpr;ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,W,H);const months=[...new Set(rows.map(r=>r.published.slice(0,7)).filter(Boolean))].sort().slice(-12),vals=months.map(m=>rows.filter(r=>r.published.startsWith(m)).length),max=Math.max(...vals,1),pad=28,base=H-28;ctx.strokeStyle='#e8eee9';for(let i=0;i<4;i++){const y=14+i*(base-14)/3;ctx.beginPath();ctx.moveTo(pad,y);ctx.lineTo(W-8,y);ctx.stroke()}const bw=Math.max(5,(W-pad-8)/Math.max(months.length,1)-8);vals.forEach((v,i)=>{const x=pad+i*((W-pad-8)/Math.max(months.length,1))+4,y=base-v/max*(base-22);ctx.fillStyle='#176b4d';ctx.fillRect(x,y,bw,base-y);ctx.fillStyle='#849087';ctx.font='10px DM Mono';ctx.textAlign='center';ctx.fillText((months[i]||'').slice(5),x+bw/2,H-8)});}
function renderDetailTable(){
  if($('#downloadFiltered')) $('#downloadFiltered').disabled=detailFiltered.length===0;
  const start=(detailPage-1)*pageSize,rows=detailFiltered.slice(start,start+pageSize);
  $('#detailsBody').innerHTML=rows.map(r=>`<tr data-id="${r.index}"><td><b>${escapeHtml(r.company)}</b><div class="sub-cell">${escapeHtml(r.branch)}</div></td><td>${escapeHtml(r.person||'—')}</td><td>${escapeHtml(r.audience||'未识别')}</td><td>${escapeHtml(r.institutionType)}</td><td>${escapeHtml(r.region)}</td><td>${escapeHtml(r.decisionNo||'待补')}</td><td><div class="raw-cell">${escapeHtml(r.violation||'—')}</div></td><td><span class="tag">${escapeHtml(r.risk)}</span></td><td><span class="tag pale">${escapeHtml(r.cause)}</span></td><td>${escapeHtml(r.type)}</td><td class="amount">${r.amount?money(r.amount):'待解析'}</td><td>${escapeHtml(r.authority||'—')}</td><td>${escapeHtml(r.published||'—')}</td></tr>`).join('')||'<tr><td colspan="13" class="empty">暂无匹配记录</td></tr>';
  const pages=Math.ceil(detailFiltered.length/pageSize);
  $('#detailSummary').textContent=`共 ${detailFiltered.length.toLocaleString()} 条记录`;
  $('#detailPageInfo').textContent=`${pages?detailPage:0} / ${pages||1}`;
  $('#detailPrev').disabled=detailPage<=1;$('#detailNext').disabled=detailPage>=pages||!pages;
}
function applyDetail(){const q=($('#detailSearch')?.value||'').toLowerCase(),risk=$('#riskFilter')?.value||'all',cause=$('#causeFilter')?.value||'all';detailFiltered=filtered.filter(r=>(risk==='all'||r.risk===risk)&&(cause==='all'||r.cause===cause)&&(!q||r.search.includes(q)||`${r.company} ${r.branch} ${r.person} ${r.audience} ${r.institutionType} ${r.region} ${r.risk} ${r.cause} ${r.type} ${r.authority}`.toLowerCase().includes(q)));detailPage=1;renderDetailTable()}
function showView(v){document.getElementById('overviewInsights').hidden=v!=='overview';document.querySelectorAll('.nav-item').forEach(b=>b.classList.toggle('active',b.dataset.view===v));document.querySelectorAll('.view').forEach(x=>x.classList.remove('active-view'));$(`#${v}View`).classList.add('active-view');if(v==='themes')renderThemes();if(v==='cases')renderCases();if(v==='quality')renderQuality();if(v==='details')applyDetail()}
function renderThemes(){const rows=filtered;const cards=[['合规风险点','risk'],['处罚案由','cause'],['处罚类型','type']];$('#themeCards').innerHTML=cards.map(([title,key])=>{const a=countBy(rows,key).slice(0,8);return `<article class="theme-card"><h3>${title}</h3>${a.map(([n,v])=>`<button type="button" class="mini-rank risk-drill" data-risk-field="${key}" data-risk-value="${escapeHtml(n)}"><span>${escapeHtml(n)}</span><b>${v} ↗</b></button>`).join('')||'<p>暂无数据</p>'}</article>`}).join('')}
function renderCases(){const top=[...filtered].sort((a,b)=>b.amount-a.amount).slice(0,8);$('#caseGrid').innerHTML=top.map((r,i)=>`<article class="case-card"><div class="case-num">${String(i+1).padStart(2,'0')}</div><div><h3>${escapeHtml(r.company)}</h3><p>${escapeHtml(r.decision||r.violation||'—')}</p><span class="tag">${money(r.amount)}</span><button type="button" class="case-open" data-case-id="${r.index}">查看处罚详情 ↗</button></div></article>`).join('')||'<p class="subtitle">暂无案例</p>'}
function renderQuality(){
 const absent=value=>!value||['未识别','其他/未识别'].includes(value);
 const cards=[['数据条数',records.length,'已加载的全部记录'],['机构类型待识别',records.filter(r=>absent(r.raw['机构类型'])).length,'以原始字段为准'],['地区待识别',records.filter(r=>absent(r.raw['地区'])).length,'未知地区保留为待识别'],['风险点待识别',records.filter(r=>absent(r.raw['合规风险点'])).length,'未命中分类规则的记录'],['处罚依据未披露',records.filter(r=>!r.raw['处罚依据']).length,'来源材料未提供或待核实时留空'],['金额未解析',records.filter(r=>!r.raw['处罚金额']).length,'警告等非金额处罚可能没有金额']];
 $('#qualityGrid').innerHTML=cards.map(([label,count,note],i)=>`<article class="quality-card ${i&&count?'warn-card':''}"><span class="quality-status">${i===0?'已加载':count?'需复核':'完整'}</span><h3>${label}</h3><div class="big">${count.toLocaleString()} 条</div><p>${note}</p></article>`).join('');
}

function openDrawer(id){
  const r=records.find(x=>x.index===Number(id));if(!r)return;
  const title=r.audience==='个人'&&r.person?r.person:r.company;
  $('#drawerContent').innerHTML=`<p class="eyebrow">PENALTY RECORD</p><h2 class="drawer-title">${escapeHtml(title)}</h2><div class="drawer-meta"><div class="meta-item"><label>处罚对象 · 被处罚个人</label><div>${escapeHtml(r.audience||'未识别')} · ${escapeHtml(r.person||'—')}</div></div><div class="meta-item"><label>被处罚单位 · 分行</label><div>${escapeHtml(r.company)} · ${escapeHtml(r.branch||'—')}</div></div><div class="meta-item"><label>机构类型 · 地区</label><div>${escapeHtml(r.institutionType)} · ${escapeHtml(r.region)}</div></div><div class="meta-item"><label>风险点 · 案由 · 类型</label><div>${escapeHtml(r.risk)} · ${escapeHtml(r.cause)} · ${escapeHtml(r.type)}</div></div><div class="meta-item"><label>文号 · 处罚机关</label><div>${escapeHtml(r.decisionNo||'待补')} · ${escapeHtml(r.authority||'—')}</div></div><div class="meta-item"><label>发布日期</label><div>${escapeHtml(r.published||'—')}</div></div></div><div class="drawer-quote"><b>违法违规事实</b><br>${escapeHtml(r.violation||'—')}</div><div class="drawer-quote"><b>处罚决定</b><br>${escapeHtml(r.decision||'—')}</div>${r.legal?`<div class="drawer-quote"><b>处罚依据</b><br>${escapeHtml(r.legal)}</div>`:''}${r.url?`<a class="drawer-link" href="${escapeHtml(r.url)}" target="_blank" rel="noreferrer">打开官方处罚书 ↗</a>`:''}`;
  $('#drawer').classList.add('open');
  if (REGULATOR==='pboc') renderPbocNoticeFields(r);
  else if (/^[a-f0-9]{64}$/.test(r.raw.source_key || '')) loadPenaltyKnowledge(r.raw.source_key);
}

async function loadPenaltyKnowledge(sourceKey) {
  const related = document.createElement('div');
  related.className = 'drawer-quote';
  related.textContent = '正在查找共享制度依据…';
  $('#drawerContent').append(related);
  try {
    const response = await fetch(`/api/knowledge/graph/${sourceKey}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const graph = await response.json();
    const documents = graph.nodes.filter(node => node.kind === 'document');
    related.textContent = documents.length ? '知识库已匹配的制度依据' : '共享知识库暂未收录此罚单明确引用的制度。';
    for (const { id, title } of documents) {
      const link = document.createElement('a');
      link.className = 'drawer-link';
      link.href = `/regwiki?view=document&id=${encodeURIComponent(id)}`;
      link.textContent = title;
      related.append(link);
    }
    const graphLink = document.createElement('a');
    graphLink.className = 'drawer-link';
    graphLink.href = `/regwiki?view=graph&id=${sourceKey}`;
    graphLink.textContent = '查看共享知识图谱';
    related.append(graphLink);
  } catch {
    related.textContent = '共享制度依据暂时无法读取。';
  }
}
function bind(){document.querySelectorAll('.nav-item').forEach(b=>b.addEventListener('click',()=>showView(b.dataset.view)));$('#detailSearch').addEventListener('input',applyDetail);$('#detailsBody').addEventListener('click',e=>{const tr=e.target.closest('tr[data-id]');if(tr)openDrawer(tr.dataset.id)});$('#closeDrawer').addEventListener('click',()=>$('#drawer').classList.remove('open'));$('.drawer-backdrop').addEventListener('click',()=>$('#drawer').classList.remove('open'));$('#detailPrev').addEventListener('click',()=>{if(detailPage>1){detailPage--;renderDetailTable()}});$('#detailNext').addEventListener('click',()=>{if(detailPage<Math.ceil(detailFiltered.length/pageSize)){detailPage++;renderDetailTable()}});$('#exportBtn').addEventListener('click',()=>{const rows=detailFiltered;if(!rows.length)return;const head=Object.keys(rows[0]?.raw||{});const csv=[head.join(','),...rows.map(r=>head.map(k=>`"${String(r.raw[k]||'').replaceAll('"','""')}"`).join(','))].join('\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));a.download=REGULATOR+'-penalties-filtered.csv';a.click();URL.revokeObjectURL(a.href)});$('#csvInput').addEventListener('change',e=>{const f=e.target.files[0];if(!f)return;f.arrayBuffer().then(buf=>loadText(decodeCsv(buf)))});window.addEventListener('resize',()=>drawTrend(filtered))}
function loadRows(parsed){records=parsed.map(normalize).filter(r=>(REGULATOR==='safe'&&!r.published)||(r.published>=DATA_START&&r.published<=todayChina()));refreshFilters();filtered=selectedRows();renderDashboard();applyDetail();document.dispatchEvent(new CustomEvent('penalties:loaded'))}
function loadText(text){loadRows(parseCSVText(text))}
bind();
fetch('/data/china-provinces.json').then(r=>r.json()).then(g=>{geoFeatures=(g.features||[]).filter(f=>f.properties?.name).map(f=>f.properties.name==='海南省'?{...f,geometry:{...f.geometry,coordinates:f.geometry.coordinates.filter(poly=>poly.some(ring=>ring.some(pt=>pt[1]>=18)))}}:f);renderMap(filtered)}).catch(()=>{});
fetch(SOURCE,{cache:'no-store'}).then(async response=>{if(!response.ok)throw new Error(`API ${response.status}`);return response.json()}).then(payload=>{if(!Array.isArray(payload.rows))throw new Error('Invalid API response');document.getElementById('sourceLabel').textContent=payload.source==='postgresql'?'PostgreSQL':'种子数据';loadRows(payload.rows);
  const caseKey = new URLSearchParams(location.search).get('case');
  const linkedCase = caseKey && records.find(row => row.raw.source_key === caseKey);
  if (linkedCase) {
    showView('details');
    openDrawer(linkedCase.index);
  } else if (caseKey) {
    showView('details');
    const notice = document.createElement('p');
    notice.setAttribute('role', 'status');
    notice.textContent = '该处罚记录不在当前 RegLens 数据范围内。';
    $('#detailsView').prepend(notice);
  }}).catch(error=>{console.error('处罚数据加载失败',error);document.getElementById('sourceLabel').textContent='读取失败';document.getElementById('asOfLabel').textContent='处罚数据读取失败';document.getElementById('insights').textContent='处罚数据暂时无法读取，请检查服务和数据源状态。'});
