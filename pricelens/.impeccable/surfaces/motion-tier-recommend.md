> **2026-12-01 取代注记**：本文件描述的浮窗结构 / 推荐框与动效 / 两种叙事分工已由 Figma 方案 A v3 重做，现行规则见 `industry-product-picker-v3.md`；本文仅作历史决策留档。

# 按档位推荐演示动效（motion-tier-recommend）· 2026-12-01 C3

## 目标
让人看懂「为什么推荐它」：主产品列表上悬停 / 键盘 ↑↓ 移动焦点时，竞品区出现两个确定的框。

## 决策
- 「同档位」框：框住与（悬停）主品同档位的竞品范围（各品牌列的同档分段——档位行跨列对齐，所以是一个矩形）；角标「同档位 · $A–$B」（档位区间按产业 USD 阶梯）。
- 「价格最近」框：框住与主品 USD 价差最小的竞品行（并列取文档序靠前）；角标「价格最近 Δ$xx」。
- 视觉：1.5px `select-accent` 描边 + 极淡 `select-soft` 填充（新 token `selectSoftFaint`，mix-blend multiply 不冲淡文字），`radius.control`，无阴影 / 发光；角标白底蓝描边 pill 10px tnum。
- 动效：GSAP `gsap.to`（x / y / width / height / opacity），240ms `power2.out`；只动 transform 与尺寸（两个绝对定位单元素）。`gsap.context()` 收口、`gsap.matchMedia()` 判「减少动态效果」——reduce 下即时到位、不做位移。没有悬停时框跟随当前主关注品。
- 性能：GSAP 经 `import('./gsapChunk')` 按需加载为独立 chunk `gsapChunk-*.js`（≈71 kB / gzip 28 kB），index chunk 不含 gsap（build 后已核对）。
- 开关：选品器底部「动效」Switch（默认开，localStorage `LPL3.ui.tierMotion`）；系统减少动态效果优先。
- 读屏：两个框 aria-hidden；同步写一个 `aria-live=polite` 隐藏状态「价格最近 Δ$xx；同档位 · $A–$B」。
- 其余可选动效：导入校验结果 160ms 淡入（CSS，reduce 下关）；⋯ 菜单未加。

## 实现
`components/ProductPicker/useTierFrames.ts`（DOM 量算：行 data-config / data-usd / data-band，分段 data-tier-section）。

## 截图（前 / 中 / 后三帧）
/Users/eason/lpl-sandbox/claude-shots-20261201/C3-frame-1-before.png、/Users/eason/lpl-sandbox/claude-shots-20261201/C3-frame-2-mid.png、/Users/eason/lpl-sandbox/claude-shots-20261201/C3-frame-3-after.png
