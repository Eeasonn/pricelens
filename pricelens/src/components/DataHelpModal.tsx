// ============================================================
// 数据口径说明（第一百三十七轮建 / 第一百三十九轮翻修）：页头右上角问号入口 → 居中弹窗。
// 内容 = 全站对原始采集数据所做的全部处理规则的业务语言说明：
// 取价口径 / 默认店铺 / 平台店铺筛选 / 多平台比价 / 时间粒度 / 销量估算 /
// 汇率 / 数据质量标记 / 权益与大促档期 / 价格预警。修改任何取数规则时同步维护本页。
// 翻修要点：①顶部锚点 chip 导航（点击平滑滚动到对应节）；②口径文案与实现对齐
// （销量估算因子全列、比当前基准随所选店铺/平台、促销日历只读）；③文案去工程词。
// 第一百八十五轮（外部 UX 审计落地）：①「自动」口径文案与 effectiveChannelIds /
// defaultChannelOf 的真实回退链对齐（默认店铺 → 预填主店 → 默认平台，取每周最低
// 在架价），与渠道选择浮层的胶囊说明同句；②锚点滚动接入 scrollBehaviorOf()，
// 系统开启「减少动态效果」时退回瞬时跳转。
// ============================================================
import { useRef } from 'react';
import { Modal } from 'antd';
import { color, fontSize, radius, selectSoft, selectSoftInk } from '../theme/tokens';
import { scrollBehaviorOf } from '../theme/motion';
import { salesSourceOf } from '../dataModel/volume';

/** 锚点节（每节一枚 chip）：id 落在节标题上，点击平滑滚动 */
const ANCHORS = [
  { id: 'dhm-price', chip: '取价' },
  { id: 'dhm-shop', chip: '取价渠道' },
  { id: 'dhm-compare', chip: '比价' },
  { id: 'dhm-time', chip: '时间' },
  { id: 'dhm-volume', chip: '销量' },
  { id: 'dhm-fx', chip: '汇率' },
  { id: 'dhm-quality', chip: '质量' },
  { id: 'dhm-promo', chip: '促销' },
  { id: 'dhm-alerts', chip: '预警' },
] as const;

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} style={{ marginBottom: 18, scrollMarginTop: 42 }}>
      <h4 style={{ margin: '0 0 6px', fontSize: fontSize.bodySm, fontWeight: 600, color: color.ink }}>{title}</h4>
      <div style={{ fontSize: fontSize.caption, lineHeight: '20px', color: color.body, display: 'grid', gap: 4 }}>
        {children}
      </div>
    </section>
  );
}

const Li = ({ children }: { children: React.ReactNode }) => (
  <div style={{ display: 'flex', gap: 6 }}>
    <span aria-hidden style={{ color: color.mute }}>·</span>
    <span>{children}</span>
  </div>
);

export default function DataHelpModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  /** 只滚动弹窗内容区（不动弹窗外的页面），顶部留出锚点导航条的高度；
   *  滚动行为走 scrollBehaviorOf()（减少动态效果时瞬时跳转） */
  const jumpTo = (id: string): void => {
    const box = scrollRef.current;
    const el = document.getElementById(id);
    if (!box || !el) return;
    const delta = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTo({ top: box.scrollTop + delta - 42, behavior: scrollBehaviorOf() });
  };

  return (
    <Modal open={open} onCancel={onClose} footer={null} centered width={760} title="数据口径说明">
      <div ref={scrollRef} style={{ maxHeight: '68vh', overflowY: 'auto', paddingRight: 6 }}>
        {/* 锚点导航：吸顶药丸，点击平滑滚动到对应节 */}
        <nav
          aria-label="口径说明章节"
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 1,
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
            background: color.canvas,
            padding: '2px 0 8px',
            marginBottom: 10,
            borderBottom: `1px solid ${color.hairline}`,
          }}
        >
          {ANCHORS.map((a) => (
            <button key={a.id} type="button" className="dhm-chip" onClick={() => jumpTo(a.id)}>
              {a.chip}
            </button>
          ))}
        </nav>
        <Section id="dhm-price" title="一、价格取数口径（最低在架价）">
          <Li>每个价格点 = 该产品所选渠道（平台-店铺）范围内，同一版本各渠道上架中的<b>最低在架价</b>。</Li>
          <Li>取证链接与「取价店铺」即该最低价所在的商品页面。</Li>
          <Li><b>组合 / 套装页不参与</b>：套装价与裸机价不可比，同范围内只要有裸机上架，套装页一律不计。</Li>
          <Li>范围内全部为套装时，才用套装价兜底并明确标注。</Li>
          <Li><b>多版本</b>：同一配置选择多个版本时，取各版本最低价后的算术平均。</Li>
          <Li><b>「版本」一级的范围</b>：颜色、穿戴的表盘尺寸与联网方式（GPS / Cellular 等）、平板的联网方式（WiFi / LTE / 5G）不单列为配置，统一收在该产品的「版本」选项里；默认取其中价格最低的一项。</Li>
          <Li>系统代表版本（默认勾选、量价面板、多平台比价所用）= 最新有价周内最低价的版本。</Li>
          {/* 业务语义表述，不含工程细节：不写变更日期（独立评审 n5） */}
          <Li>RRP（建议零售价 / 划线价）为独立参照线：取该价格点所用行的划线价；多版本时取各版本划线价的均值，与价格的均值口径一致。</Li>
        </Section>
        <Section id="dhm-shop" title="二、每个产品的取价渠道（平台 / 店铺）">
          <Li><b>每个产品单独选择取价渠道</b>：图上每条产品线自成口径，主品的渠道不再牵连对比产品——避免「按主品渠道取价，对比产品在该渠道没有价格」的断线。入口 = 图上每款产品药丸上方的<b>平台小药丸</b>。</Li>
          <Li><b>自动 = 每周最低在架价：设了默认店铺（产品级优先于国家级）就只取该店铺；没设则在国家默认平台的全部渠道内取最低。</b>（取数来源随周变化，明细表「平台-店铺」行逐周说明）；点击小药丸可改选固定平台 → 渠道 → 卖家，底部「自动」胶囊随时恢复。</Li>
          <Li>改选只影响该产品自己的价格线；取证链接与「取价店铺」随所选渠道带出。</Li>
          <Li>切换国家后，所选渠道在新国家不存在时自动回退「自动」口径。</Li>
        </Section>
        <Section id="dhm-compare" title="三、多平台比价">
          <Li>并列展示该国<b>全部平台</b>的最低在架价，不受产品取价渠道影响——比价的意义就是一次看全。</Li>
          <Li>取该配置的代表版本；时间范围随看板筛选、按周展开。</Li>
          <Li>「比当前」= 与该产品当前取价渠道的差价率。</Li>
        </Section>
        <Section id="dhm-time" title="四、时间与粒度">
          <Li><b>周</b>为价格采集与展示的基本单位；月 / 季在时间面板里选择「平均价 / 最低价」，按周聚合。</Li>
          <Li>顶部时间范围是筛选范围。图下轨道是查看窗口，只缩放显示，不改变筛选范围。量价面板的区间摘要跟随各图实际查看窗口，拖动轨道时在松手后更新。量价主图与成本销毛带共用这一条时间轴。</Li>
        </Section>
        <Section id="dhm-volume" title="五、销量口径（量价看板）">
          <Li><b>数据承载两种形态</b>：规范化数据包（v1/v2，含全部维表）与<b>原表模式数据包（v3，只装 offer 原样行 + PSI 行）</b>。原表模式下系列、分档、渠道、汇率、对标矩阵等派生内容由系统在导入时自动构建；系列规则、型号别名、对标矩阵、分档阶梯、大促档期全部为显性配置（系统不含内置规则），在「配置导入导出」的对应页签维护：改完点数据包区的「用当前配置表重新派生」生效；系列规则即时生效；无系列规则时型号即系列（我司取型号名首词）。</Li>
          {salesSourceOf() === 'simulated' ? (
            <Li>销量为<b>模拟数据</b>：来自导入的销量文件，来源类型标注为 simulated，用于演示量价形态，<b>不是真实销量</b>，不得用于经营判断。量带徽标显示「模拟」。</Li>
          ) : salesSourceOf() === 'mixed' ? (
            <Li>销量数据<b>真实与模拟混合</b>：导入的销量文件里既有真实 PSI 行也有模拟行（来源类型 simulated）。量带徽标显示「混合」，请按来源核对后再使用。</Li>
          ) : salesSourceOf() === 'psi-weekly' ? (
            <Li>销量为<b>PSI 真实销量</b>：来自导入数据包的 PSI 周销量事实（型号 × 维度1 × 维度2 × 周），同维度不同颜色等次要信息的销量视为一致；月 / 季由周值求和。个别国家/型号未覆盖时回落估算口径，量带悬停说明会标注口径。</Li>
          ) : (
            <Li>销量为<b>估算口径</b>：按产业市场基数，结合品牌与国家市场结构、档位系数、配置份额、生命周期阶段、折扣与促销档期推算。大促使用实际促销日期，区分预热、正式大促和结束后的短期需求回落；确定性微扰约 ±3%。无在架、退市或缺货的周不产生销量。月 / 季由周值求和。</Li>
          )}
          <Li>量价走势默认只显示各分析组的主产品。点「本组对比」后，在同一页查看该组主品与竞品，可切换组别并返回；筛选器里的主品和竞品选择不会因此改变。</Li>
          <Li>时间范围打开「自动」时，价格走势与量价走势都按顶部所选的全部产品（各组主产品和对比产品）取最早和最晚有效价格；切换主产品视图 / 本组对比、隐藏面板都不改变自动范围。采数跨度不足可读下限（周 8 桶 / 月 3 桶 / 季 2 桶）时，自动范围锚定数据末端向左补足。手动选择时间后退出自动。</Li>
          <Li>手动时间范围与自动开关按「国家 + 产业」各自记忆：切换国家 / 产业时，时间回到该口径自己的设置（首次到访的口径为自动），互不串扰。问价格优势、定位预警等跳转会固定时间范围并退出自动；时间筛选里可随时改回。</Li>
          <Li><b>量价走势</b>：成本以细线常驻价格层（模拟口径），销量柱与价格线、成本线共用同一绘图区（右轴为销量刻度）；友商面板没有成本细线。</Li>
          <Li><b>价格走势</b>的面板下方另有「成本与销毛（模拟）」带：成本与销毛按月形成阶梯，周 / 月 / 季视图都按实际月份展开，不按渠道拆分。这不是财务事实，也不是竞品真实成本。单台销毛额 = 单台收入 − 单台成本；销毛率 = 单台销毛额 ÷ 单台收入，只在当前点读数中显示。</Li>
          <Li>友商没有成本数据时，保留同样高度的区域，并显示「可显示，当前无数据」，不填模拟值。</Li>
          <Li>销量轴为顶部、中间、底部三档刻度（单位：台）。经典呈现下点击上限值后才可编辑：Enter 或离开输入框提交，Escape 取消，清空恢复自动。手动上限低于实际销量时，显示「超出当前上限」，柱形在上限处截断。</Li>
          <Li>{salesSourceOf() === 'psi-weekly'
            ? 'PSI 真实销量按型号 + 维度粒度呈现，不随取价渠道与币种切换变化，与价格口径不同。'
            : salesSourceOf() === 'simulated'
              ? '模拟销量按型号 + 维度粒度呈现，不随取价渠道与币种切换变化；换成真实 PSI 销量文件后整体替换。'
              : salesSourceOf() === 'mixed'
                ? '真实与模拟销量按型号 + 维度粒度呈现，请按来源核对；量带徽标显示「混合」。'
                : '估算结果用于结构对比；导入 PSI 真实销量数据包后整体替换。'}</Li>
          <Li>销量估算不随取价渠道与币种切换变化，与价格口径不同。</Li>
          <Li>区间极差按每个产品、当前拖选区间分别计算，不跨产品混算。未拖选时不画区间带。价格取最高与最低有效折后价，不用建议零售价；销量取最高与最低有效销量，0 有效、空值不参与。极差 = 最高 − 最低，极差率 = 极差 ÷ 最低值，都是正数。选区内用细实线标出上下界，中间是很浅的系列色，不向选区外延伸。最高等于最低时只留一条细线。价格和销量的幅度卡在主图下方，突出极差率和绝对差值。最低销量为 0 时主读数是绝对量差，比例为「—」。成本与销毛写在悬停明细里，并标明是当月模拟值。</Li>
        </Section>
        <Section id="dhm-fx" title="六、汇率">
          <Li>美元价格 = 本币价格 ÷ 每条价格记录采集当时的实时汇率（逐条折算）。</Li>
          <Li>配置页展示本币各月中位汇率，供参考。</Li>
        </Section>
        <Section id="dhm-quality" title="七、数据质量（行级价格守卫）">
          <Li>取价前做一道<b>行级守卫</b>，命中的价格记录不参与取价与最低价计算。</Li>
          <Li>零价 / 负价：不是有效价格，直接不参与。</Li>
          <Li>超低价：低于参照价（该行划线价，缺失时用该产品的跨国参考价）5% 的，视为采集脏点（如漏抓数位的标价），不参与。</Li>
          <Li>划线价虚高（≥ 同产品同国家成交价中位的 3 倍，如占位的 9999）：不当作 RRP、也不参与折扣率。</Li>
          <Li>套装价天然不参与最低价口径，也不参与上述判定。</Li>
        </Section>
        <Section id="dhm-promo" title="八、促销权益与大促档期">
          <Li>促销权益 = 从商品页解析出的分期 / 赠品 / 组合销售标注，随点位展示。</Li>
          <Li>大促档期 = 内置的国别促销日历（只读维表）映射的背景档期带，与价格采集相互独立。</Li>
          <Li>平台限定档期（如亚马逊 Prime Day）只在该国在售产品线涉及的渠道平台显示。</Li>
        </Section>
        <Section id="dhm-alerts" title="九、价格预警">
          <Li>调价 / 折扣预警按该国默认店铺口径扫描：代表版本现价。</Li>
          <Li>平台价差按该国全部平台计算，不受默认店铺与平台筛选影响。</Li>
          <Li>在看板产品旁的铃铛或预警中心均可添加 / 取消监控；四类预警的开关、阈值在预警中心调整，并可按产品单独设置。</Li>
        </Section>
        <div style={{ fontSize: fontSize.caption, color: color.mute, borderTop: `1px solid ${color.hairline}`, paddingTop: 10 }}>
          任何取数规则调整都会同步更新本说明；规则细节以配置页说明为准。
        </div>
      </div>
      {/* 锚点 chip 悬停/聚焦态（内联样式无 :hover，工具类集中在此；浅蓝悬停与筛选 chip 同语言） */}
      <style>{`
        .dhm-chip {
          display: inline-flex;
          align-items: center;
          padding: 1px 9px;
          font-size: 11px;
          line-height: 17px;
          font-weight: 600;
          color: ${color.body};
          background: ${color.canvas};
          border: 1px solid ${color.hairline};
          border-radius: ${radius.pill};
          cursor: pointer;
          white-space: nowrap;
          transition: color 160ms, background 160ms, border-color 160ms;
        }
        .dhm-chip:hover {
          color: ${selectSoftInk};
          background: ${selectSoft};
          border-color: rgba(0, 112, 243, 0.40);
        }
        .dhm-chip:focus-visible { outline: 2px solid #0070f3; outline-offset: 1px; }
      `}</style>
    </Modal>
  );
}
