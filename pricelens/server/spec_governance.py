"""规格碎片体检与无损治理模块（零表结构改动）：

- 规则持久化在服务端运行目录的 ``spec-governance.json``（与 ``clean-config.json`` 同级），
  完全不修改 11 张业务表的 CSV / MySQL 表头与列结构；
- 基于 6 维全规格 ``(配置1, 配置2, 配置3, 配置4, 网络制式, 材质)`` 扫描同型号下的 3 类高危碎片：
  1. ``time_relay``（时间接力口径漂移）：同一型号两个规格的周次几乎互斥、首尾接力且价位接近
     （典型案例：Apple Watch Ultra 3 在沙特 W23–W30 写了「蓝牙」，W31–W49 留空变成「默认」）；
  2. ``empty_mixed``（空规格与具体规格混存）：既有全空 ``<空>`` 又有具体规格；
  3. ``partial_subset``（残缺子集碎片）：某规格的非空维度是另一规格的严格真子集（如漏填表盘/WiFi/内存）。
- 提供原子无损治理动作（先自动备份，可一键回滚）：
  - ``merge_pairs`` / ``merge_spec``：将源规格行归并至目标规格，并记录归并记忆；
  - ``strip_dim``：清除某型号下漂移维度（如 ``网络制式``），并记录 ``ignoredDims``；
  - ``collapse_all``：将某型号全部规格归一为单标准规格（不拆维度）；
  - ``confirm_independent``：人工确认为合理独立规格，写入白名单不再告警。
"""

import collections
import datetime
import json
import os
import re

SPEC_COLS = ('配置1', '配置2', '配置3', '配置4', '网络制式', '材质')
SPEC_COL_IDX = {c: i for i, c in enumerate(SPEC_COLS)}
GOV_FILENAME = 'spec-governance.json'


def spec_tuple_of(row):
    return tuple((row.get(c) or '').strip() for c in SPEC_COLS)


def normalize_spec_tuple(raw):
    if isinstance(raw, (list, tuple)):
        vals = [str(x or '').strip() for x in raw[:len(SPEC_COLS)]]
        while len(vals) < len(SPEC_COLS):
            vals.append('')
        return tuple(vals)
    return ('', '', '', '', '', '')


def spec_label(spec):
    parts = [x for x in normalize_spec_tuple(spec) if x]
    return ' / '.join(parts) if parts else '<空>'


def model_key_str(industry, brand, model):
    return f"{(industry or '').strip()}|{(brand or '').strip()}|{(model or '').strip()}"


def _week_num(w):
    m = re.match(r'^(\d{4})W?(\d{2})$', str(w or '').strip(), re.I)
    if not m:
        return 0
    return int(m.group(1)) * 100 + int(m.group(2))


def _gov_path(data_dir):
    return os.path.join(data_dir, GOV_FILENAME)


def load_governance(data_dir):
    path = _gov_path(data_dir)
    base = {'mergeRules': [], 'ignoredDims': {}, 'confirmedModels': {}}
    if not os.path.exists(path):
        return base
    try:
        with open(path, 'r', encoding='utf-8') as f:
            doc = json.load(f)
        if not isinstance(doc, dict):
            return base
        return {
            'mergeRules': doc.get('mergeRules') if isinstance(doc.get('mergeRules'), list) else [],
            'ignoredDims': doc.get('ignoredDims') if isinstance(doc.get('ignoredDims'), dict) else {},
            'confirmedModels': doc.get('confirmedModels') if isinstance(doc.get('confirmedModels'), dict) else {},
        }
    except Exception:
        return base


def save_governance(data_dir, doc):
    os.makedirs(data_dir, exist_ok=True)
    path = _gov_path(data_dir)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(doc, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)
    return doc


def _to_float(val):
    if val is None:
        return None
    s = str(val).replace(',', '').strip()
    if not s:
        return None
    try:
        v = float(s)
        return v if v == v else None
    except ValueError:
        return None


def _usd_of(row):
    u = _to_float(row.get('平台成交价(美元)'))
    if u is not None and u > 0:
        return u
    p = _to_float(row.get('平台成交价'))
    fx = _to_float(row.get('汇率(本币/美元)'))
    if p is not None and p > 0 and fx is not None and fx > 0:
        return p / fx
    return None


def _is_strict_subset(sub_spec, sup_spec):
    """sub_spec 至少有 1 个非空维度，且每个非空维度都与 sup_spec 对应列完全一致，同时 sup_spec 还有额外非空维度。"""
    sub_filled = [i for i, v in enumerate(sub_spec) if v]
    sup_filled = [i for i, v in enumerate(sup_spec) if v]
    if not sub_filled or len(sup_filled) <= len(sub_filled):
        return False
    return all(sup_spec[i] == sub_spec[i] for i in sub_filled)


def _weeks_relay(weeks_a, weeks_b):
    """判定两个周集合是否呈时间接力（重叠 <= 1 周且非同一时段并发）。"""
    if not weeks_a or not weeks_b:
        return False
    sa, sb = set(weeks_a), set(weeks_b)
    overlap = len(sa & sb)
    if overlap > 1:
        return False
    min_a, max_a = min(_week_num(w) for w in sa), max(_week_num(w) for w in sa)
    min_b, max_b = min(_week_num(w) for w in sb), max(_week_num(w) for w in sb)
    if min_a == 0 or min_b == 0:
        return False
    return max_a <= min_b or max_b <= min_a or (overlap <= 1 and (max_a <= min_b + 1 or max_b <= min_a + 1))


def scan_spec_fragments(rows, governance=None, cc='', industry='', brand='', q='', include_confirmed=False):
    """扫描价格主表中的 6 维规格碎片，返回按高危程度与行数排序的体检清单。"""
    gov = governance or {'mergeRules': [], 'ignoredDims': {}, 'confirmedModels': {}}
    confirmed_models = gov.get('confirmedModels') or {}
    needle = (q or '').strip().lower()
    cc_f = (cc or '').strip().upper()
    ind_f = (industry or '').strip()
    brand_f = (brand or '').strip().lower()

    # model -> spec -> stats
    by_model = collections.defaultdict(lambda: collections.defaultdict(lambda: {
        'rowCount': 0,
        'weeks': set(),
        'countries': set(),
        'colors': collections.Counter(),
        'usdVals': [],
    }))

    for r in rows or ():
        r_cc = (r.get('国家编码') or '').strip().upper()
        r_ind = (r.get('产业') or '').strip()
        r_brand = (r.get('品牌') or '').strip()
        r_model = (r.get('型号') or '').strip()
        if not r_ind or not r_brand or not r_model:
            continue
        if cc_f and r_cc != cc_f:
            continue
        if ind_f and r_ind != ind_f:
            continue
        if brand_f and r_brand.lower() != brand_f:
            continue
        if needle and needle not in f'{r_cc} {r_ind} {r_brand} {r_model}'.lower():
            continue
        sp = spec_tuple_of(r)
        st = by_model[(r_ind, r_brand, r_model)][sp]
        st['rowCount'] += 1
        wk = (r.get('周') or '').strip()
        if wk:
            st['weeks'].add(wk)
        if r_cc:
            st['countries'].add(r_cc)
        col = (r.get('颜色') or '').strip()
        if col:
            st['colors'][col] += 1
        usd = _usd_of(r)
        if usd is not None:
            st['usdVals'].append(usd)

    items = []
    time_relay_cnt = 0
    empty_mixed_cnt = 0
    partial_subset_cnt = 0

    for (m_ind, m_brand, m_model), spec_map in by_model.items():
        if len(spec_map) < 2:
            continue
        mk = model_key_str(m_ind, m_brand, m_model)
        spec_list = sorted(spec_map.keys(), key=lambda s: (-spec_map[s]['rowCount'], spec_label(s)))
        spec_strs = sorted(spec_label(s) for s in spec_list)

        conf = confirmed_models.get(mk)
        is_confirmed = bool(
            isinstance(conf, dict)
            and sorted(conf.get('specs') or ()) == spec_strs
        )
        if is_confirmed and not include_confirmed:
            continue

        # 组装每条规格摘要
        spec_entries = []
        all_weeks = set()
        for sp in spec_list:
            st = spec_map[sp]
            wks = sorted(st['weeks'], key=_week_num)
            all_weeks.update(wks)
            avg_usd = round(sum(st['usdVals']) / len(st['usdVals']), 1) if st['usdVals'] else None
            spec_entries.append({
                'spec': list(sp),
                'label': spec_label(sp),
                'isEmpty': all(not x for x in sp),
                'rowCount': st['rowCount'],
                'weekStart': wks[0] if wks else '',
                'weekEnd': wks[-1] if wks else '',
                'weekCount': len(wks),
                'weeks': wks,
                'countries': sorted(st['countries']),
                'sampleColors': [c for c, _ in st['colors'].most_common(4)],
                'avgPriceUsd': avg_usd,
            })

        # 识别 3 类高危碎片
        issue_kinds = []
        has_empty = any(e['isEmpty'] for e in spec_entries)
        has_non_empty = any(not e['isEmpty'] for e in spec_entries)
        if has_empty and has_non_empty:
            issue_kinds.append('empty_mixed')

        # 逐对检查时间接力 & 残缺子集
        relay_pairs = []
        subset_pairs = []
        drift_dim_votes = collections.Counter()

        for i in range(len(spec_entries)):
            for j in range(i + 1, len(spec_entries)):
                a, b = spec_entries[i], spec_entries[j]
                sa, sb = tuple(a['spec']), tuple(b['spec'])
                diff_idxs = [k for k in range(len(SPEC_COLS)) if sa[k] != sb[k]]
                # 1) 时间接力（同价带 ±35% 或有共同颜色，且周次互斥/仅重叠1周）
                price_close = (
                    a['avgPriceUsd'] is None
                    or b['avgPriceUsd'] is None
                    or abs(a['avgPriceUsd'] - b['avgPriceUsd']) / max(a['avgPriceUsd'], b['avgPriceUsd'], 1.0) <= 0.35
                )
                color_overlap = bool(set(a['sampleColors']) & set(b['sampleColors']))
                if len(diff_idxs) == 1 and _weeks_relay(a['weeks'], b['weeks']) and (price_close or color_overlap):
                    # 指向较新周次的规格作为归并目标
                    a_max = _week_num(a['weekEnd'])
                    b_max = _week_num(b['weekEnd'])
                    src, dst = (a, b) if a_max < b_max else (b, a)
                    relay_pairs.append({'fromSpec': src['spec'], 'fromLabel': src['label'], 'toSpec': dst['spec'], 'toLabel': dst['label']})
                    drift_dim_votes[SPEC_COLS[diff_idxs[0]]] += 1
                # 2) 残缺子集
                if _is_strict_subset(sa, sb):
                    subset_pairs.append({'fromSpec': a['spec'], 'fromLabel': a['label'], 'toSpec': b['spec'], 'toLabel': b['label']})
                elif _is_strict_subset(sb, sa):
                    subset_pairs.append({'fromSpec': b['spec'], 'fromLabel': b['label'], 'toSpec': a['spec'], 'toLabel': a['label']})

        if relay_pairs:
            issue_kinds.append('time_relay')
        if subset_pairs:
            issue_kinds.append('partial_subset')

        if not issue_kinds:
            continue

        if 'time_relay' in issue_kinds:
            time_relay_cnt += 1
        if 'empty_mixed' in issue_kinds:
            empty_mixed_cnt += 1
        if 'partial_subset' in issue_kinds:
            partial_subset_cnt += 1

        # 推导推荐无损操作
        recommendations = []
        if drift_dim_votes:
            top_dim, _ = drift_dim_votes.most_common(1)[0]
            dim_i = SPEC_COL_IDX[top_dim]
            collapsed = {tuple('' if k == dim_i else e['spec'][k] for k in range(len(SPEC_COLS))) for e in spec_entries}
            if len(collapsed) < len(spec_entries):
                recommendations.append({
                    'action': 'strip_dim',
                    'dim': top_dim,
                    'label': f"去掉漂移维度「{top_dim}」并接通走势（{len(spec_entries)}→{len(collapsed)}）",
                    'targetCount': len(collapsed),
                })

        # 若存在唯一清晰的子集/空规格归并建议，给出 merge_pairs 推荐
        merge_map = {}
        for pair in relay_pairs:
            merge_map[tuple(pair['fromSpec'])] = pair['toSpec']
        # 单一主规格时，把 <空> 并入主规格
        non_empty_entries = [e for e in spec_entries if not e['isEmpty']]
        if has_empty and len(non_empty_entries) == 1:
            empty_e = next(e for e in spec_entries if e['isEmpty'])
            merge_map.setdefault(tuple(empty_e['spec']), non_empty_entries[0]['spec'])
        elif has_empty and non_empty_entries:
            # 若存在某主规格占绝对多数（>= 75% 非空行）且 <空> 行很少（<= 15%），推荐并入主规格
            empty_e = next(e for e in spec_entries if e['isEmpty'])
            tot_non_empty = sum(e['rowCount'] for e in non_empty_entries)
            if non_empty_entries[0]['rowCount'] >= tot_non_empty * 0.75 and empty_e['rowCount'] <= tot_non_empty * 0.25:
                merge_map.setdefault(tuple(empty_e['spec']), non_empty_entries[0]['spec'])
        for pair in subset_pairs:
            fk = tuple(pair['fromSpec'])
            # 只对有唯一明确超集的残缺子集自动建议，避免多超集误并
            candidates = [p['toSpec'] for p in subset_pairs if tuple(p['fromSpec']) == fk]
            if len(candidates) == 1:
                merge_map.setdefault(fk, candidates[0])
        if merge_map:
            pairs_out = [
                {'fromSpec': list(fk), 'fromLabel': spec_label(fk), 'toSpec': list(tv), 'toLabel': spec_label(tv)}
                for fk, tv in merge_map.items()
                if list(fk) != list(tv)
            ]
            if pairs_out:
                recommendations.append({
                    'action': 'merge_pairs',
                    'pairs': pairs_out,
                    'label': f"一键归并 {len(pairs_out)} 处碎片规格",
                })

        # 去掉内部 weeks 全集减少体积，保留起止周次与全局时间轴范围供进度条渲染
        global_min_wk = min(all_weeks, key=_week_num) if all_weeks else ''
        global_max_wk = max(all_weeks, key=_week_num) if all_weeks else ''
        clean_specs = [{k: v for k, v in e.items() if k != 'weeks'} for e in spec_entries]

        severity = (
            (3 if 'time_relay' in issue_kinds else 0)
            + (2 if 'empty_mixed' in issue_kinds else 0)
            + (1 if 'partial_subset' in issue_kinds else 0)
        )
        items.append({
            'modelKey': mk,
            'industry': m_ind,
            'brand': m_brand,
            'model': m_model,
            'specCount': len(clean_specs),
            'totalRows': sum(e['rowCount'] for e in clean_specs),
            'countries': sorted({c for e in clean_specs for c in e['countries']}),
            'weekRange': [global_min_wk, global_max_wk],
            'issueKinds': issue_kinds,
            'severity': severity,
            'confirmed': is_confirmed,
            'specs': clean_specs,
            'recommendations': recommendations,
        })

    items.sort(key=lambda x: (-x['severity'], -x['specCount'], -x['totalRows'], x['industry'], x['brand'], x['model']))
    return {
        'totalModelsScanned': len(by_model),
        'flaggedCount': len(items),
        'summary': {
            'timeRelayCount': time_relay_cnt,
            'emptyMixedCount': empty_mixed_cnt,
            'partialSubsetCount': partial_subset_cnt,
        },
        'rulesCount': len(gov.get('mergeRules') or ()) + len(gov.get('ignoredDims') or ()),
        'confirmedCount': len(confirmed_models),
        'items': items,
    }


def apply_governance_action(store, payload, operator='system', expected_version=None):
    """执行规格碎片无损治理：写回既有业务表单元格（自动备份可回滚）并落盘规则到 spec-governance.json。"""
    action = str((payload or {}).get('action') or '').strip()
    industry = str((payload or {}).get('industry') or '').strip()
    brand = str((payload or {}).get('brand') or '').strip()
    model = str((payload or {}).get('model') or '').strip()
    cc_filter = str((payload or {}).get('cc') or '').strip().upper()
    if not industry or not brand or not model:
        raise ValueError('缺少 industry / brand / model 参数')
    if action not in ('merge_spec', 'merge_pairs', 'strip_dim', 'collapse_all', 'confirm_independent'):
        raise ValueError(f'不支持的治理操作：{action}')

    mk = model_key_str(industry, brand, model)
    now_iso = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()

    with store._publish_lock:
        with store.lock:
            store._check_expected_version_locked(expected_version)
            gov = load_governance(store.data_dir)

            if action == 'confirm_independent':
                # 记录当前全量规格集合，后续扫描不再误报
                rows = store.tables.get('价格主表') or ()
                cur_specs = sorted({
                    spec_label(spec_tuple_of(r))
                    for r in rows
                    if (r.get('产业') or '').strip() == industry
                    and (r.get('品牌') or '').strip() == brand
                    and (r.get('型号') or '').strip() == model
                })
                gov.setdefault('confirmedModels', {})[mk] = {'specs': cur_specs, 'updatedAt': now_iso, 'operator': operator}
                save_governance(store.data_dir, gov)
                return {
                    'ok': True,
                    'action': action,
                    'updatedRows': 0,
                    'tablesVersion': store.tables_version(),
                    'message': f'已将 {brand} {model} 的当前 {len(cur_specs)} 项规格标记为合理独立版本',
                }

            # 构造行级 6 维规格改写函数
            def compute_new_spec(cur_spec):
                if action == 'collapse_all':
                    return ('', '', '', '', '', '')
                if action == 'strip_dim':
                    dim = str(payload.get('dim') or '').strip()
                    if dim not in SPEC_COL_IDX:
                        raise ValueError(f'未知维度：{dim}')
                    di = SPEC_COL_IDX[dim]
                    return tuple('' if k == di else cur_spec[k] for k in range(len(SPEC_COLS)))
                if action == 'merge_spec':
                    src = normalize_spec_tuple(payload.get('fromSpec'))
                    dst = normalize_spec_tuple(payload.get('toSpec'))
                    return dst if cur_spec == src else cur_spec
                if action == 'merge_pairs':
                    pairs = payload.get('pairs') or []
                    if not isinstance(pairs, list) or not pairs:
                        raise ValueError('pairs 必须是非空数组')
                    mp = {normalize_spec_tuple(p.get('fromSpec')): normalize_spec_tuple(p.get('toSpec')) for p in pairs if isinstance(p, dict)}
                    return mp.get(cur_spec, cur_spec)
                return cur_spec

            # 提前校验参数（防止空写）
            if action == 'strip_dim':
                dim = str(payload.get('dim') or '').strip()
                if dim not in SPEC_COL_IDX:
                    raise ValueError(f'未知维度：{dim}')

            target_tables = ['价格主表']
            if getattr(store, 'has_explicit_dash', False) and '看板价格表' in store.tables:
                target_tables.append('看板价格表')

            total_updated = 0
            last_backup = None
            last_pack_err = None
            for tname in target_tables:
                upserts = []
                for r in store.tables.get(tname) or ():
                    if (r.get('产业') or '').strip() != industry:
                        continue
                    if (r.get('品牌') or '').strip() != brand:
                        continue
                    if (r.get('型号') or '').strip() != model:
                        continue
                    if cc_filter and (r.get('国家编码') or '').strip().upper() != cc_filter:
                        continue
                    cur = spec_tuple_of(r)
                    nxt = compute_new_spec(cur)
                    if nxt == cur:
                        continue
                    rid = (r.get('行ID') or '').strip()
                    if not rid:
                        continue
                    patch_row = {'行ID': rid}
                    for k, col in enumerate(SPEC_COLS):
                        if nxt[k] != cur[k]:
                            patch_row[col] = nxt[k]
                    upserts.append((len(upserts) + 1, patch_row))

                if upserts:
                    out = store.apply(
                        tname,
                        upserts,
                        reason=f'规格碎片治理({action})-{brand} {model}-{len(upserts)}行',
                        operator=operator,
                        expected_version=None,
                        patch=True,
                    )
                    total_updated += len(upserts)
                    last_backup = out.get('backupId') or last_backup
                    last_pack_err = out.get('packError') or last_pack_err

            # 记录防复发规则（仅当全国家生效或显式保存记忆时）
            if action == 'strip_dim':
                dim = str(payload.get('dim') or '').strip()
                dims = list(gov.setdefault('ignoredDims', {}).get(mk) or [])
                if dim not in dims:
                    dims.append(dim)
                gov['ignoredDims'][mk] = dims
            elif action == 'collapse_all':
                gov.setdefault('ignoredDims', {})[mk] = list(SPEC_COLS)
            elif action == 'merge_spec':
                src = list(normalize_spec_tuple(payload.get('fromSpec')))
                dst = list(normalize_spec_tuple(payload.get('toSpec')))
                rules = [r for r in gov.setdefault('mergeRules', []) if not (r.get('modelKey') == mk and r.get('fromSpec') == src)]
                rules.append({'modelKey': mk, 'industry': industry, 'brand': brand, 'model': model, 'fromSpec': src, 'toSpec': dst, 'updatedAt': now_iso})
                gov['mergeRules'] = rules
            elif action == 'merge_pairs':
                rules = list(gov.setdefault('mergeRules', []))
                for p in (payload.get('pairs') or ()):
                    if not isinstance(p, dict):
                        continue
                    src = list(normalize_spec_tuple(p.get('fromSpec')))
                    dst = list(normalize_spec_tuple(p.get('toSpec')))
                    if src == dst:
                        continue
                    rules = [r for r in rules if not (r.get('modelKey') == mk and r.get('fromSpec') == src)]
                    rules.append({'modelKey': mk, 'industry': industry, 'brand': brand, 'model': model, 'fromSpec': src, 'toSpec': dst, 'updatedAt': now_iso})
                gov['mergeRules'] = rules
            # 若原先在 confirmedModels 里，清掉旧快照避免过时
            gov.setdefault('confirmedModels', {}).pop(mk, None)
            save_governance(store.data_dir, gov)

            return {
                'ok': True,
                'action': action,
                'updatedRows': total_updated,
                'backupId': last_backup,
                'packError': last_pack_err,
                'tablesVersion': store.tables_version(),
                'message': f'已完成 {brand} {model} 规格归并（更新 {total_updated} 行，已自动备份并写入防复发规则）',
            }
