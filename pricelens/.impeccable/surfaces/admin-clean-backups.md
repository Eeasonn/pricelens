> **2026-12-02 起已被「价格明细」合一页取代**（Eason：价格明细、导入导出、数据清洁完全合并）：决策见 admin-price-detail.md；本文只作历史记录。

# 数据管理台 · 数据清洁 / 备份恢复（admin-clean-backups）

## 数据清洁
- Tabs：极值 / 环比异常 / 缺周 / 划线价比例 / 单周，tab 名后带计数（tnum mute）。只提示、不自动改。
- 每条：类型 tag（warningSoft）、键（12px，「·」连接）、说明（含数字，tnum）、涉及行（mono）、操作。
- 展开：涉及行明细小表 + 迷你走势（同 国家 × 平台 × 品牌 × 型号 × 配置 的周美元价折线，涉及行用 selectAccent 空心点标出）。缺周类没有具体行时如实说明。
- 操作：改值（Modal：成交价 / 划线价 InputNumber，font.family + tnum；备注可选）/ 删除（Popconfirm）/ 忽略（Modal，备注必填）。都调 `/api/clean-check/<id>/resolve`；改值 / 删除后 `refreshPack()`。
- 下方「处理记录」表（时间、操作者、类型、动作 tag、行ID、改动、备注），最新在上。

## 备份恢复
- 列表：时间（tnum）、原因、操作者、涉及表、行数（tnum 右对齐）、备份编号（mono）、「恢复到此」。
- 恢复：Modal 二次确认（写清恢复哪些表到哪个时间；恢复前会自动再备份）→ `refreshPack()`。

## 静态只读版
两个分区都不显示。
