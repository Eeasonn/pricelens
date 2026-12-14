# PriceLens · 开发与运行说明

PriceLens（前端可见品牌名 **PriceAgent**）是华为海外终端品牌方使用的多国、多产业价格情报内部看板。产品口径、数据边界与可信度约束以仓库根 [`PRODUCT.md`](../PRODUCT.md) 为准。

## 环境与安装

- Node.js `>=18`（见 `package.json` `engines`）
- Python `3.10+`（仅使用标准库，用于本地数据服务器、服务端测试与静态包生成）

在 `pricelens/` 目录安装前端依赖（或在仓库根使用 `--prefix pricelens`）：

```bash
npm --prefix pricelens ci
```

## 本地运行

- **本地数据服务器**（端口 8321，读 `server/data/tables/*.csv`，托管 `dist/` 或配合 Vite 代理）：

```bash
npm --prefix pricelens run server
# 浏览器打开 http://127.0.0.1:8321/
```

- **前端开发服务器**（Vite，`/api/*` 自动代理到 `http://127.0.0.1:8321`）：

```bash
npm --prefix pricelens run dev
```

## 构建与打包

| 命令 | 作用 | 读取 / 产出 |
| --- | --- | --- |
| `npm --prefix pricelens run build` | 构建在线版（GitHub Pages / 服务器托管通用，`base: './'`） | 产出 `pricelens/dist/`（`index.html` + `assets/`；离线单文件已于 2026-11-27 退役） |
| `npm --prefix pricelens run server:bundle` | 装配内网 Windows 统一万能部署包（`scripts/build_server_bundle.mjs`，CSV 免数据库 + 内置 MySQL 8.0 运行时 + 便携 Python 3.11 六合一，根目录双 `.bat` 显式启动按钮） | 读 `dist-server/`、`server/*.py` 与本机 `server/data/tables/*.csv`；产出仓库根 `PriceLens-Server/PriceLens-Server-<日期>/` 与 `.zip` |
| `npm --prefix pricelens run pack:static` | 从本机服务器表生成在线版静态内置数据（`scripts/build_static_pack.py`） | 读 `server/data/tables/*.csv`，用 `server/pack_builder.py` 打包；覆写 `src/data/` 下的 `dim_*.json`、`fact_pack_gzip.b64.txt`、`sales_prevgen_gzip.b64.txt`、`tables_static_gzip.b64.txt`、`meta.json` |

## 系统数据（11 张表）

服务器与静态包共用同一套 11 张系统表（定义见 `server/tables.py`，默认存放于 `server/data/tables/*.csv`，不随 git 跟踪）：

1. `价格主表`
2. `销量表`
3. `对标表`
4. `大促表`
5. `档位阶梯`
6. `时间匹配`
7. `产品树`
8. `链接运营表`
9. `国家默认平台`
10. `对比品牌配置`
11. `补采任务`

## 质量门禁（`npm run check`）

`npm --prefix pricelens run check` 按顺序执行以下 7 步，任一失败即中止：

1. `design:check` — 设计契约、产品上下文、`tokens.ts` 导出、`.impeccable/config.json` 与等宽字体扫描（`scripts/design-check.mjs`）
2. `design:lint` — Google `DESIGN.md` linter（`scripts/design-lint.mjs`，CI 使用 `--strict`）
3. `typecheck` — `tsc --noEmit`
4. `verify` — 静态数据包维表/事实包/只读表与 `buildSeries` 冒烟校验（`scripts/verify.mjs`）
5. `test` — 前端单元测试与金测（`vitest run`）
6. `build` — 生产构建（`vite build`）
7. `server:test` — Python 服务端单元测试（`python3 -X utf8 -m unittest discover -s server/tests`）；有用例读上一步的构建产物 `dist`（缓存头 / 静态路径 / SPA 回落），所以排在 `build` 之后——单独跑 `server:test` 前要先 `build`

另有可选检测命令 `npm --prefix pricelens run design:detect`（Impeccable 检测器，未纳入 `check`）。

## 提交前钩子（pre-commit）

钩子脚本位于 `pricelens/scripts/hooks/pre-commit`，在仓库根目录执行一次即可启用：

```bash
git config core.hooksPath pricelens/scripts/hooks
```

每次 `git commit` 自动运行 `npm run check`。仅限纯文档 / 注释类提交时，可临时跳过：

```bash
SKIP_CHECK=1 git commit -m "…"
```

## 设计与排版约束

- 正式页面遵循 [`DESIGN.md`](./DESIGN.md)，运行时视觉令牌唯一来源为 `src/theme/tokens.ts`。
- **可见数字一律使用界面字体 + `tabular-nums`**，禁止使用等宽字体（`monospace` / `font-mono`）；等宽字体仅允许用于管理台行 ID 等例外（与 `scripts/design-check.mjs` 强制规则一致）。
