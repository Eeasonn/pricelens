// ============================================================
// 数据口径说明（第一百三十七轮建 / 第一百三十九轮翻修）：页头右上角问号入口 → 居中弹窗。
// 内容 = 全站对原始采集数据所做的全部处理规则的业务语言说明：
// 取价口径 / 取价平台 / 多平台对比 / 时间粒度 / 销量 / 汇率 / 数据质量标记 / 权益与大促档期。
// 修改任何取数规则时同步维护本页。
// 翻修要点：①顶部锚点 chip 导航（点击平滑滚动到对应节）；②口径文案与实现对齐；③文案去工程词。
// 第一百八十五轮（外部 UX 审计落地）：锚点滚动接入 scrollBehaviorOf()，
// 系统开启「减少动态效果」时退回瞬时跳转。
// 2026-12-04 审计修复（D-01 / 02 / 03 / 12 / 24）：只描述现行功能——预警中心、量价走势页、
// 成本销毛带、销量上限编辑、「自动时间」按钮均已下线，相关段落删除；图下时间轨 = 筛选范围
// 编辑器；默认版本 = 有价周数最多；数据重构后取价只有平台一层（没有店铺 / 卖家）。
// ============================================================
import { useRef } from 'react';
import { Modal } from 'antd';
import { color, fontSize, radius, selectSoft, selectSoftInk } from '../theme/tokens';
import { scrollBehaviorOf } from '../theme/motion';
import { salesSourceOf } from '../dataModel/volume';

/** 锚点节（每节一枚 chip）：id 落在节标题上，点击平滑滚动 */
const ANCHORS = [
  { id: 'dhm-price', chip: '取价' },
  { id: 'dhm-shop', chip: '取价平台' },
  { id: 'dhm-compare', chip: '比价' },
  { id: 'dhm-time', chip: '时间' },
  { id: 'dhm-volume', chip: '销量' },
  { id: 'dhm-fx', chip: '汇率' },
  { id: 'dhm-quality', chip: '质量' },
  { id: 'dhm-promo', chip: '促销' },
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
          <Li>每个价格点 = 所选平台范围内，同一次级配置各条在架记录中的<b>最低在架价</b>（若数据配置端在价格明细中人工「采信」了候选行，则优先仅在采信行中取最低）。</Li>
          <Li>取证链接、采集日期与明细表「平台」即该最低价所在的商品页面与取数记录。</Li>
          <Li><b>组合 / 套装页不参与</b>：套装价与裸机价不可比，同范围内只要有裸机上架，套装页一律不计。</Li>
          <Li>范围内全部为套装时，才用套装价兜底并明确标注。</Li>
          <Li><b>多次级配置</b>：同一主配置下存在并勾选多种次级配置时，折后价与划线价均取所选各项最低价后的算术平均。</Li>
          <Li><b>「次级配置」一级的范围</b>：前端看板不含颜色粒度；同一产品同一主配置下，仅<b>穿戴</b>支持选择「材质」与「网络制式」、<b>平板</b>支持选择「网络制式」作为次级配置，其余产业不拆次级配置；默认取其中有价周数最多的一项。</Li>
          <Li>系统代表次级配置（默认勾选、多平台对比所用）= 有价周数最多的次级配置。</Li>
          <Li><b>数据处理多版本与看板收敛</b>：数据加工表中的同周多版本主要源于不同<b>颜色、店铺、采集时间</b>，发布到看板时收敛为唯一胜出记录，仅保留该行的<b>采集日期</b>用于取证溯源。</Li>
          {/* 业务语义表述，不含工程细节：不写变更日期（独立评审 n5） */}
          <Li>RRP（建议零售价 / 划线价）为独立参照线：取该价格点所用行的划线价；多选次级配置时取各项划线价的均值，与价格的均值口径一致。</Li>
        </Section>
        <Section id="dhm-shop" title="二、取价平台">
          <Li><b>全局选择取价平台</b>：通过顶部筛选条的平台选择器统一控制图上全部产品的取价平台范围；默认选中当前国家价格记录最多的默认平台，可按需切换到该国其他平台。</Li>
          <Li><b>自动 = 国家默认平台的最低在架价</b>（未指定固定平台时按该国默认平台取最低在架价，具体取数平台在明细表「平台」列逐行说明）；在筛选条改选固定平台后，所有系列按所选平台范围取最低在架价，取证链接随所选平台带出。</Li>
          <Li>切换国家后，原所选平台在新国家不存在时自动切换至新国家默认平台取价。</Li>
        </Section>
        <Section id="dhm-compare" title="三、多平台对比">
          <Li>并列展示该国<b>全部平台</b>的最低在架价，不受产品取价平台影响——对比的意义就是一次看全。</Li>
          <Li>取该配置的代表次级配置；时间范围随看板筛选、按周展开。</Li>
        </Section>
        <Section id="dhm-time" title="四、时间与粒度">
          <Li><b>周</b>为价格采集与展示的基本单位；月 / 季在时间面板里选择「平均价 / 最低价」，按周聚合。</Li>
          <Li>默认时间范围 = 所选产品最新有价时间往前的近段（周 8 周 / 月 6 个月 / 季 4 个季度）；在时间面板里改过最晚时间后固定不再跟随，时间范围与粒度按「国家 + 产业」分别记忆。</Li>
          <Li>图下轨道即筛选范围：拖动两端直接改最早 / 最晚时间，地址栏同步。产品组分图与品牌分列的轨道在「时间轨同步」开时同样改筛选范围，关时只动本图的查看窗口；多平台对比里的轨道只改图上显示的时间段。</Li>
        </Section>
        <Section id="dhm-volume" title="五、销量口径">
          <Li><b>数据只有一份</b>：后端系统表（价格 / 销量 / 对标 / 大促 / 产品树 / 国家默认平台 / 对比品牌配置 等）打包成一个数据包——服务器模式由本机服务打包，在线版内置同一份打包结果。数据清洗、版本采信、系列、对标关系、大促档期、默认平台与默认主品、对比品牌顺序都在「数据管理 / 数据配置工具」维护（仅管理员/维护员可见），发布后在看板生效。</Li>
          {salesSourceOf() === 'simulated' ? (
            <Li>销量为<b>模拟数据</b>：来自导入的销量文件，来源类型标注为 simulated，用于演示量价形态，<b>不是真实销量</b>，不得用于经营判断。量带徽标显示「模拟」。</Li>
          ) : salesSourceOf() === 'mixed' ? (
            <Li>销量数据<b>真实与模拟混合</b>：导入的销量文件里既有真实 PSI 行也有模拟行（来源类型 simulated）。量带徽标显示「混合」，请按来源核对后再使用。</Li>
          ) : salesSourceOf() === 'psi-weekly' ? (
            <Li>销量为<b>PSI 真实销量</b>：来自导入数据包的 PSI 周销量事实（型号 × 维度1 × 维度2 × 周），同维度不同颜色等次要信息的销量视为一致；月 / 季由周值求和。没有接入销量的型号 × 国家不出量带。</Li>
          ) : (
            <Li>当前<b>没有接入销量数据</b>：图上不显示量带。销量只来自后端销量表，系统不做估算。</Li>
          )}
          <Li>
            {salesSourceOf() === 'psi-weekly'
              ? 'PSI 真实销量按型号 + 维度粒度呈现，不随取价平台与币种切换变化，与价格口径不同。'
              : salesSourceOf() === 'simulated'
                ? '模拟销量按型号 + 维度粒度呈现，不随取价平台与币种切换变化；换成真实 PSI 销量文件后整体替换。'
                : salesSourceOf() === 'mixed'
                  ? '真实与模拟销量按型号 + 维度粒度呈现，请按来源核对；量带徽标显示「混合」。'
                  : '当前没有接入销量数据，图上不显示量带。'}
          </Li>
          <Li>区间极差按每个产品、当前拖选区间分别计算，不跨产品混算。未拖选时不画区间带。价格取最高与最低有效折后价，不用建议零售价；销量取最高与最低有效销量，0 有效、空值不参与。极差 = 最高 − 最低，极差率 = 极差 ÷ 最低值，都是正数。选区内用细实线标出上下界，中间是很浅的系列色，不向选区外延伸。最高等于最低时只留一条细线。拖选区间的汇总读数突出极差率和绝对差值；最低销量为 0 时主读数是绝对量差，比例为「—」。工具行「⋮」内的「销毛率」开关默认关闭，开启后悬停浮卡上方才显示模拟口径占位卡，不是财务事实。</Li>
        </Section>
        <Section id="dhm-fx" title="六、汇率">
          <Li>美元价格 = 本币价格 ÷ 每条价格记录采集当时的实时汇率（逐条折算）。</Li>
          <Li>数据管理的价格明细逐行展示汇率（本币/美元），供参考。</Li>
        </Section>
        <Section id="dhm-quality" title="七、数据质量（行级价格守卫）">
          <Li>取价前做一道<b>行级守卫</b>，命中的价格记录不参与取价与最低价计算。</Li>
          <Li>零价 / 负价：不是有效价格，直接不参与。</Li>
          <Li>超低价：低于参照价（该行划线价，缺失时用该产品的跨国参考价）5% 的，视为采集脏点（如漏抓数位的标价），不参与。</Li>
          <Li>划线价虚高（≥ 同产品同国家成交价中位的 3 倍，如占位的 9999）：不当作 RRP、也不参与折扣率。</Li>
          <Li>套装价天然不参与最低价口径，也不参与上述判定。</Li>
        </Section>
        <Section id="dhm-promo" title="八、促销权益与大促档期">
          <Li>促销权益 = 从商品页解析出的折扣（促销权益）/ 分期 / 组合销售（赠品标注），随点位展示。</Li>
          <Li>大促档期 = 在「数据管理 → 大促档期」维护的国别促销日历所映射的背景档期带，与价格采集相互独立。</Li>
          <Li>平台限定档期（如亚马逊 Prime Day）只在该国在售产品线涉及的平台显示。</Li>
        </Section>
        <div style={{ fontSize: fontSize.caption, color: color.mute, borderTop: `1px solid ${color.hairline}`, paddingTop: 10 }}>
          任何取数规则调整都会同步更新本说明；规则细节以「数据管理」各页的说明为准。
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
