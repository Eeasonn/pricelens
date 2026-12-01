# 图上品牌显示统一（brand-pill-unified）· 2026-12-01 C5

## 规则
每个药丸 = 色点 + 品牌显示名（mute 11px）+ 标准型号名（ink）；品牌名一律显示（`brand_inline` 字段与判定删除）。
- 型号名一律取数据包 `model_name`（产品树标准名）；型号名以品牌名开头的不重复（`modelNameWithoutBrand`，nk 比较，保底）。
- 品牌显示名 `brandLabelOf`：通用规则 = 全大写 → 首字母大写其余小写（逐词 / 连字符段）；例外表只放大小写特殊的（TP-LINK→TP-Link、HP、ZTE、TCL、JBL、ASUS、OPPO、WHOOP）。展示层格式，不改数据。
- 同一规则用于：名称带药丸（`seriesPillMetaOf`）、图例条（BrandLegendStrip）、悬停卡（`tipNameOf`）、明细表（`fullModelName`）、选品器（品牌 mute + 型号）。
- 名称带宽度规划（nameZonePlan）按新的行1 文本（品牌 11px + 型号 11px）重算；降级单行时配置并进名称。测试已更新（nameZonePlan / namePillWrap / brandLabel）。

## 截图
before：/Users/eason/lpl-sandbox/claude-shots-20261201/C5-before-pills.png、/Users/eason/lpl-sandbox/claude-shots-20261201/C5-before-pills-closeup.png
after：/Users/eason/lpl-sandbox/claude-shots-20261201/C5-after-pills.png、/Users/eason/lpl-sandbox/claude-shots-20261201/C5-after-pills-closeup.png
