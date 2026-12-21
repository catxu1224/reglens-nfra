export const reportingDirectories = [
  ['nfra', 'NFRA · 国家金融监督管理总局', [
    ['one-table', '一表通'],
    ['east', '银行业金融机构数据标准化规范（EAST）'],
    ['1104', '银保监会非现场监管报表（1104）'],
    ['customer-risk', '银行客户风险信息报送'],
  ]],
  ['pboc', 'PBOC · 中国人民银行', [
    ['financial-base', '金融基础数据库'],
    ['financial-statistics', '人民银行金融统计制度（大集中）'],
    ['interest-rate', '利率报备监测分析'],
    ['payments', '支付结算数据报送'],
    ['deposits-loans', '存贷款信息报送'],
    ['cross-border-rmb', '人民币跨境收付'],
    ['aml', '反洗钱报送'],
    ['credit-reporting', '人行征信报送'],
  ]],
  ['safe', 'SAFE · 国家外汇管理局', [
    ['fx-1-4', '金融机构外汇数据采集 1.4', [
      ['organization', '组织机构基本情况'],
      ['foreign-receipts-payments', '涉外收支'],
      ['domestic-transfers', '境内划转'],
      ['fx-accounts', '外汇账户数据'],
      ['account-settlement', '账户内结售汇'],
      ['bank-external-debt', '银行自身外债业务'],
      ['bank-capital', '银行自身资本项目业务'],
      ['customer-business', '银行代客业务'],
      ['foreign-assets-liabilities', '对外金融资产负债交易'],
      ['foreign-cash', '机构外币现钞存取数据'],
      ['card-overseas', '银行卡境外交易数据'],
      ['suspected-violations', '涉嫌外汇违规账户信息'],
      ['large-fx-settlement', '机构大额结售汇资金来源和使用数据'],
    ]],
  ]],
  ['other', '其他'],
];

function flatten(branches, parent = '') {
  return branches.flatMap(([slug, title, children]) => {
    const id = parent ? `${parent}/${slug}` : slug;
    return [{ id, title, parent }, ...flatten(children || [], id)];
  });
}

export const reportingDirectoryList = flatten(reportingDirectories);
export const reportingDirectoryById = new Map(reportingDirectoryList.map(directory => [directory.id, directory]));
export const safeReportingManual = 'safe/fx-1-4';

export const reportingFileTags = [
  ['notice', '监管通知'],
  ['collection-spec', '采集规范'],
  ['filing-rules', '填报制度'],
  ['faq', '答疑说明'],
  ['validation', '检核规则'],
  ['local-requirements', '地方要求'],
  ['supplement', '补充说明'],
];

export const reportingFileTagNames = new Map(reportingFileTags);

// Shared by the published catalog picker and server-side evidence filtering.
export const qaDocumentLimit = 8;
export function qaAgency({ data }) {
  return data.regulator || data.reporting_directory?.split('/')[0] || '';
}
export function qaCollection(node) {
  if (node.kind === 'report' || (node.kind === 'document' && node.data.reporting_directory)) return 'reporting';
  return node.kind === 'document' ? 'regulations' : '';
}
export function matchesQaScope(node, { agencies, collection, officialCatalog }) {
  const type = qaCollection(node);
  return (!agencies.length || agencies.includes(qaAgency(node)))
    && (!collection || (collection === 'both' ? Boolean(type) : collection === type))
    && (!officialCatalog || node.data.official_catalog?.as_of === '2026-06-30');
}
