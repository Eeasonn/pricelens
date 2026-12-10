---
layout: home
title: PriceAgent 1.0 · 产品交互规格书
hero:
  name: PriceAgent 1.0
  text: 产品交互规格与状态机说明书
  tagline: 取代草率 PPT：全按钮点击前/后变化、18 组点击顺序契约、全系统极端场景规则、22 张 2× 实机热点图与 12 段交互动图
  actions:
    - theme: brand
      text: 从「00 总览与边界」开始阅读
      link: /00-overview/
    - theme: alt
      text: 直达「04 点击顺序与极端场景总手册」
      link: /04-state-and-edges/
    - theme: alt
      text: 打开在线看板 ↗
      link: https://eeasonn.github.io/pricelens/
features:
  - title: 编号热点解剖图（HotspotMap）
    details: 在 2× 高清实机界面上叠加可点击控件编号，逐一说明「触发动作 → 即时 UI 变化 → 跨区域联动波及 → 持久化范围 → 禁用边界」。
    link: /02-trend-chart/
    linkText: 查看主图工具行热点图 →
  - title: 真实录制交互动图（MotionDemo）
    details: 基于隔离沙盒实机录制的 12 段高清循环 H.264 交互动图，附虚拟指针、点击水波纹与可点击跳转的步骤时间轴。
    link: /01-shell-and-picker/
    linkText: 查看筛选器与选品器动图 →
  - title: 18 组点击顺序契约（A→B vs B→A）
    details: 显式固化看板与管理台在「不同点击先后顺序」下的确定性结果与状态优先级裁决，杜绝幽灵状态与口径分裂。
    link: /04-state-and-edges/
    linkText: 查阅全系统顺序契约矩阵 →
  - title: 工作层 12 表 → 看板层 10 表双层架构
    details: 完整字段字典、多版本候选收敛唯一看板行算法、智能清洗工作台流程，以及 CSV / MySQL 六套交付包运维指南。
    link: /06-data-and-formulas/
    linkText: 查阅数据模型与计算公式 →
---

<div style="max-width: 1152px; margin: 28px auto 0; padding: 0 24px;">

## 8 章快速导航

| 章节 | 适用角色 | 解决什么问题 |
|---|---|---|
| **[00 · 产品总览与系统边界](/00-overview/)** | 全员 | 1.0 生效模块边界、3 处 2.0 置灰入口、三端部署形态 × 三角色权限矩阵、URL/缓存持久化全景 |
| **[01 · 全局壳层、筛选条与选品器](/01-shell-and-picker/)** | 产品 / 前端 / QA | 页头与分享剥离草稿、国家×平台快照恢复、TimeBox 防坍缩、选品 3 入口换配置一致性与穿戴/平板次级配置 |
| **[02 · 价格走势主图与统一工具行](/02-trend-chart/)** | 产品 / 前端 / 业务 | 统一工具行全控件、4 种视图 + 多平台对比、`缺周沿用` 门禁、区间量尺×`轴同步`、图例防幽灵变暗与 `纠错模式` |
| **[03 · 价差明细、摘要与导出](/03-tables-and-export/)** | 业务 / QA | 产品价差公式、核心信息明细（精简/完整/仅 RRP/沿用周标注）、`时点摘要` 同步与 Excel 导出结构 |
| **[04 · 点击顺序与极端场景总手册](/04-state-and-edges/)** | 研发 / QA / 评审 | **核心专章**：18 组 `A→B→C` vs `B→A→C` 点击顺序契约对照卡 + 全系统极端数据/并发/窄屏场景规则表 |
| **[05 · 数据管理台与全量表清洗](/05-admin-and-cleaner/)** | 数据运营 / 管理员 | 独立全量表智能清洗工作台、价格裁决与表格批处理防误删、未保存禁发拦截、对比品牌芯片拖拽与备份同步重发 |
| **[06 · 双层数据模型与计算口径](/06-data-and-formulas/)** | 架构 / 后端 / 数据 | 12 张工作表 vs 10 张洁净看板表（28 列）完整字段字典、`<5%` 脏价保护、多版本收敛算法与白盒计算公式 |
| **[07 · 部署形态与双模运维手册](/07-deployment-ops/)** | 运维 / 内网部署 | 6 套交付包选型、Windows `.bat` 与防火墙、MySQL 离线 wheels 与双向迁移、并发锁与故障排障速查 |

</div>
