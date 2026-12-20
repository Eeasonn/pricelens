# PriceAgent 独立原始「全量表」清洗工具（`tools/raw-cleaner/`）

> **定位**：PriceAgent 主系统数据管理台已收窄为「标准表导入 → 维表影响核对 → Raw 清洗确认 → 30 列展示明细 CRUD」。
> 公司采集的**原始全量表**（含 `color_size`、双语杂乱表头、IoT/PC 混排等）统一由此独立工具配合 **AI Agent** 离线清洗，输出标准表后再导入系统。

## 快速用法（零第三方依赖，Mac / Windows 通用）

### 1. 只读预清洗 & 导出待人工确认清单（给业务 / Agent 复核）

```bash
python3 -X utf8 tools/raw-cleaner/clean_cli.py preview 原始全量表.xlsx \
  --tables-dir pricelens/server/data/tables \
  --review-xlsx 待人工确认清单.xlsx \
  --agent-pack Agent清洗包.zip
```

### 2. 结合确认映射表，生成可导入系统的标准表

- **输出 Raw 标准价格表（推荐，含 `店铺` / `颜色` / `采集日期`，导入系统「Raw 清洗确认」由人裁决多候选与异常）**：

```bash
python3 -X utf8 tools/raw-cleaner/clean_cli.py clean 原始全量表.xlsx \
  --tables-dir pricelens/server/data/tables \
  --mapping 确认映射表.csv \
  --format raw \
  --auto-declare-new \
  --out 标准Raw价格表.xlsx
```

- **或直接输出 30 列前端展示标准表（`看板价格表`，保留 `店铺`，不含 `颜色/版本/版本说明/采信`，可直接导入系统「展示明细」）**：

```bash
python3 -X utf8 tools/raw-cleaner/clean_cli.py clean 原始全量表.xlsx \
  --tables-dir pricelens/server/data/tables \
  --mapping 确认映射表.csv \
  --format display \
  --auto-declare-new \
  --out 前端展示价格表-30列.xlsx
```

### 3. 导入前离线自检

```bash
python3 -X utf8 tools/raw-cleaner/clean_cli.py verify 标准Raw价格表.xlsx \
  --tables-dir pricelens/server/data/tables
```

## 配合 Agent 使用

将本目录下 [AGENT_PROMPT.md](./AGENT_PROMPT.md) 完整发给内部 AI Agent（附带 `Agent清洗包.zip` 或原始全量表片段 + 当前 `产品树.csv`），由 Agent 输出人工确认清单与 `确认映射表.csv`，业务拍板后执行第 2 步生成标准表导入 PriceAgent 数据管理台即可。
