# PriceAgent 1.0 · 数据表结构方案（IT 交接版 · 2026-12-11）

> **受众**：公司内部 IT 数据工程 / 后端研发 / DBA / 数仓对接团队。  
> **口径说明**：本方案严格对齐 PriceAgent 1.0 最新正式发布版（`DASHBOARD_TABLES` 与 `MYSQL_DASHBOARD_TABLE_MAP`），**面向看板与 IT 对接的 10 张标准表完全不含采集版本信息**（无 `版本`、无 `版本说明`、无 `采信`、无 `颜色`、无 `店铺`）。

---

## 一、核心架构边界与口径定稿（必读）

1. **业务上线范围（全量 6 大产业）**：
   - 完整开放 **手机 / 平板 / 穿戴 / 音频 / IoT / PC** 6 个产业（按国家实际有数情况自动启用或置灰，不再拦截 `IoT` 与 `PC` 显示）。
   - 区域覆盖 **中国区（`CN` / `中国` / `中国区` / `CNY` / `京东`）** 及海外 5 大区（`中东非`、`拉美`、`欧洲`、`亚太`、`欧亚`）。
2. **双层职责解耦（为什么 IT / 看板表不带采集版本信息）**：
   - **上游数据清洗与采信工具（工作层）**：临时保留 `采集日期`、`颜色`、`店铺` 与 `采信` 标记，专门用于在同周多采集时间、多颜色、多店铺的原始候选中比选「最平滑 + 颜色连贯」的可信价格（店铺同平台下等价可替换，历史非最新周单候选不报噪声异常）。
   - **IT 消费 / 看板服务层（发布层 · 本方案主体）**：上游完成清洗与采信并点击「发布到看板」后，按 **12 列唯一业务键（`unit_key`）** 收敛为 **1 组 1 价** 物化落库。看板层与 IT 下游仅消费洁净的 10 张表，彻底屏蔽采集版本、颜色与店铺噪声。
3. **规格字段拆解与前端扁平配置呈现规则（严格对齐 `validate.py` 进料校验）**：
   - 原始全量表的 `color_size` 仅拆解到 `配置1`、`配置2`、`配置3`、`配置4`、`网络制式`、`材质` 6 列，前端统一拼入末层配置胶囊（无独立次级配置第二颗胶囊）：
     - **手机**：`配置1` = `内存+存储`（如 `12+512GB`）或仅存储（如 `256GB`）；`配置2~4`、`网络制式`、`材质` 均留空。
     - **平板**：`配置1` = `内存+存储`（如 `12+512GB`）或留空，`配置2` = `柔光屏` / `纳米玻璃` / 留空，`网络制式` = `WiFi` / `蜂窝` / 留空（前端按 `配置1..4 / 网络制式` 拼接，如 `12+512GB / 柔光屏 / WiFi`）；`材质` 留空。
     - **穿戴**：`配置1` = 表盘尺寸（如 `42mm` / `46mm`）或留空，`网络制式` = `蓝牙` / `LTE` / 留空，`材质` = 表壳/表带材质或留空（前端按 `配置1..4 / 网络制式 / 材质` 拼接，如 `46mm / LTE / 钛金属`）。
     - **PC**：`配置1` = 处理器（必填非空，如 `Ultra 7`），`配置2` = `内存+存储`（如 `16+1TB`）或留空；`网络制式`、`材质` 留空（前端按 `配置1..4` 非空项 `/` 连接，如 `Ultra 7 / 16+1TB`）。
     - **音频 / IoT**：`配置1~4`、`网络制式`、`材质` 均保持留空（前端统一展示为 `—`）。

---

## 二、10 张标准表总清单（CSV / MySQL 8.0+ 双模一致）

| 序号 | 中文表名 | MySQL 物理表名 | 分层 | 列数 | 行ID前缀 | 自然唯一键（业务口径） | 核心用途 |
|---:|---|---|---|---:|---|---|---|
| 1 | `看板价格表` | `pl_dashboard_price` | 事实层 | 28 | `P` | `周 + 国家编码 + 产业 + 平台 + 品牌 + 型号 + 配置1..4 + 网络制式 + 材质`（对应 `UNIQUE KEY uq_unit_key`） | 周度唯一有效价格事实（已收敛多候选，**无版本/无采信/无颜色/无店铺**） |
| 2 | `销量表` | `pl_dashboard_sales` | 事实层 | 12 | `S` | `周 + 国家 + 产业 + 品牌 + 型号 + 配置1..4` | 周度销量事实（预留量价联动） |
| 3 | `产品树` | `pl_dashboard_product_tree` | 基础维表 | 11 | `T` | `产业 + 品牌 + 型号 + 配置1..4` | 产业×品牌×系列×型号×配置主数据、传播名与上一代映射 |
| 4 | `时间匹配` | `pl_dashboard_time` | 基础维表 | 6 | `W` | `周` | ISO 周历维表（周一至周日、归属月、季） |
| 5 | `国家默认平台` | `pl_dashboard_country_default` | 基础维表 | 4 | `C` | `国家编码` | 国家编码、中文国家名及默认电渠平台（如 `CN → 京东`） |
| 6 | `档位阶梯` | `pl_dashboard_tier` | 规则配置 | 4 | `G` | `产业` | 各产业美元价格档位标签与分界点 |
| 7 | `对标表` | `pl_dashboard_benchmark` | 业务配置 | 15 | `B` | `国家 + 主品牌 + 主型号 + 主配置1..4 + 竞品品牌 + 竞品型号 + 竞品配置1..4` | 我司型号配置与竞品对标顺位关系 |
| 8 | `对比品牌配置` | `pl_dashboard_brand_order` | 业务配置 | 6 | `D` | `国家编码 + 产业 + 品牌` | 国家×产业竞品对比品牌展示顺序 |
| 9 | `国家产业默认呈现` | `pl_dashboard_default_presentation` | 业务配置 | 11 | `V` | `国家编码 + 产业 + 主品牌 + 主型号 + 主配置1..4` | 各国各产业看板首屏默认产品组配置 |
| 10 | `大促表` | `pl_dashboard_promo` | 业务配置 | 6 | `H` | `国家 + 促销名 + 开始` | 各国电商大促档期与关联平台（图表背景带标示） |

> 附注：MySQL 独立看板分库建表（`migrate_mysql.py export-ddl --dashboard-only` / `storage.generate_dashboard_ddl_statements()`）除上述 10 张 `pl_dashboard_*` 洁净业务表外，还配套创建 3 张必需系统表：
> 1. `pl_dashboard_publish_meta`（`id`, `publish_version`, `published_at`, `operator`, `work_tables_version`, `dashboard_tables_version`, `stats_json`）：最新发布版本号、发布人、发布时间与行数校验摘要，供看板热感知刷新；
> 2. `pl_accounts`（`username`, `salt`, `password_hash`, `role`, `display_name`, `disabled`, `must_change_password`, `created_at`, `last_login_at`, `sort_order`）：看板登录认证与三层 RBAC 账号表；
> 3. `pl_analytics_events`（`id`, `ts`, `event_type`, `username`, `role`, `ip`, `page`, `section`, `country`, `industry`, `detail`, `ua`）：看板页面访问与导出运营事件流水表。

---

## 三、核心事实表 `看板价格表`（`pl_dashboard_price`，28 列）

| # | 中文字段名 | MySQL 列名 | SQL 类型 | 约束 | 业务含义与值域规范 |
|---:|---|---|---|---|---|
| 1 | `行ID` | `row_id` | `VARCHAR(32)` | PK | 系统主键，格式 `P` + 7 位数字（如 `P0000001`） |
| 2 | `周` | `week_code` | `VARCHAR(64)` | UK · 必填 | ISO 周次 `YYYYWww`（如 `2026W48`），关联 `时间匹配.周` |
| 3 | `采集日期` | `crawl_date` | `VARCHAR(64)` | 必填 | 当周最终生效价格的采集日期 `YYYY-MM-DD`（用于详情浮窗溯源展示） |
| 4 | `国家编码` | `country_code` | `VARCHAR(64)` | UK · 必填 | ISO 2 位大写国家码（如 `CN`、`AE`、`RU`、`DE`） |
| 5 | `国家名` | `country_name` | `VARCHAR(191)` | 选填 | 中文国家名（如 `中国`、`阿联酋`、`德国`） |
| 6 | `区域` | `region` | `VARCHAR(64)` | 选填 | 枚举：`中国区` / `中东非` / `拉美` / `欧洲` / `亚太` / `欧亚` |
| 7 | `币种` | `currency` | `VARCHAR(64)` | 必填 | ISO 3 位币种代码（如 `CNY`、`AED`、`EUR`、`USD`） |
| 8 | `汇率(本币/美元)` | `fx_rate` | `VARCHAR(64)` | 必填 | 1 美元折合本币汇率（正数，如 `CNY` 约 `7.20`） |
| 9 | `产业` | `industry` | `VARCHAR(64)` | UK · 必填 | 全量 6 枚举：`手机` / `平板` / `穿戴` / `音频` / `IoT` / `PC` |
| 10 | `品牌` | `brand` | `VARCHAR(191)` | UK · 必填 | 标准化大写品牌名（如 `HUAWEI`、`APPLE`、`SAMSUNG`） |
| 11 | `型号` | `model` | `VARCHAR(191)` | UK · 必填 | 标准化型号原名，关联 `产品树.型号` |
| 12 | `配置1` | `config_1` | `VARCHAR(191)` | UK · 选填 | 主配置：手机 `RAM+ROM` 或仅存储；平板 `RAM+ROM` 或空；穿戴表盘尺寸如 `46mm` 或空；PC 处理器（必填非空）；音频与 IoT 留空（`—`） |
| 13 | `配置2` | `config_2` | `VARCHAR(191)` | UK · 选填 | 副配置：平板 `柔光屏` / `纳米玻璃` / 空；PC `RAM+ROM`（如 `16+1TB`）或空；手机/音频/IoT 留空 |
| 14 | `配置3` | `config_3` | `VARCHAR(191)` | UK · 选填 | 扩展配置 3（手机/音频/IoT 须留空） |
| 15 | `配置4` | `config_4` | `VARCHAR(191)` | UK · 选填 | 扩展配置 4（手机/音频/IoT 须留空） |
| 16 | `网络制式` | `network_mode` | `VARCHAR(191)` | UK · 选填 | 平板 `WiFi`/`蜂窝`/空；穿戴 `蓝牙`/`LTE`/空；其余产业留空（前端统一拼入末层配置） |
| 17 | `材质` | `material` | `VARCHAR(191)` | UK · 选填 | 仅穿戴支持：表壳/表带材质（如 `钛金属`/`铝合金`/`aluminium`）或空；其余产业留空 |
| 18 | `平台` | `platform` | `VARCHAR(191)` | UK · 必填 | 电商渠道标准名（如 `京东`、`Amazon`、`Noon`、`DNS`） |
| 19 | `平台成交价` | `deal_price` | `VARCHAR(64)` | 必填 | 当周最终生效本币成交价（正数） |
| 20 | `平台划线价` | `rrp_price` | `VARCHAR(64)` | 选填 | 当周本币划线价 / 建议零售价（正数或空） |
| 21 | `折扣率` | `discount_rate` | `VARCHAR(64)` | 选填 | 实际折扣率小数（如 `0.12` 表示 12% 折扣） |
| 22 | `平台成交价(美元)` | `deal_price_usd` | `VARCHAR(64)` | 选填 | 折算美元成交价（整数或两位小数） |
| 23 | `平台划线价(美元)` | `rrp_price_usd` | `VARCHAR(64)` | 选填 | 折算美元划线价 |
| 24 | `是否套装` | `is_bundle` | `VARCHAR(64)` | 选填 | `是` / `否` |
| 25 | `分期` | `installment_text` | `TEXT` | 选填 | 分期免息政策原文（看板产品浮窗直接展示） |
| 26 | `促销权益` | `promo_benefit` | `TEXT` | 选填 | 满减/赠品/国补等促销权益原文（看板产品浮窗直接展示） |
| 27 | `链接` | `url` | `TEXT` | 选填 | 商品详情页 URL（`http://` 或 `https://`） |
| 28 | `截图` | `screenshot` | `TEXT` | 选填 | 采集截图留档文件名/路径 |

> **数据库技术列（仅 MySQL 物理层）**：`row_order INT NOT NULL DEFAULT 0`（保持原序）与 `unit_key CHAR(64) NOT NULL DEFAULT ''`（上述 12 列唯一键的 SHA-256 指纹，建 `UNIQUE KEY uq_unit_key`，从数据库层杜绝同周重复价）。

---

## 四、其余 9 张维表与配置表字段速览

| 表名（MySQL 表） | 字段清单（中文 → MySQL 列名） |
|---|---|
| **销量表** (`pl_dashboard_sales`) | `行ID(row_id)`, `周(week_code)`, `国家(country_code)`, `产业(industry)`, `品牌(brand)`, `型号(model)`, `配置1..4(config_1..4)`, `销量(sales_volume)`, `来源(source_text)` |
| **产品树** (`pl_dashboard_product_tree`) | `行ID(row_id)`, `产业(industry)`, `品牌(brand)`, `型号(model)`, `系列(series)`, `传播名(marketing_name)`, `配置1..4(config_1..4)`, `上一代产品(prev_generation)` |
| **时间匹配** (`pl_dashboard_time`) | `行ID(row_id)`, `周(week_code)`, `起始日(周一)(week_start)`, `结束日(周日)(week_end)`, `月(month_label，格式 YYYYMM 如 202611)`, `季(quarter_label，格式 YYYYQ1~Q4 如 2026Q4)` |
| **国家默认平台** (`pl_dashboard_country_default`) | `行ID(row_id)`, `国家编码(country_code)`, `国家名(country_name)`, `默认平台(default_platform)` |
| **档位阶梯** (`pl_dashboard_tier`) | `行ID(row_id)`, `产业(industry)`, `档位(tier_labels，/ 分隔如 <100/100-200/200-300/300+)`, `分界点(美元)(cutoffs_usd，/ 分隔如 100/200/300，个数=档位数-1)` |
| **对标表** (`pl_dashboard_benchmark`) | `行ID(row_id)`, `国家(country_code)`, `主品牌(main_brand)`, `主型号(main_model)`, `主配置1..4(main_config_1..4)`, `对标次序(bench_order)`, `竞品品牌(comp_brand)`, `竞品型号(comp_model)`, `竞品配置1..4(comp_config_1..4)` |
| **对比品牌配置** (`pl_dashboard_brand_order`) | `行ID(row_id)`, `国家编码(country_code)`, `产业(industry)`, `排序(sort_order)`, `品牌(brand)`, `备注(note)` |
| **国家产业默认呈现** (`pl_dashboard_default_presentation`) | `行ID(row_id)`, `国家编码(country_code)`, `产业(industry)`, `组序(group_order)`, `主品牌(main_brand)`, `主型号(main_model)`, `主配置1..4(main_config_1..4)`, `备注(note)` |
| **大促表** (`pl_dashboard_promo`) | `行ID(row_id)`, `国家(country_code)`, `促销名(promo_name)`, `开始(start_date)`, `结束(end_date)`, `关联平台(platforms)` |

---

## 五、内网割接与上线操作要点（替换价格主表 + 全量 6 产业 + 导入中国区京东）

1. **操作顺序（三层解耦 + 避免外键拦截）**：
   - **第 1 步（离线清洗与平滑采信）**：使用独立离线工具 `tools/raw-cleaner/clean_cli.py` 或配合内部 AI Agent（参考 `内部Agent价格采信与异常清洗提示词.md` / `内部Agent清洗与采信兜底提示词.md`），将包含 `color_size` 的全量 6 产业（含中国区京东、IoT、PC）原始表加工为标准 **Raw 价格表（含店铺/颜色/采信）** 或 **28 列展示明细表**。
   - **第 2 步（导入管理台并处理维表要求）**：在数据管理台「价格明细 → 导入」上传标准表（系统自动识别格式并拒绝未清洗的原始全量表），选择 `整表替换` 或 `按主键增改` 模式，并在「维表影响与实体核对」卡片确认新增型号、**已有型号新增配置**、新国家/平台与缺失周次后确认入库。
   - **第 3 步（Raw 清洗确认并写入展示明细）**：若导入的是 Raw 标准表，切到「价格明细 → Raw 清洗确认」可直接使用「一键最平滑（颜色连贯）自动采信」完成平滑采信并确认最新周异常，点击顶部「确认清洗并写入展示明细」一键收敛为 28 列「看板价格表」并即时同步前端看板；若导入的是 28 列展示表则直接生效并支持行内增删改查。
   - **第 4 步（独立双端外发同步）**：若采用独立双端部署，点击顶栏「发布到看板」同步独立看板端即可。
2. **MySQL 8.0+ 独立看板库建表初始化（10 张业务表 + 3 张基础系统表）**：
   - 配套 Excel《`PriceAgent-1.0-数据表结构方案-IT交接版-YYYYMMDD.xlsx`》Sheet 13（`MySQL建表DDL`）已附完整可执行 DDL（含 10 张 `pl_dashboard_*` 洁净业务表、`pl_dashboard_publish_meta`、`pl_accounts` 与 `pl_analytics_events`）；也可在服务端直接执行 `python3 -X utf8 migrate_mysql.py export-ddl --dashboard-only --database pricelens` 导出或 `python3 -X utf8 migrate_mysql.py init --dashboard-only --db-url "mysql://..."` 自动建表：

```sql
-- 独立看板最新发布元数据（只读看板热刷新与溯源）
CREATE TABLE IF NOT EXISTS `pl_dashboard_publish_meta` (
  `id` TINYINT NOT NULL,
  `publish_version` VARCHAR(64) NOT NULL DEFAULT '',
  `published_at` VARCHAR(64) NOT NULL DEFAULT '',
  `operator` VARCHAR(64) NOT NULL DEFAULT '',
  `work_tables_version` VARCHAR(32) NOT NULL DEFAULT '',
  `dashboard_tables_version` VARCHAR(32) NOT NULL DEFAULT '',
  `stats_json` MEDIUMTEXT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='看板发布状态元数据';

-- 账号表（三层 RBAC）
CREATE TABLE IF NOT EXISTS `pl_accounts` (
  `username` VARCHAR(64) NOT NULL,
  `salt` VARCHAR(64) NOT NULL,
  `password_hash` VARCHAR(128) NOT NULL,
  `role` VARCHAR(32) NOT NULL,
  `display_name` VARCHAR(191) NOT NULL DEFAULT '',
  `disabled` TINYINT(1) NOT NULL DEFAULT 0,
  `must_change_password` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` VARCHAR(32) NOT NULL DEFAULT '',
  `last_login_at` VARCHAR(32) NULL,
  `sort_order` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`username`),
  KEY `idx_sort` (`sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='账号与权限';

-- 访问运营与操作流水
CREATE TABLE IF NOT EXISTS `pl_analytics_events` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `ts` VARCHAR(32) NOT NULL,
  `event_type` VARCHAR(32) NOT NULL,
  `username` VARCHAR(64) NOT NULL DEFAULT '',
  `role` VARCHAR(32) NOT NULL DEFAULT '',
  `ip` VARCHAR(64) NOT NULL DEFAULT '',
  `page` VARCHAR(64) NOT NULL DEFAULT '',
  `section` VARCHAR(64) NOT NULL DEFAULT '',
  `country` VARCHAR(32) NOT NULL DEFAULT '',
  `industry` VARCHAR(32) NOT NULL DEFAULT '',
  `detail` TEXT NULL,
  `ua` VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_ts` (`ts`),
  KEY `idx_type` (`event_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='访问运营事件';
```
