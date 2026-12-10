import { defineConfig } from 'vitepress';

// 支持 GitHub Pages 子路径（默认 /pricelens/prd/），本地离线或自定义部署可通过 PRD_BASE 覆写
const base = process.env.PRD_BASE || '/pricelens/prd/';

export default defineConfig({
  base,
  lang: 'zh-CN',
  appearance: false,
  title: 'PriceAgent 1.0 · 产品交互规格书',
  description: 'PriceAgent 1.0 全功能交互细节、点击顺序契约、极端场景规则与双层数据架构权威网页文档',
  lastUpdated: true,
  cleanUrls: false,
  markdown: {
    math: true,
    lineNumbers: false,
  },
  head: [
    [
      'link',
      {
        rel: 'icon',
        type: 'image/svg+xml',
        href: 'data:image/svg+xml,' + encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#171717"/><text x="16" y="23" text-anchor="middle" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-size="20" font-weight="700">P</text></svg>'
        ),
      },
    ],
  ],
  themeConfig: {
    siteTitle: 'PriceAgent 1.0 PRD',
    outline: {
      level: [2, 3],
      label: '本页目录',
    },
    docFooter: {
      prev: '上一章',
      next: '下一章',
    },
    lastUpdated: {
      text: '最近同步',
    },
    returnToTopLabel: '回到顶部',
    sidebarMenuLabel: '章节导航',
    darkModeSwitchLabel: '主题切换',
    search: {
      provider: 'local',
      options: {
        translations: {
          button: {
            buttonText: '搜索规格 / 规则',
            buttonAriaLabel: '搜索文档',
          },
          modal: {
            noResultsText: '未找到匹配的规格条目',
            resetButtonTitle: '清空关键词',
            footer: {
              selectText: '跳转',
              navigateText: '切换',
              closeText: '关闭',
            },
          },
        },
      },
    },
    nav: [
      { text: '总览', link: '/00-overview/' },
      { text: '看板交互', link: '/02-trend-chart/' },
      { text: '顺序与边界', link: '/04-state-and-edges/' },
      { text: '管理台', link: '/05-admin-and-cleaner/' },
      { text: '数据与运维', link: '/06-data-and-formulas/' },
      { text: '在线看板', link: 'https://eeasonn.github.io/pricelens/', target: '_blank' },
    ],
    sidebar: [
      {
        text: '00 · 产品总览与系统边界',
        collapsed: false,
        items: [
          { text: '1.0 生效边界、部署形态与持久化全景', link: '/00-overview/' },
        ],
      },
      {
        text: '01 · 全局壳层、筛选条与选品器',
        collapsed: false,
        items: [
          { text: '页头、筛选条级联与选品浮窗状态机', link: '/01-shell-and-picker/' },
        ],
      },
      {
        text: '02 · 价格走势主图与统一工具行',
        collapsed: false,
        items: [
          { text: '工具行全按钮、四视图与画布交互', link: '/02-trend-chart/' },
        ],
      },
      {
        text: '03 · 价差明细、摘要与导出',
        collapsed: false,
        items: [
          { text: '产品价差、核心明细、时点摘要与导出', link: '/03-tables-and-export/' },
        ],
      },
      {
        text: '04 · 点击顺序与极端场景总手册',
        collapsed: false,
        items: [
          { text: '18 组顺序契约与全系统极端场景表', link: '/04-state-and-edges/' },
        ],
      },
      {
        text: '05 · 数据管理台与全量表清洗',
        collapsed: false,
        items: [
          { text: '清洗工作台、价格裁决与 12 表维护', link: '/05-admin-and-cleaner/' },
        ],
      },
      {
        text: '06 · 双层数据模型与计算口径',
        collapsed: false,
        items: [
          { text: '12→10 表字段字典、收敛算法与公式', link: '/06-data-and-formulas/' },
        ],
      },
      {
        text: '07 · 部署形态与双模运维手册',
        collapsed: false,
        items: [
          { text: '6 套交付包、CSV/MySQL 迁移与排障', link: '/07-deployment-ops/' },
        ],
      },
    ],
  },
});
