// Curated destinations are separate from the published corpus. Never construct URLs
// from model output or treat a generic regulator homepage as a query form.
const services = [
  {
    match: /金融许可证|银行许可证/, agency: 'nfra',
    title: '国家金融监督管理总局 · 金融许可证信息查询',
    url: 'https://xkz.nfra.gov.cn/jr/',
    guidance: '在「机构持有列表」输入机构名称，按页面提示完成验证码，再点击机构名称查看详情。也可按机构地址或流水号筛选。',
  },
  {
    match: /保险许可证/, agency: 'nfra',
    title: '国家金融监督管理总局 · 保险许可证信息查询',
    url: 'https://xkz.nfra.gov.cn/bx/',
    guidance: '在「机构持有列表」按机构名称查询保险类机构的许可证信息。',
  },
];

export function questionRoute(input) {
  const q = input.question.replace(/\s/g, '');
  if (input.intent !== 'question' || input.analysisMode === 'sheet' || input.asOf || input.officialCatalog
    || /《|第[一二三四五六七八九十百千\d]+条|〔|\[\d{4}\]|根据|依据|按照|原文|哪一?条|填报|报送要求|检核|校验|允许为空|是否必填|编码规则|统计|有多少/.test(q)) return {};
  const scoped = input.documentId || input.documentIds.length;
  if (/网址|网站|官网|查询入口|查询页|直达|链接|查询渠道|在哪.{0,8}查|哪里.{0,6}查|去哪.{0,6}查|如何查询|怎么查|怎么能查|在哪儿|查询地址|查询方式|如何查到|如何查验|哪里下载/.test(q)) {
    const matched = services.filter(s => s.match.test(q));
    const service = matched.length === 1 ? matched[0] : null;
    const direct = service && !scoped && input.answerMode === 'smart'
      && (!input.agencies.length || input.agencies.includes(service.agency))
      && !/申请|换发|补办|注销|处罚|下载|办理|历史|发放条件|有效期|如何编制/.test(q);
    const topic = q.replace(/请问|请帮我|帮我|在哪个|在哪里|哪里|在哪|哪个|什么|怎样|如何|怎么|可以|能够|查询|查到|网址|网站|官网|入口|链接|渠道|下载|直达|页面|在线|官方|提供|给我|一下|的|[？?，。]/g, '');
    const terms = Array.from({ length: Math.max(0, topic.length - 2) }, (_, i) => topic.slice(i, i + 3));
    if (!service && !terms.length) return {};
    return { lookup: true, service: direct ? service : null, subject: service?.match, terms };
  }
  if (input.answerMode === 'smart' && input.analysisMode === 'auto' && !scoped && !input.agencies.length
    && !input.collection && !/监管|制度|法规|一表通|报表|字段|条款|政策|报送|要求|规定|比例|限额|期限|文号|清单|附件|表格|文件/.test(q)
    && /^(?:请|帮我|请帮我)?(?:写一|拟一|起草|润色|翻译|改写|设计一|举例说明|用通俗|用大白话|解释一下|科普|打个比方|举个例子)/.test(q)) {
    return { modelFirst: true };
  }
  return {};
}

// Match the requested object and the way to find it in the same local context.
// A field definition containing a licence number alone is not a lookup answer.
export function lookupScore(route, passage, title) {
  const text = passage.excerpt;
  if (!route.subject && !route.terms.some(term => passage.search.includes(term.toLowerCase()))) return 0;
  if (route.subject) {
    if (!route.subject.test(passage.search)) return 0;
    const compact = text.replace(/\s/g, '');
    if (!route.subject.test(compact)) return 0;
    const target = '(?:' + route.subject.source + ')';
    const directAction = new RegExp('(?:查询|查验|核验)(?:到|相关|机构的|该机构的|银行的|银行业金融机构的)?' + target
      + '|' + target + '(?:信息|件?号(?:码)?)?(?:的)?(?:在线)?(?:查询|查验|核验)(?:入口|渠道|网址|平台|系统|网站|页面|地址)'
      + '|' + target + '(?:信息|件?号(?:码)?)?(?:可|可以|能)(?:在|通过|登录)[^。；]{1,36}(?:查询|查验|核验)');
    if (!directAction.test(compact) && !(route.service && compact.includes(route.service.url))) return 0;
    return (route.service && compact.includes(route.service.url) ? 100 : 50) + (/答疑|问答|答复/.test(title) ? 15 : 0);
  }
  const lower = text.toLowerCase();
  const index = route.terms.map(term => lower.indexOf(term.toLowerCase())).find(i => i >= 0) ?? -1;
  if (index < 0) return 0;
  const context = text.slice(Math.max(0, index - 160), index + 200);
  const url = /https?:\/\/[^\s/]+\/[^\s。，；]+/i.test(context);
  const channel = /官网|网站|网址|在线服务|查询入口|查询平台|可.{0,12}查询|登录.{0,30}查/.test(context);
  if (!url && !channel) return 0;
  return (url ? 70 : 0) + (channel ? 40 : 0) + (/答疑|问答|答复/.test(title) ? 15 : 0);
}
