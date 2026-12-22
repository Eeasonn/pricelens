# 数据管理台（admin-console）· 局部决策

更新日期：2026-12-05（全量降噪与价格裁决工作台改版，见 `redesign-report.md`）。

## 目标与范围
管理员（`admin`）和数据维护人员（`operator`）在浏览器里维护系统 11 张表（服务器 `/api/tables*` + `/api/price-adjudication*`），保存即重打包、图表立即反映；主界面（价格走势看板与顶栏 `PageHeader`）保持不动。

## 信息层级与外壳
- **左侧 204px 导航轨（窄屏 <900px 折为顶部换行条）**：
  - 日常维护：`产品覆盖` · `竞品对标`（灰底未配计数角标）· `大促档期` · `价格明细`（红底有价差待裁决组数角标）
  - 基础配置：`国家与基础表` · `对比品牌顺序`
  - 运营与安全（仅服务器模式 `admin`）：`访问运营` · `反馈管理` · `账号与权限` · `备份恢复`
  - 选中态：`#e8f1ff` 浅蓝底 + `#0053c2` 半粗字（13px）。
- **全宽平铺外壳（零卡包卡）**：`.lpl-admin-main` 去掉灰底留白与外层阴影卡，各子页统一由「一行平铺页头 `.lpl-admin-phead` + 1px 底线」→「全宽筛选条 `.lpl-admin-fbar` + 1px 底线」→「直接铺展的工作区/表格」构成。
- **字体与数字**：严格 13px（子页标题/导航项）/ 12px（正文与表格）/ 11px（说明与角标）三档；所有可见数字、价格、日期、周次均使用 Inter + `tabular-nums`（`.tnum`）；价格整数去 `.0` 并加千分位，汇率去尾部多余 0；国家一律显示中文名（ISO 编码放悬停）；不展示 `行ID` 列；取消页面底部的操作说明段落。

## 核心子页决策
- **价格明细（`PriceDetailPage` + `PriceAdjudicationView`）**：
  - 服务器模式默认进入 **分栏裁决工作台**（`?view=table` 或无 `openCandidates=1` 的 `?row=` 深链切入表格视图），页头提供 `裁决 | 表格` 一键切换。
  - 筛选带默认高亮 `候选有价差`（按价差降序），仅 `极值` 用红点，其余用灰点；`同价候选 N · 已收起` 以虚线折叠态放置，点击才展开。
  - 左列 330px 待裁决队列（支持 `J`/`K` 切换，处理完标 `✓ 已采信` 变灰）+ 右侧单卡裁决台（纯 SVG 前后多周候选轨迹图 + 当周候选单选卡 `1`–`N` + 唯一墨色主按钮 `确认规则取价 / 采信此候选` + `更多 ▾` 收纳危险删除项）。
  - 采信自动跳到下一待处理组，底部弹出暗色即时撤销条（一键原子还原原 `采信` 字段并重刷数据包）。
  - 表格视图移除常驻单选圆圈列（单击行选中复制）、去除满屏红垃圾桶（改淡灰悬停变红 `.lpl-admin-quiet-danger`）、加宽采集日期防折行、无脏行时隐藏空 `状态` 列。
- **竞品对标（`BenchmarkPage`）**：配对状态分段带 `未配 · N / 已配 · N` 计数；0 竞品行用红字 `未配`；空白矩阵格常态留白、悬停整行渐显虚线 `+ 选规格`；芯片正价差改为粗体墨黑（避免误作超链接），负价差用红；芯片 `×` 与 `+ 换/增规格` 悬停显现。
- **大促档期（`PromoPage`）**：按语义分 3 套克制色条（`电商大促` 浅蓝 / `节日` 浅灰 / `季节` 白底细描边），甘特条按名称宽度自动扩宽并排子轨不截成单字；当年叠加墨黑竖向 `今日线`。
- **国家与基础表（`MasterTablesPage`）**：`国家默认平台`、`档位阶梯`、`时间匹配` 默认只读纯文本（`ReadOnlyEditCell`，空值显示 `未设置`），双击或点悬停 `✎` 进入编辑；国家列显示中文国名、编码放悬停。
- **对比品牌顺序（`BrandOrderPage`）**：品牌芯片去除常驻 3 图标，改为拖动手柄 + 键盘左右方向键调序 + 悬停出 `×`；备注列默认只读。
- **产品覆盖（`ProductTreePage`）**：消除卡包卡，按国家筛选条新增显式 `只看未维护传播名` 勾选开关，型号编辑 `✎` 悬停显现。
- **访问运营（`AnalyticsPage`）**：默认时间范围由近 30 天改为 **近 7 天**，改为平铺分段无卡片套娃。

## 键盘与无障碍
- 左侧导航轨 `role="tablist"` 支持 `←/→/↑/↓/Home/End` 切换并过离开守卫；价格裁决台支持 `J`/`K`/`1`–`9`/`A`；管理台所有过渡均尊重 `@media (prefers-reduced-motion: reduce)`。

## 行内编辑可靠性（阶段 4A）
- `ReadOnlyEditCell` 的默认与自定义 `renderEditor` 共用 `editGuard`：IME `isComposing` / Safari `keyCode 229` 不提交，普通 Enter 后紧跟 blur 只写一次，Esc 后紧跟 blur 不写草稿。自定义编辑器的 `commitNow` 可接收当前键盘事件；`initialEditing` 新行仍按原时机逐字写入草稿。
- fix1 由 `consumeImeKeyboardEvent` 在 IME 分支同时阻止 React 合成事件与 native 冒泡，避免 rc-select 活动选项再经 `onSelect` / `onAdopt` 提交；仅 IME 分支阻断，普通 Enter 选项选择、Esc 和无活动选项路径保留。真实 AutoComplete、CanonicalModelSelect 与共享 `renderEditor` 一参 `commitNow` 均有活动选项回归。
- fix2 针对 MasterTables 的 searchable Select：BaseSelect 会先调用 OptionList、再调用页面 `onKeyDown`，因此在 Select 外层捕获阶段复用同一个 `consumeImeKeyboardEvent`，在一参 `onChange` 前阻止 IME 选择。普通 Enter 仍只提交一次，Esc、搜索和 `initialEditing` 新行行为不变。其余 `renderEditor` 已逐一核对：Sales 来源 Select 未启用搜索，ProductTree / Sales 的 AutoComplete 与 CanonicalModelSelect 走 fix1 已验证路径，不额外扩散捕获接线。
- `PriceDetailPage EditableCell` 与 `SalesQtyCell` 复用同一守卫；销量数字保持右对齐、千分位和 active ref。
- 销量五格 `配置1..5` 在编辑期间只写本地暂存；Enter 或焦点离开整个组合区域时合并为一次 `draft.edit`，格间移动不提交，Esc 恢复原值且不产生草稿。新增销量弹窗及五格字段名不变。
## 待保存与确认契约（阶段 4B）
- DirtyBar 默认「待保存 N 处」；竞品对标为「待保存 N 个主品规格的竞品配置」。Sales、ProductTree、DefaultPresentation、Benchmark、BrandOrder、MasterTables、Promo 的行状态统一「待保存」，错误优先，新增标记与蓝/红关联色条保留。
- 放弃修改由共享 Popconfirm 确认：默认「继续编辑」，危险动作「放弃修改」；取消不清草稿，单次确认只调用一次 `onDiscard`，焦点回到触发按钮。国家删除、批量移除与改编码改用 `confirmAction`，保留 8 张关联表查询、价格引用阻断和配置表名/行数说明。
- QuickIO 各页导入完成后的刷新在调用 `onImported` 前统一确认，取消不重读、不清草稿；PriceDetail 自有导入与 ProductTree 同步最新链接同样如此。导入结果替换原提交按钮时，焦点回退到 import 触发按钮。
- `leaveGuard` 仍是零依赖同步 `() => boolean` 叶子与 `beforeunload`，只统一待保存文案，不异步化。仅导出已保存版本保留「文件只含已保存数据」；可撤销动作保留撤销。24px 控件与 4px 局部间距仅登记为管理台例外，52px 页头、32/6 常规与 4/8/12/16 节奏不变。
