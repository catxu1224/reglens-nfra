# RegLens NFRA

国家金融监督管理总局行政处罚分析页面。Node 服务提供页面和 `/api/penalties`。未配置数据库时，API 从仓库内的种子 CSV 提供只读快照；配置 PostgreSQL 后，API 从数据库读取。页面中的银行、保险、其他、日期及分类筛选基于 API 返回的处罚记录。

## 本地运行

需要 Node.js 20+。只查看当前快照时，无需安装 PostgreSQL：

```powershell
npm ci
npm start
```

打开 <http://localhost:4173> 查看 Reg 系列首页。顶部导航可进入 RegLens 处罚分析工作台（`/reglens`）、RegWiki 监管报送知识工作台（`/regwiki`）和 RegInsight 外规内化工作台（`/reginsight`）。若要连接 PostgreSQL，在启动前设置 `DATABASE_URL`：

```powershell
$env:DATABASE_URL = 'postgresql://user:password@localhost:5432/reglens'
npm run db:migrate
npm start
```

不要提交真实连接串。服务启动时会自动执行尚未应用的 SQL 迁移。`GET /api/health` 报告数据库或种子模式的状态；`GET /api/penalties` 返回前端需要的 20 个业务字段。连接失败时，页面会显示读取错误。

## 数据表和种子数据

- `migrations/001_create_nfra_penalties.sql` 建立 `nfra_penalties` 表及常用查询索引。`source_key` 是逐行唯一键，允许同一处罚书 URL 对应多个当事人。
- `seeds/nfra_penalties.csv` 从 `data/nfra_penalties_3yearsv3.csv` 生成，含 22,054 条记录和原有 20 个业务字段，并增加 `source_key`、`seed_row_number`。日期范围为 2024-01-02 至 2026-11-04。源 CSV 不提交到仓库，种子文件会提交。
- `seeds/nfra_penalties_incremental.csv` 保存官网 2026-11-05 起的增量记录；首次补录至 2026-11-12，27 篇公告对应 121 条机构或个人记录。与历史快照合计 22,175 条。
- `npm run db:seed -- --check` 验证两份种子文件；`npm run db:seed` 分批导入。增量记录以官网公告 ID、表格序号和处罚对象类型生成稳定键；更新时按键覆盖，并清理已从增量种子撤回的记录。`nfra_seed_imports` 记录版本校验和，未变化时跳过导入。
- 如果本地源 CSV 更新，执行 `npm run seed:build` 可重新生成种子文件。唯一键由业务字段内容及同内容记录的出现序号生成；重新分类或修正原文会得到新键，需要在增量采集流程中使用更稳定的来源记录 ID 处理更正。

## 系列共享知识库

三个工作台通过同一个 Express 服务访问共享知识库和处罚数据。配置 `DATABASE_URL` 后，制度、报表、指标、术语和知识关系存放在同一个 PostgreSQL 数据库中的 `reg_knowledge_nodes`、`reg_knowledge_edges`，处罚继续使用 `nfra_penalties`。启动会执行数据库迁移和种子导入。关闭自动导入时，运行 `npm run db:seed` 可补录资料。无数据库时，三个产品共用本地种子快照。

- `seeds/reg-knowledge.json` 来自旧版 BankLens 的公开知识类快照，保留记录 ID 和明确的来源关系，并带入已标明用途的报表与质量示例。处罚库统一使用 RegLens 已有的数据。制度版本目前主要是摘要和来源，完整正文及报表字段需补充。
- `GET /api/knowledge` 提供知识目录，`GET /api/knowledge/graph/:id` 返回一个节点及其直接关系，`GET /api/knowledge/penalties?q=关键词` 查询相关处罚。制度和罚单通过处罚依据里的完整书名匹配，未收录制度保留罚单原文。关联表示罚单引用。图谱不会根据主题相似度推断法规适用。
- RegWiki 可按文号、报表或指标搜索，查看制度依据、报表版本、指标释疑和研究资料。处罚查询结果链接到 RegLens 明细。RegInsight 引用同一制度和处罚关系，可手工录入条款对标、差距、责任和整改计划，再导出 JSON 清单。清单在当前页面内编辑，导出前不会写入共享数据库。

## 官网增量更新

`.github/workflows/nfra-update.yml` 每天北京时间 09:00 运行，也支持在 GitHub Actions 中手动触发。同一时间只允许一个更新任务。列表、正文、备用站、重试及附件下载的请求统一至少间隔 60 秒；定时任务超时设为 360 分钟。程序读取总局目录 4113、派出机构目录 4293，以及仍持续发布公告的旧派出机构目录 4115；按公告 ID 去重，逐篇复查正文。平日回扫最近 30 天，每月 1 日回扫自 2026-11-05 起的增量历史。

本地手动更新：

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-nfra.txt
.venv\Scripts\python scripts/nfra_incremental.py
npm run db:seed -- --check
```

正文无可解析处罚表格时，程序自动下载 DOCX、DOC、PDF 附件并使用同一套字段映射和分类流程；同名不同格式按 DOCX、DOC、PDF 顺序回退，避免重复计数。旧版 DOC 需要安装 LibreOffice Writer（`soffice` 在 PATH 中，或设置 `SOFFICE_PATH`）；GitHub Actions 已自动安装。扫描型 PDF 暂不支持 OCR，解析失败仍会阻止写入，避免漏单。

官网请求失败、正文无法解析或出现重复键时，程序报错且不写入增量种子。GitHub Actions 会显示失败，避免把缺口当作完整数据；若 GitHub 的出口地址被官网限制，需要在可访问官网的环境手动运行和核验。分类沿用存量采集规则，并以公告原文拆分机构与个人处罚；未有明确依据的处罚金额保留空值。

## Railway 部署

生产服务继续使用现有 Railway PostgreSQL 和原 `DATABASE_URL`。Docker 生产模式默认只执行数据库结构迁移，不在启动时导入处罚 CSV。旧 `SEED_ON_START=1` 不会打开生产处罚导入。确需继续用 GitHub 增量补充生产数据时，可显式设置 `REGLENS_SEED_ON_START=1`，生产模式仅插入新主键，已有处罚记录不会覆盖或删除。

RegWiki 私有资料上线顺序见[生产迁移说明](docs/regwiki-production-rollout.md)。

## 页面功能

总览包括处罚条目、金额、机构与个人罚单数、年季月趋势、风险点前 20 词云、省级热力图和风险点 × 机构类型气泡图。处罚明细支持字段模糊搜索及分类筛选。PBOC 和 SAFE 页签目前等待数据接入。

### 智能报告

在顶部「模型设置」一次保存 DeepSeek 或千问的 API Key。返回 RegLens，选择年、季或月及其他条件后，点击「智能报告生成」。报告按当前筛选的 NFRA 记录生成图表、金额最高的十条处罚记录、法规引用与模型分析。「保存为 PDF」使用浏览器打印对话框。每次生成可能产生 API 费用。

模型接收汇总统计、法规依据摘录及匿名化处罚事实。图表数字和十大处罚记录由原始记录计算。

接口依据：[DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/)、[阿里云百炼 OpenAI 兼容接口与地域](https://help.aliyun.com/zh/model-studio/base-url)、[千问结构化输出](https://help.aliyun.com/zh/model-studio/qwen-structured-output)。

本机可执行 `npm test` 检查统计与接口逻辑，执行 `npm run test:browser` 用模拟模型响应检查筛选、报告页面及打印样式；浏览器检查需要本机安装 Chrome。

### RegWiki 制度知识问答

打开 `/regwiki?view=assistant`，或在制度详情选择「就此制度提问」。无模型配置时直接检索原文，已配置时可选择生成带引用的回答或仅检索原文。北京地域的千问可用 `gte-rerank-v2` 对候选条款做语义重排，调用失败时回退到本地检索。

问答按文号、条款、中文词项、监管机构和资料范围检索，引用使用 RegWiki 已发布的共享正文和种子快照。部署沿用已有的数据库迁移与制度初始化流程。指定日期时排除已知较晚发布或生效的制度，保留资料中的生效、发布及目录截止日期供核对。回答的每条结论都须关联可在候选摘录中查到的连续原文。

在有模型 Key 的环境评估回答质量时，可用同一批制度、同一批问题分别测试 RegWiki 和 ima，记录正确条款进入前 8 段的比例、结论与证据是否一致、引用是否能定位、版本判断和证据不足时的拒答。仓库中的自动化用例使用真实制度正文和模拟模型响应，运行 `node --test tests/regwiki-qa.test.mjs`。

### 共享模型设置

`/settings/model` 是三个产品共用的设置页。DeepSeek 默认 `deepseek-flash`，千问默认 `qwen-plus`，千问支持北京、新加坡和美国地域。可以修改模型、重新填写密钥或清除配置。RegInsight 的「提炼外规要求」仅发送选定制度的候选摘录，生成草稿和来源供核对。工作台中填写的内部制度、差距或整改内容保留在页面。

当前项目按浏览器配置隔离。浏览器只保留 HttpOnly 的随机配置凭证，API Key 仅在保存时提交，服务端使用 AES-256-GCM 加密。启用 PostgreSQL 时通过项目迁移建立 `reg_model_profiles`。种子快照模式写入 `var/model-profiles/`，可设 `REG_MODEL_PROFILE_DIR` 指定可写的持久化目录。跨产品请使用同一域名。换浏览器或清除站点数据后需重新配置。

## PBOC 总行处罚

PBOC 页签复用 NFRA 的总览、筛选、趋势、地图、明细和报告版式，接口为 `/api/penalties?regulator=pboc`。数据范围仅为人民银行官网总行行政处罚公示目录，按公告发布时间自 2024-01-01 起采集，不代表已覆盖各地分支机构的独立目录。首次采集 48 篇公告、298 条机构或个人记录，最新公告发布日期为 2026-10-16。

官网字段经映射可复用现有 20 个业务字段，但不能完全无损地只用该表头：

| 人民银行字段 | 共用字段或存档位置 |
| --- | --- |
| 当事人名称 | 被处罚单位（公司）/分行/个人，经原有分类流程拆分 |
| 行政处罚决定书文号 | 文号 |
| 违法行为类型 | 违法违规事实 |
| 行政处罚内容 | 处罚决定；罚款金额、处罚类型按共用规则提取 |
| 作出行政处罚决定机关名称 | 处罚机关、机关 |
| 公告发布日期 | 发布时间，区别于决定日期 |
| 决定日期、公示期限、备注 | `seeds/pboc_notice_fields.json` 原文存档 |
| 处罚依据 | 原表未提供时留空，不从违法事实推测 |

`seeds/pboc_penalties.csv` 使用与 NFRA 相同的业务表头和两项技术字段；唯一键使用独立 PBOC 前缀及公告 URL、文号、当事人和处罚对象类别。同一张表被网站拆成多个 HTML 表格时保持表头连续；正文无表格时读取 DOCX/DOC/PDF 附件。扫描型 PDF 仍需 OCR，无法解析会报错并保留既有种子。原始网页缓存在 `work/pboc/`，失败清单写入 `issues.json`。

```bash
python scripts/pboc_incremental.py --since 2024-01-01
node scripts/seed.mjs --regulator=pboc --check
node scripts/seed.mjs --regulator=pboc
```

`004_pboc_penalties.sql` 建立独立 `pboc_penalties` 表。设置 `DATABASE_URL` 后，应用启动在 `SEED_ON_START` 不为 `0` 时依次导入 NFRA、PBOC；按独立校验和跳过未变化文件，按唯一键更新，清理已从 PBOC 种子移除的记录。未配置数据库时，PBOC 接口使用独立种子快照。实际生产导入必须部署新版本并配置 Railway PostgreSQL 服务引用。

`.github/workflows/pboc-update.yml` 每天北京时间 09:30 执行，通常回扫最近 30 天，每月 1 日全量回扫 2024 年起公告；网络请求间隔 60 秒，超时 360 分钟。没有新公告时正常结束；解析失败时不会提交不完整数据。种子提交触发 Railway 已配置的 GitHub 自动部署后，启动程序将自动导入数据库；若未启用自动部署，需要手动部署最新提交。

## RegWiki 管理后台迁移

打开 `/regwiki/admin`，或在 RegWiki 侧栏点击“管理后台”。后台与三个产品共用现有 PostgreSQL。设置 `DATABASE_URL` 和部署方生成的随机 `REGWIKI_ADMIN_KEY` 后启动服务，浏览器输入密钥即可管理资料。密钥仅保留在当前页面内存。现阶段为部署管理员入口，后续按旧版 PRD 接入账号、角色和审核权限。无数据库时，工作台继续展示共享快照。

- 内容管理支持新增和编辑草稿、提交审核、退回、发布和下线。编辑时上一发布版继续对外可见。每次发布保留版本快照和操作记录，下线后共享检索与图谱均隐藏该资料。
- 资料详情支持提交纠错，后台可按状态处理并保留处理意见。无需提交个人联系方式。
- 文件导入保留原文件和解析记录。DOCX、可抽取文字的 PDF、UTF-8 TXT 生成制度草稿。XLSX 提取工作表预览并生成报表草稿，字段和规则由管理员核对录入。单个文件限 8 MB。Docker 构建安装解析依赖。本地可将 `requirements-regwiki.txt` 安装到 Python 虚拟环境，并通过 `REGWIKI_PYTHON` 指向该环境的解释器。

后续对照旧项目 PRD 和 SPEC 接入账号与角色、报表字段及规则配置交互、模板批量导入、定时发布与任务队列、采集配置及带引用的模型问答。处罚分析仍由 RegLens 承载。

### 分支机构扩展与历史补采

以人民银行官方分支机构名录（`https://www.pbc.gov.cn/rmyh/105226/105442/index.html`）为准，当前识别到 36 个不同域名。上海总部与上海市分行共用域名，不重复登记。`config/pboc_branches.json` 保留来源、站点、发现的处罚目录及核验状态。目录未找到、页面无法解析或遭遇 403 时会明确记入失败，不能将站点名录视为已完成数据覆盖。

```bash
python scripts/pboc_branches.py --max-requests 280 --max-minutes 280 --retry-failed
```

`pboc_branches.py` 从各站点首页沿“政务公开 / 政府信息公开 / 行政执法”查找处罚目录，兼容旧版表格列表、日期列和下一页链接；从 2024-01-01 起翻页补采。正文可解析时直接取表格，否则尝试 DOCX、DOC、WPS、RTF、XLSX、XLS 和 PDF 附件。旧版 Word/WPS/RTF 转换使用 LibreOffice。扫描图片或不能可靠读取的附件会列入失败清单，等待复核，不会记为已采集。公告来源、处罚机关和决定日期按原文保留。

所有域名、正文、附件、重试和 HTTP 跳转统一经过 `pboc_http.Client`：物理请求至少间隔 60 秒，进度保存在共享时钟文件中，进程重启也不重置限速。403/429 立即停止当前批次；禁止通过 `--interval` 调低间隔。请避免本地任务与云端任务同时采集，以保持跨执行环境的低请求频率。

`seeds/pboc_crawl_state.json` 保存待处理任务、已解析公告、失败原因及逐站覆盖进度。每篇公告解析、分类、去重成功后更新种子并写入检查点。达到请求/时间预算时正常暂停，下一批续采；目录状态 verified 只表示目录已核验，不能等同于历史数据已采完。`historyComplete`、待处理和失败数量用于判断覆盖。网页原文和附件缓存于 `work/pboc/branches/`。

跨网址转载的同一文号、当事人和处罚对象，通过事实、处罚决定和金额核对，避免重复计数；存在冲突时转为失败待复核。原有总行及已采集分行数据均保留，未完成的分行不会导致已采数据被删除。

每日 09:30 的 PBOC GitHub 工作流先回扫总行，再以 280 次请求 / 280 分钟预算推进分行历史任务，并刷新近期公告。缓存与检查点保留到下一次运行；成功采集的记录会发布，失败任务仍使运行明确报错。首次补采会跨多次运行，请以覆盖进度为准。部署启动的 PostgreSQL 导入使用同一 PBOC 种子文件，因此总行和分行共用 PBOC 页面及独立数据库表。

## 首批监管制度初始化包

`seeds/regwiki-corpus/` 包含三份监管制度汇编的原始 PDF、制度索引和按篇压缩的正文。按书签所在页及纵向坐标拆分，同一页的多份制度分别保留。目录注明暂缺的制度保留题名和来源页。RegWiki 可按汇编归属 NFRA、PBOC、SAFE，以及原文发文机关、发布年份和完整文号分别筛选。缺少证据的字段留空。汇编日期和编者标注不代表当前效力核验结果。

- `npm run db:seed:regwiki -- --check` 校验 PDF 哈希、索引数量、每篇正文及页码引用。
- 正常部署启动会执行迁移并导入本包。若配置了 `SEED_ON_START=0`，用 `npm run db:seed:regwiki` 单独初始化。导入使用事务和批次校验，同样的包再次执行会跳过，已有编辑、发布和下线状态保留。
- 本地无数据库时，仍可读取随包制度快照。原始 PDF 仅在部署方允许分发并设置 `REGWIKI_SOURCE_DOWNLOADS=1` 后开放。确认站点访问范围后再开启。仅本机预览可同时设置 `HOST=127.0.0.1`。
- 需要从同版 PDF 重新生成初始化包时，在带 PyMuPDF 的 Python 环境执行 `python scripts/build-regwiki-corpus.py --nfra NFRA.pdf --pboc PBOC.pdf --safe SAFE.pdf --output seeds/regwiki-corpus`。

### 连续补齐及全量种子验收

历史补采使用 `workflow_dispatch` 的 `mode=backfill`。每批最多 90 次请求、100 分钟，结束后有待处理任务就自动排入下一批，保留同一个请求时钟；遇到 403/429 当天停止接力。每日 09:30 任务仍保留，用于恢复暂停任务及后续新增公告。解析失败的公告不会标记完成，也不会导致同一天反复抓取同一失败来源。

`pboc_validate_complete.py` 只在官方 36 个分行目录全部核验、历史任务清空、失败归零、记录范围和跨源去重校验通过后，生成 `seeds/pboc_complete_history.json`。清单包含每个分行的记录数、检查日期及统一种子文件 SHA-256；没有清单不能将当前数据称为全量覆盖。

最终仍使用同一个 `seeds/pboc_penalties.csv`（总行加分行），导入同一个 PostgreSQL `pboc_penalties` 表。需要严格验收全量快照时使用：

```bash
python scripts/pboc_validate_complete.py
node scripts/seed.mjs --regulator=pboc --require-complete --check
node scripts/seed.mjs --regulator=pboc --require-complete
```

`--require-complete` 会在数据库写入之前核对 36 分行完成证明、条数和校验和，拒绝没有完成证明或不匹配的种子。

SAFE 制度库已按外汇局截至 2026 年 6 月 30 日的目录核对。RegWiki 制度文档库的“官方目录”筛选可单独查看这 168 项。更新包 `seeds/regwiki-corpus/safe-202606.json` 随既有制度初始化命令导入，含 10 项新增正文及其官方来源。逐项核对见 `docs/regwiki-safe-202606-audit.md`。
