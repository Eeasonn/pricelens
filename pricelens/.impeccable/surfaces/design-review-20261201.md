# 整体设计审视（design-review-20261201）· 2026-12-01 C4

## 产品筛选器（截图 Pasted image 20261130234322）
发现：主产品组区域大块留白、产品名 14/700 过大、行间无区隔、品牌与型号同层级、配置 / 版本独占第二行。
处理：
- 每个产品一行（行高 28）：色点 + 品牌（mute 12）+ 型号（ink 13/500，放不下省略、悬停看全名）+ 配置 chip + 版本 chip（有才出）+ 价格（tnum，左对齐，Kimi #9）+ 删除。
- 行与行之间 hairline（首行不画），悬停 canvas-soft 底；组卡内边距 14 → 12；组标题 13/600 ink + 来源 tag。
- 选品器字号整体降一档（Kimi #5）：级联列表 13 → 12，按档位行 / 品牌标题 13 → 12——筛选器比图表弱一级。

## 全站大小关系
| 区域 | 发现 | 处理 |
|---|---|---|
| 页头 | 快速筛选输入框与「问 PriceAgent」抢视线 | 快速筛选删除（C1-1）；PriceAgent / 预警置灰为 2.0（C1-4），右侧加账号 + 退出（12 mute） |
| 筛选条 | 无变化（13/30px 控件），层级合适 | 保持 |
| 工具行 | 「量」组框 + 「多平台对比 →」+ ⋯ 三处并排，右端拥挤 | 量与多平台对比收进 ⋯，⋯ 分三组带图标说明（C1-2/3）；工具行只剩齿轮 / 折线样式 / 图例 / ⋯ |
| 图表药丸 | 有的带品牌有的不带，品牌词 10px 过小 | 品牌一律显示 11px mute（C5） |
| 选品器 | 见上 | 见上 |
| 数据管理台 | 新页：表格行高 32、表头 12 mute、白卡 + hairline、数字 tnum 右对齐、技术标记 mono | 按 admin-console.md |
| 明细表下「分析提示」 | 一整条说明文字压在表上 | 删除（C1-5） |

## 遗留（未处理，供后续）
- 价格走势页 skip-link「跳转到主要内容」在脚本化点击后偶尔可见（键盘焦点副作用，非本轮引入）。
- 产业 Segmented 在选品器与工具行仍是 13px，与 12px 列表并存——保留，作为面板内一级控件。

## 截图
before：/Users/eason/lpl-sandbox/claude-shots-20261201/C4-before-picker-panel.png；after：/Users/eason/lpl-sandbox/claude-shots-20261201/C4-after-picker-panel.png、/Users/eason/lpl-sandbox/claude-shots-20261201/C0-1-picker-groups-font.png
