# RegWiki 生产迁移

1. 在 Railway 确认现有应用引用的是生产 PostgreSQL，备份数据库，并记录 NFRA、PBOC、SAFE 的记录数。沿用已有 `DATABASE_URL`。
2. 将 Mac 上的私有语料目录和编辑数据包送入生产服务可读取的私有卷。使用 `REGWIKI_CORPUS_DIR=/data/regwiki/regwiki-corpus` 和 `REGWIKI_PRIVATE_SEED_PATH=/data/regwiki/editorial.json.gz` 指定文件。管理员密钥由生产环境的 `REGWIKI_ADMIN_KEY` 提供。需要允许管理员签发汇编原件下载授权时，设置 `REGWIKI_SOURCE_DOWNLOADS=1`。
3. 生产服务部署新提交后先运行 SQL 迁移，再初始化 RegWiki 基础知识、制度汇编和 Mac 编辑数据。私有文件需要在部署开始前可读。RegLens 始终读取生产数据库，默认启动不执行处罚数据导入。
4. 部署后检查 `/api/health`，核对三个处罚接口的来源与记录数，再检查一表通目录中已发布的工作簿、草稿可见性以及原件下载授权。若启动失败，在 Railway 恢复至上一健康部署并检查私有文件路径；数据库迁移为向前增加结构，不建议用 Mac 数据库覆盖生产库。

## 私有数据包

内容包括成功上传的原件、已发布内容与版本、草稿、关联的图谱边和纠错记录。管理员密钥、模型 API 配置、下载授权、失败的上传和处罚表不在包中。公开仓库只存迁移代码和基础示例，私有语料和原件请通过部署环境的私有通道传送。

在 Mac 已配置本地 `DATABASE_URL` 的终端运行：

```sh
node scripts/regwiki-transfer.mjs export /absolute/private/editorial.json.gz
```

生产可在配置路径后随应用启动导入。也可以在初始化语料后手动运行：

```sh
node scripts/seed-regwiki.mjs
node scripts/regwiki-transfer.mjs import /data/regwiki/editorial.json.gz
```

允许重复导入。同主键由生产数据优先，导入同批资料使用单个数据库事务。测试需要完整制度样本时，可设置 `REGWIKI_CORPUS_DIR` 指向私有语料。
