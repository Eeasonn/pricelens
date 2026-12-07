#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""初始化/重整「对标表」「国家产业默认呈现」「国家默认平台」（2026-12-07）：
1. 写前备份：将原 `对标表.csv`、`国家默认平台.csv`（以及若存在的 `国家产业默认呈现.csv`）
   复制到 `<data_dir>/backups/20261207-init-bench-defaults/`（不覆盖已存在的原始备份）。
2. Step A — 重建 `对标表.csv`：
   - 严格 1 对 1 去重：同 `(国家, 主品牌, 主型号, 主配置1..4, 竞品品牌)` 只保留 1 个竞品型号 + 1 个规格；
   - 规格重优：为保留下来的 `(国家, 主型号, 主配置, 竞品品牌 -> 竞品型号)` 升级至最优 4 档配置匹配；
   - 同系列跨代补齐：对仍无对标的有价华为单元，按 `系列` + `上一代产品` + 家族归一寻找同系列有对标兄弟
     （本国优先，其次跨国共识），按代际对齐或美元价最接近解析目标国可用竞品型号，再做 4 档规格匹配；
   - 按 `对比品牌配置.csv` 品牌顺位排序重编 `对标次序`（1..k）与 `行ID`（B0000001..）。
3. Step B — 生成 `国家产业默认呈现.csv`：
   - 按 `(国家编码, 产业)`（优先默认平台，若该国该产业默认平台无有效华为有价行则回退全平台）
     按华为 `系列` 分组；
   - 每个系列取美元中位价最高的旗舰型号及其最低价/入门配置；
   - 按 `对比品牌配置.csv` 取最多 2 个已匹配对标的竞品，序列化为 `BRAND|MODEL|CFG;...`；
   - 按旗舰价降序编排 `组序`（1..m）与 `行ID`（V0000001..）。
4. Step C — 清理 `国家默认平台.csv`：
   - 仅保留 `行ID / 国家编码 / 国家名 / 区域 / 币种 / 默认平台` 6 列，移除 6 个 `默认主品·*` 旧列。

用法：python3 -X utf8 pricelens/scripts/init_benchmarks_and_defaults.py [data_dir]
"""
import argparse
from collections import Counter, defaultdict, deque
from datetime import datetime
import json
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SERVER_DIR = os.path.join(ROOT, 'server')
if SERVER_DIR not in sys.path:
    sys.path.insert(0, SERVER_DIR)

import pack_builder  # noqa: E402
import tables  # noqa: E402
import validate  # noqa: E402

DEFAULT_DATA_DIR = os.path.join(SERVER_DIR, 'data')
BACKUP_FOLDER_NAME = '20261207-init-bench-defaults'

MEM_RE = re.compile(r'^(?:(\d+)\+)?(\d+)(GB|TB)$', re.I)
MM_RE = re.compile(r'^(\d+(?:\.\d+)?)mm$', re.I)


def parse_ram_rom(cfg):
    """提取 `(ram_gb, rom_gb)`；手机/平板读 `配置1`，PC 读 `配置2`。"""
    for c in (cfg[0], cfg[1]):
        m = MEM_RE.match((c or '').strip())
        if m:
            ram = int(m.group(1)) if m.group(1) else None
            rom = int(m.group(2)) * (1024 if m.group(3).upper() == 'TB' else 1)
            return ram, rom
    return None, None


def parse_mm(cfg):
    """提取穿戴表盘尺寸（mm）。"""
    m = MM_RE.match((cfg[0] or '').strip())
    return float(m.group(1)) if m else None


def spec_match_score(ind_zh, own_cfg, cmp_cfg):
    """4 档规格匹配评分（元组越小越优）：
    - 手机 / 平板 / PC：RAM+ROM 全等 < ROM 相等 < RAM 相等 < 最近容量（ROM 差优先、RAM 差其次）
    - 穿戴：表盘 mm 相等 < 最近 mm
    """
    if ind_zh == '穿戴':
        omm, cmm = parse_mm(own_cfg), parse_mm(cmp_cfg)
        if omm is not None and cmm is not None:
            return (0 if omm == cmm else 1, abs(cmm - omm), 0 if own_cfg[1:] == cmp_cfg[1:] else 1)
        if omm is None and cmm is None:
            return (0, 0.0, 0)
        return (2, 0.0, 0)
    oram, orom = parse_ram_rom(own_cfg)
    cram, crom = parse_ram_rom(cmp_cfg)
    if orom is not None and crom is not None:
        if oram is not None and cram is not None and oram == cram and orom == crom:
            tier = 0
        elif orom == crom:
            tier = 1
        elif oram is not None and cram is not None and oram == cram:
            tier = 2
        else:
            tier = 3
        rom_diff = abs(crom - orom)
        ram_diff = abs(cram - oram) if (oram is not None and cram is not None) else 999
        matte_diff = 0 if own_cfg[1] == cmp_cfg[1] else 1
        return (tier, rom_diff, ram_diff, matte_diff)
    if own_cfg == cmp_cfg:
        return (0, 0, 0, 0)
    return (4, 0, 0, 0)


def cfg_entry_sort_key(cfg):
    """入口配置排序键：容量最小 / 表盘最小优先，其次字典序。"""
    for c in (cfg[0], cfg[1]):
        m = MEM_RE.match((c or '').strip())
        if m:
            ram = int(m.group(1)) if m.group(1) else 0
            rom = int(m.group(2)) * (1024 if m.group(3).upper() == 'TB' else 1)
            return (0, rom, ram, cfg)
        m2 = MM_RE.match((c or '').strip())
        if m2:
            return (0, float(m2.group(1)), 0, cfg)
    return (1, 0.0, 0, cfg)


def gen_family_key(model):
    """代际家族归一：剥离年份并把代际数字（如 Pura 80/90s、Watch GT 6/7、iPhone 17/18）归一为 <N>，
    保留屏幕尺寸（11.5' / 12.2'）与子档位词（Pro / Ultra / Max / Mini）。"""
    s = re.sub(r'\b202[0-9]\b', '', (model or '').lower().strip())
    out = []
    for tok in s.split():
        if tok.endswith(("'", '"', 'mm', 'gb', 'tb')):
            out.append(tok)
        else:
            out.append(re.sub(r'^([a-z]*?)(\d+)(?:s|e|i)?$', lambda m: f'{m.group(1)}<N>', tok))
    return re.sub(r'\s+', ' ', ' '.join(out)).strip()


def base_family_key(model):
    """更宽泛的系列底座键（剥离常见子档位后缀，供同家族兜底匹配）。"""
    k = re.sub(r'\b(pro max|pro|max|ultra|plus|anc|color play|mini|lite|fe|s|e)\b', '', gen_family_key(model))
    return re.sub(r'\s+', ' ', k.replace('<n>', '').replace('<N>', '')).strip()


def build_brand_rules(brand_cfg_rows):
    rules = {}
    for r in brand_cfg_rows:
        cc = (r.get('国家编码') or '').strip()
        ind = (r.get('产业') or '').strip()
        brands = tables.split_brands(r.get('品牌顺序'))
        if brands:
            rules[(cc, ind)] = brands
    return rules


def brand_order_for(brand_rules, cc, ind_zh):
    for key in ((cc, ind_zh), (cc, ''), ('', ind_zh), ('', '')):
        if key in brand_rules and brand_rules[key]:
            return brand_rules[key]
    return []


def backup_target_tables(data_dir, backup_dir):
    """备份对标表、国家默认平台（及若已存在的国家产业默认呈现）；若备份目录已完成过备份则不追加覆写。"""
    manifest_path = os.path.join(backup_dir, 'manifest.json')
    if os.path.exists(manifest_path):
        return backup_dir
    os.makedirs(backup_dir, exist_ok=True)
    targets = ('对标表', '国家默认平台', '国家产业默认呈现')
    counts = {}
    for name in targets:
        src = tables.table_path(data_dir, name)
        dst = os.path.join(backup_dir, f'{name}.csv')
        if os.path.exists(src):
            if not os.path.exists(dst):
                shutil.copy2(src, dst)
            _, rows = tables.read_table(dst)
            counts[name] = len(rows)
    manifest = {
        'reason': BACKUP_FOLDER_NAME,
        'operator': 'init_benchmarks_and_defaults',
        'time': datetime.now().isoformat(timespec='seconds'),
        'tables': counts,
    }
    with open(manifest_path, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)
    return backup_dir


def _build_prev_next_graphs(tree_rows):
    prev_edges = defaultdict(set)
    next_edges = defaultdict(set)
    series_of = {}
    for r in tree_rows:
        ind = (r.get('产业') or '').strip()
        br = (r.get('品牌') or '').strip()
        m = (r.get('型号') or '').strip()
        ser = (r.get('系列') or '').strip()
        if ser:
            series_of[(ind, br, m)] = ser
        raw_p = (r.get('上一代产品') or '').strip()
        if raw_p:
            for item in re.split(r'[；;]', raw_p):
                pm = item.split('|')[0].strip()
                if pm:
                    prev_edges[(ind, br, m)].add(pm)
                    next_edges[(ind, br, pm)].add(m)
    return prev_edges, next_edges, series_of


def _prev_next_distance(prev_edges, next_edges, ind, br, src, dst):
    """返回 `(无向图距, gen_delta)`；`gen_delta < 0` 表示 dst 比 src 老一代。"""
    if src == dst:
        return 0, 0
    q = deque([(src, 0, 0)])
    seen = {src}
    while q:
        cur, dist, delta = q.popleft()
        if dist >= 3:
            continue
        for nxt in sorted(prev_edges.get((ind, br, cur), ())):
            if nxt == dst:
                return dist + 1, delta - 1
            if nxt not in seen:
                seen.add(nxt)
                q.append((nxt, dist + 1, delta - 1))
        for nxt in sorted(next_edges.get((ind, br, cur), ())):
            if nxt == dst:
                return dist + 1, delta + 1
            if nxt not in seen:
                seen.add(nxt)
                q.append((nxt, dist + 1, delta + 1))
    return 99, 0


def _build_availability(price_rows, idx):
    """构建与 PackBuilder.build_products_and_facts / validate 一致的有价索引与美元中位价。"""
    unit_prices = defaultdict(list)
    unit_plat_prices = defaultdict(list)
    model_prices = defaultdict(list)
    valid_price_rows = []
    for r in price_rows:
        p = pack_builder.fnum(r.get('平台成交价'))
        fx = pack_builder.fnum(r.get('汇率(本币/美元)'))
        if p is None or p <= 0 or fx is None or fx <= 0:
            continue
        valid_price_rows.append(r)
        cc = (r.get('国家编码') or '').strip()
        pf = (r.get('平台') or '').strip()
        ind = (r.get('产业') or '').strip()
        br = (r.get('品牌') or '').strip()
        m = (r.get('型号') or '').strip()
        cfg = pack_builder.cfg_of(r)
        usd = p / fx
        unit_prices[(cc, ind, br, m, cfg)].append(usd)
        unit_plat_prices[(cc, pf, ind, br, m, cfg)].append(usd)
        model_prices[(cc, ind, br, m)].append(usd)

    unit_med = {k: pack_builder.median(v) for k, v in unit_prices.items()}
    model_med = {k: pack_builder.median(v) for k, v in model_prices.items()}

    comp_specs_avail = defaultdict(list)
    comp_models_avail = defaultdict(set)
    own_units = []
    for key in sorted(unit_med):
        cc, ind, br, m, cfg = key
        mkey = idx.model_key_by_name(br, m, industry=ind)
        if not mkey:
            continue
        if idx.is_own(mkey):
            # 确保 PackBuilder.build_benchmark 不带产业解析也唯一命中
            if idx.model_key_by_name(br, m) == mkey:
                own_units.append(key)
        else:
            if idx.model_key_by_name(br, m, industry=ind) == mkey:
                comp_specs_avail[(cc, ind, br, m)].append(cfg)
                comp_models_avail[(cc, ind, br)].add(m)

    return {
        'valid_price_rows': valid_price_rows,
        'unit_med': unit_med,
        'model_med': model_med,
        'unit_plat_prices': unit_plat_prices,
        'comp_specs_avail': comp_specs_avail,
        'comp_models_avail': comp_models_avail,
        'own_units': own_units,
    }


def _resolve_competitor_model(cc, ind, cb, ref_models, gen_delta, same_tier, own_usd, own_cfg,
                              avail, prev_edges, next_edges):
    """在目标国家为竞品品牌解析代际对齐或美元价最接近的可用型号 + 4 档最优规格。"""
    avail_models = sorted(avail['comp_models_avail'].get((cc, ind, cb), ()))
    if not avail_models:
        return None
    model_med = avail['model_med']
    unit_med = avail['unit_med']
    comp_specs_avail = avail['comp_specs_avail']

    best_choice = None  # (rank_tuple, model)
    for ref_cm in ref_models:
        stepped = set()
        if gen_delta < 0:
            cur = {ref_cm}
            for _ in range(min(-gen_delta, 2)):
                nxt = {pm for c in cur for pm in prev_edges.get((ind, cb, c), ())}
                if nxt:
                    cur = nxt
                else:
                    break
            stepped = {m for m in cur if m in avail_models}
        elif gen_delta > 0:
            cur = {ref_cm}
            for _ in range(min(gen_delta, 2)):
                nxt = {nm for c in cur for nm in next_edges.get((ind, cb, c), ())}
                if nxt:
                    cur = nxt
                else:
                    break
            stepped = {m for m in cur if m in avail_models}

        ref_fam = gen_family_key(ref_cm)
        ref_base = base_family_key(ref_cm)
        for m in avail_models:
            musd = model_med[(cc, ind, cb, m)]
            price_diff = abs(musd - own_usd)
            if not same_tier:
                rank = (price_diff, m)
            else:
                if gen_delta == 0 and m == ref_cm:
                    tier = 0
                elif m in stepped:
                    tier = 1
                elif gen_family_key(m) == ref_fam:
                    tier = 2
                elif m == ref_cm:
                    tier = 3
                elif base_family_key(m) == ref_base:
                    tier = 4
                else:
                    tier = 5
                rank = (tier, price_diff, m)
            if best_choice is None or rank < best_choice[0]:
                best_choice = (rank, m)

    best_m = best_choice[1]
    cands = comp_specs_avail[(cc, ind, cb, best_m)]
    best_cfg = min(
        cands,
        key=lambda ccfg: (
            spec_match_score(ind, own_cfg, ccfg),
            abs(unit_med[(cc, ind, cb, best_m, ccfg)] - own_usd),
            ccfg,
        ),
    )
    return best_m, best_cfg


def reinit_benchmarks(bench_rows, idx, avail, prev_edges, next_edges, series_of, brand_rules):
    """Step A：严格 1 对 1 去重 → 规格重优 → 同系列跨代补齐 → 品牌顺位排序与重编号。"""
    unit_med = avail['unit_med']
    model_med = avail['model_med']
    comp_specs_avail = avail['comp_specs_avail']
    comp_models_avail = avail['comp_models_avail']

    # A1. 严格 1 对 1 去重
    groups = defaultdict(list)
    for r in bench_rows:
        key = (
            (r.get('国家') or '').strip(),
            (r.get('主品牌') or '').strip(),
            (r.get('主型号') or '').strip(),
            (r.get('主配置1') or '').strip(),
            (r.get('主配置2') or '').strip(),
            (r.get('主配置3') or '').strip(),
            (r.get('主配置4') or '').strip(),
            (r.get('竞品品牌') or '').strip(),
        )
        groups[key].append(r)

    kept_map = {}
    dropped_invalid = 0
    reoptimized = 0
    for key, rows in sorted(groups.items()):
        cc, ob, om, c1, c2, c3, c4, cb = key
        own_cfg = (c1, c2, c3, c4)
        own_key = idx.model_key_by_name(ob, om)
        if not own_key:
            dropped_invalid += len(rows)
            continue
        ind = own_key[0]
        if (cc, ind, ob, om, own_cfg) not in unit_med:
            dropped_invalid += len(rows)
            continue
        own_usd = unit_med[(cc, ind, ob, om, own_cfg)]

        def dedup_rank(r):
            cm = (r.get('竞品型号') or '').strip()
            ccfg = tuple((r.get(f'竞品配置{i}') or '').strip() for i in range(1, 5))
            cmp_key = idx.model_key_by_name(cb, cm, industry=ind)
            cands = comp_specs_avail.get((cc, ind, cb, cm), []) if cmp_key else []
            has_avail = (cc, ind, cb, cm, ccfg) in unit_med or any(
                all(not w or w == c for w, c in zip(ccfg, x)) for x in cands
            )
            order = int(pack_builder.fnum(r.get('对标次序')) or 999999)
            score = spec_match_score(ind, own_cfg, ccfg)
            cusd = unit_med.get((cc, ind, cb, cm, ccfg)) or model_med.get((cc, ind, cb, cm)) or 0.0
            return (0 if has_avail else 1, order, score, abs(cusd - own_usd), cm, ccfg)

        winner = dict(min(rows, key=dedup_rank))
        cm = (winner.get('竞品型号') or '').strip()
        cmp_key = idx.model_key_by_name(cb, cm, industry=ind)
        cands = comp_specs_avail.get((cc, ind, cb, cm), []) if cmp_key else []
        if not cands:
            dropped_invalid += len(rows)
            continue

        # A2. 规格重优
        old_ccfg = tuple((winner.get(f'竞品配置{i}') or '').strip() for i in range(1, 5))
        best_ccfg = min(
            cands,
            key=lambda ccfg: (
                spec_match_score(ind, own_cfg, ccfg),
                abs(unit_med[(cc, ind, cb, cm, ccfg)] - own_usd),
                ccfg != old_ccfg,
                ccfg,
            ),
        )
        if best_ccfg != old_ccfg:
            reoptimized += 1
        for i, val in enumerate(best_ccfg, 1):
            winner[f'竞品配置{i}'] = val
        kept_map[(cc, ind, ob, om, own_cfg, cb)] = winner

    kept_after_dedup = len(kept_map)

    # A3. 同系列跨代补齐
    unit_benchmarks = defaultdict(dict)
    model_benchmarks_by_cc = defaultdict(list)
    model_benchmarks_all = defaultdict(list)
    for (cc, ind, ob, om, own_cfg, cb), r in kept_map.items():
        cm = (r.get('竞品型号') or '').strip()
        ccfg = tuple((r.get(f'竞品配置{i}') or '').strip() for i in range(1, 5))
        order = int(pack_builder.fnum(r.get('对标次序')) or 999)
        unit_benchmarks[(cc, ind, ob, om, own_cfg)][cb] = (cm, ccfg, order)
    for (cc, ind, ob, om, own_cfg), cb_map in unit_benchmarks.items():
        model_benchmarks_by_cc[(cc, ind, om)].append((own_cfg, cb_map))
        model_benchmarks_all[(ind, om)].append((cc, own_cfg, cb_map))

    series_bench_models = defaultdict(set)
    for (ind, om) in model_benchmarks_all:
        ser = series_of.get((ind, 'HUAWEI', om)) or idx.series_of((ind, 'HUAWEI', om), ('', '', '', ''))
        series_bench_models[(ind, ser)].add(om)

    backfilled = 0
    for (cc, ind, ob, om, own_cfg) in avail['own_units']:
        if (cc, ind, ob, om, own_cfg) in unit_benchmarks:
            continue
        ser = series_of.get((ind, ob, om)) or idx.series_of((ind, ob, om), own_cfg)
        sibs = series_bench_models.get((ind, ser), ())
        if not sibs:
            continue
        own_usd = unit_med[(cc, ind, ob, om, own_cfg)]
        own_fam = gen_family_key(om)
        own_base = base_family_key(om)

        sib_scored = []
        for ref_om in sorted(sibs):
            pdist, gdelta = _prev_next_distance(prev_edges, next_edges, ind, ob, ref_om, om)
            fam_match = 0 if gen_family_key(ref_om) == own_fam else (1 if base_family_key(ref_om) == own_base else 2)
            if ref_om == om:
                rel_tier = 0
            elif pdist <= 2:
                rel_tier = 1
            elif fam_match <= 1:
                rel_tier = 2 + fam_match
            else:
                rel_tier = 4

            # 同国优先
            for ref_cfg, cb_map in model_benchmarks_by_cc.get((cc, ind, ref_om), ()):
                avail_map = {
                    cb: ([cm], orig_ord)
                    for cb, (cm, _, orig_ord) in cb_map.items()
                    if comp_models_avail.get((cc, ind, cb))
                }
                if not avail_map:
                    continue
                ref_usd = unit_med.get((cc, ind, ob, ref_om, ref_cfg)) or model_med.get((cc, ind, ob, ref_om)) or own_usd
                sib_scored.append((
                    0, rel_tier, pdist, abs(ref_usd - own_usd),
                    spec_match_score(ind, own_cfg, ref_cfg), ref_om, gdelta, avail_map,
                ))

            # 跨国共识兜底
            cc_rows = model_benchmarks_all.get((ind, ref_om), ())
            if cc_rows:
                cb_model_counts = defaultdict(Counter)
                cb_orders = defaultdict(list)
                for _rcc, _rcfg, cb_map in cc_rows:
                    for cb, (rcm, _, rord) in cb_map.items():
                        cb_model_counts[cb][rcm] += 1
                        cb_orders[cb].append(rord)
                consensus_map = {}
                for cb, cnts in cb_model_counts.items():
                    if not comp_models_avail.get((cc, ind, cb)):
                        continue
                    ranked_cms = [m for m, _ in sorted(cnts.items(), key=lambda kv: (-kv[1], kv[0]))]
                    consensus_map[cb] = (ranked_cms, sum(cb_orders[cb]) / len(cb_orders[cb]))
                if consensus_map:
                    ref_usds = [
                        unit_med.get((rcc, ind, ob, ref_om, rcfg))
                        for rcc, rcfg, _ in cc_rows
                        if unit_med.get((rcc, ind, ob, ref_om, rcfg)) is not None
                    ]
                    ref_usd = pack_builder.median(ref_usds) if ref_usds else own_usd
                    sib_scored.append((
                        1, rel_tier, pdist, abs(ref_usd - own_usd),
                        (0,), ref_om, gdelta, consensus_map,
                    ))

        if not sib_scored:
            continue
        _, rel_tier, _, _, _, ref_om, gdelta, ref_brand_map = min(sib_scored, key=lambda x: x[:6])
        same_tier = (rel_tier <= 2)
        order_list = brand_order_for(brand_rules, cc, ind)
        ranks = {b: i for i, b in enumerate(order_list)}
        picked = sorted(
            ref_brand_map.items(),
            key=lambda kv: (0 if kv[0] in ranks else 1, ranks.get(kv[0], 999), kv[1][1], kv[0]),
        )[:3]
        for cb, (ref_cms, _) in picked:
            res = _resolve_competitor_model(
                cc, ind, cb, ref_cms, gdelta, same_tier, own_usd, own_cfg, avail, prev_edges, next_edges,
            )
            if not res:
                continue
            cm, ccfg = res
            kept_map[(cc, ind, ob, om, own_cfg, cb)] = {
                '国家': cc,
                '主品牌': ob,
                '主型号': om,
                '主配置1': own_cfg[0],
                '主配置2': own_cfg[1],
                '主配置3': own_cfg[2],
                '主配置4': own_cfg[3],
                '竞品品牌': cb,
                '竞品型号': cm,
                '竞品配置1': ccfg[0],
                '竞品配置2': ccfg[1],
                '竞品配置3': ccfg[2],
                '竞品配置4': ccfg[3],
            }
            backfilled += 1

    # A4. 按对比品牌配置顺位排序并重编对标次序与行ID
    by_unit = defaultdict(list)
    for (cc, ind, ob, om, own_cfg, cb), row in kept_map.items():
        by_unit[(cc, ind, ob, om, own_cfg)].append((cb, row))

    cols = tables.TABLES['对标表']['columns']
    final_rows = []
    for unit_key in sorted(by_unit, key=lambda k: (k[0], k[2], k[3], k[4])):
        cc, ind, ob, om, own_cfg = unit_key
        order_list = brand_order_for(brand_rules, cc, ind)
        ranks = {b: i for i, b in enumerate(order_list)}
        items = sorted(
            by_unit[unit_key],
            key=lambda pair: (
                0 if pair[0] in ranks else 1,
                ranks.get(pair[0], 999),
                int(pack_builder.fnum(pair[1].get('对标次序')) or 999999),
                pair[0],
                (pair[1].get('竞品型号') or ''),
            ),
        )
        for seq, (_cb, raw_row) in enumerate(items, 1):
            clean = {c: '' for c in cols}
            for c in cols:
                if c in raw_row:
                    clean[c] = (raw_row[c] or '').strip()
            clean['对标次序'] = str(seq)
            final_rows.append(clean)

    for idx_r, r in enumerate(final_rows, 1):
        r['行ID'] = f'B{idx_r:07d}'

    stats = {
        'before_rows': len(bench_rows),
        'kept_after_dedup': kept_after_dedup,
        'dropped_invalid': dropped_invalid,
        'spec_reoptimized': reoptimized,
        'backfilled_rows': backfilled,
        'after_rows': len(final_rows),
        'before_own_units': len({
            ((r.get('国家') or '').strip(), (r.get('主品牌') or '').strip(), (r.get('主型号') or '').strip(),
             tuple((r.get(f'主配置{i}') or '').strip() for i in range(1, 5)))
            for r in bench_rows
        }),
        'after_own_units': len(by_unit),
        'total_own_units': len(avail['own_units']),
    }
    return final_rows, stats


def build_default_presentation_rows(country_rows, price_rows, bench_rows, idx, avail, brand_rules):
    """Step B：生成「国家产业默认呈现.csv」各行。"""
    def_plat = {(r.get('国家编码') or '').strip(): (r.get('默认平台') or '').strip() for r in country_rows}
    country_order = [(r.get('国家编码') or '').strip() for r in country_rows if (r.get('国家编码') or '').strip()]
    cc_rank = {cc: i for i, cc in enumerate(country_order)}
    ind_rank = {ind: i for i, ind in enumerate(tables.INDUSTRIES)}

    # 仅使用有效有价的我司价格行
    by_ci_all = defaultdict(list)
    by_ci_def = defaultdict(list)
    for r in avail['valid_price_rows']:
        ind = (r.get('产业') or '').strip()
        br = (r.get('品牌') or '').strip()
        m = (r.get('型号') or '').strip()
        mkey = idx.model_key_by_name(br, m, industry=ind)
        if not mkey or not idx.is_own(mkey):
            continue
        cc = (r.get('国家编码') or '').strip()
        by_ci_all[(cc, ind)].append(r)
        if (r.get('平台') or '').strip() == def_plat.get(cc, ''):
            by_ci_def[(cc, ind)].append(r)

    # 重整后对标表索引：(cc, ob, om, own_cfg) -> [(对标次序, cb, cm, ccfg)]
    bench_by_unit = defaultdict(list)
    for r in bench_rows:
        k = (
            (r.get('国家') or '').strip(),
            (r.get('主品牌') or '').strip(),
            (r.get('主型号') or '').strip(),
            tuple((r.get(f'主配置{i}') or '').strip() for i in range(1, 5)),
        )
        ccfg = tuple((r.get(f'竞品配置{i}') or '').strip() for i in range(1, 5))
        bench_by_unit[k].append((
            int(pack_builder.fnum(r.get('对标次序')) or 999),
            (r.get('竞品品牌') or '').strip(),
            (r.get('竞品型号') or '').strip(),
            ccfg,
        ))

    cols = tables.TABLES['国家产业默认呈现']['columns']
    out_rows = []
    pairs = sorted(by_ci_all, key=lambda ci: (cc_rank.get(ci[0], 9999), ci[0], ind_rank.get(ci[1], 99), ci[1]))
    for cc, ind in pairs:
        use_rows = by_ci_def.get((cc, ind)) or by_ci_all[(cc, ind)]
        by_ser_model = defaultdict(lambda: defaultdict(list))
        for r in use_rows:
            p = pack_builder.fnum(r.get('平台成交价'))
            fx = pack_builder.fnum(r.get('汇率(本币/美元)'))
            br = (r.get('品牌') or '').strip()
            m = (r.get('型号') or '').strip()
            cfg = pack_builder.cfg_of(r)
            ser = idx.series_of((ind, br, m), cfg)
            by_ser_model[(ser, br, m)][cfg].append(p / fx)

        by_ser = defaultdict(list)
        for (ser, br, m), cfg_map in by_ser_model.items():
            all_usd = [u for vs in cfg_map.values() for u in vs]
            model_usd = pack_builder.median(all_usd)
            by_ser[ser].append((model_usd, br, m, cfg_map))

        groups_in_ci = []
        for ser, cands in by_ser.items():
            flagship_usd, br, m, cfg_map = max(cands, key=lambda x: (x[0], x[2]))
            entry_cfg, _ = min(cfg_map.items(), key=lambda kv: (pack_builder.median(kv[1]), cfg_entry_sort_key(kv[0])))
            groups_in_ci.append((flagship_usd, ser, br, m, entry_cfg))

        groups_in_ci.sort(key=lambda x: (-x[0], x[1], x[3]))
        order_list = brand_order_for(brand_rules, cc, ind)
        ranks = {b: i for i, b in enumerate(order_list)}

        for seq, (_fusd, ser, ob, om, own_cfg) in enumerate(groups_in_ci, 1):
            unit_benches = bench_by_unit.get((cc, ob, om, own_cfg), [])
            sorted_benches = sorted(
                unit_benches,
                key=lambda item: (0 if item[1] in ranks else 1, ranks.get(item[1], 999), item[0], item[1]),
            )
            comp_strs = []
            for _ord, cb, cm, ccfg in sorted_benches[:2]:
                cfg_txt = ' / '.join(x for x in ccfg if x)
                comp_strs.append(f'{cb}|{cm}|{cfg_txt}')

            row = {c: '' for c in cols}
            row.update({
                '国家编码': cc,
                '产业': ind,
                '组序': str(seq),
                '主品牌': ob,
                '主型号': om,
                '主配置1': own_cfg[0],
                '主配置2': own_cfg[1],
                '主配置3': own_cfg[2],
                '主配置4': own_cfg[3],
                '默认竞品': ';'.join(comp_strs),
                '备注': ser,
            })
            out_rows.append(row)

    for idx_r, r in enumerate(out_rows, 1):
        r['行ID'] = f'V{idx_r:07d}'

    return out_rows, {'rows': len(out_rows), 'country_industry_pairs': len(pairs)}


def clean_country_default_platform(data_dir):
    """Step C：读取国家默认平台并仅按 6 列 schema 写回（剔除 默认主品·* 列）。"""
    path = tables.table_path(data_dir, '国家默认平台')
    schema = tables.TABLES['国家默认平台']['columns']
    if not os.path.exists(path):
        return [], {'before_cols': 0, 'after_cols': len(schema), 'rows': 0}
    raw_cols, raw_rows = tables.read_table(path)
    cleaned = [{c: (r.get(c) or '').strip() for c in schema} for r in raw_rows]
    tables.save_table(data_dir, '国家默认平台', schema, cleaned)
    return cleaned, {'before_cols': len(raw_cols), 'after_cols': len(schema), 'rows': len(cleaned)}


def run_init(data_dir=DEFAULT_DATA_DIR, backup_dir=None):
    backup_dir = backup_dir or os.path.join(data_dir, 'backups', BACKUP_FOLDER_NAME)
    backup_target_tables(data_dir, backup_dir)

    _, price_rows = tables.load_table(data_dir, '价格主表')
    _, tree_rows = tables.load_table(data_dir, '产品树')
    _, brand_cfg_rows = tables.load_table(data_dir, '对比品牌配置')
    _, country_rows = tables.load_table(data_dir, '国家默认平台')
    _, bench_rows = tables.load_table(data_dir, '对标表')

    idx = pack_builder.Index(tree_rows, price_rows)
    avail = _build_availability(price_rows, idx)
    prev_edges, next_edges, series_of = _build_prev_next_graphs(tree_rows)
    brand_rules = build_brand_rules(brand_cfg_rows)

    new_bench_rows, bench_stats = reinit_benchmarks(
        bench_rows, idx, avail, prev_edges, next_edges, series_of, brand_rules,
    )
    tables.save_table(data_dir, '对标表', tables.TABLES['对标表']['columns'], new_bench_rows)

    pres_rows, pres_stats = build_default_presentation_rows(
        country_rows, price_rows, new_bench_rows, idx, avail, brand_rules,
    )
    tables.save_table(data_dir, '国家产业默认呈现', tables.TABLES['国家产业默认呈现']['columns'], pres_rows)

    cleaned_countries, country_stats = clean_country_default_platform(data_dir)

    # 用 validate + PackBuilder 做写后强校验
    loaded = {t: tables.load_table(data_dir, t)[1] for t in tables.TABLES}
    catalogs = validate.build_catalogs(loaded)
    price_index = validate.build_price_index(loaded['价格主表'])
    bench_val = validate.validate_rows('对标表', [(i + 2, r) for i, r in enumerate(loaded['对标表'])],
                                       catalogs, [], price_index=price_index)
    pres_val = validate.validate_rows('国家产业默认呈现', [(i + 2, r) for i, r in enumerate(loaded['国家产业默认呈现'])],
                                      catalogs, [], price_index=price_index)
    bench_errs = [r for r in bench_val if r['status'] == 'error']
    pres_errs = [r for r in pres_val if r['status'] == 'error']
    if bench_errs or pres_errs:
        raise RuntimeError(f'初始化结果校验失败：bench_errs={bench_errs[:3]}, pres_errs={pres_errs[:3]}')

    pack = pack_builder.PackBuilder().build(loaded)
    if pack['meta']['unresolvedBenchmark'] or pack['meta']['unresolvedDefaultPresentation']:
        raise RuntimeError(
            f'打包存在未解析行：unresolvedBenchmark={pack["meta"]["unresolvedBenchmark"][:5]}, '
            f'unresolvedDefaultPresentation={pack["meta"]["unresolvedDefaultPresentation"][:5]}'
        )

    return {
        'backup_dir': backup_dir,
        'bench': bench_stats,
        'default_presentation': {
            **pres_stats,
            'with_2_comps': sum(1 for r in pres_rows if ';' in r['默认竞品']),
            'with_1_comp': sum(1 for r in pres_rows if r['默认竞品'] and ';' not in r['默认竞品']),
            'with_0_comps': sum(1 for r in pres_rows if not r['默认竞品']),
        },
        'country_default_platform': country_stats,
        'pack_meta': {
            'unresolvedBenchmark': len(pack['meta']['unresolvedBenchmark']),
            'unresolvedDefaultPresentation': len(pack['meta']['unresolvedDefaultPresentation']),
            'unresolvedDefaults': len(pack['meta']['unresolvedDefaults']),
        },
    }


def main():
    parser = argparse.ArgumentParser(description='Initialize benchmarks and country/industry defaults.')
    parser.add_argument('data_dir', nargs='?', default=DEFAULT_DATA_DIR, help='Data directory containing tables/')
    parser.add_argument('--backup-dir', default=None, help='Backup directory path')
    args = parser.parse_args()

    summary = run_init(os.path.normpath(args.data_dir), args.backup_dir)
    b = summary['bench']
    p = summary['default_presentation']
    c = summary['country_default_platform']
    m = summary['pack_meta']
    print(f'备份目录：{summary["backup_dir"]}')
    print(
        f'[Step A 对标表] 原行数={b["before_rows"]} → 1对1去重保留={b["kept_after_dedup"]}'
        f'（剔除无价/歧义={b["dropped_invalid"]}，规格重优={b["spec_reoptimized"]}）'
        f' + 同系列跨代补齐={b["backfilled_rows"]} → 现行数={b["after_rows"]}；'
        f'有对标我司单元={b["before_own_units"]} → {b["after_own_units"]} / {b["total_own_units"]}'
    )
    print(
        f'[Step B 国家产业默认呈现] 现行数={p["rows"]}（覆盖 {p["country_industry_pairs"]} 个 国家×产业；'
        f'2竞品={p["with_2_comps"]} / 1竞品={p["with_1_comp"]} / 0竞品={p["with_0_comps"]}）'
    )
    print(
        f'[Step C 国家默认平台] 列数={c["before_cols"]} → {c["after_cols"]}（{c["rows"]} 行）'
    )
    print(
        f'[Pack 自检] unresolvedBenchmark={m["unresolvedBenchmark"]}, '
        f'unresolvedDefaultPresentation={m["unresolvedDefaultPresentation"]}, '
        f'unresolvedDefaults={m["unresolvedDefaults"]}'
    )


if __name__ == '__main__':
    main()
