# 统一双层架构与三态运行界面决策（`internal-split-deployment`）

<!-- surface-decision: 2026-12-09 · 方案 1 收敛定稿 -->

## 方案 1：同一套统一双层主系统 + 同包按需三态运行

系统不再强迫用户维护“合并 vs 拆分”两套割裂部署，而是在**单一主版本 / 单一部署包**内落实严格双层隔离，并支持按运行角色选择三种启动入口：

- **数据双层物理隔离（唯一真源契约）**：
  - **工作 / 草稿层（12 张工作表）**：CSV 位于 `data/tables/`，MySQL 位于 `pl_*`（如 `pl_price_main`、`链接运营表`、`补采任务`）。保留同周因 `颜色` / `店铺` / `采集日期` / `版本` 产生的多版本与人工 `采信` 标记。所有管理台配置、全量表清洗与改价写回仅作用于工作层与 `?scope=draft` 草稿包，**绝不直接污染正式看板**。
  - **已发布洁净看板层（10 张洁净表）**：CSV 位于 `data/dashboard/`（或 `--dashboard-data-dir` 指定目录），MySQL 位于 `pl_dashboard_*` + `pl_dashboard_publish_meta`。其中 `看板价格表` 收敛为 28 列（保留 `采集日期` 与 `行ID`，彻底剥离 `版本` / `版本说明` / `采信` / `颜色` / `店铺` 及运维表）。`GET /api/pack` 全员默认只服务已发布洁净层。

## 三态表面与构建/运行边界

系统保持单仓共享组件与令牌真源（`pricelens/src/theme/tokens.ts`），支持同一部署包内按 `VITE_APP_SURFACE` / `PRICLENS_APP_MODE`（`--mode full | datatool | dashboard`）呈现三种形态：

1. **统一完整服务（`full`，默认主力入口）**：
   - 同一站点内同时提供只读正式看板与受权限控制的「数据管理」工作台。
   - **视角自动隔离**：看板页默认读取正式发布层（`scope=published`）；进入管理台默认读取工作草稿层（`scope=draft`）。
   - **未发布感知**：工作层有改动尚未发布时，页头在看板侧渲染 `data-testid="header-unpublished-pill"`（「有待发布改动」，`warningSoft`/`warningInk`），在管理台「发布到看板」胶囊内渲染 `data-testid="header-publish-dirty-badge"`（「待发布」）。
   - **草稿预检与退回**：在「发布到看板」弹层点「预检待发布看板」（`data-testid="publish-preview-draft-btn"`），将 URL 切为 `?preview=draft` 并拉取 `scope=draft`，页头与筛选条之间呈现 `data-testid="draft-preview-banner"`（含「去发布到看板」`draft-preview-publish-btn` 与「退出预检，回正式看板」`draft-preview-exit-btn`）。非 `admin`/`operator` 角色访问 `?preview=draft` 会被前端剥离且后端 `GET /api/pack?scope=draft` 返回 HTTP `403`。
2. **仅纯看板服务（`dashboard` / `dist-dashboard/` / `--mode dashboard`）**：
   - 构建期经 `src/surfaces/*` 别名彻底剔除 `Config`、`PublishDashboardModal`、`adminChunks` 与 `publishApi`，产物中不含管理代码与写接口。
   - 页头隐藏 `header-admin`（「数据管理」）入口、未发布提醒与草稿预检；URL `?p=config` / `?preview=draft` 与图表明细页 `canFix` 全部静默收敛回只读看板。
   - 运行期 `/api/ping` 返回 `appMode: 'dashboard'`，自动热刷新已发布的洁净 10 表（若从 `data/dashboard/` 启动则磁盘上也不含工作底表或草稿接口）。
3. **仅数据处理工具（`datatool` / `dist-datatool/` / `--mode datatool`）**：
   - 构建期剔除 `Dashboard`，启动直接进入 `Config` 数据配置与清洗工作台（含全量表清洗工具、价格明细采信、12 张工作表管理），可独立运行后通过 CLI / 同包服务发布到看板。
   - 页头显示「数据配置与处理中心」表面标签与 `data-testid="header-publish-dashboard"`「发布到看板」按钮；隐藏「问 PriceAgent」「预警」「分享」「返回看板」及 `publish-preview-draft-btn`。

## PublishDashboardModal 布局与状态

- **容器**：Ant Design `Modal`（`width={600}`，白底 1px hairline，复用 `color` / `space` / `radius` / `selectSoft` / `errorSoft` / `StatusTag` / `StaticNotice`）。
- **状态区块**：
  1. 目标介质与未发布提示栏（区分 MySQL `pl_dashboard_*` 与 CSV `data/dashboard/` 发布目录；对比 `lastPublish.workTablesVersion` 与当前 `workTablesVersion` 并同步 `noteUnpublishedChanges`）。
  2. 4 格统计概览卡片（工作价格主表行数、收敛后看板行数、折叠多版本数、人工采信生效组数；含无效行跳过注记，所有数字均带 `.tnum` 与界面字体）。
  3. 洁净口径说明条（保留 `采集日期` 与 28 列展示口径，剥离 `颜色`/`店铺`/`版本`/`版本说明`/`采信` 及运维表；前端次级配置仅限穿戴材质与穿戴/平板网络制式）。
  4. 最近一次发布记录卡（发布版本号、发布时间、操作人）。
  5. 底部动作条：左侧「导出洁净数据包 (.zip)」+「预检待发布看板」（仅含看板表面且传入回调时出现），右侧「关闭」+ 主按钮「立即发布到看板」。

## GitHub.io 周更与权限（2026-12-21）

- GitHub.io 只构建 dashboard。打开原地址自动以普通访客进入，使用同站发布清单和按内容命名的看板数据。加载前核对文件摘要与价格条数，不向运营服务请求会话或读取工作表。
- 本机 full 服务显式开启发布后，仅管理员在运营工作台与数据管理台的原页头看到「发布到 GitHub.io」。沿用现有胶囊按钮与状态反馈，不新增导航。原「发布到看板」仍可预检、导出或只更新本机。
- 运营台管理员可在页头「导入价格」增量更新 Excel，沿用现有表头识别、预检与撤销。展示表导入成功后可直接发布，Raw 需先采信。替换表的高级选项留在数据管理台。
- 点击前核对工作版本与未保存编辑。按原有采信与手工锁规则生成正式看板，剔除工作字段、真实销量和运营备注。流程在后台完成，等线上回读通过才显示「已上线」。相同内容只核验，失败保留重试入口。
- 发布配置、凭证、原始 Excel 和操作记录留在私有环境。服务器只通过受限私有渠道参与，浏览器无需访问云主机。
- 上线前由 GitHub Actions 单独校验腾讯云回执，与网页构建同时进行。专用凭据仅存放在限定 main 的发布环境，该校验账号只能接收已清理的看板副本，保留最近 12 版。Excel 导入使用另一个无交互登录权限的账号，不开放 HTTP 管理端口。
- 腾讯云已有相同版本时，从磁盘重读并核对完整内容。新版本分块传输，重试只补缺失或校验失败的分块。整份文件通过摘要、字段和价格条数校验后才允许更新网页。
- GitHub.io 的可见标签页每 15 秒只读一次版本清单，切回标签页或网络恢复时立即复核。新数据通过完整性检查后在当前看板内更新，不跳转，不重置国家、产品和固定时间范围。查看明细或操作筛选时等操作完成再更新。断网、版本回退或新文件未同步时继续展示原来已核对的数据。

## 独立管理员导入

管理员从已配对的 Mac 选择一份 30 列「看板价格表」Excel。专用程序校验管理员权限，通过双向证书把原文件直送腾讯云。服务端沿用配置 1 至 5、产品树和同周去重规则，遇到已有链接或标识冲突就整批停止。校验完成后显示新增、更正和重复条数，由管理员点击一次「发布到 GitHub.io」。

每次以当前在线版本为基准。只有已筛选并重新核对的看板数据能进入 GitHub。取消、断线或校验失败时，候选版本不参与下一次导入。中断后再次启动可核对已提交的发布任务。原始工作簿不写入公开仓库，服务器不保存 GitHub 密钥。运营工作台与本机业务表不参与这条独立流程。
