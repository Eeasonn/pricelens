#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
2026-12-07 现网 6 张系统表结构收口与数据重洗脚本（幂等）：
  1. 国家默认平台：精简为 4 列（行ID / 国家编码 / 国家名 / 默认平台）
  2. 产品树：精简为 11 列（剔除 是否我司 / 在采国家 / 价格行数）
  3. 大促表：关联平台归一化（置空 H0000001 的「线下」，ALL/全部 → ''）
  4. 对比品牌配置：禁止国家与产业双空；拆为 排序 + 品牌 两列，并为 6 大产业补齐国家留空的产业默认顺序
  5. 国家产业默认呈现：剔除 默认竞品 列（由前端按对比品牌配置自动带出）
  6. 链接运营表：按价格主表各监控单元最新有价周优胜候选重建单链接表（清理 852 条「打开链接」占位）
"""
from collections import defaultdict
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SERVER = os.path.join(ROOT, 'server')
if SERVER not in sys.path:
    sys.path.insert(0, SERVER)

import store  # noqa: E402
import tables  # noqa: E402
import validate  # noqa: E402


def migrate(data_dir=None):
    data_dir = data_dir or os.path.join(SERVER, 'data')

    # 1. 国家默认平台 (4 列)
    c_schema = tables.TABLES['国家默认平台']['columns']
    _, c_rows = tables.load_table(data_dir, '国家默认平台')
    c_out = [{c: (r.get(c) or '').strip() for c in c_schema} for r in c_rows]
    tables.save_table(data_dir, '国家默认平台', c_schema, c_out)

    # 2. 产品树 (11 列)
    t_schema = tables.TABLES['产品树']['columns']
    _, t_rows = tables.load_table(data_dir, '产品树')
    t_out = [{c: (r.get(c) or '').strip() for c in t_schema} for r in t_rows]
    tables.save_table(data_dir, '产品树', t_schema, t_out)

    # 3. 大促表 (H0000001 线下 → '', ALL → '')
    h_schema = tables.TABLES['大促表']['columns']
    _, h_rows = tables.load_table(data_dir, '大促表')
    h_out = []
    for r in h_rows:
        row = {c: (r.get(c) or '').strip() for c in h_schema}
        ap = row.get('关联平台', '')
        if ap in ('线下', '全渠道', '门店', '线下门店'):
            ap = ''
        else:
            ap = tables.normalize_promo_platforms(ap)
        row['关联平台'] = ap
        h_out.append(row)
    tables.save_table(data_dir, '大促表', h_schema, h_out)

    # 4. 对比品牌配置 (国家编码 / 产业必填 / 排序 / 品牌 / 备注，并补 6 大产业不带国家默认配置)
    d_schema = tables.TABLES['对比品牌配置']['columns']
    known_brands = {(r.get('品牌') or '').strip() for r in t_out} - {''}
    raw_d_cols, raw_d_rows = tables.read_table(tables.table_path(data_dir, '对比品牌配置'))
    if '品牌顺序' in raw_d_cols and '品牌' not in raw_d_cols:
        d_base = tables.expand_legacy_brand_order_rows(raw_d_rows)
    else:
        d_base = [{c: (r.get(c) or '').strip() for c in d_schema} for r in raw_d_rows if (r.get('产业') or '').strip()]

    # 若部分产业尚无国家留空默认配置，则按各国配置里各品牌的出现频次与平均顺位派生产业默认序
    has_ind_default = {(r.get('产业') or '').strip() for r in d_base if not (r.get('国家编码') or '').strip() and (r.get('产业') or '').strip()}
    by_ind_scores = defaultdict(lambda: defaultdict(list))
    for r in d_base:
        ind = (r.get('产业') or '').strip()
        cc = (r.get('国家编码') or '').strip()
        br = (r.get('品牌') or '').strip()
        if not cc or not ind or br not in known_brands or tables.is_own_brand(br):
            continue
        rk = tables.parse_number(r.get('排序'))
        by_ind_scores[ind][br].append(int(rk) if rk and rk > 0 else 99)

    ind_defaults = []
    for ind in tables.INDUSTRIES:
        if ind in has_ind_default:
            continue
        scores = by_ind_scores.get(ind, {})
        if not scores:
            continue
        ordered_brands = sorted(
            scores.keys(),
            key=lambda b: (-len(scores[b]), sum(scores[b]) / len(scores[b]), b),
        )
        for rank, br in enumerate(ordered_brands, start=1):
            ind_defaults.append({
                '行ID': '',
                '国家编码': '',
                '产业': ind,
                '排序': str(rank),
                '品牌': br,
                '备注': '产业跨国默认（按各国配置频次与顺位自动汇总）',
            })

    d_all = [r for r in d_base if (r.get('产业') or '').strip() and (r.get('品牌') or '').strip() in known_brands]
    if ind_defaults:
        d_all = ind_defaults + d_all
    ind_rank = {ind: i for i, ind in enumerate(tables.INDUSTRIES)}
    d_all.sort(key=lambda r: (
        0 if not (r.get('国家编码') or '').strip() else 1,
        (r.get('国家编码') or '').strip(),
        ind_rank.get((r.get('产业') or '').strip(), 99),
        int(tables.parse_number(r.get('排序')) or 999),
        (r.get('品牌') or '').strip(),
    ))
    for i, r in enumerate(d_all, start=1):
        r['行ID'] = f'D{i:07d}'
    tables.save_table(data_dir, '对比品牌配置', d_schema, d_all)

    # 5. 国家产业默认呈现 (去掉 默认竞品 列)
    v_schema = tables.TABLES['国家产业默认呈现']['columns']
    _, v_rows = tables.load_table(data_dir, '国家产业默认呈现')
    v_out = [{c: (r.get(c) or '').strip() for c in v_schema} for r in v_rows]
    tables.save_table(data_dir, '国家产业默认呈现', v_schema, v_out)

    # 6. 链接运营表 (15 列单链接，严格校验 http(s) URL)
    _, p_rows = tables.load_table(data_dir, '价格主表')
    l_schema = tables.TABLES['链接运营表']['columns']
    l_out, l_stats = store.sync_links_from_prices(p_rows, [], force_reset_manual=True)
    tables.save_table(data_dir, '链接运营表', l_schema, l_out)

    # 写入后全表 validate 自检
    loaded = {t: tables.load_table(data_dir, t)[1] for t in tables.TABLES}
    cats = validate.build_catalogs(loaded)
    pi = validate.build_price_index(loaded['价格主表'])
    for tbl in ('国家默认平台', '产品树', '大促表', '对比品牌配置', '国家产业默认呈现', '链接运营表'):
        res = validate.validate_rows(
            tbl, [(idx + 2, r) for idx, r in enumerate(loaded[tbl])], cats, [], price_index=pi,
        )
        errs = [x for x in res if x['status'] == 'error']
        if errs:
            raise RuntimeError(f'{tbl} 迁移后校验失败：{errs[:5]}')

    return {
        '国家默认平台': len(c_out),
        '产品树': len(t_out),
        '大促表': len(h_out),
        '对比品牌配置': len(d_all),
        '国家产业默认呈现': len(v_out),
        '链接运营表': l_stats,
    }


if __name__ == '__main__':
    print(migrate())
