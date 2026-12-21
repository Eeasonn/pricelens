# PriceLens · Product context

<!-- impeccable:product-schema 5 -->

> 用途：这是 PriceLens 的产品上下文文件，供设计、实现和审查工具（包括 Impeccable）理解产品边界、用户任务和可信度要求。它约束产品语义，不替代运行时视觉令牌。更新日期：2026-11-01。

> **品牌名（2026-11-27 用户决策）**：系统所有用户可见品牌名为 **PriceAgent**（页头、浏览器标题、favicon、Agent 入口「问 PriceAgent」等）；`PriceLens` 仅保留为内部仓库名、文件名与历史文档名，不得再出现在正式界面文案里。品牌标记 = 极简墨色圆角方块 + 白色 P（`components/PriceAgentMark.tsx`），不引入机器人、魔法星、渐变或 AI 紫色。同一轮确立「一个产业与产品入口、两种分析结构」：产业并入「产业与产品」面板作全局范围开关（原筛选栏「产业」控件退役、国家选择器下移到筛选条），产品对标之外新增品牌全景；局部决策见 `pricelens/.impeccable/surfaces/industry-product-entry-panorama.md`。2026-11-27 二轮：品牌全景结构退场，并入价格走势「视图：分列」（按品牌 / 系列 / 档位），见 stable-optimization-20261127.md。2026-12-02（Eason）：主图「显示」收敛为 产品组｜品牌｜合并 三档——系列 / 档位两种分列在整个系统中删除（旧链接 / 旧载荷读入即落品牌），「合并展示」并入同一控件（选品浮窗顶行与主图工具行同一份状态）。同日（Eason：「现在不同显示模式下这一栏的功能完全不一样，位置也不一样；这是不合理的」）：产品组与品牌两种显示模式共用同一条主图工具行、同一套槽位（齿轮 → 显示 → 形态 → 折线样式 ｜ 靠右一簇：显示全部 → 翻页 → 图例 → 缺周沿用 → 更多；2026-12-09 Eason 决策将「缺周沿用」从 `⋮` 更多菜单外置到图例右侧），线形、大促档期、缺周沿用、价格显示、价格变化提醒、悬停比率等显示设置在两种模式间是同一份；菜单里只列对当前图生效的项。同日晚第九、十轮（Eason）：翻页靠右、紧挨图例左边；「轴同步」不在工具行，两种多图模式都停在各自时间轨那一行的左侧（品牌 = 共享 Y 轴列下方，产品组分图 = 横向轨道左下角、最左一张卡片自己的 Y 轴下方）；图例入口旁不再出「折线较多」提示；纠错模式删除；设置齿轮放「显示」左侧；⋮ 更多菜单精简缩小；管理台「竞品对标」按「型号 × 规格」粒度独立配置。

## Platform: web

## Positioning / 产品定位

PriceLens 是华为海外终端品牌方使用的多国、多产业价格情报与量价分析工作台。它帮助用户看清“我司产品现在卖多少钱、相对 RRP 打了多少折、相对主要竞品处于什么水位、价格变化为什么发生，以及下一步应该核对什么”。

PriceAgent 是一个统一产品版本：价格走势看板、数据管理台和国家运营工作台在同一应用中。运营工作台承接采前商品链接维护与采后异常确认，不替代看板的数据口径或人工判断；旧量价分析、预警中心和 Agent 网关不属于当前正式页面。

产品气质是**克制、高密度、可扫描、证据优先的企业级价格决策工作台**。我司产品是视觉和叙事主角；竞品是参照系；每个数字都应能回答“所以该怎么办”，并能回到事实、规则或来源。

## Operating Context

PriceLens is an internal web workbench for Huawei overseas brand-side teams. Users typically work at a desktop while reviewing a country, industry, product, platform, and time scope, then move from a signal to a fact row, product page, or snapshot before deciding on a pricing action. The application serves both dense daily analysis and management summaries, so desktop scanability is primary while key values, status, and evidence remain understandable at narrower widths.

## 目标用户

| 角色 | 主要任务 | 需要得到的结果 |
| --- | --- | --- |
| 国家 / 产业负责人 | 快速掌握本国价格水位和异常 | 当前发生了什么、影响哪个产品、回看板核对 |
| 定价经理 | 判断调价、折扣和价格档位间距 | 当前水位、变化原因、规则触发、可比较的候选情景 |
| 渠道运营 | 处理平台价差和商品证据 | 哪个平台/哪一周有差异、商品现页证据 |
| 经营分析人员 | 比较价格和销量并解释波动 | 结论、事实、计算口径、覆盖范围和待核查项 |
| 管理者 | 快速获取经营摘要 | 范围明确的结论、风险、证据和下一步动作 |
| 数据 / 运营管理员 | 维护维度、匹配矩阵、店铺和规则 | 可审计的配置变化与数据状态 |

## 核心任务

用户通常沿着以下路径完成工作：

```text
发现异常或提出问题
  → 确认国家、产业、产品、平台、时间和价格口径
  → 查看折后价与 RRP、竞品水位、销量、促销和事件
  → 回到事实行或商品现页核对
  → 判断是否需要调价、订阅预警或继续分析
```

PriceLens 的核心任务包括：

- 查看价格走势：折后价为主、RRP 为参照，支持周 / 月 / 季和 USD / 本币。
- 比较我司与主要竞品：我司产品保持主视角，竞品按配置矩阵自动匹配并作为对照。
- 分析量价关系：并排查看价格与周销量；Agent 内的量价预测（情景与解释）只展示可追溯的演示模型假设和区间。
- 解释价格变化：结合促销日历、促销深度、生命周期调价和市场情报。
- 处理预警：调价、折扣、平台价差、档位间距四类规则可订阅、查看和回到触发周。
- 获取证据：从摘要、图表、明细或商品现页链接定位到可复核的事实。
- 使用 Agent：自然语言查询、澄清范围、解释预警、生成筛选预览、回看板和继续追问。

## 产品范围与入口

> **2026-11-27 负责人决策：只对稳定版持续迭代，演进版整体退场**——量价预测 / 大盘走势 / 情报中心三页、迭代版 Agent 与 `/iterate/` 在线版均不再维护，不属于正式模块。下线页面的老分享链接（`?p=forecast`、`?p=marketboard`、`?p=intelligence`）静默落回价格走势。

当前正式模块（2026-12-18 接续开发版）：

1. **价格走势**：多产品与多平台视图、折后价 / RRP、促销带、时间刷选、时点摘要和取证外链；全员默认只读**已发布洁净看板层**（10 张表，`看板价格表` 为 30 列标准展示明细，含 `采集日期` 供取证及 `店铺`，不含 `颜色`、`版本`、`版本说明`、`采信`），管理员仍可通过 `?preview=draft` 预检 Raw 草稿视图。
2. **数据管理（管理员与数据维护人员）**：产品覆盖、竞品对标、大促档期、对比品牌顺序、价格明细、备份恢复——**原始全量表清洗彻底剥离出主系统**，改由独立离线 CLI + Agent 套件（`tools/raw-cleaner/`，打包后随部署包交付在 `raw-cleaner/`）在入库前把 `color_size` 拆分为标准字段并输出 Raw 标准价格表或 30 列展示明细；管理台直接拒绝导入含 `color_size` 的原始全量表并给出离线工具命令指引。
   - **价格明细（双视图 · 双表清晰分离）**：
     - **展示明细（默认 · `看板价格表` 30 列）**：面向前端展示的标准明细 CRUD（筛选、搜索、排序、行内编辑、新增/复制行、批量改价、批量删除、30 列直接导入/导出）；保存、删除或直接导入后**自动同步实时看板**，无需再点发布。
     - **Raw 清洗确认（`价格主表` 34 列暂存区）**：承载带 `店铺` / `颜色` / `采集日期` / `版本` / `采信` 的 Raw 标准价格表候选比对、人工采信（同组最多采信 1 条）、按策略批量采信与异常核查；Raw 区编辑不直接影响正式看板，确认完毕后通过顶部 **「确认清洗并写入展示明细」**（支持 `按组更新` / `全量覆盖` 与一步撤销）收敛写入 `看板价格表` 并即时刷新看板。
   - **维表联动核对（产品树等新实体确认）**：无论是导入 Raw 标准价格表还是 30 列展示明细（增改或整表替换），系统均自动检测相似产品名、新产品/系列、**已有型号的新增配置（`配置1..5`）**、新国家、新平台、新周次，提供「补入产品树 / 映射已有名称或配置 / 跳过」清单让用户确认，并在入库后给出前往「产品覆盖」「竞品对标」的引导入口。
   - **前端看板配置口径（2026-12-10 扁平化定稿）**：全产业统一拼入主配置末层，取消独立「次级配置」第二颗胶囊——穿戴按 `配置1..5 / 网络制式 / 材质` 拼接、平板按 `配置1..5 / 网络制式` 拼接、其余产业按 `配置1..5` 拼接；看板不含颜色粒度。产品覆盖默认「按国家」视角（先选国家再选产业，看各品牌产品树），可切「按产品」覆盖矩阵；型号的传播名在这里就地编辑。局部决策见 `pricelens/.impeccable/surfaces/data-scope-narrowing.md` 与 `pricelens/.impeccable/surfaces/chart-picker-polish-20261210.md`。
3. **国家运营工作台（`ops`）**：采前按国家、产业、规格与平台维护采集清单和商品链接，支持 Excel 导入导出与无售状态维护；采后核对需换链、缺货和异常价，回填新链或保留人工核查。`operator` 与 `admin` 可访问，`viewer` / 标准访客不可访问；采后「全部国家」仅 `admin` 可用。局部决策见 `pricelens/.impeccable/surfaces/ops-workbench.md`。

「问 PriceAgent」「预警」「量价走势」三个入口仅对已登录的管理员和数据维护账号置灰显示，标「2.0 功能」（实现代码与旧 `gateway/` 均已归档，2.0 版本再开放）；「定价推演」（量价推演）已取消页签显示；页头快速筛选（⌘K）、明细「分析提示」与旧「国家总览」首页（`overview`）均已移除。老链接 `?p=overview|alerts|volume|pricing` 静默落回价格走势。

正式交付采用**同一套统一双层主版本**（单一 Windows Server 部署包 · CSV / MySQL 双模），按需选择运行模式，并保留在线只读版：

- 统一完整服务（主交付 · `--mode full`）：单包内运行完整服务，工作层（表定义见 `server/tables.py`）与已发布洁净看板层（10 表）严格隔离，支持草稿预检（`?preview=draft`）与一键发布，同一套系统即可独立清洗、按需检查、发布到看板；
- 独立启动入口（同一部署包内可选 `.bat` / `--mode datatool` 与 `--mode dashboard`）：按需要也可单独只启动纯数据处理工具端口（如 `8329`）或纯只读看板端口（如 `8321`，只挂载 `data/dashboard/` 或 MySQL `pl_dashboard_*`），无需维护多套核心代码；
- 在线只读版：GitHub Pages（`pricelens/dist/`）；
- 本地开发版：`npm run dev` / `--mode full`，端口以终端打印为准。

**入口登录**　点击「进入 PriceAgent」直接以访客身份查看产品组、品牌组与价格摆位。右上角保留小型管理员登录入口。合并单图和「2.0 功能」仅对已登录的管理员和数据维护账号显示。服务器版用服务端账号（`/api/auth/*`，HttpOnly 会话 Cookie，前端不存密码）；`admin` 与 `operator` 可进入数据管理台，并可按权限访问国家运营工作台，`viewer` / 标准访客只读看板；采后「全部国家」仅 `admin` 可用。静态版（GitHub Pages）用内置摘要账号做界面级门禁，不是安全边界，且一律只读。局部决策见 `pricelens/.impeccable/surfaces/login-gate.md`。

离线单文件（仓库根目录 `PriceLens.html`）已于 2026-11-27 退役，不再是交付入口。

旧的独立 Copilot、录制、roadshow 和演示页面是历史素材，不是产品入口，也不能作为正式设计或交互基线。

## 业务边界

PriceLens 面向品牌方内部的价格操盘和经营分析，不是面向公众的比价平台。以下能力不属于产品范围：

- 全网低价导购、优惠券聚合、降价提醒、心愿单、价保赔付和销量排名；
- 自动改价、自动执行经营动作、自动修改竞品矩阵或无确认的阈值订阅；
- 无证据的业务因果结论，或虚构销量、收入、毛利、库存和履约影响；
- 开放网页搜索、任意 SQL / JavaScript / URL 执行，以及通用文档、邮件、日程或 IM 助手；
- 将规划中的成本、销毛、真实 SO、库存和履约能力当作当前已接入能力。

管理台配置草稿必须先预览、确认、记录版本并支持撤销；运营台采前链接维护与采后确认按既有权限即时写入，不增加审批或草稿保存步骤。默认路径始终是“先读取、后计算、最后写入”。仅导出已保存版本的提示必须明确「文件只含已保存数据」，不暗示放弃待保存草稿。

## 数据与可信度

### 数据范围

- 国家维表 29 国，当前启用 25 国（后接入的 7 国历史很短：智利、阿根廷、哥伦比亚、巴西、秘鲁、南非、日本，只有 5～12 周）；产业覆盖手机、平板、穿戴、音频、PC、IoT。
- 当前发布包的精确 SKU、周覆盖与事实行数以 `src/data/meta.json` 和发布清单为准；默认产品、国家、平台和时间范围以应用当前状态为准，不把历史批次统计当作实时口径。

### 产品显示名 = 传播名 ‖ 型号（2026-12-02，Eason）

- 产品树表有「传播名」一列：型号级、可选，只用来修正脱离品牌看不懂的型号名（「17」→「Xiaomi 17」、「Band 10」→「Huawei Band 10」）。只给看不懂的型号维护，其余留空（首批 101 个型号）。
- 全站所有产品名——图表小药丸、悬停卡、选品器、筛选条入口、明细表、管理台——一律显示「传播名 ‖ 型号」（`src/dataModel/displayName.ts`）。因为药丸在所有显示模式都不再带品牌词，看不懂的名字靠这列数据修正，而不是在前端写品牌 / 型号特判。
- 新版产品树、采集清单和管理台共用「产品名称」，取同一型号已维护的传播名，没有则沿用原型号。可在「产品覆盖」的名称上就地编辑。历史价格与销量仍按原型号关联，旧版线下清单的品牌、产品名和 SKU 原文保持不变。
- 国家运营维护按国家、渠道、产业、品牌、型号及配置 1 至 5 唯一定位，每格一个现行链接。配置 4 保留为空。国家关注、渠道在售和有效链接分别判断，空白不自动变成在售。独立国家清单启用后，价格表更新和恢复均不从历史报价重建网址。
- 跨项目按国家、渠道和完整网址汇总采集页面。整表的归属取 1（只新）、2（只旧）、3（共用）。同页仍逐项核对各自规格及卖家条件，同一历史价格不能直接分配给多个新规格。

## Evidence on Hand

- The repository contains the current React and TypeScript implementation, shared runtime tokens, chart models, tests, and the generated web build (`pricelens/dist`) deployed to GitHub Pages.
- The current published data batch and its exact SKU, week and fact-row coverage are recorded in `src/data/meta.json` and the publish manifest; this file does not freeze those runtime counts as a permanent contract.
- Existing product, UX, roadshow, and research documents are available as historical decision records. Roadshow and recording assets are evidence of exploration, not formal product entry points or visual authority.
- Evidence quality is incomplete by design: the Agent's demonstration forecast is simulated and must carry an explicit status label. There are no approved customer testimonials or public consumer research materials in the current product evidence set.

### 价格口径

- **折后价**：平台实抓在架价，是主视图和默认主角；自动取价优先使用默认店铺 / 主店 / 默认平台。
- **RRP**：官方建议零售价，是参照口径；它从生命周期起点贯通到终点，并不等同于当前成交价。
- **Offer**：赠品、分期、平台券等文本权益，不计入价格、不画成价格线；使用琥珀语义表达关注。
- 缺采周保持缺失；不插值、不造点。需要表达时间连续性时可以用虚线跨接；`smooth` 模式下虚线是仅改变屏幕几何的单调曲线，不代表插值，不生成价格标签或 tooltip 数据，也不得超出端点真实值域。
- 「缺周沿用」（2026-11-28 用户决策，显示选项、默认关）：价格走势图打开后，中间只缺一周且左右相邻周都有可信有值点的缺口，按上一周价格画平。沿用值只存在于画线层与悬停卡（空心点 +「沿用」标注），数据点仍是缺采，不生成价格标签，不进入极值、区间量尺、明细表、摘要或 Agent 的任何派生计算。连续缺两周及以上、首尾缺口、一侧被隔离的缺口不沿用。

### 可信度规则

每个结果都应明确数据状态、采集时间和覆盖范围：`real`（真实）、`simulated`（演示 / 模拟）或 `mixed`（混合）。真实资料须带来源名称和可访问链接；没有可访问链接时如实标注，不使用装饰性占位图替代；数据不足时显示“无法计算”并说明可用范围。页面快照功能已停用，证据入口统一为事实行、商品现页链接与来源信息。

每个派生数字必须能够展开为：

```text
输入事实点 → 筛选条件 → 计算公式 → 舍入 / 币种规则 → 输出
```

每条预警解释必须能够展开为：

```text
触发事件 → 当时规则与阈值 → 前后值 → 数据点与采集时间 → 证据
```

Agent 只负责理解、叙述和编排；数值卡片由本地确定性聚合引擎计算。历史解释应区分事实、可能原因、证据强度和待核查项，不能把相关性写成确定因果。未来结果必须写明假设、区间和置信度。

## 术语与口径

| 术语 | 约定含义 |
| --- | --- |
| 我司 | 华为 / HUAWEI；在图表、摘要和列表中始终为主视角 |
| 竞品 | 由配置级对标矩阵匹配的 Apple、Samsung 等品牌 / 型号；是参照系 |
| 折后价 | 平台在架成交价，默认价格口径 |
| RRP | 官方建议零售价，参照口径 |
| Offer | 非价格的文本权益，如赠品、分期、平台券 |
| 水位 | 我司与竞品在同一范围和口径下的价格相对位置 |
| 最近有价周 | 在当前筛选范围内仍有有效价格事实的最近时间桶；不能静默等同于自然月 |
| 自动取价 | 按默认店铺、主店、默认平台的优先级选取价格；规则必须可解释 |
| 缺采 | 当前时间桶没有有效采集值；不等于零价，也不等于可插值 |
| 沿用周 | 「缺周沿用」打开时，中间只缺一周的缺采周在图上按上一周价格画平；是显示层的标注值，不是事实点，不参与任何派生计算 |
| 数据状态 | `real`、`simulated`、`mixed` 三种状态，必须通过文字 badge 等方式显式表达 |
| 证据 | 事实行、商品现页、规则或来源链接；有状态和采集时间 |
| ContextSnapshot | 页面、筛选、图表焦点、数据 / 规则版本和 fingerprint 的统一上下文快照 |

涉及“最近”“最便宜”“当前价”“主竞品”等含糊表达时，Agent 应优先澄清时间定义、聚合方式、产品匹配和平台范围，不得静默猜测。

## Agent 约束

Agent 是嵌入 PriceLens 分析现场的只读优先副驾。每条回答采用固定顺序：

1. **结论**：一句话给出方向、范围和限制；
2. **事实**：数值、时间、平台、覆盖、来源和采集时间；
3. **计算 / 规则**：公式、阈值、数据版本和执行步骤；
4. **判断边界**：可能原因、证据强度和待核查项；
5. **动作**：回看板、定位周、查看证据、应用或继续追问。

Agent 运行过程可见但不展示模型内部推理。工具步骤只显示工具名、输入摘要、数据范围、输出摘要、耗时和错误信息。筛选、订阅、阈值和情景写入都必须经过用户确认，应用后可撤销；主动预警以消息 / 结果卡进入 Agent 消息流，不以强制抢焦的 toast 代替。

## Product Principles

- Evidence before inference: every conclusion exposes its facts, calculation, boundary, and next action.
- Huawei is the primary decision subject; competitors provide a stable comparison frame.
- Read first, calculate second, write last: admin configuration drafts require preview, confirmation, versioning, and an undo path for low-risk operations. Country operations keep their existing immediate-write flow and role boundaries.
- Real, simulated, and mixed data remain visibly distinct; missing evidence is stated rather than decorated.
- The formal product shell stays restrained and dense. Experiments, historical roadshows, and recordings do not silently redefine it.

## Brand Commitments

- Preserve the Huawei-first hierarchy and stable chart identities across countries, industries, and time views.
- Keep the formal shell neutral, evidence-first, and free of gradients, glow, or an AI-only accent color.
- Use clear Chinese UI copy with concise labels, visible units, and explicit data status; avoid causal certainty when evidence supports only a hypothesis.

## 设计执行约束

- 正式视觉令牌的运行时唯一来源是 `pricelens/src/theme/tokens.ts`；设计文档中的 token 名称、组件和示例应与它保持一致。
- 视觉语言是白色卡片、页面浅灰底、1px hairline、低层级阴影、紧凑信息密度和 4 / 8 / 12 / 16px 间距节奏。
- 墨色用于主要操作和关键文字；蓝色用于链接、选中和正向参照；琥珀用于 Offer / 需要关注；红色用于错误或我司相对更贵。不要新增 AI 紫色、渐变或“智能程度”专属颜色。
- 我司线保持最强视觉层级；竞品线降存在感但仍可读。图表层预算优先给价格线，其次是可选促销背景带和 RRP 参照线；长文本下沉到摘要、tooltip、事件行或详情卡。
- Agent 与看板共用卡片、hairline、圆角、等宽数字和选中态；Agent 消息使用结论文字和结构化白卡，不另造一套聊天视觉。
- 真实、演示和混合状态不能只靠颜色区分；必须有文字 badge、来源或数据状态说明。图表必须有文字摘要或数据表替代，窄屏不能裁切关键数值。
- 交互必须支持键盘焦点、明确的可访问名称和状态；`prefers-reduced-motion` 下保留即时状态反馈而不依赖动画。

## 实现与维护约定

- `PRODUCT.md`：产品受众、任务、边界、术语和可信度上下文。
- `DESIGN.md`：正式设计系统、组件规则、token 解释、Do / Don’t 和审查基线。
- `.impeccable/surfaces/*.md`：页面或复杂模块的局部设计决策。
- `pricelens/src/theme/tokens.ts`：运行时 token 的唯一真源；不要在组件中新增散落硬编码。
- 旧标签页 × 新构建：带哈希的 chunk 拉不到时整页自动刷新一次（`components/chunkSelfHeal.ts`，10 秒守卫防死循环）；开发服务器对缺失的 `/assets/*` 返回 404 而不是 `index.html`，只有页面路径才回落 SPA 入口。
- `PriceLens-产品说明.md`：产品模块、数据批次和交付形态的业务基线。
- `PriceLens-UX需求文档.md`：交互原则、已定稿页面决策和历史迭代记录。
- Agent 规划文档：`docs/Price-Agent-优化规划-2026-11-01.md` 与 `docs/情报中心与Agent视觉对齐设计-2026-10-31.md`。

当来源之间冲突时，优先级为：用户当前明确决策 → `PriceLens-产品说明.md` 的统一版口径 → 当前实现和测试契约 → 本文件的产品上下文 → 历史原型、roadshow 和演示文档。历史记录只用于理解决策背景，不能作为新的产品入口或视觉规范。

