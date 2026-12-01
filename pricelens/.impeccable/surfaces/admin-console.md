# 数据管理台（admin-console）· 局部决策

日期：2026-12-01（分支 1 前端线 B）。替换旧「配置」页（`pages/Config.tsx` 整页、`pages/config/**` 已删）。

## 目标与范围
管理员在浏览器里维护 9 张系统表（服务器 `/api/tables*`），保存即重打包、图表立即反映。只对 `admin` 可见（页头入口「数据管理」按会话角色显示；页面内再兜底一次）。

## 信息层级
- 页头（共享 PageHeader）→ 二级导航（白底 + hairline 下边，**墨色文字 + 2px 墨色下划线**，DESIGN.md 已记录的例外）：产品树 · 竞品对标 · 大促档期 · 价格明细 · 导入导出 · 数据清洁 · 备份恢复。
- 内容区：`canvasSoft` 页底，白卡（`radius.card` + `shadow.l1`），卡头 14/600 标题 + 右侧说明（12 mute）或筛选。
- 表格：antd Table `size=small`，`.lpl-admin-table` 把行高压到 32；表头 12 mute 常规字重；数字 `font.family` + tabular-nums 右对齐；行ID / 周次 / 备份编号用 mono（技术标记）。

## 状态语义（文字为主，颜色辅助）
- 未保存：行首 2px `selectAccent` 内描边 + 状态列「未保存 / 待保存 / 新增」tag；表格上方「n 处未保存 · 放弃 / 保存」条（selectSoft 底 + 2px 左蓝边）。
- 校验失败：行首 2px `error` 内描边 + 「错误」tag，悬停 Tooltip 列出原因；顶部 Alert 写总数。
- 导入状态：更新（中性灰底）/ 新增（selectSoft）/ 未变（白底）/ 错误（白底红边红字）。
- 清洁类型：warningSoft 底 tag（需要关注）。

## 空 / 错 / 加载
- 加载：表格自带 loading；产品树首次读链接运营表时整卡 Spin。
- 空：每张表写具体空态文案（「该国没有对标配置」「这一类没有待核查的问题」等）。
- 错：读取失败卡内 Alert（带接口错误原文）；401 → 清会话回登录页。

## 键盘
- 二级导航是 `role=tablist`，按钮可 Tab；产品树 `role=tree`：↑↓ 选择、→ 展开、← 收起、Enter 展开 / 收起。
- 价格明细单元格：Tab 聚焦后 Enter 进入编辑；Enter 确认、Esc 取消。
- 离开页面（页头跳转 / 二级导航切换 / 关闭页签）有未保存修改 → 确认框（`PageContext.setLeaveGuard` + `beforeunload`）。

## 静态只读版
- 顶部中性说明条「静态只读版：数据来自内置包，编辑请使用服务器版」（canvasSoft2 底 + hairline）。
- 所有编辑 / 新增 / 删除 / 导入 / 导出 / 恢复 / 清洁处理入口隐藏；「数据清洁」「备份恢复」两个分区不显示（只读版没有服务器侧内容）。
- 表从内置 `tables_static_gzip.b64.txt` 懒加载（独立 chunk），价格主表由事实行 + 维表还原。

## 例外
- 二级导航墨色下划线（已在 DESIGN.md 登记）。
- 表格行内两字按钮（改值 / 删除 / 忽略）关闭 antd 自动插空格（`ConfigProvider button.autoInsertSpace=false`），保持紧凑。
