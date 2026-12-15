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
        text: '01 · 登录门、筛选条与自由选品器',
        collapsed: false,
        items: [
          { text: '访客直通、同级筛选与 920px 双模式选品器', link: '/01-shell-and-picker/' },
        ],
      },
      {
        text: '02 · 价格走势主图与报告水银柱',
        collapsed: false,
        items: [
          { text: '四视图、同源六点把手、图例飞入与报告水银柱', link: '/02-trend-chart/' },
        ],
      },
      {
        text: '03 · 三态匹配明细表、摘要与导出',
        collapsed: false,
        items: [
          { text: '三态视图匹配表、可搜索基准、8列摆位表与导出', link: '/03-tables-and-export/' },
        ],
      },
      {
        text: '04 · 点击顺序与极端场景总手册',
        collapsed: false,
        items: [
          { text: '26 组顺序契约与全系统极端场景表', link: '/04-state-and-edges/' },
        ],
      },
      {
        text: '05 · 数据管理台、平滑采信与发布',
        collapsed: false,
        items: [
          { text: '展示明细 CRUD、三级产品树治理与双层发布', link: '/05-admin-and-cleaner/' },
        ],
      },
      {
        text: '06 · 三层数据架构与算法口径',
        collapsed: false,
        items: [
          { text: '6 产业字段字典、颜色连贯维特比与计算公式', link: '/06-data-and-formulas/' },
        ],
      },
      {
        text: '07 · 双引擎免安装部署与运维手册',
        collapsed: false,
        items: [
          { text: '单层双引擎万能包（CSV + 内置 MySQL 8.0.45）与排障', link: '/07-deployment-ops/' },
        ],
      },
    ],
  },
});
