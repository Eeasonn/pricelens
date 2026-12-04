# PriceLens（前端品牌名 PriceAgent）· 多国多产业价格情报看板

面向华为海外终端的内部价格情报与竞品价格监测系统。覆盖国家维表 29 国（启用 25 国）× 六产业（手机 / 平板 / 穿戴 / 音频 / PC / IoT）× 689 型号、1,126 SKU，时间跨度 2026-W19 → 2026-W48（30 周、115,005 条价格候选记录，支持同周多颜色 / 多店铺候选并存与人工采信）。

- **在线只读版**：<https://eeasonn.github.io/pricelens/>（push `main` 自动部署 `pricelens/dist`，见 `.github/workflows/deploy.yml`）
- **内网服务器版**：`pricelens/server/server.py`（纯 Python 标准库，零第三方依赖），托管前端并提供 11 张 CSV 底表读写、校验、异常核查、候选对比采信、备份恢复、三层 RBAC 账号与访问统计。

## 当前 1.0 功能边界

- **价格走势看板（默认页）**：产品组 / 品牌分列 / 合并三视图；折后价 / RRP 双口径，周 / 月 / 季粒度，阶梯 / 平滑切线；大促档期与时间刷选轨；明细宽表展示每格取价来源（`颜色 · 店铺 · 采集日期`），服务器模式有权用户可经 `N 个候选` 直跳管理台核查。
- **数据管理台（`admin` / `operator`）**：11 张 CSV 表（价格主表、产品树、对标表、大促表、链接运营表、销量表、上一代、国家默认平台、对比品牌配置、档位阶梯、时间匹配）的一体化维护——含「价格明细 / 候选对比与采信」、异常核查（含 `version_diff` 候选价差）、Excel/CSV 导入导出、自动写前备份与一键恢复、账号权限管理与访问运营统计。
- **已移除 / 归档模块**：旧「国家总览」首页（`?p=overview`）已移除并静默落回价格走势；预警、PriceAgent 对话、量价走势与定价推演实现已归档（界面仅保留 3 处「2.0 功能」置灰入口）。

## 本地开发与预览

```bash
# 安装前端依赖
npm --prefix pricelens ci

# 方式一：完整服务器模式（推荐，含数据管理台与 11 表实时读写）
npm --prefix pricelens run build
python3 -X utf8 pricelens/server/server.py   # 默认 http://127.0.0.1:8321

# 方式二：前端热重载开发模式
npm --prefix pricelens run dev -- --port 5174 --strictPort

# 全量校验门禁（设计契约 + lint + typecheck + 47 项数据包校验 + Vitest + 构建 + 服务端单测）
npm --prefix pricelens run check

# 从本地 11 张表重建前端静态内置包（pricelens/src/data/*）
python3 -X utf8 pricelens/scripts/build_static_pack.py pricelens/server/data/tables
```

## 目录与真源文档

- `pricelens/` —— 唯一前端与服务端源码（详见 `pricelens/README.md`）；`pricelens/src/data/` 为静态内置数据包，`pricelens/server/data/` 为本地运行期 11 张表数据与备份（不入库）。
- `AGENTS.md` —— Agent 开工核对、Git 工位与分支契约。
- `PRODUCT.md` —— 产品定位、数据边界、价格候选与采信口径。
- `pricelens/DESIGN.md` & `pricelens/src/theme/tokens.ts` —— 正式 UI 设计规范与运行时 Token 真源。
- `docs/PRICE-LENS-DESIGN-HANDOFF.md` —— UI 交付执行序列与验收清单。
