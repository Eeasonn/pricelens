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

## PriceAgent 自建反馈

完整服务及数据管理端使用同源的 `POST /api/feedback`。已进入系统的用户可提交，管理员在「数据管理 → 运营与安全 → 反馈管理」查询、分组、记录和回访。姓名与工号由填表人提供，未做员工身份认证。只在用户主动选择后附带可预览的页面和筛选条件。

反馈独立存放在 `<数据目录>/feedback/inbox.sqlite3`，数据目录取 `--data-dir` 或 `PRICLENS_DATA_DIR`，默认是 `server/data`。请限制为服务账号可读写，保留在私有持久卷上，按团队的个人信息保留要求单独备份和清理。价格导入、业务表备份、导出和看板发布均不包含这份数据库。

### 公开看板接入

公开站默认关闭收件。只读版没有自己的收件箱，按以下顺序连接同一个私有管理台。

1. 在管理端进程设置 `PRICLENS_FEEDBACK_ORIGIN=https://owner.github.io`，替换为实际公开看板的浏览器来源，只含协议、主机和非默认端口。例如项目地址的 `/pricelens/` 路径不写入此值。重启该服务生效。
2. 由自有 HTTPS 入口仅转发 `OPTIONS` 与 `POST /api/feedback/public` 到管理端的同一路径，保留 `Origin`，无需登录凭据，禁用请求体日志和响应缓存。不要公开私有管理台或 `/api/feedback` 的其他路径。来源校验用于限制浏览器跨域访问，不能验证提交人身份。请在入口按实际来源限流。服务端只接受最多 32 KiB 的 JSON，按直连地址每分钟最多 20 次提交，反向代理的用户共享这一额度。
3. 构建公开网页时设置 `VITE_FEEDBACK_ORIGIN=https://feedback.example.com`，替换为上一步自有接收端的来源，不带路径和密钥。现有 Pages 流程从仓库变量 `PRICEAGENT_FEEDBACK_ORIGIN` 读取该值。配置变化后需要重新构建网页，仅更新价格数据会复用已有网页。
4. 使用测试姓名和工号提交一条反馈，确认收到 `FB-` 开头的编号，并在私有管理台按编号查到同一条记录。未配置入口时表单禁止填写和提交。未收到有效编号时保留本次输入，可在原表单重试。

### 独立的云端收件箱与已配对的管理设备

- 分开运行 `server/feedback_gateway.py` 的 `public()` 和 `private()`，分别绑定独立的本地 Unix 套接字。两个进程使用相同的私有 `PRICLENS_DATA_DIR`，数据库目录及文件只授权收件和处理账号。代理覆盖远端地址头，公开端按地址限流。仅允许通过双向 TLS 验证的设备调用私有入口。代理从已验证的客户端证书重新生成 `X-Device`，不能使用来访者提供的值。私有进程还要核对 `PRICLENS_FEEDBACK_DEVICE` 中的证书指纹，并用 `PRICLENS_FEEDBACK_ACTOR` 写入操作人。
- 在项目根目录执行 `PRICEAGENT_FEEDBACK_CONSOLE=1 npm --prefix pricelens run build`，将专用输出目录 `pricelens/.impeccable/review/feedback-console/` 的内容安装到私有管理程序旁的 `web/`。入口只用国家名称和反馈表格。程序和设备身份单独保管，不加入看板网站、静态数据包或 Excel 导入包。
- 在已配对的 Mac 上双击「反馈管理.command」。每次启动只监听本机随机端口，一次性入口 5 分钟内有效，管理会话最多 2 小时。按反馈编号查找，在「处理」里选组、改状态和记录处理结果，完成后退出。姓名、工号仅用于人工回访，系统不会自动联系提交人。
- 服务器版应用内的「反馈管理」查询该应用自己的数据目录。使用独立收件箱时，线上反馈以已配对入口所连的云端库为准。本地演示库不会与云端相互复制。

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
