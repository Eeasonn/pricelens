"""规格碎片体检与无损治理模块（零表结构改动）：

- 规则持久化在服务端运行目录的 ``spec-governance.json``（CSV 模式）或 MySQL ``pl_kv_store``（``spec_governance`` 键），
  完全不修改 业务表的 CSV / MySQL 表头与列结构；
- 基于 五列规格 ``(配置1, 配置2, 配置3, 配置4, 配置5)`` 扫描同型号下的 3 类高危碎片：
  1. ``time_relay``（时间接力口径漂移）：同一型号在同一国家下两个仅差 1 个缺失维度的规格周次几乎互斥、首尾接力且价位接近
     （典型案例：Apple Watch Ultra 3 在沙特 W23–W30 写了「蓝牙」，W31–W49 留空变成「默认」）；
  2. ``empty_mixed``（空规格与具体规格混存）：既有全空 ``<空>`` 又有具体规格；
  3. ``partial_subset``（残缺子集碎片）：某规格的非空维度是另一规格的严格真子集（如漏填表盘/WiFi/内存）。
- 提供原子无损治理动作（先自动备份，单事务原子提交，可一键回滚）：
  - ``merge_pairs`` / ``merge_spec``：将源规格行归并至目标规格，并记录归并记忆；
  - ``strip_dim``：清除某型号下漂移维度（如 ``网络制式``），并记录 ``ignoredDims``；
  - ``collapse_all``：将某型号全部规格归一为单标准规格（不拆维度）；
  - ``confirm_independent``：人工确认为合理独立规格，写入白名单不再告警。
"""

import collections
import copy
import datetime
import json
import math
import os
import re

import pack_builder
import tables as T

SPEC_COLS = ('配置1', '配置2', '配置3', '配置4', '配置5')
MINOR_SPEC_COLS = ('配置2', '配置3')
SPEC_COL_IDX = {c: i for i, c in enumerate(SPEC_COLS)}
_LEGACY_DIM_ALIAS = {'网络制式': '配置2', '材质': '配置3'}
GOV_FILENAME = 'spec-governance.json'

_PRICE_OBS_COLS = (
    '平台成交价', '平台划线价', '是否套装', '采信',
    '版本说明', '分期', '促销权益', '链接', '截图',
)


def spec_tuple_of(row):
    return tuple(T._effective_slot_val(row, c) for c in SPEC_COLS)


def normalize_spec_tuple(raw, industry=''):
    if not isinstance(raw, (list, tuple)):
        return ('',) * len(SPEC_COLS)
    vals = [str(x or '').strip() for x in raw]
    # 历史六元组后两列是网络和材质，不能截成五元组后把网络当颜色。
    v1 = len(vals) == 6
    if not v1 and not industry:
        return tuple((vals + [''] * len(SPEC_COLS))[:len(SPEC_COLS)])
    cols = (*SPEC_COLS[:4], '网络制式', '材质') if v1 else SPEC_COLS
    row = dict(zip(cols, vals))
    row['产业'] = industry
    return spec_tuple_of(T.migrate_config_row(row, legacy_pc=v1))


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


def normalize_governance_doc(doc):
    base = {'mergeRules': [], 'ignoredDims': {}, 'confirmedModels': {}}
    if not isinstance(doc, dict):
        return base
    return {
        'mergeRules': list(doc.get('mergeRules')) if isinstance(doc.get('mergeRules'), list) else [],
        'ignoredDims': dict(doc.get('ignoredDims')) if isinstance(doc.get('ignoredDims'), dict) else {},
        'confirmedModels': dict(doc.get('confirmedModels')) if isinstance(doc.get('confirmedModels'), dict) else {},
    }


def load_governance(data_dir):
    path = _gov_path(data_dir)
    if not path or not os.path.exists(path):
        return normalize_governance_doc(None)
    try:
        with open(path, 'r', encoding='utf-8') as f:
            doc = json.load(f)
        return normalize_governance_doc(doc)
    except Exception:
        return normalize_governance_doc(None)


def save_governance(data_dir, doc):
    norm = normalize_governance_doc(doc)
    os.makedirs(data_dir, exist_ok=True)
    path = _gov_path(data_dir)
    raw = json.dumps(norm, ensure_ascii=False, indent=2).encode('utf-8')
    tmp = T.write_tmp(path, raw)
    try:
        T.replace_file_atomic(tmp, path)
    except BaseException:
        T._unlink_quiet(tmp)
        raise
    return norm


def load_store_governance(store):
    storage = getattr(store, 'storage', None)
    load_fn = getattr(storage, 'load_spec_governance', None)
    if callable(load_fn):
        return normalize_governance_doc(load_fn())
    return load_governance(store.data_dir)


def save_store_governance(store, doc):
    norm = normalize_governance_doc(doc)
    storage = getattr(store, 'storage', None)
    save_fn = getattr(storage, 'save_spec_governance', None)
    if callable(save_fn):
        save_fn(norm)
    else:
        save_governance(store.data_dir, norm)
    if hasattr(store, '_set_spec_governance_cache_locked'):
        store._set_spec_governance_cache_locked(norm)
    return norm


def _to_float(val):
    if val is None:
        return None
    s = str(val).replace(',', '').strip()
    if not s:
        return None
    try:
        v = float(s)
        return v if math.isfinite(v) else None
    except ValueError:
        return None


def _usd_of(row):
    u = _to_float(row.get('平台成交价(美元)'))
    if u is not None and u > 0:
        return u
    p = _to_float(row.get('平台成交价'))
    fx = _to_float(row.get('汇率(本币/美元)'))
    if p is not None and p > 0 and fx is not None and fx > 0:
        q = p / fx
        return q if (math.isfinite(q) and q > 0) else None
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


def _is_price_close(avg_a, avg_b):
    return (
        avg_a is None
        or avg_b is None
        or abs(avg_a - avg_b) / max(avg_a, avg_b, 1.0) <= 0.35
    )


def _transitive_closure_spec_map(mp):
    """对规格映射表求传递闭包（A -> B -> C 扁平化为 A -> C, B -> C），带环检测守卫并移除自映射。"""
    norm_mp = {}
    for k, v in (mp or {}).items():
        sk = normalize_spec_tuple(k)
        sv = normalize_spec_tuple(v)
        if sk != sv:
            norm_mp[sk] = sv
    resolved = {}
    for src in list(norm_mp.keys()):
        cur = norm_mp[src]
        seen = {src}
        while cur in norm_mp and cur not in seen:
            seen.add(cur)
            cur = norm_mp[cur]
        if cur in seen:
            continue
        if cur != src:
            resolved[src] = cur
    return resolved


def _iter_ignored_dim_entries(raw_entries):
    """解析 ignoredDims[mk] 条目，兼容旧格式 ['网络制式'] 与带国家作用域的新格式 [{'dim': '配置3', 'cc': 'SA'}]。"""
    if isinstance(raw_entries, dict):
        dims = raw_entries.get('dims') or ()
        cc_val = str(raw_entries.get('cc') or '').strip().upper()
        for d in dims:
            ds = _LEGACY_DIM_ALIAS.get(str(d or '').strip(), str(d or '').strip())
            if ds in SPEC_COL_IDX:
                yield ds, cc_val
        return
    for ent in (raw_entries or ()):
        if isinstance(ent, str):
            ds = _LEGACY_DIM_ALIAS.get(ent.strip(), ent.strip())
            if ds in SPEC_COL_IDX:
                yield ds, ''
        elif isinstance(ent, dict):
            raw_d = str(ent.get('dim') or '').strip()
            ds = _LEGACY_DIM_ALIAS.get(raw_d, raw_d)
            cc_val = str(ent.get('cc') or '').strip().upper()
            if ds in SPEC_COL_IDX:
                yield ds, cc_val


def _resolve_scoped_governance_for_row(row, gov):
    """解析单行在 (产业|品牌|型号, 国家编码) 作用域下生效的 ignoredDims 下标集与传递闭包后的 mergeRules 映射。"""
    if not isinstance(row, dict) or not isinstance(gov, dict):
        return '', set(), {}
    ignored_all = gov.get('ignoredDims')
    rules_all = gov.get('mergeRules')
    if not ignored_all and not rules_all:
        return '', set(), {}

    ind = (row.get('产业') or '').strip()
    brand = (row.get('品牌') or '').strip()
    model = (row.get('型号') or '').strip()
    if not ind or not brand or not model:
        return '', set(), {}

    mk = model_key_str(ind, brand, model)
    r_cc = (row.get('国家编码') or row.get('国家') or '').strip().upper()

    ignored_idxs = set()
    if isinstance(ignored_all, dict) and mk in ignored_all:
        for dim_name, ent_cc in _iter_ignored_dim_entries(ignored_all.get(mk)):
            if not ent_cc or ent_cc == r_cc:
                if ind == 'PC' and dim_name == '配置2':
                    continue
                ignored_idxs.add(SPEC_COL_IDX[dim_name])

    scoped_map = {}
    if isinstance(rules_all, list) and rules_all:
        global_mp = {}
        cc_mp = {}
        for rule in rules_all:
            if not isinstance(rule, dict) or rule.get('modelKey') != mk:
                continue
            rule_cc = str(rule.get('cc') or '').strip().upper()
            if rule_cc and rule_cc != r_cc:
                continue
            src = normalize_spec_tuple(rule.get('fromSpec'), ind)
            dst = normalize_spec_tuple(rule.get('toSpec'), ind)
            if src == dst:
                continue
            if ind == 'PC' and not dst[1]:
                continue
            if not rule_cc:
                global_mp[src] = dst
            else:
                cc_mp[src] = dst
        if global_mp or cc_mp:
            scoped_map = _transitive_closure_spec_map({**global_mp, **cc_mp})

    return ind, ignored_idxs, scoped_map


def _row_is_governed_target(row, gov):
    """判定某行是否处于当前型号×国家已激活治理规则的落点规格上（兼容 parse_upload → validate/apply 二段流水线）。"""
    ind, ignored_idxs, scoped_map = _resolve_scoped_governance_for_row(row, gov)
    if not ignored_idxs and not scoped_map:
        return False
    cur_spec = spec_tuple_of(row)
    if ind == 'PC' and not cur_spec[1]:
        return False
    if ignored_idxs and all(not cur_spec[i] for i in ignored_idxs):
        return True
    if scoped_map and cur_spec in set(scoped_map.values()):
        return True
    return False


def normalize_row_by_governance(row, gov):
    """按已固化的 spec-governance 规则自动归一新导入/合并的价格行规格（严格遵循国家 cc 作用域与 PC 配置1 非空约束）。"""
    ind, ignored_idxs, scoped_map = _resolve_scoped_governance_for_row(row, gov)
    if not ignored_idxs and not scoped_map:
        return row

    orig_spec = spec_tuple_of(row)
    cur_spec = orig_spec
    if scoped_map:
        cur_spec = scoped_map.get(cur_spec, cur_spec)
    if ignored_idxs:
        stripped = tuple('' if i in ignored_idxs else cur_spec[i] for i in range(len(SPEC_COLS)))
        if not (ind == 'PC' and not stripped[1]):
            cur_spec = stripped
    if scoped_map:
        cur_spec = scoped_map.get(cur_spec, cur_spec)

    if ind == 'PC' and not cur_spec[1]:
        return row
    if cur_spec == orig_spec:
        return row

    out = dict(row)
    for idx_c, col in enumerate(SPEC_COLS):
        out[col] = cur_spec[idx_c]
    return out


def _pick_winning_dashboard_candidate(candidates):
    """复用 pack_builder.pick_dashboard_price_rows 同一裁决优先级在同组看板候选中选出优胜下标。"""
    if not candidates:
        return 0
    fx_fallback = '1'
    for r in candidates:
        fx_v = _to_float((r or {}).get('汇率(本币/美元)'))
        if fx_v is not None and fx_v > 0:
            fx_fallback = str((r.get('汇率(本币/美元)') or '').strip())
            break
    probes = []
    idx_by_probe_id = {}
    for idx, r in enumerate(candidates):
        pid = f'DSP{9000001 + idx:07d}'
        idx_by_probe_id[pid] = idx
        probe = dict(r)
        probe['行ID'] = pid
        if not (probe.get('币种') or '').strip():
            probe['币种'] = 'USD'
        fx_cur = _to_float(probe.get('汇率(本币/美元)'))
        if fx_cur is None or fx_cur <= 0:
            probe['汇率(本币/美元)'] = fx_fallback
        norm_d = T._norm_key_date(probe.get('采集日期'))
        if norm_d:
            probe['采集日期'] = norm_d
        probes.append(probe)
    picked, _ = pack_builder.pick_dashboard_price_rows(
        probes, source_file=f'{T.DASHBOARD_PRICE_TABLE}.csv',
    )
    if picked:
        win_pid = (picked[0].get('行ID') or '').strip()
        if win_pid in idx_by_probe_id:
            return idx_by_probe_id[win_pid]
    return 0


def normalize_batch_by_governance(table, numbered_rows, gov, existing_rows=(), replace=False):
    """批量对导入/写入的 价格主表 或 看板价格表 执行防复发规格改写并消解改写引发的自然键碰撞：
    - 价格主表：改写后与同批前序行或既有表行（非 replace 且非显式行ID自更新）完全同观测（同 16 列自然键 + 同价格/采信签名）时折叠去重；
      若观测值不同（如异价/异链接/异说明）导致 16 列自然键碰撞，自动递增 版本（'2', '3', ...）直至唯一；
    - 看板价格表：改写后同批内撞 12 列 dashboard_unit_key_of 的行按 pick_dashboard_price_rows 优先级收敛（保留最早行号）；
      非 replace 且无显式 行ID 的受治理新行与表内既有行同单元时，优胜者转为原地更新既有 行ID，劣势/重复行直接折叠。
    未命中任何治理规则的普通型号保持原样，不改变既有重复键拦截行为。"""
    rows_list = list(numbered_rows or ())
    if not rows_list or not isinstance(gov, dict) or table not in ('价格主表', T.DASHBOARD_PRICE_TABLE):
        return rows_list
    if not gov.get('ignoredDims') and not gov.get('mergeRules'):
        return rows_list

    staged_items = []
    any_governed = False
    for line, row in rows_list:
        if not isinstance(row, dict):
            staged_items.append((line, row, False))
            continue
        before_sp = spec_tuple_of(row)
        norm_r = normalize_row_by_governance(row, gov)
        after_sp = spec_tuple_of(norm_r)
        governed = (after_sp != before_sp) or _row_is_governed_target(norm_r, gov)
        if governed:
            any_governed = True
        staged_items.append((line, norm_r, governed))

    if not any_governed:
        return [(ln, r) for ln, r, _ in staged_items]

    if table == '价格主表':
        batch_explicit_ids = {
            (r.get('行ID') or '').strip()
            for _, r, _ in staged_items
            if isinstance(r, dict) and (r.get('行ID') or '').strip()
        }
        used_keys = {}
        trusted_gks = set()
        if not replace and existing_rows:
            for er in existing_rows:
                if not isinstance(er, dict):
                    continue
                er_id = (er.get('行ID') or '').strip()
                if er_id and er_id in batch_explicit_ids:
                    continue
                used_keys.setdefault(T.row_key_of('价格主表', er), (er_id, _price_obs_sig(er)))
                if (er.get('采信') or '').strip() == '是':
                    trusted_gks.add(T.candidate_group_key_of(er))

        out = []
        for line, norm_r, governed in staged_items:
            if not isinstance(norm_r, dict):
                out.append((line, norm_r))
                continue
            own_id = (norm_r.get('行ID') or '').strip()
            if not governed:
                rk = T.row_key_of('价格主表', norm_r)
                used_keys.setdefault(rk, (own_id, _price_obs_sig(norm_r)))
                if (norm_r.get('采信') or '').strip() == '是':
                    trusted_gks.add(T.candidate_group_key_of(norm_r))
                out.append((line, norm_r))
                continue

            gk = T.candidate_group_key_of(norm_r)
            if not own_id and (norm_r.get('采信') or '').strip() == '是' and gk in trusted_gks:
                norm_r = {**norm_r, '采信': ''}

            rk = T.row_key_of('价格主表', norm_r)
            sig = _price_obs_sig(norm_r)
            hit = used_keys.get(rk)
            if hit is None or (own_id and hit[0] == own_id):
                used_keys[rk] = (own_id, sig)
                if (norm_r.get('采信') or '').strip() == '是':
                    trusted_gks.add(gk)
                out.append((line, norm_r))
            elif not own_id and hit[1] == sig:
                continue
            else:
                r_bumped = dict(norm_r)
                ver_n = 2
                while True:
                    r_bumped['版本'] = str(ver_n)
                    rk_cand = T.row_key_of('价格主表', r_bumped)
                    cand_hit = used_keys.get(rk_cand)
                    if cand_hit is None or (own_id and cand_hit[0] == own_id):
                        used_keys[rk_cand] = (own_id, sig)
                        if (r_bumped.get('采信') or '').strip() == '是':
                            trusted_gks.add(gk)
                        out.append((line, r_bumped))
                        break
                    if not own_id and cand_hit[1] == sig:
                        break
                    ver_n += 1
        return out

    # table == T.DASHBOARD_PRICE_TABLE
    groups_by_uk = {}
    ordered_slots = []
    for line, norm_r, governed in staged_items:
        if not isinstance(norm_r, dict):
            ordered_slots.append(('raw', (line, norm_r, False)))
            continue
        uk = T.dashboard_unit_key_of(norm_r)
        if not any(uk):
            ordered_slots.append(('raw', (line, norm_r, governed)))
            continue
        if uk not in groups_by_uk:
            groups_by_uk[uk] = []
            ordered_slots.append(('uk', uk))
        groups_by_uk[uk].append((line, norm_r, governed))

    collapsed_items = []
    for kind, val in ordered_slots:
        if kind == 'raw':
            collapsed_items.append(val)
            continue
        grp = groups_by_uk[val]
        if len(grp) >= 2 and any(g for _, _, g in grp):
            win_idx = _pick_winning_dashboard_candidate([r for _, r, _ in grp])
            collapsed_items.append((grp[0][0], grp[win_idx][1], True))
        else:
            collapsed_items.extend(grp)

    if not replace and existing_rows:
        batch_explicit_ids = {
            (r.get('行ID') or '').strip()
            for _, r, _ in collapsed_items
            if isinstance(r, dict) and (r.get('行ID') or '').strip()
        }
        existing_by_uk = {}
        for er in existing_rows:
            if not isinstance(er, dict):
                continue
            er_id = (er.get('行ID') or '').strip()
            if er_id and er_id in batch_explicit_ids:
                continue
            existing_by_uk.setdefault(T.dashboard_unit_key_of(er), er)

        out = []
        for line, norm_r, governed in collapsed_items:
            if not isinstance(norm_r, dict):
                out.append((line, norm_r))
                continue
            own_id = (norm_r.get('行ID') or '').strip()
            uk = T.dashboard_unit_key_of(norm_r)
            if governed and not own_id and uk in existing_by_uk:
                old_er = existing_by_uk[uk]
                old_id = (old_er.get('行ID') or '').strip()
                p_val = _to_float(norm_r.get('平台成交价'))
                if p_val is None or p_val <= 0:
                    out.append((line, {**old_er, **norm_r, '行ID': old_id} if old_id else norm_r))
                else:
                    win_idx = _pick_winning_dashboard_candidate([old_er, norm_r])
                    if win_idx == 1 and old_id:
                        merged_upd = dict(old_er)
                        for k_col, v_col in norm_r.items():
                            if k_col != '行ID':
                                merged_upd[k_col] = v_col
                        merged_upd['行ID'] = old_id
                        out.append((line, merged_upd))
            else:
                out.append((line, norm_r))
        return out

    return [(ln, r) for ln, r, _ in collapsed_items]


def scan_spec_fragments(rows, governance=None, cc='', industry='', brand='', q='', include_confirmed=False):
    """扫描价格主表中的 五列规格碎片，返回按高危程度与行数排序的体检清单。"""
    gov = normalize_governance_doc(governance)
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
        'rawCountries': set(),
        'weeksByCountry': collections.defaultdict(set),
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
        st['rawCountries'].add(r_cc)
        wk = (r.get('周') or '').strip()
        if wk:
            st['weeks'].add(wk)
            if r_cc:
                st['weeksByCountry'][r_cc].add(wk)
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
        is_confirmed = False
        if isinstance(conf, dict) and bool(spec_strs):
            by_cc_conf = conf.get('byCountry') if isinstance(conf.get('byCountry'), dict) else {}
            global_specs = conf.get('globalSpecs') if 'globalSpecs' in conf else (conf.get('specs') if 'byCountry' not in conf else None)
            if global_specs and set(spec_strs).issubset(set(global_specs)):
                is_confirmed = True
            elif cc_f and set(spec_strs).issubset(set(by_cc_conf.get(cc_f) or ())):
                is_confirmed = True
            elif not cc_f and by_cc_conf:
                specs_by_cc = collections.defaultdict(set)
                for sp_k, st_k in spec_map.items():
                    lbl_k = spec_label(sp_k)
                    for c_code in st_k['rawCountries']:
                        specs_by_cc[c_code].add(lbl_k)
                union_confirmed = {
                    s for specs in by_cc_conf.values() for s in (specs or ())
                }
                if specs_by_cc and union_confirmed and all(
                    c_code and (
                        c_specs.issubset(set(by_cc_conf.get(c_code) or ()))
                        or (len(c_specs) == 1 and c_specs.issubset(union_confirmed))
                    )
                    for c_code, c_specs in specs_by_cc.items()
                ):
                    is_confirmed = True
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
                'weeksByCountry': {k: set(v) for k, v in st['weeksByCountry'].items()},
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
                price_close = _is_price_close(a['avgPriceUsd'], b['avgPriceUsd'])
                # 1) 时间接力：仅差 1 列且其中一边为空（缺漏接力，绝不把 46mm vs 42mm 或 蓝牙 vs LTE 误判成漏填接力）、
                #    双边有美金均价时必须同价带（±35%，不允许靠共同颜色绕过大价差）、且存在共同国家并在所有共同国家内均满足周次接力
                if len(diff_idxs) == 1 and price_close:
                    d = diff_idxs[0]
                    if (not sa[d]) or (not sb[d]):
                        common_ccs = set(a['countries']) & set(b['countries'])
                        if common_ccs and all(
                            _weeks_relay(a['weeksByCountry'].get(cc_k), b['weeksByCountry'].get(cc_k))
                            for cc_k in common_ccs
                        ):
                            dim_name = SPEC_COLS[d]
                            if dim_name in MINOR_SPEC_COLS:
                                # 次级配置（网络制式/材质）：指向共同国家中较新周次的口径作为归并目标
                                a_max = max((_week_num(w) for cc_k in common_ccs for w in a['weeksByCountry'].get(cc_k, ())), default=_week_num(a['weekEnd']))
                                b_max = max((_week_num(w) for cc_k in common_ccs for w in b['weeksByCountry'].get(cc_k, ())), default=_week_num(b['weekEnd']))
                                src, dst = (a, b) if a_max < b_max else (b, a)
                            else:
                                # 主配置1..5（容量/尺寸/处理器）：残缺空值始终向非空主配置归并，防止把合法主配置抹空破坏产品树/对标/PC约束
                                src, dst = (a, b) if not sa[d] else (b, a)
                            relay_pairs.append({
                                'fromSpec': src['spec'],
                                'fromLabel': src['label'],
                                'toSpec': dst['spec'],
                                'toLabel': dst['label'],
                            })
                            drift_dim_votes[dim_name] += 1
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

        # 推导推荐无损操作：仅允许对次级配置 MINOR_SPEC_COLS（网络制式、材质）自动推荐 strip_dim，
        # 且必须验证折叠后不会合并同维度两个不同的非空值、不会在任一国家重叠 >1 周、也不会跨价带强并
        recommendations = []
        for cand_dim, _ in drift_dim_votes.most_common():
            # 处理器、手机制式和特殊颜色不能由价格相近推断，保留给运营核对。
            if cand_dim not in MINOR_SPEC_COLS or (cand_dim == '配置2' and m_ind in ('PC', '手机')):
                continue
            dim_i = SPEC_COL_IDX[cand_dim]
            by_collapsed = collections.defaultdict(list)
            for e in spec_entries:
                ck = tuple('' if k == dim_i else e['spec'][k] for k in range(len(SPEC_COLS)))
                by_collapsed[ck].append(e)
            if len(by_collapsed) >= len(spec_entries):
                continue
            safe_to_strip = True
            for grp in by_collapsed.values():
                if len(grp) < 2:
                    continue
                for gi in range(len(grp)):
                    for gj in range(gi + 1, len(grp)):
                        ea, eb = grp[gi], grp[gj]
                        va, vb = ea['spec'][dim_i], eb['spec'][dim_i]
                        if va and vb and va != vb:
                            safe_to_strip = False
                            break
                        if not _is_price_close(ea['avgPriceUsd'], eb['avgPriceUsd']):
                            safe_to_strip = False
                            break
                        shared_ccs = set(ea['countries']) & set(eb['countries'])
                        for cc_k in shared_ccs:
                            wa = ea['weeksByCountry'].get(cc_k) or set()
                            wb = eb['weeksByCountry'].get(cc_k) or set()
                            if len(wa & wb) > 1:
                                safe_to_strip = False
                                break
                        if not safe_to_strip:
                            break
                    if not safe_to_strip:
                        break
                if not safe_to_strip:
                    break
            if safe_to_strip:
                recommendations.append({
                    'action': 'strip_dim',
                    'dim': cand_dim,
                    'label': f"去掉漂移维度「{cand_dim}」并接通走势（{len(spec_entries)}→{len(by_collapsed)}）",
                    'targetCount': len(by_collapsed),
                })
                break

        # 若存在清晰的子集/空规格/接力归并建议，经传递闭包扁平化后给出 merge_pairs 推荐
        merge_map = {}
        relay_targets_by_src = collections.defaultdict(set)
        for pair in relay_pairs:
            relay_targets_by_src[tuple(pair['fromSpec'])].add(tuple(pair['toSpec']))
        for fk, targets in relay_targets_by_src.items():
            if len(targets) == 1:
                tv = next(iter(targets))
                if not (m_ind == 'PC' and not tv[1]):
                    merge_map[fk] = tv
        non_empty_entries = [e for e in spec_entries if not e['isEmpty']]
        if has_empty and len(non_empty_entries) == 1:
            empty_e = next(e for e in spec_entries if e['isEmpty'])
            dst_sp = tuple(non_empty_entries[0]['spec'])
            empty_sp = tuple(empty_e['spec'])
            if merge_map.get(dst_sp) != empty_sp and _is_price_close(empty_e['avgPriceUsd'], non_empty_entries[0]['avgPriceUsd']):
                merge_map.setdefault(empty_sp, dst_sp)
        elif has_empty and non_empty_entries:
            empty_e = next(e for e in spec_entries if e['isEmpty'])
            tot_non_empty = sum(e['rowCount'] for e in non_empty_entries)
            dst_sp = tuple(non_empty_entries[0]['spec'])
            empty_sp = tuple(empty_e['spec'])
            if (
                non_empty_entries[0]['rowCount'] >= tot_non_empty * 0.75
                and empty_e['rowCount'] <= tot_non_empty * 0.25
                and merge_map.get(dst_sp) != empty_sp
                and _is_price_close(empty_e['avgPriceUsd'], non_empty_entries[0]['avgPriceUsd'])
            ):
                merge_map.setdefault(empty_sp, dst_sp)
        for pair in subset_pairs:
            fk = tuple(pair['fromSpec'])
            candidates = [tuple(p['toSpec']) for p in subset_pairs if tuple(p['fromSpec']) == fk]
            if len(candidates) == 1:
                dst_sp = candidates[0]
                if merge_map.get(dst_sp) != fk and not (m_ind == 'PC' and not dst_sp[1]):
                    merge_map.setdefault(fk, dst_sp)

        closed_merge_map = _transitive_closure_spec_map(merge_map)
        if closed_merge_map:
            pairs_out = [
                {'fromSpec': list(fk), 'fromLabel': spec_label(fk), 'toSpec': list(tv), 'toLabel': spec_label(tv)}
                for fk, tv in closed_merge_map.items()
                if list(fk) != list(tv)
                and fk[4] == tv[4]
                and (m_ind not in ('PC', '手机') or fk[1] == tv[1])
                and not (m_ind == 'PC' and not tv[1])
                and not any(fk[k] and tv[k] and fk[k] != tv[k] for k in range(len(SPEC_COLS)))
            ]
            if pairs_out:
                recommendations.append({
                    'action': 'merge_pairs',
                    'pairs': pairs_out,
                    'label': f"一键归并 {len(pairs_out)} 处碎片规格",
                })

        global_min_wk = min(all_weeks, key=_week_num) if all_weeks else ''
        global_max_wk = max(all_weeks, key=_week_num) if all_weeks else ''
        clean_specs = [{k: v for k, v in e.items() if k not in ('weeks', 'weeksByCountry')} for e in spec_entries]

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


def _price_obs_sig(row):
    parts = []
    for c in _PRICE_OBS_COLS:
        raw = (row.get(c) or '').strip()
        if c in ('平台成交价', '平台划线价'):
            num = _to_float(raw)
            parts.append(f'{round(num, 6):g}' if num is not None else raw)
        else:
            parts.append(raw)
    return tuple(parts)


def _validate_target_spec_for_industry(industry, spec_t):
    if industry == 'PC' and not spec_t[1]:
        raise ValueError('PC 产业要求配置2（CPU/GPU 等处理器）非空，不能清空配置2')
    if industry in T.INDUSTRIES and spec_t[3]:
        raise ValueError('配置4 当前为预留槽位，应为空')
    if industry in ('手机', '音频', 'IoT', 'PC') and spec_t[2]:
        raise ValueError(f'{industry} 不支持「配置3」（仅平板支持屏幕工艺、穿戴支持材质）')
    if industry in ('音频', 'IoT') and any(spec_t[:4]):
        raise ValueError(f'{industry} 配置1-4 应全空（特殊颜色可填配置5）')


def _rows_differ(cols, old_rows, new_rows):
    if len(old_rows) != len(new_rows):
        return True
    for a, b in zip(old_rows, new_rows):
        for c in cols:
            if (a.get(c) or '') != (b.get(c) or ''):
                return True
    return False


def _upsert_ignored_dims(gov, mk, dims_to_add, cc_scope):
    ignored_map = gov.setdefault('ignoredDims', {})
    norm_entries = [
        {'dim': dim_name, 'cc': ent_cc}
        for dim_name, ent_cc in _iter_ignored_dim_entries(ignored_map.get(mk))
    ]
    for raw_d in dims_to_add:
        d = _LEGACY_DIM_ALIAS.get(str(raw_d or '').strip(), str(raw_d or '').strip())
        if d not in SPEC_COL_IDX:
            continue
        if not cc_scope:
            norm_entries = [e for e in norm_entries if e['dim'] != d]
            norm_entries.append({'dim': d, 'cc': ''})
        else:
            if not any(e['dim'] == d and e['cc'] in ('', cc_scope) for e in norm_entries):
                norm_entries.append({'dim': d, 'cc': cc_scope})
    ignored_map[mk] = norm_entries


def _upsert_merge_rules(gov, mk, industry, brand, model, new_pairs_mp, cc_scope, now_iso):
    existing = list(gov.setdefault('mergeRules', []))
    kept = []
    scoped_mp = {}
    new_srcs = set(new_pairs_mp.keys())
    for r in existing:
        if not isinstance(r, dict):
            continue
        r_mk = r.get('modelKey')
        r_cc = str(r.get('cc') or '').strip().upper()
        if r_mk == mk and r_cc == cc_scope:
            scoped_mp[normalize_spec_tuple(r.get('fromSpec'), industry)] = normalize_spec_tuple(r.get('toSpec'), industry)
        elif r_mk == mk and not cc_scope and normalize_spec_tuple(r.get('fromSpec'), industry) in new_srcs:
            # 全局规则覆盖同源规格的旧分国规则
            continue
        else:
            kept.append(r)
    scoped_mp.update(new_pairs_mp)
    closed_mp = _transitive_closure_spec_map(scoped_mp)
    for fk, tv in closed_mp.items():
        if fk == tv or (industry == 'PC' and not tv[1]):
            continue
        kept.append({
            'modelKey': mk,
            'cc': cc_scope,
            'industry': industry,
            'brand': brand,
            'model': model,
            'fromSpec': list(fk),
            'toSpec': list(tv),
            'updatedAt': now_iso,
        })
    gov['mergeRules'] = kept


def apply_governance_action(store, payload, operator='system', expected_version=None):
    """执行规格碎片无损治理：单事务原子写回业务表与关联配置表（自动备份可一键回滚），并持久化防复发规则。"""
    import store as store_mod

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
            gov = load_store_governance(store)
            prev_gov = copy.deepcopy(gov)

            if action == 'confirm_independent':
                rows = store.tables.get('价格主表') or ()
                cur_specs = sorted({
                    spec_label(spec_tuple_of(r))
                    for r in rows
                    if (r.get('产业') or '').strip() == industry
                    and (r.get('品牌') or '').strip() == brand
                    and (r.get('型号') or '').strip() == model
                    and (not cc_filter or (r.get('国家编码') or '').strip().upper() == cc_filter)
                })
                prev_conf = (gov.get('confirmedModels') or {}).get(mk)
                conf_entry = dict(prev_conf) if isinstance(prev_conf, dict) else {}
                if cc_filter:
                    if 'specs' in conf_entry and 'byCountry' not in conf_entry and 'globalSpecs' not in conf_entry:
                        conf_entry['globalSpecs'] = list(conf_entry['specs'])
                    conf_entry.pop('specs', None)
                    by_cc = dict(conf_entry.get('byCountry')) if isinstance(conf_entry.get('byCountry'), dict) else {}
                    by_cc[cc_filter] = cur_specs
                    conf_entry['byCountry'] = by_cc
                else:
                    conf_entry['globalSpecs'] = cur_specs
                    conf_entry['specs'] = cur_specs
                conf_entry['updatedAt'] = now_iso
                conf_entry['operator'] = operator
                gov.setdefault('confirmedModels', {})[mk] = conf_entry
                save_store_governance(store, gov)
                return {
                    'ok': True,
                    'action': action,
                    'updatedRows': 0,
                    'tablesVersion': store.tables_version(),
                    'message': f'已将 {brand} {model} 的当前 {len(cur_specs)} 项规格标记为合理独立版本',
                }

            # 1) 参数与产业规格合法性预检 + 构造 五列改写函数
            action_mp = {}
            strip_dim_name = ''
            if action == 'collapse_all':
                if industry == 'PC':
                    raise ValueError('PC 产业要求配置2（处理器）非空，不能清空配置2')
                compute_new_spec = lambda cur_spec: ('', '', '', '', '')
            elif action == 'strip_dim':
                raw_dim = str((payload or {}).get('dim') or '').strip()
                strip_dim_name = _LEGACY_DIM_ALIAS.get(raw_dim, raw_dim)
                if strip_dim_name not in SPEC_COL_IDX:
                    raise ValueError(f'未知维度：{raw_dim}')
                if industry == 'PC' and strip_dim_name == '配置2':
                    raise ValueError('PC 产业要求配置2（处理器）非空，不能清空配置2')
                di = SPEC_COL_IDX[strip_dim_name]
                compute_new_spec = lambda cur_spec, _di=di: tuple('' if k == _di else cur_spec[k] for k in range(len(SPEC_COLS)))
            elif action == 'merge_spec':
                src = normalize_spec_tuple((payload or {}).get('fromSpec'), industry)
                dst = normalize_spec_tuple((payload or {}).get('toSpec'), industry)
                _validate_target_spec_for_industry(industry, dst)
                action_mp = _transitive_closure_spec_map({src: dst})
                compute_new_spec = lambda cur_spec, _mp=action_mp: _mp.get(cur_spec, cur_spec)
            else:  # merge_pairs
                pairs = (payload or {}).get('pairs') or []
                if not isinstance(pairs, list) or not pairs:
                    raise ValueError('pairs 必须是非空数组')
                raw_mp = {}
                for p in pairs:
                    if not isinstance(p, dict):
                        continue
                    s_t = normalize_spec_tuple(p.get('fromSpec'), industry)
                    d_t = normalize_spec_tuple(p.get('toSpec'), industry)
                    _validate_target_spec_for_industry(industry, d_t)
                    raw_mp[s_t] = d_t
                action_mp = _transitive_closure_spec_map(raw_mp)
                for d_t in action_mp.values():
                    _validate_target_spec_for_industry(industry, d_t)
                compute_new_spec = lambda cur_spec, _mp=action_mp: _mp.get(cur_spec, cur_spec)

            # 2) 改写「价格主表」：消解 16 列自然键碰撞（全同观测去重，异价/异采信自动递增版本号）并消解同组多采信冲突
            old_price_rows = list(store.tables.get('价格主表') or ())
            rewrite_flags = []
            next_specs = []
            used_row_keys = {}
            for r in old_price_rows:
                in_scope = (
                    (r.get('产业') or '').strip() == industry
                    and (r.get('品牌') or '').strip() == brand
                    and (r.get('型号') or '').strip() == model
                    and (not cc_filter or (r.get('国家编码') or '').strip().upper() == cc_filter)
                )
                if in_scope:
                    cur_sp = spec_tuple_of(r)
                    nxt_sp = compute_new_spec(cur_sp)
                    if nxt_sp != cur_sp:
                        _validate_target_spec_for_industry(industry, nxt_sp)
                        rewrite_flags.append(True)
                        next_specs.append(nxt_sp)
                        continue
                rewrite_flags.append(False)
                next_specs.append(None)
                used_row_keys.setdefault(T.row_key_of('价格主表', r), r)

            new_price_rows = []
            price_updated_count = 0
            price_changed = False
            for r, should_rewrite, nxt_sp in zip(old_price_rows, rewrite_flags, next_specs):
                if not should_rewrite:
                    new_price_rows.append(r)
                    continue
                price_updated_count += 1
                price_changed = True
                r_new = dict(r)
                for idx_c, col in enumerate(SPEC_COLS):
                    r_new[col] = nxt_sp[idx_c]
                rk = T.row_key_of('价格主表', r_new)
                existing_hit = used_row_keys.get(rk)
                if existing_hit is None:
                    used_row_keys[rk] = r_new
                    new_price_rows.append(r_new)
                elif _price_obs_sig(r_new) == _price_obs_sig(existing_hit):
                    # 完全相同的重复观测，直接折叠不重复落表
                    continue
                else:
                    ver_n = 2
                    while True:
                        r_new['版本'] = str(ver_n)
                        rk_cand = T.row_key_of('价格主表', r_new)
                        cand_hit = used_row_keys.get(rk_cand)
                        if cand_hit is None:
                            used_row_keys[rk_cand] = r_new
                            new_price_rows.append(r_new)
                            break
                        if _price_obs_sig(r_new) == _price_obs_sig(cand_hit):
                            break
                        ver_n += 1

            # 消解合并后同一候选组出现 >= 2 条 采信='是' 的冲突，仅保留最优单条采信
            if price_changed:
                trusted_by_gk = collections.defaultdict(list)
                for idx_r, r in enumerate(new_price_rows):
                    if (
                        (r.get('产业') or '').strip() == industry
                        and (r.get('品牌') or '').strip() == brand
                        and (r.get('型号') or '').strip() == model
                        and (not cc_filter or (r.get('国家编码') or '').strip().upper() == cc_filter)
                        and (r.get('采信') or '').strip() == '是'
                    ):
                        trusted_by_gk[T.candidate_group_key_of(r)].append((idx_r, r))
                for gk, idx_row_pairs in trusted_by_gk.items():
                    if len(idx_row_pairs) < 2:
                        continue
                    t_rows = [pair[1] for pair in idx_row_pairs]
                    winner = store._pick_week_row(t_rows)
                    if winner is None:
                        winner = max(
                            t_rows,
                            key=lambda x: (
                                (x.get('采集日期') or '').strip()[:10],
                                -(store._local_price(x) or float('inf')),
                                -store._row_id_sort_key(x.get('行ID'))[1],
                            ),
                        )
                    winner_rid = (winner.get('行ID') or '').strip()
                    kept_one = False
                    for idx_r, r in idx_row_pairs:
                        rid = (r.get('行ID') or '').strip()
                        if not kept_one and (r is winner or (winner_rid and rid == winner_rid)):
                            kept_one = True
                            continue
                        r_copy = dict(r)
                        r_copy['采信'] = ''
                        new_price_rows[idx_r] = r_copy

            # 3) 同步直维「看板价格表」（direct-maintained 模式）并按唯一看板单元收敛重复键
            is_direct_dash = (
                getattr(store, '_explicit_dash_source', 'from-raw') == 'direct-maintained'
                and T.DASHBOARD_PRICE_TABLE in store.tables
            )
            new_dash_rows = list(store.tables.get(T.DASHBOARD_PRICE_TABLE) or ())
            dash_updated_count = 0
            dash_changed = False
            remapped_manual_locks = None
            if is_direct_dash and new_dash_rows:
                cur_manual_locks = set(store._get_manual_display_locks_locked())
                next_manual_locks = set(cur_manual_locks) if cur_manual_locks else None
                rewritten_dash = []
                for r in new_dash_rows:
                    in_scope = (
                        (r.get('产业') or '').strip() == industry
                        and (r.get('品牌') or '').strip() == brand
                        and (r.get('型号') or '').strip() == model
                        and (not cc_filter or (r.get('国家编码') or '').strip().upper() == cc_filter)
                    )
                    if in_scope:
                        cur_sp = spec_tuple_of(r)
                        nxt_sp = compute_new_spec(cur_sp)
                        if nxt_sp != cur_sp:
                            old_uk_str = '\x1f'.join(T.dashboard_unit_key_of(r))
                            r_new = dict(r)
                            for idx_c, col in enumerate(SPEC_COLS):
                                r_new[col] = nxt_sp[idx_c]
                            if next_manual_locks is not None and old_uk_str in cur_manual_locks:
                                next_manual_locks.discard(old_uk_str)
                                next_manual_locks.add('\x1f'.join(T.dashboard_unit_key_of(r_new)))
                            rewritten_dash.append(r_new)
                            dash_updated_count += 1
                            dash_changed = True
                            continue
                    rewritten_dash.append(r)
                if dash_changed and next_manual_locks is not None and next_manual_locks != cur_manual_locks:
                    remapped_manual_locks = next_manual_locks
                if dash_changed:
                    # 仅对发生碰撞的看板单元或同型号行用 pick_dashboard_price_rows 收敛，保证 uq_unit_key 严格唯一
                    uk_counts = collections.Counter(T.dashboard_unit_key_of(r) for r in rewritten_dash)
                    if any(cnt > 1 for cnt in uk_counts.values()):
                        model_dash = [
                            r for r in rewritten_dash
                            if (r.get('产业') or '').strip() == industry
                            and (r.get('品牌') or '').strip() == brand
                            and (r.get('型号') or '').strip() == model
                        ]
                        folded_model_dash, _ = pack_builder.pick_dashboard_price_rows(
                            model_dash, source_file=f'{T.DASHBOARD_PRICE_TABLE}.csv',
                        )
                        folded_by_uk = {T.dashboard_unit_key_of(r): r for r in folded_model_dash}
                        seen_uks = set()
                        collapsed_dash = []
                        for r in rewritten_dash:
                            uk = T.dashboard_unit_key_of(r)
                            if uk_counts[uk] > 1:
                                if uk in seen_uks:
                                    continue
                                seen_uks.add(uk)
                                collapsed_dash.append(folded_by_uk.get(uk, r))
                            else:
                                seen_uks.add(uk)
                                collapsed_dash.append(r)
                        new_dash_rows = collapsed_dash
                    else:
                        new_dash_rows = rewritten_dash

            # 4) 计算 配置1..5 级联映射并同步关联配置表（产品树 / 对标表 / 国家产业默认呈现 / 链接运营表 / 补采任务）
            surviving_cfg4_in_scope = {
                tuple((r.get(c) or '').strip() for c in T.CONFIG_COLS)
                for r in new_price_rows
                if (r.get('产业') or '').strip() == industry
                and (r.get('品牌') or '').strip() == brand
                and (r.get('型号') or '').strip() == model
                and (not cc_filter or (r.get('国家编码') or '').strip().upper() == cc_filter)
            }
            if is_direct_dash:
                for r in new_dash_rows:
                    if (
                        (r.get('产业') or '').strip() == industry
                        and (r.get('品牌') or '').strip() == brand
                        and (r.get('型号') or '').strip() == model
                        and (not cc_filter or (r.get('国家编码') or '').strip().upper() == cc_filter)
                    ):
                        surviving_cfg4_in_scope.add(tuple((r.get(c) or '').strip() for c in T.CONFIG_COLS))

            n_cfg = len(T.CONFIG_COLS)
            explicit_c4_targets = collections.defaultdict(set)
            for s6, d6 in action_mp.items():
                if s6[:n_cfg] != d6[:n_cfg]:
                    explicit_c4_targets[s6[:n_cfg]].add(d6[:n_cfg])

            def rewrite_cfg4(old_c4):
                if action == 'collapse_all':
                    return ('',) * n_cfg
                if action == 'strip_dim':
                    norm_strip = _LEGACY_DIM_ALIAS.get(strip_dim_name, strip_dim_name)
                    if norm_strip in T.CONFIG_COLS:
                        ci = T.CONFIG_COLS.index(norm_strip)
                        return tuple('' if k == ci else old_c4[k] for k in range(n_cfg))
                    return old_c4
                targets = explicit_c4_targets.get(old_c4)
                if targets and len(targets) == 1 and old_c4 not in surviving_cfg4_in_scope:
                    return next(iter(targets))
                return old_c4

            staged = {}
            if price_changed:
                p_cols = list(store.columns.get('价格主表') or T.TABLES['价格主表']['columns'])
                staged['价格主表'] = (p_cols, new_price_rows)
            if is_direct_dash and dash_changed:
                d_cols = list(store.columns.get(T.DASHBOARD_PRICE_TABLE) or T.DASHBOARD_PRICE_COLUMNS)
                staged[T.DASHBOARD_PRICE_TABLE] = (d_cols, new_dash_rows)

            # 4a) 产品树（仅全国家作用域时级联，自动合并重复自然键）
            if not cc_filter and '产品树' in store.tables:
                old_tree = list(store.tables.get('产品树') or ())
                tree_cols = list(store.columns.get('产品树') or T.TABLES['产品树']['columns'])
                tree_changed = False
                rewritten_tree = []
                for idx_t, r in enumerate(old_tree):
                    if (
                        (r.get('产业') or '').strip() == industry
                        and (r.get('品牌') or '').strip() == brand
                        and (r.get('型号') or '').strip() == model
                    ):
                        old_c4 = tuple((r.get(c) or '').strip() for c in T.CONFIG_COLS)
                        new_c4 = rewrite_cfg4(old_c4)
                        if new_c4 != old_c4:
                            r_new = dict(r)
                            for k, col in enumerate(T.CONFIG_COLS):
                                r_new[col] = new_c4[k]
                            rewritten_tree.append((True, r_new))
                            tree_changed = True
                            continue
                    rewritten_tree.append((False, r))
                if tree_changed:
                    # 未改写的目标行优先保留原行ID与元数据，被改写撞键的源行补齐缺失元数据后折叠
                    by_tk = {}
                    for was_mod, r in rewritten_tree:
                        if not was_mod:
                            by_tk.setdefault(T.row_key_of('产品树', r), dict(r))
                    dedup_tree = []
                    emitted_tks = set()
                    for was_mod, r in rewritten_tree:
                        tk = T.row_key_of('产品树', r)
                        if tk in emitted_tks:
                            keeper = by_tk[tk]
                            for mcol in ('系列', '传播名', '上一代产品'):
                                if not (keeper.get(mcol) or '').strip() and (r.get(mcol) or '').strip():
                                    keeper[mcol] = (r.get(mcol) or '').strip()
                            continue
                        emitted_tks.add(tk)
                        if tk in by_tk and was_mod and by_tk[tk].get('行ID') != r.get('行ID'):
                            keeper = by_tk[tk]
                            for mcol in ('系列', '传播名', '上一代产品'):
                                if not (keeper.get(mcol) or '').strip() and (r.get(mcol) or '').strip():
                                    keeper[mcol] = (r.get(mcol) or '').strip()
                            dedup_tree.append(keeper)
                        else:
                            keeper = by_tk.setdefault(tk, dict(r))
                            dedup_tree.append(keeper)
                    if _rows_differ(tree_cols, old_tree, dedup_tree):
                        staged['产品树'] = (tree_cols, dedup_tree)

            # 构建 (品牌, 型号) -> {产业} 索引供无产业列的对标表安全消歧
            known_inds_by_bm = collections.defaultdict(set)
            for src_tbl_rows in (store.tables.get('产品树') or (), old_price_rows, new_dash_rows):
                for r in src_tbl_rows:
                    b_v = (r.get('品牌') or '').strip()
                    m_v = (r.get('型号') or '').strip()
                    i_v = (r.get('产业') or '').strip()
                    if b_v and m_v and i_v:
                        known_inds_by_bm[(b_v, m_v)].add(i_v)

            def _bm_belongs_to_industry(b_v, m_v, partner_b, partner_m):
                if b_v != brand or m_v != model:
                    return False
                inds = known_inds_by_bm.get((b_v, m_v)) or set()
                if len(inds) <= 1:
                    return (not inds) or (industry in inds)
                p_inds = known_inds_by_bm.get((partner_b, partner_m)) or set()
                return industry in inds and (not p_inds or industry in p_inds)

            # 4b) 对标表（全国家或按 cc_filter 国家作用域同步 主配置1..5 / 竞品配置1..5 并去重自然键）
            if '对标表' in store.tables:
                old_bench = list(store.tables.get('对标表') or ())
                bench_cols = list(store.columns.get('对标表') or T.TABLES['对标表']['columns'])
                bench_changed = False
                rewritten_bench = []
                for r in old_bench:
                    r_cc = (r.get('国家') or '').strip().upper()
                    if cc_filter and r_cc != cc_filter:
                        rewritten_bench.append(r)
                        continue
                    mb = (r.get('主品牌') or '').strip()
                    mm = (r.get('主型号') or '').strip()
                    cb = (r.get('竞品品牌') or '').strip()
                    cm = (r.get('竞品型号') or '').strip()
                    r_mod = None
                    if _bm_belongs_to_industry(mb, mm, cb, cm):
                        old_mc4 = tuple((r.get(f'主配置{k}') or '').strip() for k in range(1, n_cfg + 1))
                        new_mc4 = rewrite_cfg4(old_mc4)
                        if new_mc4 != old_mc4:
                            r_mod = dict(r)
                            for k in range(1, n_cfg + 1):
                                r_mod[f'主配置{k}'] = new_mc4[k - 1]
                    if _bm_belongs_to_industry(cb, cm, mb, mm):
                        base_r = r_mod or r
                        old_cc4 = tuple((base_r.get(f'竞品配置{k}') or '').strip() for k in range(1, n_cfg + 1))
                        new_cc4 = rewrite_cfg4(old_cc4)
                        if new_cc4 != old_cc4:
                            r_mod = dict(base_r)
                            for k in range(1, n_cfg + 1):
                                r_mod[f'竞品配置{k}'] = new_cc4[k - 1]
                    if r_mod is not None:
                        bench_changed = True
                        rewritten_bench.append(r_mod)
                    else:
                        rewritten_bench.append(r)
                if bench_changed:
                    seen_bks = set()
                    dedup_bench = []
                    for r in rewritten_bench:
                        bk = T.row_key_of('对标表', r)
                        if bk in seen_bks:
                            continue
                        seen_bks.add(bk)
                        dedup_bench.append(r)
                    if _rows_differ(bench_cols, old_bench, dedup_bench):
                        staged['对标表'] = (bench_cols, dedup_bench)

            # 4c) 国家产业默认呈现（全国家或按 cc_filter 国家作用域同步 主配置1..5 并去重自然键）
            if '国家产业默认呈现' in store.tables:
                old_pres = list(store.tables.get('国家产业默认呈现') or ())
                pres_cols = list(store.columns.get('国家产业默认呈现') or T.TABLES['国家产业默认呈现']['columns'])
                pres_changed = False
                rewritten_pres = []
                for r in old_pres:
                    r_cc = (r.get('国家编码') or '').strip().upper()
                    if cc_filter and r_cc != cc_filter:
                        rewritten_pres.append(r)
                        continue
                    if (
                        (r.get('产业') or '').strip() == industry
                        and (r.get('主品牌') or '').strip() == brand
                        and (r.get('主型号') or '').strip() == model
                    ):
                        old_mc4 = tuple((r.get(f'主配置{k}') or '').strip() for k in range(1, n_cfg + 1))
                        new_mc4 = rewrite_cfg4(old_mc4)
                        if new_mc4 != old_mc4:
                            r_new = dict(r)
                            for k in range(1, n_cfg + 1):
                                r_new[f'主配置{k}'] = new_mc4[k - 1]
                            rewritten_pres.append(r_new)
                            pres_changed = True
                            continue
                    rewritten_pres.append(r)
                if pres_changed:
                    seen_pks = set()
                    dedup_pres = []
                    for r in rewritten_pres:
                        pk = T.row_key_of('国家产业默认呈现', r)
                        if pk in seen_pks:
                            continue
                        seen_pks.add(pk)
                        dedup_pres.append(r)
                    if _rows_differ(pres_cols, old_pres, dedup_pres):
                        staged['国家产业默认呈现'] = (pres_cols, dedup_pres)

            # 4d) 独立清单只随明确的规格调整改键，不从历史价格重建采集清单。
            if '链接运营表' in store.tables:
                old_links = list(store.tables.get('链接运营表') or ())
                link_cols = list(T.TABLES['链接运营表']['columns'])
                rewritten_links = []
                for r in old_links:
                    r_cc = (r.get('国家') or '').strip().upper()
                    r_ind = (r.get('产业') or '').strip()
                    if (
                        (not cc_filter or r_cc == cc_filter)
                        and (not r_ind or r_ind == industry)
                        and (r.get('品牌') or '').strip() == brand
                        and (r.get('型号') or '').strip() == model
                    ):
                        cur_sp = spec_tuple_of(r)
                        nxt_sp = compute_new_spec(cur_sp)
                        if nxt_sp != cur_sp:
                            r_new = dict(r)
                            for idx_c, col in enumerate(SPEC_COLS):
                                r_new[col] = nxt_sp[idx_c]
                            rewritten_links.append(r_new)
                            continue
                    rewritten_links.append(r)
                independent = store.independent_links
                link_by_key = {}
                link_order = []
                for r in rewritten_links:
                    lk = T.row_key_of('链接运营表', r)
                    if lk not in link_by_key:
                        link_by_key[lk] = r
                        link_order.append(lk)
                    else:
                        link_by_key[lk] = T.preferred_merged_link(link_by_key[lk], r, independent=independent)
                dedup_links = [link_by_key[lk] for lk in link_order]
                synced_links = dedup_links
                if not independent:
                    link_src = list(new_price_rows) + list(new_dash_rows) if is_direct_dash else new_price_rows
                    synced_links, _ = store_mod.sync_links_from_prices(link_src, dedup_links, force_reset_manual=False)
                if _rows_differ(link_cols, old_links, synced_links):
                    staged['链接运营表'] = (link_cols, synced_links)

            # 4e) 补采任务（五列规格改写 + 去重自然键）
            if '补采任务' in store.tables:
                old_tasks = list(store.tables.get('补采任务') or ())
                task_cols = list(store.columns.get('补采任务') or T.TABLES['补采任务']['columns'])
                tasks_changed = False
                rewritten_tasks = []
                for r in old_tasks:
                    r_cc = (r.get('国家编码') or '').strip().upper()
                    if (
                        (not cc_filter or r_cc == cc_filter)
                        and (r.get('产业') or '').strip() == industry
                        and (r.get('品牌') or '').strip() == brand
                        and (r.get('型号') or '').strip() == model
                    ):
                        cur_sp = spec_tuple_of(r)
                        nxt_sp = compute_new_spec(cur_sp)
                        if nxt_sp != cur_sp:
                            r_new = dict(r)
                            for idx_c, col in enumerate(SPEC_COLS):
                                r_new[col] = nxt_sp[idx_c]
                            rewritten_tasks.append(r_new)
                            tasks_changed = True
                            continue
                    rewritten_tasks.append(r)
                if tasks_changed:
                    seen_rks = set()
                    dedup_tasks = []
                    for r in rewritten_tasks:
                        rk = T.row_key_of('补采任务', r)
                        if rk in seen_rks:
                            continue
                        seen_rks.add(rk)
                        dedup_tasks.append(r)
                    if _rows_differ(task_cols, old_tasks, dedup_tasks):
                        staged['补采任务'] = (task_cols, dedup_tasks)

            # 5) 单次写前备份 + 单次原子 _commit + 内存看板折叠同步 + 重打包
            total_updated = price_updated_count + (dash_updated_count if is_direct_dash else 0)
            backup_id = None
            if staged:
                touched = list(staged.keys())
                row_counts = {t: len(store.tables.get(t, [])) for t in touched}
                reason_str = f'规格碎片治理({action})-{brand} {model}-{total_updated}行'
                try:
                    backup_id = store.storage.create_backup(
                        touched, store.tables, reason_str, operator,
                        row_counts=row_counts,
                        extra_meta={
                            'specGovernance': prev_gov,
                            'manualDisplayLocks': sorted(store._get_manual_display_locks_locked()),
                        },
                    )
                except TypeError:
                    backup_id = store.storage.create_backup(
                        touched, store.tables, reason_str, operator, row_counts=row_counts,
                    )
                store._commit(staged)
                if remapped_manual_locks is not None:
                    store._save_manual_display_locks_locked(remapped_manual_locks)
                for tname, payload_t in staged.items():
                    store.columns[tname] = list(payload_t[0])
                    store.tables[tname] = payload_t[1]
                folded_dash = None
                if not is_direct_dash:
                    # from-raw 模式：同步重折内存中的看板价格表，防止后续 commit_raw_to_display(mode='upsert') 复活治理前旧规格幽灵碎片
                    folded_dash, _ = pack_builder.pick_dashboard_price_rows(store.tables.get('价格主表') or [])
                    store.tables[T.DASHBOARD_PRICE_TABLE] = folded_dash
                    store._prune_load_state_locked(set(staged.keys()) | {T.DASHBOARD_PRICE_TABLE})
                else:
                    store._prune_load_state_locked(staged.keys())
                store._refresh_versions_locked(folded_dash_rows=folded_dash)
                store._repack()
                if is_direct_dash:
                    store._sync_live_dashboard_locked(
                        operator=operator, allow_empty=True, touched_tables=set(staged.keys()),
                    )

            # 6) 持久化防复发规则（带 cc 作用域，同步支持 CSV spec-governance.json 与 MySQL pl_kv_store）
            if action == 'strip_dim':
                _upsert_ignored_dims(gov, mk, [strip_dim_name], cc_filter)
            elif action == 'collapse_all':
                _upsert_ignored_dims(gov, mk, list(SPEC_COLS), cc_filter)
            elif action in ('merge_spec', 'merge_pairs'):
                _upsert_merge_rules(gov, mk, industry, brand, model, action_mp, cc_filter, now_iso)
            conf_map = gov.setdefault('confirmedModels', {})
            if not cc_filter:
                conf_map.pop(mk, None)
            elif mk in conf_map and isinstance(conf_map[mk], dict):
                ent_c = dict(conf_map[mk])
                ent_c.pop('globalSpecs', None)
                ent_c.pop('specs', None)
                by_cc_m = dict(ent_c.get('byCountry')) if isinstance(ent_c.get('byCountry'), dict) else {}
                by_cc_m.pop(cc_filter, None)
                if by_cc_m:
                    ent_c['byCountry'] = by_cc_m
                    conf_map[mk] = ent_c
                else:
                    conf_map.pop(mk, None)
            save_store_governance(store, gov)

            pack_err = store._pack_error('规格治理已写入，但数据包生成失败（请查看服务器日志）') if staged else None
            return {
                'ok': True,
                'action': action,
                'updatedRows': total_updated,
                'backupId': backup_id,
                'packError': pack_err,
                'tablesVersion': store.tables_version(),
                'message': f'已完成 {brand} {model} 规格归并（更新 {total_updated} 行，已自动备份并写入防复发规则）',
            }
