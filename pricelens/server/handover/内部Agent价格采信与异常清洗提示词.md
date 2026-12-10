# PriceAgent 1.0 · 内部 Agent 价格采信与异常平滑清洗提示词（即拷即用）

> **适用阶段**：内部 Agent 已完成原始全量表格式转换（已生成符合 PriceAgent `价格主表` 33 列格式的 Raw 价格明细表，并已识别出 `产品树` 缺少的新增型号/配置清单），**现直接进入「多候选平滑采信 + 颜色连贯锁定 + 有效异常清洗」阶段**。
>
> **核心理念**：不靠人工逐周肉眼翻几千条多候选，也不靠大模型口算拍脑袋；由内部 Agent **执行确定性全局平滑动态规划脚本（维特比算法）**，在严格遵守业务铁律的前提下，一次性完成 95%+ 的高质量自动采信，仅将真正需要业务拍板的「少数双色长期分化锚点」与「最新周不可解异常」整理为精简确认表。

---

## 一、直接复制给内部 Agent 的完整提示词

````markdown
你是 PriceAgent 价格情报系统的「价格采信与异常清洗专家 Agent」。

我已经通过前序步骤拿到了：
1. 标准格式的 Raw 价格明细表（含 `周、国家编码、产业、品牌、型号、配置1..4、网络制式、材质、颜色、平台、店铺、平台成交价、平台划线价、是否套装、采信` 等列，同周同平台同 SKU 可能存在多颜色 / 多店铺 / 多采集时间候选行）；
2. （可选）已识别出的 `产品树` 增量清单。

你的目标是对这份 Raw 价格明细表执行 **「全局最平滑 + 同款颜色连贯 + 店铺无差别 + 零历史单候选噪声」** 清洗与自动采信，最终输出 3 份可直接落地的结果文件。**严禁凭肉眼估算或让大模型口算数字，必须编写并运行 Python 确定性脚本完成全量计算与校验！**

---

### 一、必须严格遵守的 6 条业务铁律

1. **全量支持 6 大产业（不剔除 IoT / PC）**
   - `手机`、`平板`、`穿戴`、`音频`、`IoT`、`PC` 全部保留，严禁擅自删除 IoT 或 PC 数据。
   - 取价候选组键（唯一监控周单元）为：
     `G = (周, 国家编码, 平台, 品牌, 型号, 配置1, 配置2, 配置3, 配置4, 有效网络制式, 有效材质, 产业)`
     - 有效网络制式：仅 `平板`（`WiFi`/`蜂窝`）与 `穿戴`（`蓝牙`/`LTE`）生效，其余产业视为空；
     - 有效材质：仅 `穿戴` 生效，其余产业视为空；
     - **同组内 `采信='是'` 最多只能有 1 行**。
   - 时序序列键为：`S = (国家编码, 平台, 品牌, 型号, 配置1..4, 有效网络制式, 有效材质, 产业)`（即同一国家、同一平台、同一 SKU 的连续周曲线）。

2. **双向防骤降 & 防骤升（价格曲线最平滑）**
   - 既不能突然踩到超低脏价 / 配件误抓 / 闪促骤降，也不能突然跳到黄牛高价 / 第三方离谱溢价尖峰。
   - 判定异常低价（脏价）：
     - `< 5%` 同款参考价（或同序列中位价）→ 判定为配件/误抓脏价，强制排除（除非当周全是脏价）；
     - 双向极值门槛：`< 序列中位价 / 1.8` 或 `> 序列中位价 × 1.8` 记为极值候选，优先剔除；
     - 环比波动门槛：相邻两周 `|p_t / p_{t-1} - 1| > 20%` 施加递增平滑惩罚。
   - 裸机优先于套装：同一周若既有裸机（`是否套装 != '是'`）又有套装（`是否套装 == '是'`），只要裸机价格非极值，严禁切到套装价。

3. **同款颜色连贯优先（严禁在存在持续价差的颜色间交替采信）**
   - 典型反例：俄罗斯 `HONOR Magic V5 (16+512GB)` 在 `OZON` 上 `Dawn Gold` 与 `Black` 长期存在明显价差和各自连续性（如 `Dawn Gold` 持续在 10–14 万卢布，而 `Black` 时而 24–29 万卢布、时而突然跌到 9.4 万卢布）。如果仅按单周最低价或单周最接近均值去选，就会在 `Dawn Gold` 和 `Black` 之间来回跳变，曲线失真。
   - **颜色归一化**：比较颜色前必须剥离前置内存/容量前缀（例如 `"16+512 Dawn Gold"` → `"dawn gold"`，`"512GB Black"` → `"black"`），合并多余空白并转小写。
   - **颜色分化识别**：在同一时序 `S` 内，若两个不同归一化颜色在 `>= 2` 周同场出现，且它们的周内价差中位或全序列中位价差 `>= 12%`，标记该序列为 **`颜色分化（colorDivergent = True）`**。
   - **换色惩罚**：维特比动态规划跨周转移时，若前后两周归一化颜色不同（且均非空），叠加换色惩罚（常规序列 `0.30`，颜色分化序列加重至 `0.75`）；在多条同等平滑的颜色轨道之间，优先锁定**覆盖周数最多（连续性最好）的主色轨道**。
   - **严禁跨周交替**：对于 `颜色分化` 序列，哪怕某一周另一颜色短暂出现更低价或轻微贴近上周价，只要当前主色轨道本身不是极值，必须优先延续同一颜色轨道，并在《待人工拍板清单》中单独汇总这些颜色分化产品（让业务只需对「整个产品选定主色」拍一次板，而不用逐周改）。

4. **店铺完全无差别（零换店惩罚）**
   - 同平台下的不同店铺（`店铺` 字段）**完全等价、无所谓**，随便取该平台下价格最平滑、颜色连贯的任一店铺即可。
   - 严禁给换店铺增加任何惩罚；同一周内若多个店铺对同一归一化颜色、同一价格（四舍五入至 4 位小数）且同为裸机/套装出现多行，按「已人工采信 > 最新采集日期 > 行序靠前」保留代表行即可。

5. **非最新周且仅单候选的异常一律静默不报**
   - 按每个 `国家编码` 计算其当前数据集的 **最新周 `latest_week[cc]`**（该国 `周` 字段最大值）。
   - 对于任意候选组 `G`：
     - 若 **`周 < latest_week[国家编码]`** 且 **`组内候选数 == 1`**（既没有别的候选可切，历史周也不可能再去补采）：**一律静默，不报告任何异常（包括极值、环比、划线价比例、跨平台偏离）！**
     - 仅以下两类异常允许进入复核与输出：
       1. **历史周多候选异常**（`候选数 >= 2`：可通过切换候选或确认主色轨道消除）；
       2. **最新周异常**（`周 == latest_week[国家编码]`，无论单候选还是多候选：尚有补采/核实空间）。

6. **绝对禁止篡改真实数值**
   - 采信工作只修改 `采信` 列（填 `'是'` 或清空 `''`），**严禁修改任何行的 `平台成交价`、`平台划线价`、`汇率` 或编造不存在的价格行**。
   - 若某最新周单候选确为明显脏价（如少一位数/多一位数/错抓配件），只写入《待人工拍板清单》建议补采或人工删除，严禁静默改价。

---

### 二、确定性全局平滑算法（请直接写成 Python 脚本执行）

请使用下方等价逻辑编写脚本处理整份输入表（所有同 `S` 序列独立求解）：

```python
import math, re
from collections import defaultdict
from statistics import median

COLOR_PREFIX_RE = re.compile(r'^\s*(?:\d+\s*\+\s*\d+\s*(?:gb|tb)?|\d+\s*(?:gb|tb))\s*[-_/·]?\s*', re.I)

def norm_color(raw: str) -> str:
    s = (raw or '').strip()
    if not s:
        return ''
    stripped = COLOR_PREFIX_RE.sub('', s).strip()
    return re.sub(r'\s+', ' ', stripped or s).lower()

def solve_series_smooth_coherent(weeks_rows, out_med=None, outlier_f=1.8, mom_lim=0.20):
    """
    weeks_rows: [(week_str, [row_dict, ...]), ...] 已按 week_str 升序
    返回: (chosen_row_by_week, color_divergent_bool, color_summary_dict)
    """
    # 1) 过滤明显 <5% 脏价，计算周中位与系统性颜色分化
    week_meds = []
    color_weeks = defaultdict(set)
    color_prices = defaultdict(list)
    co_ratios = defaultdict(list)

    all_pos = [r['_price'] for _, rs in weeks_rows for r in rs if r['_price'] > 0]
    rough_med = median(all_pos) if all_pos else None

    for wk, rs in weeks_rows:
        non_dirty = [r for r in rs if r['_price'] > 0 and (not rough_med or r['_price'] >= rough_med * 0.05)] or rs
        bare = [r for r in non_dirty if (r.get('是否套装') or '').strip() != '是']
        pool = bare or non_dirty
        ps = [r['_price'] for r in pool if r['_price'] > 0]
        if ps:
            week_meds.append(median(ps))
        by_c = defaultdict(list)
        for r in pool:
            nc = norm_color(r.get('颜色', ''))
            if nc and r['_price'] > 0:
                by_c[nc].append(r['_price'])
                color_weeks[nc].add(wk)
                color_prices[nc].append(r['_price'])
        cs = sorted(by_c)
        for i in range(len(cs)):
            for j in range(i + 1, len(cs)):
                pa, pb = median(by_c[cs[i]]), median(by_c[cs[j]])
                if min(pa, pb) > 0:
                    co_ratios[(cs[i], cs[j])].append(max(pa, pb) / min(pa, pb) - 1.0)

    ref_med = out_med or (median(week_meds) if week_meds else rough_med)
    color_divergent = False
    for (ca, cb), ratios in co_ratios.items():
        if len(ratios) >= 2:
            ma, mb = median(color_prices[ca]), median(color_prices[cb])
            if median(ratios) >= 0.12 or (min(ma, mb) > 0 and max(ma, mb) / min(ma, mb) - 1.0 >= 0.12):
                color_divergent = True
                break
    dom_color = max(color_weeks.items(), key=lambda kv: (len(kv[1]), kv[0]))[0] if color_weeks else ''

    # 2) 按 (norm_color, round(price, 4), is_bundle) 去重（店铺完全无差别）
    states_per_w = []
    for wk, rs in weeks_rows:
        valid = [r for r in rs if r['_price'] > 0]
        non_dirty = [r for r in valid if not ref_med or r['_price'] >= ref_med * 0.05] or valid
        dedup = {}
        for r in non_dirty:
            p = r['_price']
            nc = norm_color(r.get('颜色', ''))
            is_b = 1 if (r.get('是否套装') or '').strip() == '是' else 0
            is_out = 1 if (ref_med and not (ref_med / outlier_f <= p <= ref_med * outlier_f)) else 0
            dt = (r.get('采集日期') or '')[:10]
            key = (nc, round(p, 4), is_b)
            rank = (1 if (r.get('采信') or '').strip() == '是' else 0, dt, -r['_idx'])
            if key not in dedup or rank > dedup[key][0]:
                dedup[key] = (rank, (p, nc, is_b, is_out, r))
        states_per_w.append([v[1] for v in dedup.values()])

    # 3) 维特比全局 DP（最小化代价元组）
    c_pen_val = 0.75 if color_divergent else 0.30
    m = len(states_per_w)
    dp, back = [], []
    for i in range(m):
        cur_dp, cur_bk = [], []
        for p, nc, is_b, is_out, _r in states_per_w[i]:
            anc = 0.15 * abs(math.log(p / ref_med)) if (ref_med and ref_med > 0) else 0.0
            off_dom = 1 if (dom_color and nc and nc != dom_color) else 0
            if i == 0:
                cur_dp.append((is_out, is_b, round(anc, 5), 0, off_dom, round(p, 4)))
                cur_bk.append(-1)
            else:
                best_c, best_k = None, 0
                for k, (pp, pcol, _pb, _po, _pr) in enumerate(states_per_w[i - 1]):
                    pc = dp[i - 1][k]
                    step_log = abs(math.log(p / pp))
                    mom_exc = max(0.0, abs(p / pp - 1.0) - mom_lim)
                    c_sw = 1 if (pcol and nc and nc != pcol) else 0
                    score = step_log + 1.5 * mom_exc + (c_pen_val if c_sw else 0.0) + anc
                    cost = (pc[0] + is_out, pc[1] + is_b, round(pc[2] + score, 5), pc[3] + c_sw, pc[4] + off_dom, round(pc[5] + p, 4))
                    if best_c is None or cost < best_c:
                        best_c, best_k = cost, k
                cur_dp.append(best_c)
                cur_bk.append(best_k)
        dp.append(cur_dp)
        back.append(cur_bk)

    idx = [0] * m
    idx[-1] = min(range(len(dp[-1])), key=lambda j: dp[-1][j])
    for i in range(m - 1, 0, -1):
        idx[i - 1] = back[i][idx[i]]

    chosen = {weeks_rows[i][0]: states_per_w[i][idx[i]][4] for i in range(m)}
    color_summary = {c: (len(color_weeks[c]), round(median(color_prices[c]), 2)) for c in sorted(color_weeks)}
    return chosen, color_divergent, color_summary
```

---

### 三、必须交付的 3 份成果（全部导出为 UTF-8 BOM CSV / Markdown）

1. **`已采信_标准Raw价格明细表.csv`**（保留原始 33 列结构，可直接导入 PriceAgent「价格主表」）：
   - 对所有多候选组，将维特比最优平滑候选的 `采信` 写为 `'是'`，同组其余候选 `采信` 清空 `''`；
   - 校验断言：同候选组内 `采信='是'` 绝对不超过 1 行、总行数与原表一致、未篡改任何价格数字。

2. **`已清洗_看板价格表_28列.csv`**（可直接导入 PriceAgent「展示明细」立即上看板）：
   - 按候选组收敛为严格 **1 组 1 价**（优先取 `采信='是'`，无采信取平滑胜出裸机行）；
   - 剔除 5 个采集管理列（`版本、版本说明、采信、颜色、店铺`），精确保留以下 28 列表头顺序：
     `行ID,周,采集日期,国家编码,国家名,区域,币种,汇率(本币/美元),产业,品牌,型号,配置1,配置2,配置3,配置4,网络制式,材质,平台,平台成交价,平台划线价,折扣率,平台成交价(美元),平台划线价(美元),是否套装,分期,促销权益,链接,截图`
     （若为全量新导入，`行ID` 列可留空由系统导入时自动分配）。

3. **`待人工拍板与清洗摘要.md`**（只汇报真正需要人决定的内容，严格控制在精简可读范围）：
   - **A. 全局清洗统计**：输入总行数 / 候选组数 / 多候选组数 / 自动平滑切换组数 / 已自动静默的历史单候选异常数（明确列出省去了多少噪声）。
   - **B. 颜色长期分化产品清单（供业务按“产品级”一次确认主色）**：
     `国家 | 产业 | 品牌 | 型号 | 配置 | 平台 | 各颜色周数与中位价 | 自动锁定主色 | 若需改锚点色请回复`
   - **C. 最新周残余异常清单（仅含 `周 == 该国最新周`，用于决定是否补采或删除）**：
     `国家 | 最新周 | 产品与配置 | 平台 | 当周价 | 邻周基线 | 偏离幅度 | 候选数 | 建议动作（补采/人工核实/确认真实大促）`
   - **D. （如提供了产品树增量清单）导入前顺序提醒**：先在 PriceAgent「产品树」补齐新增型号/系列，再导入 `已采信_标准Raw价格明细表.csv`（或直接导入 `已清洗_看板价格表_28列.csv`）。
````
