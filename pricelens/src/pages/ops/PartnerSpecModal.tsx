// ============================================================
// 外部采集合作方对接方案弹窗（面向非自研采集团队的完整输入/输出/槽位/截图规范）：
// - 清晰定义 V2.1 六产业五槽位表模型、采前输入（一国一表）、采后交付（看板价格表 + 异常确认 final.xlsx + 截图包）与周度协同闭环；
// - 支持一键复制完整 Markdown 方案、直接下载 .md 规范文档以及导出当前国家/产业的采前示例表。
// ============================================================
import { useState } from 'react';
import { App, Modal, Tabs } from 'antd';

export interface PartnerSpecModalProps {
  open: boolean;
  countryLabel?: string;
  industry?: string;
  onClose: () => void;
  onExportSamplePre?: () => void;
}

const SLOT_ROWS = [
  {
    industry: '手机',
    c1: 'ROM+RAM（必填，如 12+512GB）',
    c2: '网络制式（可选：4G / 5G）',
    c3: '留空（不支持）',
    c4: '预留（留空）',
    c5: '特殊颜色（可选）',
  },
  {
    industry: '平板',
    c1: 'ROM+RAM（必填，如 12+256GB）',
    c2: '网络制式（可选：WiFi / 蜂窝）',
    c3: '屏幕工艺（可选：柔光屏 / 纳米玻璃）',
    c4: '预留（留空）',
    c5: '特殊颜色（可选）',
  },
  {
    industry: '穿戴',
    c1: '表盘大小（可选，如 46mm / 42mm）',
    c2: '网络制式（可选：蓝牙 / LTE）',
    c3: '材质（可选：titanium / aluminium / polymer / silicone / 氟橡胶等）',
    c4: '预留（留空）',
    c5: '特殊颜色（可选）',
  },
  {
    industry: 'PC',
    c1: 'ROM+RAM（必填，如 16+512GB）',
    c2: 'CPU/GPU（必填，如 i5-13420H / Apple M3）',
    c3: '留空（不支持）',
    c4: '预留（留空）',
    c5: '特殊颜色（可选）',
  },
  {
    industry: '音频',
    c1: '留空',
    c2: '留空',
    c3: '留空',
    c4: '预留（留空）',
    c5: '特殊颜色（可选）',
  },
  {
    industry: 'IoT',
    c1: '留空',
    c2: '留空',
    c3: '留空',
    c4: '预留（留空）',
    c5: '特殊颜色（可选）',
  },
];

// 对接说明和导出的文档共用同一套操作路径。
const weeklySteps = {
  import: '在「采后确认」选择「导入采后清单」，上传 final.xlsx。按采集周查看异常。',
  review: '在「采后确认」按需查看截图或原页，保存新链接、标记无售、确认缺货或申请补采。新链接和渠道销售状态同步到「产品与链接」。',
  export: '在「产品与链接」查看上周采集结果、维护网址。通过「导出表格」选择「采集表」发给采集方。「链接维护表」供本国运营修改网址。',
};

export const PARTNER_SPEC_MARKDOWN = `# PriceAgent 外部采集合作方数据对接方案与交付规范（V2.2）

> 适用对象：负责海外各国家电商价格采集、周度清洗及异常复核交付的合作方团队。
> 核心目标：打通「采前链接输入 → 采集执行 → 周度价格与异常回传 → 国家运营快速确认 → 下周新链生效」的周度标准闭环。

---

## 一、六产业配置字段槽位规范（V2.1 终版，全表严格统一）

底表统一使用 5 个配置槽位（\`配置1\`–\`配置5\`），各产业映射语义如下（禁止错位填写或混入未约定内容）：

| 产业 | 配置1（主存储 / 表盘） | 配置2（网络制式 / PC 处理器） | 配置3（屏幕工艺 / 穿戴材质） | 配置4（全局预留） | 配置5（特殊颜色） |
|---|---|---|---|---|---|
| **手机** | **ROM+RAM**（必填，如 \`12+512GB\`） | 网络制式（可选：\`4G\` / \`5G\`） | 留空 | 留空（预留） | 特殊颜色（可选，需单列维护时填） |
| **平板** | **ROM+RAM**（必填，如 \`12+256GB\`） | 网络制式（可选：\`WiFi\` / \`蜂窝\`） | 屏幕工艺（可选：\`柔光屏\` / \`纳米玻璃\`） | 留空（预留） | 特殊颜色（可选） |
| **穿戴** | 表盘大小（可选，如 \`46mm\` / \`42mm\`） | 网络制式（可选：\`蓝牙\` / \`LTE\`） | 材质（可选：\`titanium\` / \`aluminium\` / \`stainless steel\` / \`ceramic\` / \`polymer\` / \`silicone\` / \`氟橡胶\`） | 留空（预留） | 特殊颜色（可选） |
| **PC** | **ROM+RAM**（必填，如 \`16+512GB\`） | **CPU/GPU**（必填，如 \`i5-13420H\` / \`Apple M3\`） | 留空 | 留空（预留） | 特殊颜色（可选） |
| **音频** | 留空 | 留空 | 留空 | 留空（预留） | 特殊颜色（可选） |
| **IoT** | 留空 | 留空 | 留空 | 留空（预留） | 特殊颜色（可选） |

**硬性口径**：
1. **\`配置1\` 全产业仅放 \`ROM+RAM\` 或 \`表盘大小\`**（PC 的 \`ROM+RAM\` 在 \`配置1\`、\`CPU/GPU\` 在 \`配置2\`）；
2. **前三大产业（手机 / 平板 / 穿戴）的 \`配置2\` 统一放「网络制式」**；平板 \`柔光屏/纳米玻璃\` 与穿戴 \`材质\` 统一放 **\`配置3\`**；**\`配置4\` 全产业留空预留**；
3. **可选维度按国家实际维护粒度生效**：若某国采前清单中未填可选维度（如手机不区分 4G/5G、或未填 \`配置5\` 特殊颜色），代表该国不细分该维度，采集侧切勿私自拆行；反之若清单显式维护了某可选维度（例如某国单列维护 \`4G\` 与 \`5G\` 两行、或单独维护某特殊配色行），则须严格按行独立采集并原样回传对应槽位。

---

## 二、采前输入规范（我方 → 采集方）

每周我方从「运营工作台 → 产品与链接」按国家导出平台宽表工作簿（支持单产业或多产业多页签 \`.xlsx\`，各产业独立 Sheet），字段如下：
\`品牌 | 产品名称 | 配置1 | 配置2 | 配置3 | 配置4 | 配置5 | <平台1> | <平台2> | ...\`

同一国家、产业、品牌、产品和五项配置下，每个渠道只维护一个网址。空配置保持原位。旧项目沿用原产品名和原型号规格。新旧清单中同一国家、同一渠道的相同网址可以共用一次页面采集，价格按实际规格分别核对。请保留每个采集目标的 row_key 和隐藏映射。

**采集侧执行要求**：
1. **单元格填 \`无售\`**：代表该渠道暂不售卖，**直接跳过该单元格**，不发起抓取，也不要作为缺货/失败项回传。
2. **单元格含有效链接（\`http://\` / \`https://\`）**：优先直接抓取该指定商品页；若确认该链接已下架、跳转错误或规格不符，**严禁静默张冠李戴**，须按第三节放入 \`未入全量_具体原因\` 或 \`不可采_没货\` 上报。
3. **单元格留空**时跳过采集。只有另行确认的建链任务才需要搜索商品，并在周度结果中回传网址。
4. **\`店铺\` 字段**：口径枚举为 \`1P\`（平台自营）/ \`3P\`（第三方店铺）/ \`独立站\`（品牌官网），请在周度价格输出中保持透传。

### V2.2 固定目标身份（新增，业务 Sheet 与可见列不变）
1. 新版采前工作簿额外包含 veryHidden 隐藏 Sheet **\`_采集目标映射\`**，列为 \`snapshot_id / target_id / source_row_key / 完整键 / batch_id\`。每次导出生成新的 \`snapshot_id\`，现存目标的 \`target_id\` 保持不变；目标删除后重建会分配新 ID。
2. 合作方回传 final.xlsx 时须原样保留该隐藏 Sheet，并在每条异常记录的 \`row_key\` 中填写对应的 \`source_row_key\`；\`batch_id\` 与 \`snapshot_id\` 必须随原工作簿透传。不得根据网址、同价或行顺序自行改绑目标。
3. \`完整键\` 是受控 JSON，绑定国家、产业、平台、品牌、型号和完整五槽规格。例如手机可表示为 \`{"cc":"MY","industry":"手机","platform":"Shopee","brand":"OPPO","model":"A6","c1":"4+128GB","c2":"5G","c3":"","c4":"","c5":""}\`。
4. 系统会核验快照、目标存在性和完整键。ID 不存在、目标已删除、快照过期或完整键不一致都会进入人工冲突核查，不会回退 URL 猜测；同一批次重复回传只合并来源证据，不重开已处理记录。
5. **兼容口径**：无隐藏 Sheet 的旧模板继续支持，按截图及完整业务证据严格匹配；证据不足、同 URL 多规格、同价多候选或规格冲突同样进入人工核查。新旧协议由工作簿是否携带有效隐藏身份页明确区分，合作方不会被静默切换。

---

## 三、采后交付规范（采集方 → 我方）

采集侧每周需按国家交付 **3 项标准产物**：

### 交付物 1：周度价格主表（V2.1 30 列 \`看板价格表\`）
- **核心列**：\`行ID（可空） | 周（YYYYWww） | 采集日期（YYYY-MM-DD） | 国家编码 | 国家名 | 区域 | 产业 | 品牌 | 型号 | 系列 | 配置1 | 配置2 | 配置3 | 配置4 | 配置5 | SKU（预留） | 平台 | 店铺（1P/3P/独立站） | 平台成交价 | 平台划线价 | 折扣率 | 币种 | 汇率(本币/美元) | 平台成交价(美元) | 平台划线价(美元) | 是否套装（是/否） | 分期 | 促销权益 | 链接 | 截图\`
- **唯一键约束**：同 \`周 × 国家编码 × 产业 × 平台 × 品牌 × 型号 × 配置1..5\` 仅允许 1 条生效成交价（\`平台成交价 > 0\`，\`汇率 > 0\`，\`链接\` 须以 \`http://\` 或 \`https://\` 开头）。

### 交付物 2：周度采后异常确认工作簿（\`{区域}_{周}_{国家}_final.xlsx\`）
系统「采后确认」支持一键上传此多页签工作簿，须包含以下页签与字段：
1. **\`统计\`**：至少含 \`周次\`（如 \`2026W51\`）、\`国家\`（如 \`MY\` 或 \`Malaysia\`）。
2. **\`全量数据\`**：用于高折扣异常核验，至少含 \`period, platform, country_region, category, brand, model, sku, Platform selling_price_local, screenshot_name, URL\`。系统先以同周、同国、同产业、同平台下的唯一截图候选定位，再交叉核对价格、URL、品牌、型号和完整规格；无截图时仅接受完整组合证据收敛到唯一候选。
3. **\`未入全量_具体原因\`（系统归类为「需换链」）**：
   - 必需列：\`row_key, platform, country_region, category, brand, model, sku, issue_type, 具体原因, URL, screenshot\`
   - **重要**：纯技术重试噪声（\`MISSING_SCREENSHOT\`、\`RETRY\`、\`TIMEOUT\`、\`CAPTCHA\` 等）请采集侧自行重试消化，仅保留需业务确认换链/核对规格的条目。
4. **\`不可采_没货\`（系统归类为「缺货」）**：
   - 必需列：\`row_key, platform, country_region, category, brand, model, sku, reason, URL, screenshot\`
5. **\`高折扣加强复核\`（系统归类为「异常价」）**：
   - 必需列：\`row_key, platform, country_region, category, sell_local, rrp_local, discount, flag, URL, screenshot\`

### 交付物 3：商品详情页截图压缩包（\`screenshots/\`）— 强烈建议必交
- **原因**：Shopee、Lazada、Amazon、Noon 等主流电商平台均通过 \`X-Frame-Options / CSP\` 限制页面内嵌；随包交付采集瞬间留存的 PDP 截图后，各国运营可直接在「采后确认 → 采集详情」页内秒级核验 80%+ 缺货/规格不符/异常折扣，无需逐条跳转外网。
- **命名约定**：扁平英文安全文件名（\`.png / .jpg / .webp\`），如 \`PHONE_MY_R199__335532427456__pdp.png\`，与异常表 \`screenshot\` 列完全一致；部署时解压至服务端 \`data/screenshots/\` 即可自动回显。

---

## 四、周度协同闭环与后续接口预留

1. **T+0（采集交付）**：合作方提交本周 \`看板价格表\` + \`final.xlsx\` + \`screenshots/\`。
2. **T+0.5（异常导入）** ${weeklySteps.import}
3. **T+1（运营确认）** ${weeklySteps.review}
4. **T+1.5（采前下发）** ${weeklySteps.export}
5. **自动化接口预留（可选升级）**：
   - 拉取采前清单：\`GET /api/ops/pre-links/export?cc={CC}&ind={产业}\`
   - 推送采后异常包：\`POST /api/ops/post-review/import\`（支持 \`multipart/form-data\` 上传 \`final.xlsx\`）
`;

export default function PartnerSpecModal({
  open,
  countryLabel,
  industry,
  onClose,
  onExportSamplePre,
}: PartnerSpecModalProps) {
  const { message } = App.useApp();
  const [activeTab, setActiveTab] = useState('slots');

  const handleCopyMarkdown = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(PARTNER_SPEC_MARKDOWN);
      message.success('已复制完整 Markdown 方案，可直接发给采集合作方');
    } catch {
      // 兼容非 HTTPS 内网 IP 环境的剪贴板降级复制
      try {
        const ta = document.createElement('textarea');
        ta.value = PARTNER_SPEC_MARKDOWN;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        message.success('已复制完整 Markdown 方案，可直接发给采集合作方');
      } catch {
        message.info('当前浏览器不支持自动复制，请点「下载对接方案 (.md)」直接发送文件');
      }
    }
  };

  const handleDownloadMarkdown = (): void => {
    const blob = new Blob([PARTNER_SPEC_MARKDOWN], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'PriceAgent-采集合作方对接方案-V2.2.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    message.success('已下载对接方案文档（.md）');
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={880}
      destroyOnHidden
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontWeight: 600, fontSize: 15 }}>采集合作方对接方案与数据规范（V2.2）</span>
          <span style={{ fontSize: 12, fontWeight: 400, color: '#737373' }}>
            可直接复制或导出文档发给外部采集团队对齐
          </span>
        </div>
      }
      footer={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="partner-spec-copy-md"
              className="lpl-ops-btn lpl-ops-btn-primary"
              onClick={() => void handleCopyMarkdown()}
            >
              复制全部规范（Markdown）
            </button>
            <button
              type="button"
              data-testid="partner-spec-download-md"
              className="lpl-ops-btn"
              onClick={handleDownloadMarkdown}
            >
              下载对接方案 (.md)
            </button>
            {onExportSamplePre && (
              <button
                type="button"
                data-testid="partner-spec-export-sample"
                className="lpl-ops-btn"
                onClick={onExportSamplePre}
              >
                下载采前示例表{countryLabel && industry ? `（${countryLabel} · ${industry}）` : ''}
              </button>
            )}
          </div>
          <button type="button" className="lpl-ops-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      }
      styles={{ body: { paddingTop: 4, maxHeight: '72vh', overflowY: 'auto' } }}
    >
      <div data-testid="ops-partner-spec-modal">
        <Tabs
          activeKey={activeTab}
          onChange={setActiveTab}
          size="small"
          items={[
            {
              key: 'slots',
              label: '1. 各产业规格',
              children: (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
                  <div style={{ color: '#4d4d4d', lineHeight: '20px' }}>
                    价格表和异常表沿用采前清单的产品规格。
                  </div>
                  <table className="lpl-ops-drawer-table">
                    <thead>
                      <tr>
                        <th style={{ width: 64 }}>产业</th>
                        <th>ROM+RAM / 表盘大小</th>
                        <th>网络制式 / CPU/GPU</th>
                        <th>屏幕工艺 / 材质</th>
                        <th style={{ width: 92 }}>预留</th>
                        <th style={{ width: 120 }}>颜色</th>
                      </tr>
                    </thead>
                    <tbody>
                      {SLOT_ROWS.map((r) => (
                        <tr key={r.industry}>
                          <td style={{ fontWeight: 600 }}>{r.industry}</td>
                          <td>{r.c1}</td>
                          <td>{r.c2}</td>
                          <td>{r.c3}</td>
                          <td style={{ color: 'var(--pl-mute)' }}>{r.c4}</td>
                          <td>{r.c5}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="lpl-ops-meta">
                    可选规格留空时无需拆行。若清单已按网络制式或颜色等规格分行，请逐行采集并按原规格回传。
                  </div>
                </div>
              ),
            },
            {
              key: 'pre',
              label: '2. 采前输入（我方→采集方）',
              children: (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, lineHeight: '21px' }}>
                  <div className="lpl-web-detail-card">
                    <div style={{ fontWeight: 600, color: '#171717' }}>导出列格式（按国家导出宽表工作簿，每个产业独立 Sheet，各平台占独立列）</div>
                    <div style={{ fontSize: 12, color: '#4d4d4d' }}>
                      <code>品牌 | 产品名称 | [各产业自然规格列] | &lt;平台1&gt; | &lt;平台2&gt; | …</code>
                    </div>
                  </div>
                  <div className="lpl-web-detail-card" style={{ gap: 6 }}>
                    <div style={{ fontWeight: 600, color: '#171717' }}>V2.2 固定目标身份（业务 Sheet 与可见列不变）</div>
                    <div>1. 新版工作簿含 veryHidden 隐藏 Sheet <code>_采集目标映射</code>，保存 <code>snapshot_id / target_id / source_row_key / 完整键 / batch_id</code>；请原样保留并在异常行 <code>row_key</code> 回传对应 <code>source_row_key</code>。</div>
                    <div>2. <code>完整键</code> 为受控 JSON，绑定国家、产业、平台、品牌、型号与完整五槽规格。目标删除、快照过期或完整键不一致会进入人工冲突核查，不会按 URL 猜测。</div>
                    <div>3. 旧模板无隐藏 Sheet 仍受支持，继续按截图与完整业务证据严格匹配。新旧协议由隐藏身份页明确区分，不会静默切换；重复批次只合并来源，不重开已处理记录。</div>
                  </div>
                  <div className="lpl-web-detail-card" style={{ gap: 6 }}>
                    <div style={{ fontWeight: 600, color: '#171717' }}>采集执行规则</div>
                    <div>1. <strong>平台单元格填 <code>无售</code></strong>：直接跳过不抓取，也不作为缺货/异常上报。</div>
                    <div>2. <strong>平台单元格为有效链接</strong>：优先按指定链接抓取；若链接失效、跳错型号或规格不符，严禁静默张冠李戴，须输出至采后异常工作簿的 <code>未入全量_具体原因</code> 或 <code>不可采_没货</code>。</div>
                    <div>3. <strong>平台单元格留空</strong>时跳过采集。另行确认的建链任务请按品牌、产品名称、规格和平台搜索，并回传有效网址。</div>
                    <div>4. <strong><code>店铺</code> 字段（<code>1P / 3P / 独立站</code>）</strong>：请作为渠道店铺属性在周度结果中透传保留。</div>
                  </div>
                </div>
              ),
            },
            {
              key: 'post',
              label: '3. 采后交付（采集方→我方）',
              children: (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12.5, lineHeight: '20px' }}>
                  <div className="lpl-web-detail-card" style={{ gap: 6 }}>
                    <div style={{ fontWeight: 600, color: '#171717', fontSize: 13 }}>交付物 A：周度价格主表（V2.1 30 列 看板价格表）</div>
                    <div>• 必含列：<code>周（YYYYWww）</code>、<code>采集日期（YYYY-MM-DD）</code>、<code>国家编码</code>、<code>产业</code>、<code>品牌</code>、<code>型号</code>、<code>系列</code>、<code>产品规格</code>、<code>SKU（预留）</code>、<code>平台</code>、<code>店铺（1P/3P/独立站）</code>、<code>平台成交价（&gt;0）</code>、<code>平台划线价</code>、<code>币种</code>、<code>汇率</code>、<code>是否套装</code>、<code>分期</code>、<code>促销权益</code>、<code>链接</code>、<code>截图</code>。</div>
                    <div>• 同 <code>周 × 国家 × 产业 × 平台 × 品牌 × 型号 × 产品规格</code> 须已收敛为唯一生效价。</div>
                  </div>
                  <div className="lpl-web-detail-card" style={{ gap: 6 }}>
                    <div style={{ fontWeight: 600, color: '#171717', fontSize: 13 }}>交付物 B：周度异常工作簿（{'{区域}_{周}_{国家}_final.xlsx'}）</div>
                    <div>• <strong><code>统计</code></strong>：含 <code>周次</code> 与 <code>国家</code> 元信息。</div>
                    <div>• <strong><code>全量数据</code></strong>：用于高折扣项核验品牌/型号/完整规格（含 <code>period, platform, country_region, category, brand, model, sku, Platform selling_price_local, screenshot_name, URL</code>）。唯一截图候选仍需通过价格、网址与规格交叉核验。</div>
                    <div>• <strong><code>未入全量_具体原因</code>（需换链）</strong>：<code>row_key, platform, country_region, category, brand, model, sku, issue_type, 具体原因, URL, screenshot</code>。<strong>请采集侧先消化 <code>MISSING_SCREENSHOT / RETRY / TIMEOUT</code> 等纯技术重试项</strong>，仅提交需业务换链/核规格的条目。</div>
                    <div>• <strong><code>不可采_没货</code>（缺货）</strong>：<code>row_key, platform, country_region, category, brand, model, sku, reason, URL, screenshot</code>。</div>
                    <div>• <strong><code>高折扣加强复核</code>（异常价）</strong>：<code>row_key, platform, country_region, category, sell_local, rrp_local, discount, flag, URL, screenshot</code>。</div>
                  </div>
                  <div className="lpl-web-detail-card" style={{ gap: 6 }}>
                    <div style={{ fontWeight: 600, color: '#171717', fontSize: 13 }}>交付物 C：商品页截图包（screenshots/，强烈建议必交）</div>
                    <div>• 将异常表 <code>screenshot</code> 列对应的 <code>.png / .jpg / .webp</code> 截图随包交付，文件名严格一致（如 <code>PHONE_MY_R199__335532427456__pdp.png</code>）。系统右侧栏直接回显截图，各国运营可在页内秒审 80%+ 异常，规避电商站点反内嵌限制。</div>
                  </div>
                </div>
              ),
            },
            {
              key: 'loop',
              label: '4. 周度闭环与接口预留',
              children: (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, lineHeight: '21px' }}>
                  <div className="lpl-web-detail-card" style={{ gap: 6 }}>
                    <div style={{ fontWeight: 600, color: '#171717' }}>周度协同 SOP</div>
                    <div>1. <strong>采集交付</strong>：合作方交付本周 <code>看板价格表</code> + <code>final.xlsx</code> + <code>screenshots/</code> 截图包。</div>
                    <div>2. <strong>导入异常</strong> {weeklySteps.import}</div>
                    <div>3. <strong>处理异常</strong> {weeklySteps.review}</div>
                    <div>4. <strong>下发下周清单</strong> {weeklySteps.export}</div>
                  </div>
                  <div className="lpl-web-detail-card" style={{ gap: 6, fontSize: 12 }}>
                    <div style={{ fontWeight: 600, color: '#171717', fontSize: 13 }}>后续系统直连 API 预留（现阶段先用 Excel 离线包跑通）</div>
                    <div>• 拉取最新采前清单：<code>GET /api/ops/pre-links/export?cc={'{国家码}'}&amp;ind={'{产业}'}</code></div>
                    <div>• 推送周度采后异常工作簿：<code>POST /api/ops/post-review/import</code>（<code>multipart/form-data</code>，字段 <code>file</code>）</div>
                  </div>
                </div>
              ),
            },
          ]}
        />
      </div>
    </Modal>
  );
}
