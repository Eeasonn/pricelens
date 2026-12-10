# Surface Decision · 平台数据处理范围收窄（2026-12-10）

## 决策背景

原始全量表（含 `color_size`、中英文混排表头、多来源脏行）的解析与拆列属于高度演进的离线预处理任务，适合由离线工具 + Agent 配合完成并产出确认清单；平台内数据管理台应收窄为职责清晰、低误操作风险的双层界面：

1. **Layer 0（平台外 · `tools/raw-cleaner/`）**：独立 CLI 与 Agent 提示词套件，负责将原始全量表拆列为 Raw 标准价格表（33 列）或 28 列前端展示明细，不进入 Web 主系统。
2. **Layer 1（Raw 清洗确认区 · `价格主表` 33 列）**：承载带 `店铺 / 颜色 / 采集日期 / 版本 / 采信` 的多候选价格确认与异常裁决，与在线看板严格隔离。
3. **Layer 2（前端展示明细 · `看板价格表` 28 列）**：面向前端看板的 1 组 1 价标准明细（不含 `店铺 / 颜色 / 版本 / 版本说明 / 采信`），支持完整 CRUD 与即时看板刷新。

## 关键界面决策

### 1. 左侧导航收口（`Config.tsx`）
- 移除 `全量表清洗工具` 菜单项及相关路由组件（`RawCleanerWorkbenchPage` / `RawCleanerPanel`）。
- 旧书签 `?p=config&s=cleaner` 静默回落至 `价格明细`（`price`），不报 404 或空白页。

### 2. 价格明细双视图（`PriceDetailPage.tsx`）
- 顶部 `Segmented`（`price-view-switch`）默认落 **「展示明细」**（28 列 `看板价格表` CRUD），右侧切 **「Raw 清洗确认」**（`PriceAdjudicationView` + 顶部 `raw-commit-bar`）。
- **展示明细（默认视图）**：
  - 纯净 28 列，剥离 `行ID / 异常 / 店铺 / 颜色 / 版本 / 版本说明 / 采信`；不渲染 `只看异常` 开关与异常类型芯片，避免 Raw 清洗概念污染展示态 CRUD。
  - 行内编辑、新增/复制行、单行删除、批量改价（仅成交价/划线价/平台，无店铺）、批量删除全部写入 `看板价格表`，后端自动同步实时看板（无需再次手动点发布）。
- **Raw 清洗确认（次级视图）**：
  - 顶部保留紧凑单行 `raw-commit-bar`，展示 `Raw 候选 N 行 → 收敛为 M 行展示明细` 与状态标签（`有待确认写入的 Raw 变更` / `展示明细已同步`）。
  - 右侧提供主按钮 **「确认清洗并写入展示明细」**（`open-commit-raw-modal`）与管理员可见的 **「撤销上次写入」**（`undo-commit-raw`）。
  - 确认弹窗（`commit-raw-modal`）提供「按组更新（推荐）」与「全量覆盖展示明细」双模式，并列四项数字化预览指标（`tnum`，非等宽字体）。

### 3. 统一导入弹层与原始全量表拦截（`ImportExportPage.tsx`）
- 导入价格数据时不再出现「原始全量表智能清洗」开关；上传任意 `.xlsx/.csv` 后由后端 `POST /api/price/detect-format` 自动识别：
  - `display` → 写入 `看板价格表`（28 列，保存后即时刷新看板）；
  - `raw_standard` → 写入 `价格主表`（Raw 清洗区，入库后提供「去 Raw 清洗确认」直达按钮）；
  - `raw_full_table` → 立即拦截，弹出 `raw-full-table-rejected-alert` 说明原因并给出 `tools/raw-cleaner/clean_cli.py` 与 `AGENT_PROMPT.md` 指引，同时清空已选文件状态防止切换模式误触发试跑。
- 模板下载明确并列 **「28 列展示模板」** 与 **「Raw 模板（含店铺/颜色）」**。

### 4. 维表联动核对（`EntityReconciliationCard.tsx`）
- 无论导入 `看板价格表` 还是 `价格主表`，也不论「增改」还是「整表替换」，均触发维表核对：
  - 相似产品名、新产品/系列、**已有型号的新增配置（`newConfigs`：`补入产品树` / `改为已有配置` / `暂不处理`）**、新国家、新平台、**新周次（`newWeeks`）**。
  - 入库成功后若新增了产品、配置或平台，展示结构化提示并附「去维护产品覆盖」「去维护竞品对标」直达按钮。

## 视觉令牌与约束遵循
- 全部颜色、字号、间距来自 `pricelens/src/theme/tokens.ts`（`color.canvasSoft`, `selectSoft`, `selectSoftInk`, `color.hairline`, `adminFont.*`），无硬编码色值，无等宽字体。
- 所有写操作遵循「预检 → 确认 → 备份 → 支持撤销」契约。
