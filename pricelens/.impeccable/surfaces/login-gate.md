# 登录门（login-gate）· 局部决策

> **2026-12-15 晚 L3-C 访客主视觉改版（Eason 拍板，替代同日早间 2/3+1/3 底部双按钮）**
> - **视觉重心反转**：以访客登录为主视觉，居中并置两扇门卡（`data-testid="login-guest-row"`）：
>   - 左门（`data-testid="login-guest-btn"`）：纯白卡片「标准版」（内置单产品组折线 SVG 示意），进入访客普通版（`guestTier: 'normal'`，仅产品组单视图、按产品直选、分页签明细）。
>   - 右门（`data-testid="login-guest-pro-btn"`）：**曜石银芒**卡片「✦ PRO 版」（沿用 P1 深墨 `#15181e` + 冷银蓝偏心微光与放射星芒细线 + 内置四视图微缩 SVG），进入访客 PRO 版（`guestTier: 'pro'`，全量四视图与选品器）。
> - **宽屏两翼详卡（`login-flank-standard` / `login-flank-pro`）**：充分利用左右空白区展示结构化差异——左翼说明标准版聚焦单视图与按产品直选；右翼重点介绍 PRO 版在分析视图上的拓展（品牌组、价格摆位、合并单图与合并明细），并简要提及「按档位选品」（不渲染拆组宣传）；悬停对应门卡时同侧详卡高亮、另一侧柔和退让；`< 1160px` 视口自动折叠为上下排布。
> - **管理员登录沉底**：底部低调提供折叠入口（`data-testid="login-admin-toggle"`），点击平滑展开原生 `账号 / 密码 / 管理员登录` 表单；数据工具独占（`dataToolOnly`）或过期保留草稿重登覆盖态（`preserveDraft`）保持紧凑 360px 直出管理员卡；点击看板页头「管理员登录」（带 `?p=config`）或会话过期返回登录页时自动展开底部管理员表单。

> **2026-12-01 B0 改版（以本节与上方 12-15 补充为准，下方 11-28 原文仅作历史）**
> - 前端内置账号 `priceagent@agent.com` 退役。两种模式：
>   - **服务器模式**（`/api/ping` 回 `mode:'server'`）：登录 = `POST /api/auth/login`，会话以服务端 HttpOnly Cookie（`SameSite=Strict`）为准；前端只在 `localStorage` 缓存 `{user, role, mode, signedInAt, expiresAt}` 用于首帧。启动 / 切回前台 / 每 5 分钟 `GET /api/auth/me` 复核，401 → 清缓存回登录页；网络错误不登出。页头右侧显示账号名 +「退出」（调 `/api/auth/logout` 后清缓存）。前端不存密码、不比对密码。
>   - **静态模式**（GitHub Pages）：`src/auth/staticAccounts.ts` 只存 `{username, salt, sha256(salt+password), role}`（`dickson` / `admin`，角色 admin），纯 JS SHA-256（`src/auth/sha256.ts`，不依赖 `crypto.subtle`）。会话 24 小时到期。登录卡下方小字：「静态版只是界面门禁，不是安全边界；静态版一律只读，编辑数据请使用服务器版。」
> - 字段「账号 / 密码」；错误提示统一「账号或密码错误」（不区分账号不存在 / 密码错）；服务器不可达 →「无法连接服务器，请稍后重试」。
> - 角色（`access/role.ts`）只来自会话：`admin | viewer`。页头「配置」改名「数据管理」，只对 admin 显示；`canEditConfig()` = 服务器模式且 admin。旧 `LPL3.access.role` 与 GTM / 查阅者切换删除。
> - 视觉不变（白卡、hairline、L5、墨色主按钮）。

日期：2026-11-28（Eason 指令）。属正式产品面——应用树入口，在线版（GitHub Pages）与本机 / 内网服务器版同一份构建，行为一致。

## 目标与范围

进入系统前需要输入账号密码。固定账号 `priceagent@agent.com` / 密码 `priceagent`（前端内置常量，`src/auth/session.ts`）。免登录规则：**浏览器没关，登录一次 24 小时内不用再登录**。

- 挂载点：`App.tsx`，在 `ConfigProvider` / `AntdApp` / `AppErrorBoundary` 之内、`PageProvider` 之外（`<LoginGate>`）。未登录时整棵数据与页面 Provider 不挂载——不取数、不建图、Agent 面板也不挂。
- 会话：`localStorage` 键 `LPL3.auth.session` = `{ signedInAt, expiresAt }`，`expiresAt = 登录时刻 + 24h`。**2026-11-29 修订（审计 P2-33）：原存 `sessionStorage`——它是页签级存储，真机上第一个页签登录后新开页签又是登录页、关掉页签但浏览器不关再打开也要重登，与「浏览器没关」的承诺不符。** 现存 `localStorage`（浏览器级）：新开页签、页内跳转、前进后退、关掉页签再打开都不需要重登。浏览器关闭无法可靠探测，实际效果是「24 小时内重开浏览器也免登录」，比原承诺略宽松——界面级门禁，可接受。
- 到期：页面开着跨过 24 小时时，回到前台（`visibilitychange`）或分钟级定时复查发现到期 → children 卸载、落回登录页；重新登录后应用树首次挂载（未持久化的页内状态随之丢弃，视图态因走 sessionStorage 保留）。
- 存储不可用（隐私模式 / 受限环境）：会话只留内存副本，页面刷新即需重登（与 `access/role.ts` 的兜底同一约定）。
- 与业务角色门控（`access/role.ts` 的 GTM / 查阅者）无关：登录是「能不能进」，角色是「进来后能不能改配置」。

## 信息层级与语义

- 整页 `canvasSoft` 底，居中一张白卡（宽 360、`radius.modal` 12、1px `hairline`、`shadow.l5`）。
- 卡内自上而下：品牌标记（`PriceAgentMark` 28）+ 品牌名（20/600）→ 一句用途说明（14 `mute`）→ 错误提示（antd `Alert` error，文字承载原因）→ 账号 / 密码两个输入（antd `Input` / `Input.Password`，`size="large"`，标签在上方）→ 通栏墨色主按钮「登录」（`colorPrimary = ink`，输入聚焦描边同为墨色）→ 一行 12px 规则说明「浏览器未关闭时，登录后 24 小时内无需重新登录」。
- 错误态：账号或密码不正确 → 行内 Alert「账号或密码不正确」，不区分「账号不存在 / 密码错误」，不泄露哪个字段对。留空 → 表单项下校验提示（「请输入账号」「请输入密码」），不提交。
- 登录页不展示账号密码本身。回车提交（原生表单），账号框自动聚焦，两个输入带 `autocomplete`（`username` / `current-password`），可交给浏览器密码管理器。

## 状态语义与可访问性

- 账号比较去首尾空白、大小写不敏感（邮箱习惯）；密码原样比较。
- 手改存储把 `expiresAt` 往后拉无效：有效期上限按「到期 − 登录 ≤ 24h」校验。
- 卡片是 `<section aria-labelledby>`，标题为 `<h1>`；Alert 自带 `role="alert"`；输入有可见 `<label>`。
- 标题：登录页期间 `document.title = 登录 · PriceAgent`；登录后由 `AppBody` 按当前页覆盖。
- 无动效需求（不引入动画）；无渐变、发光、AI 紫。

## 证据呈现与例外

- **这是界面级门禁，不是安全边界。** 凭据在静态产物里，静态数据与 `/api/*` 接口本身不鉴权。需要真实鉴权时，在服务端校验会话并对接口加门，本模块的判定入口保持唯一。
- 无「退出登录」入口（Eason 未要求）。需要时在页头加一个调用 `clearAuthSession()` 的入口即可，会话判定源不变。
- 测试：应用级套件默认视为已登录（`src/test/browserSetup.ts` 调 `startAuthSession()`）；登录门自身用例见 `src/auth/__tests__/loginGate.test.tsx`。
