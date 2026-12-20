"""产品树分类与型号治理模块（L1 系列归一 + L2 型号去重与跨 7 表原子级联清洗）。

能力范围：
1. L1 系列体检（基于「产品树」）：
   - ``cross_brand_series``：系列名误落为同产业其他已知品牌名（如 OPPO 下出现 Realme 系列）；
   - ``duplicate_series``：同产业×品牌下因品牌前缀 /「系列」后缀 / 大小写 /「数字系列」或父子系列包含造成的重复系列
     （如 OPPO A vs A 系列、HONOR Pad X vs X 系列、iPad vs iPad 数字系列、Redmi[全为 Watch] vs Redmi Watch）；
   - ``model_leaked_series``：单型号泄露为系列名（且可归入同品牌家族系列，或 >=2 个同代单型号系列共享代际词干，
     自动排除 Apple iPhone 数字代际系列），以及父系列中混入应归属更细子系列的个别型号（如 Magic V5 留在 Magic系列）。
2. L2 型号分裂体检（同产业×品牌，覆盖「产品树」+「看板价格表」）：
   - ``exact_alias``（high）：小写化并去除空白/非加号标点/品牌前缀后完全一致；
   - ``suffix_variant``（high / review）：剥离独立词元 ``4G/5G/LTE/WiFi/NFC/Fold`` 或前置 ``Mesh `` 后一致；
   - ``similar_name``（review）：词序重排或 SequenceMatcher >= 0.88，排除纯代际数字切换与已知档位词差异。
3. 跨 7 表原子治理（单次写前备份 + 单事务原子提交 + 看板同步发布）：
   - ``merge_series``：同品牌改系列；跨品牌时同时跨 7 表级联更名品牌并更新系列；支持 ``onlyModels`` 精准迁移；
   - ``merge_models``：将 ``(产业, 品牌, sourceModel)`` 跨 7 表级联归并至 ``(产业, targetBrand, targetModel)``
     （涵盖 产品树[含 上一代产品 引用与去重]、价格主表[含 16 列自然键与多采信消解]、看板价格表[含 12 列唯一键收敛]、
     对标表[主/竞品双侧更名与自对标/重复对清理]、国家产业默认呈现[去重]、链接运营表[人工优先去重]、销量表[撞键销量求和去重]）；
   - ``batch``：在单次写前备份、单次原子提交与单次重打包/发布内顺序执行多条治理动作。
"""

import collections
import difflib
import hashlib
import re
import statistics

import pack_builder
import spec_governance
from spec_governance import _rows_differ, _to_float, _usd_of, _week_num
import tables as T


CASCADE_TABLES = (
    '产品树',
    '价格主表',
    T.DASHBOARD_PRICE_TABLE,
    '对标表',
    '国家产业默认呈现',
    '链接运营表',
    '销量表',
    '补采任务',
)

_IPHONE_GEN_RE = re.compile(r'^iphone\s*\d+$', re.I)
_SUFFIX_VARIANT_TOKEN_RE = re.compile(r'\b(?:4g|5g|lte|wi-?fi|nfc|fold)\b', re.I)
_MESH_PREFIX_RE = re.compile(r'^mesh\s+', re.I)
_FOLD_TOKEN_RE = re.compile(r'\bfold\b', re.I)
_NUM_SERIES_RE = re.compile(r'\s*数字系列\s*$')
_SERIES_SUFFIX_RE = re.compile(r'\s*系列\s*$')
_PAREN_SERIES_RE = re.compile(r'[（(]\s*([A-Za-z0-9/\s]+?)\s*系列\s*[）)]')
_LETTER_DIGIT_PREFIX_RE = re.compile(r'^([A-Za-z]{1,4})\d')
_GEN_STEM_RE = re.compile(r'^([A-Za-z][A-Za-z0-9\s\-]*?)(?:\s*[-_]?\s*)(\d+[A-Za-z]?(?:\s+.*)?)$')

_SIMILAR_TIER_WORDS = frozenset({
    'pro', 'max', 'ultra', 'lite', 'fe', 'mini', 'se', 'air', 'neo', 'plus', 'classic',
    'active', 'music', 'anc', 'kids', 'slim', 'oled', 'edge', 'fusion', 'curve', 'flip',
    'core', 'live', 'buds', 'beam', 'clip', 'fit', 'open', 'gt', 'runner', 'smart', 'uc',
    'turbo', 'play', 'style', 'youth', 'pocket', 'compact', 'power', 'note', 'pad', 'watch',
    'band', 'ring', 'tab', 'studio', 'standard', 'premium', 'essential', 'ace', 'prime',
    'speed', 'racing', 'edition', 'special', 'gaming', 'creator', 'business', 'duo', 'new',
    'retina', 'xdr', 'round', 'square',
})

_BRAND_SUB_KEYWORDS = ('pad', 'watch', 'tab', 'phone', 'buds', 'band')


def _stable_id(prefix, *parts):
    raw = '|'.join(str(p or '') for p in parts).encode('utf-8')
    return f'{prefix}-{hashlib.sha1(raw).hexdigest()[:12]}'


def _clean_alnum(text):
    return re.sub(r'[^a-z0-9\u4e00-\u9fff]+', '', str(text or '').lower())


def _clean_alnum_keep_plus(text):
    return re.sub(r'[^a-z0-9+\u4e00-\u9fff]+', '', str(text or '').lower())


def _strip_brand_prefix(text, brand, include_sub_kw=False):
    """剥离前置品牌名（如 OPPO / vivo / HONOR / HONOR Pad / Xiaomi / TP-Link / Cudy），返回 (stripped, had_prefix)。"""
    s = str(text or '').strip()
    b = str(brand or '').strip()
    if not s or not b:
        return s, False
    # 兼容连字符/空格写法（如 TP-LINK vs TP-Link / TPLink）
    parts = [re.escape(p) for p in re.split(r'[\s\-_]+', b) if p]
    if not parts:
        return s, False
    b_pat = r'[\s\-_]*'.join(parts)
    if include_sub_kw:
        kw_alt = '|'.join(_BRAND_SUB_KEYWORDS)
        m = re.match(rf'^{b_pat}(?:\s+(?:{kw_alt}))?\s+(.+)$', s, re.I)
    else:
        m = re.match(rf'^{b_pat}[\s\-_]+(.+)$', s, re.I)
    if m and m.group(1).strip():
        return m.group(1).strip(), True
    return s, False


def _norm_series_key(series, brand):
    """系列归一键：剥离品牌前缀（含品牌+品类词如 HONOR Pad）、尾部「系列」、空白与连字符并转小写。"""
    stripped, had_brand = _strip_brand_prefix(series, brand, include_sub_kw=True)
    no_suffix = _SERIES_SUFFIX_RE.sub('', stripped).strip()
    key = re.sub(r'[\s\-_]+', '', no_suffix.lower())
    return key, had_brand, bool(_SERIES_SUFFIX_RE.search(stripped))


def _norm_series_words(series, brand):
    """保留词边界的系列词干（剥离品牌前缀与尾部「数字系列」「系列」）。"""
    stripped, _ = _strip_brand_prefix(series, brand, include_sub_kw=True)
    is_num = bool(_NUM_SERIES_RE.search(stripped))
    base = _NUM_SERIES_RE.sub('', stripped).strip()
    base = _SERIES_SUFFIX_RE.sub('', base).strip()
    words = re.sub(r'\s+', ' ', base).strip().lower()
    return words, is_num


def _model_starts_with_stem(model, stem, require_digit_after=False):
    """判断型号名是否归属于指定系列词干（严格校验词/数字边界，防止半词误匹配）。"""
    if not stem:
        return False
    m = re.sub(r'\s+', ' ', str(model or '').strip().lower())
    if not m:
        return False
    if m == stem:
        return not require_digit_after
    if not m.startswith(stem):
        return False
    rest = m[len(stem):]
    if not rest:
        return not require_digit_after
    if require_digit_after:
        rest_trim = rest.lstrip(' -_/')
        return bool(rest_trim) and rest_trim[0].isdigit()
    if rest[0] in ' -_/':
        return True
    if rest[0].isdigit():
        return True
    return False


def _pick_canonical_series(series_names, smap, row_counts, brand):
    """在等价重复系列中选出最规范的目标系列：优先无品牌前缀 > 带「系列」后缀 > 型号数多 > 行数多。"""
    def _rank(s):
        _, had_brand, has_suffix = _norm_series_key(s, brand)
        is_num_series = bool(_NUM_SERIES_RE.search(s.strip()))
        return (
            1 if not had_brand else 0,
            1 if (has_suffix or is_num_series) else 0,
            len(smap.get(s) or ()),
            row_counts.get(s, 0),
            s,
        )
    return max(series_names, key=_rank)


def _extract_sibling_code_prefixes(series, models):
    """提取适合匹配字母+数字编码型号（如 AX3S / H153 / B530-936 / EG8010H）的前缀集合。"""
    prefixes = set()
    # 1) 显式写在系列名括号里的编码族，如「5G CPE (H 系列)」「4G/5G 移动路由 (B/E 系列)」
    for m in _PAREN_SERIES_RE.finditer(series or ''):
        for tok in re.split(r'[/、,\s]+', m.group(1)):
            t = tok.strip().upper()
            if re.fullmatch(r'[A-Z]{1,4}', t):
                prefixes.add(t)
    # 2) 系列名里的典型字母编码（如「WiFi AX 系列」「WiFi BE 系列」-> AX / BE）
    m_code = re.search(r'\b([A-Z]{2,4})\s*系列\s*$', series or '')
    if m_code:
        prefixes.add(m_code.group(1).upper())
    # 3) 系列下已有型号共用的字母+数字编码前缀（至少 2 款型号共享同一前缀）
    counts = collections.Counter()
    for mod in models or ():
        pm = _LETTER_DIGIT_PREFIX_RE.match(str(mod or '').strip())
        if pm:
            counts[pm.group(1).upper()] += 1
    for pref, cnt in counts.items():
        if cnt >= 2:
            prefixes.add(pref)
    return prefixes


def _extract_generation_stem(series_name):
    """从单型号系列名中提取代际词干（如 'Watch Series 10' -> 'Watch Series', 'C55' -> 'C', 'GM 26 Pro' -> 'GM'）。"""
    s = str(series_name or '').strip()
    if not s or _IPHONE_GEN_RE.match(s):
        return ''
    # 排除本身带「系列」字样的正规系列
    if _SERIES_SUFFIX_RE.search(s):
        return ''
    m = _GEN_STEM_RE.match(s)
    if not m:
        return ''
    stem = re.sub(r'\s+', ' ', m.group(1).strip(' -_'))
    rest = m.group(2).strip()
    if not stem or not rest or not rest[0].isdigit():
        return ''
    return stem


def _norm_model_exact(model, brand):
    stripped, _ = _strip_brand_prefix(model, brand, include_sub_kw=False)
    return _clean_alnum_keep_plus(stripped)


def _norm_model_suffix(model, brand):
    """剥离 4G/5G/LTE/WiFi/NFC/Fold 词元或前置 Mesh 后的型号归一键。"""
    stripped, _ = _strip_brand_prefix(model, brand, include_sub_kw=False)
    s = stripped.lower().strip()
    has_mesh = bool(_MESH_PREFIX_RE.match(s))
    has_fold = bool(_FOLD_TOKEN_RE.search(s))
    s = _MESH_PREFIX_RE.sub('', s)
    s = _SUFFIX_VARIANT_TOKEN_RE.sub(' ', s)
    return _clean_alnum_keep_plus(s), has_mesh, has_fold


def _tokenize_model(text):
    return re.findall(r'[a-z]+|\d+(?:\.\d+)?|\+', str(text or '').lower())


def _check_similar_model_pair(a, b):
    """判断两个型号是否为可疑近名（词序重排、小数精度、缺代际数字后缀、拼写笔误），排除代际数字变更与档位词差异。"""
    al, bl = str(a or '').lower().strip(), str(b or '').lower().strip()
    if not al or not bl or al == bl:
        return False, ''
    ta, tb = _tokenize_model(al), _tokenize_model(bl)
    if ta and sorted(ta) == sorted(tb) and ta != tb:
        return True, '词序颠倒（词元完全相同）'

    ratio = difflib.SequenceMatcher(None, al, bl).ratio()
    if ratio < 0.88:
        return False, ''
    if ('+' in al) != ('+' in bl):
        return False, ''

    ca, cb = collections.Counter(ta), collections.Counter(tb)
    only_a = list((ca - cb).elements())
    only_b = list((cb - ca).elements())
    diff_tokens = set(only_a) | set(only_b)
    if any(t in _SIMILAR_TIER_WORDS for t in diff_tokens):
        return False, ''

    nums_a = [t for t in ta if re.match(r'^\d+(?:\.\d+)?$', t)]
    nums_b = [t for t in tb if re.match(r'^\d+(?:\.\d+)?$', t)]
    if nums_a != nums_b:
        if len(nums_a) == len(nums_b):
            diffs = [(x, y) for x, y in zip(nums_a, nums_b) if x != y]
            if len(diffs) == 1:
                x, y = diffs[0]
                if ('.' in x) != ('.' in y) and x.split('.')[0] == y.split('.')[0]:
                    return True, f'高度相似（相似度 {ratio:.0%}，尺寸小数写法差异）'
            return False, ''
        shorter, longer = (ta, tb) if len(ta) < len(tb) else (tb, ta)
        extra = only_a if len(ta) > len(tb) else only_b
        if len(extra) == 1 and re.fullmatch(r'\d{1,2}', extra[0]) and longer[:-1] == shorter:
            return True, f'高度相似（相似度 {ratio:.0%}，疑缺代际数字后缀）'
        return False, ''

    alpha_a = [t for t in only_a if not re.match(r'^\d', t)]
    alpha_b = [t for t in only_b if not re.match(r'^\d', t)]
    if alpha_a or alpha_b:
        if all(len(t) <= 2 for t in (alpha_a + alpha_b)):
            return False, ''
        if len(alpha_a) == 1 and len(alpha_b) == 1:
            if (
                len(alpha_a[0]) >= 4
                and len(alpha_b[0]) >= 4
                and difflib.SequenceMatcher(None, alpha_a[0], alpha_b[0]).ratio() >= 0.75
            ):
                return True, f'高度相似（相似度 {ratio:.0%}，疑为拼写偏差）'
            return False, ''
        return False, ''

    return True, f'名称高度相似（相似度 {ratio:.0%}）'


def _config_label(row):
    parts = [(row.get(c) or '').strip() for c in T.CONFIG_COLS]
    filled = [p for p in parts if p]
    return ' / '.join(filled)


def _price_diff_pct(med_src, med_dst):
    if med_src is None or med_dst is None or med_dst <= 0:
        return None
    return round(abs(med_src - med_dst) / med_dst * 100.0, 1)


def _detect_series_suggestions(tree_by_ib, series_row_counts, known_brands_by_ind, ind_f, brand_f, needle):
    suggestions = []

    for (ind, brand), smap in sorted(tree_by_ib.items()):
        if ind_f and ind != ind_f:
            continue
        if brand_f and brand.lower() != brand_f:
            continue

        row_counts = series_row_counts[(ind, brand)]
        known_brands = known_brands_by_ind.get(ind) or {}
        consumed_series = set()

        # 1a) cross_brand_series：系列名对应同产业其他独立品牌
        for s in sorted(smap.keys()):
            if not s:
                continue
            s_clean = _SERIES_SUFFIX_RE.sub('', s.strip()).strip()
            other_brand = known_brands.get(s_clean.upper())
            if other_brand and other_brand.upper() != brand.upper():
                mods = sorted(smap[s])
                other_smap = tree_by_ib.get((ind, other_brand)) or {}
                # 若目标品牌下已有「数字系列」且型号带数字则落数字系列，否则沿用原系列名
                target_series = s
                if '数字系列' in other_smap:
                    target_series = '数字系列'
                elif s_clean.lower() == other_brand.lower() and any(
                    re.match(rf'^{re.escape(other_brand)}\s+\d+', m, re.I) for m in mods
                ):
                    target_series = '数字系列'
                suggestions.append({
                    'id': _stable_id('s', 'cross_brand', ind, brand, s, other_brand),
                    'kind': 'cross_brand_series',
                    'industry': ind,
                    'brand': brand,
                    'sourceSeries': [s],
                    'models': mods,
                    'targetBrand': other_brand,
                    'targetSeries': target_series,
                    'reason': f'系列「{s}」对应同产业独立品牌「{other_brand}」，建议跨表迁移品牌归属',
                })
                consumed_series.add(s)

        active_series = [s for s in sorted(smap.keys()) if s and s not in consumed_series]

        # 1b-1) duplicate_series：归一键碰撞（品牌前缀 / 尾部系列 / 大小写 / 空格）+「X」vs「X 数字系列」
        by_norm = collections.defaultdict(list)
        num_root_to_series = {}
        for s in active_series:
            norm_k, _, _ = _norm_series_key(s, brand)
            if not norm_k:
                continue
            by_norm[norm_k].append(s)
            stripped_s, _ = _strip_brand_prefix(s, brand, include_sub_kw=True)
            if _NUM_SERIES_RE.search(stripped_s):
                root = _NUM_SERIES_RE.sub('', stripped_s).strip()
                root_k = re.sub(r'[\s\-_]+', '', root.lower())
                if root_k:
                    num_root_to_series[root_k] = norm_k

        # 将裸根名（如 iPad）合并进对应的「<root> 数字系列」（如 iPad 数字系列）分组
        merged_groups = {}
        for nk, s_list in list(by_norm.items()):
            target_nk = num_root_to_series.get(nk, nk)
            merged_groups.setdefault(target_nk, []).extend(s_list)

        dup_source_series = set()
        for _, grp in sorted(merged_groups.items()):
            uniq_grp = sorted(set(grp))
            if len(uniq_grp) < 2:
                continue
            target_s = _pick_canonical_series(uniq_grp, smap, row_counts, brand)
            src_list = [s for s in uniq_grp if s != target_s]
            mods = sorted({m for s in src_list for m in smap[s]})
            suggestions.append({
                'id': _stable_id('s', 'dup', ind, brand, ','.join(src_list), target_s),
                'kind': 'duplicate_series',
                'industry': ind,
                'brand': brand,
                'sourceSeries': src_list,
                'models': mods,
                'targetBrand': brand,
                'targetSeries': target_s,
                'reason': f'与「{target_s}」为同系列重复命名（品牌前缀或「系列」后缀差异）',
            })
            dup_source_series.update(src_list)

        remaining_series = [s for s in active_series if s not in dup_source_series]

        # 1b-2) duplicate_series：父系列下的全部型号均以更细子系列词干开头（如 Redmi[全为 Redmi Watch] -> Redmi Watch，POCO -> POCO X）
        # 以及 1c-partial：父系列下部分型号应归入更细子系列（如 Magic系列 中的 Magic V5 / Magic V5 Fold -> Magic V系列）
        words_by_series = {s: _norm_series_words(s, brand) for s in remaining_series}
        for s in remaining_series:
            sb, s_is_num = words_by_series[s]
            if not sb or s_is_num:
                continue
            ms = sorted(smap[s])
            if not ms:
                continue
            # 找所有更细子系列（词干以 sb + ' ' 开头）
            sub_candidates = []
            for t in remaining_series:
                if t == s:
                    continue
                tb, t_is_num = words_by_series[t]
                if tb and tb.startswith(sb + ' ') and not t_is_num:
                    sub_candidates.append((len(tb), tb, t))
            if not sub_candidates:
                continue
            sub_candidates.sort(reverse=True)
            # 按最长词干优先为每个型号匹配子系列
            matched_by_target = collections.defaultdict(list)
            for m in ms:
                for _, tb, t in sub_candidates:
                    if _model_starts_with_stem(m, tb, require_digit_after=False):
                        matched_by_target[t].append(m)
                        break
            if len(matched_by_target) == 1:
                only_t, matched_ms = next(iter(matched_by_target.items()))
                if len(matched_ms) == len(ms):
                    suggestions.append({
                        'id': _stable_id('s', 'dup_sub', ind, brand, s, only_t),
                        'kind': 'duplicate_series',
                        'industry': ind,
                        'brand': brand,
                        'sourceSeries': [s],
                        'models': sorted(matched_ms),
                        'targetBrand': brand,
                        'targetSeries': only_t,
                        'reason': f'系列「{s}」下全部 {len(matched_ms)} 款型号均属「{only_t}」，建议合并归位',
                    })
                    dup_source_series.add(s)
                    continue
            for t, matched_ms in sorted(matched_by_target.items()):
                if 0 < len(matched_ms) < len(ms):
                    suggestions.append({
                        'id': _stable_id('s', 'partial_leak', ind, brand, s, t, ','.join(sorted(matched_ms))),
                        'kind': 'model_leaked_series',
                        'industry': ind,
                        'brand': brand,
                        'sourceSeries': [s],
                        'models': sorted(matched_ms),
                        'targetBrand': brand,
                        'targetSeries': t,
                        'reason': f'系列「{s}」中有 {len(matched_ms)} 款型号（{", ".join(sorted(matched_ms))}）应归属子系列「{t}」',
                    })

        # 1c) model_leaked_series：单型号泄露为系列名（系列名等于或近乎等于唯一型号名）
        pool_series = [s for s in remaining_series if s not in dup_source_series]
        leaked_singles = []
        for s in pool_series:
            ms = smap[s]
            if len(ms) != 1:
                continue
            if _IPHONE_GEN_RE.match(s.strip()):
                continue
            sole_m = next(iter(ms))
            sa, ma = _clean_alnum(s), _clean_alnum(sole_m)
            if not sa or not ma:
                continue
            if sa == ma or difflib.SequenceMatcher(None, s.lower(), sole_m.lower()).ratio() >= 0.90:
                leaked_singles.append((s, sole_m))

        if leaked_singles:
            leaked_set = {s for s, _ in leaked_singles}
            # 候选目标家族系列：非当前泄露单型号系列（也允许保留 1 款模型但名称是正规「X 系列」/ 非同名的家族系列，如 Flip 系列、Phone）
            family_targets = [s for s in pool_series if s not in leaked_set]
            # 额外：如果有单型号系列名本身是词干（如 NOTHING 的 Phone），也纳入家族候选供 Phone 4A 归并
            for s, sole_m in leaked_singles:
                if not re.search(r'\d', s) and any(
                    other_s != s and _model_starts_with_stem(other_m, s.lower(), require_digit_after=True)
                    for other_s, other_m in leaked_singles
                ):
                    family_targets.append(s)
            family_targets = sorted(set(family_targets))

            # 构建家族系列的唯一字母前缀索引（用于 AX3S -> WiFi AX 系列、H153 -> 5G CPE (H 系列)、B530 -> B/E 系列、EG8010H -> 光猫）
            prefix_owners = collections.defaultdict(set)
            for ft in family_targets:
                for pref in _extract_sibling_code_prefixes(ft, smap[ft]):
                    prefix_owners[pref].add(ft)
            unique_code_owner = {
                pref: next(iter(owners))
                for pref, owners in prefix_owners.items()
                if len(owners) == 1
            }

            matched_by_family = collections.defaultdict(list)
            unmatched_leaked = []

            for s, sole_m in leaked_singles:
                if s in family_targets and any(
                    other_s != s and _model_starts_with_stem(other_m, s.lower(), require_digit_after=True)
                    for other_s, other_m in leaked_singles
                ):
                    # 自身是基础家族名（如 NOTHING 的 Phone），不作为被吞并对象
                    continue
                # 方式 A：匹配同品牌家族系列词干（优先最长词干）
                stem_hits = []
                for ft in family_targets:
                    if ft == s:
                        continue
                    ft_words, ft_is_num = _norm_series_words(ft, brand)
                    if not ft_words:
                        continue
                    if _model_starts_with_stem(sole_m, ft_words, require_digit_after=ft_is_num):
                        stem_hits.append((len(ft_words), 0 if ft_is_num else 1, ft))
                if stem_hits:
                    stem_hits.sort(reverse=True)
                    best_ft = stem_hits[0][2]
                    matched_by_family[best_ft].append((s, sole_m))
                    continue

                # 方式 B：匹配唯一字母+数字编码族（如 AX3S / H153 / B530-936 / E5586-926-C / EG8010H）
                pm = _LETTER_DIGIT_PREFIX_RE.match(sole_m.strip())
                if pm:
                    pref = pm.group(1).upper()
                    owner = unique_code_owner.get(pref)
                    if owner and owner != s:
                        matched_by_family[owner].append((s, sole_m))
                        continue

                unmatched_leaked.append((s, sole_m))

            for target_ft, pairs in sorted(matched_by_family.items()):
                src_list = sorted(s for s, _ in pairs)
                mods = sorted(m for _, m in pairs)
                suggestions.append({
                    'id': _stable_id('s', 'leaked_to_family', ind, brand, ','.join(src_list), target_ft),
                    'kind': 'model_leaked_series',
                    'industry': ind,
                    'brand': brand,
                    'sourceSeries': src_list,
                    'models': mods,
                    'targetBrand': brand,
                    'targetSeries': target_ft,
                    'reason': f'{len(src_list)} 个单型号误作系列名，建议归入同品牌家族系列「{target_ft}」',
                })

            # 方式 C：>=2 个未匹配的单型号系列共享清晰代际词干（如 Watch Series 10/11/12 -> Watch Series 系列）
            by_gen_stem = collections.defaultdict(list)
            stem_display = {}
            for s, sole_m in unmatched_leaked:
                stem = _extract_generation_stem(s)
                if not stem:
                    continue
                sk = stem.lower()
                by_gen_stem[sk].append((s, sole_m))
                stem_display.setdefault(sk, stem)
            for sk, pairs in sorted(by_gen_stem.items()):
                if len(pairs) < 2:
                    continue
                disp = stem_display[sk]
                target_new = f'{disp} 系列'
                src_list = sorted(s for s, _ in pairs)
                mods = sorted(m for _, m in pairs)
                suggestions.append({
                    'id': _stable_id('s', 'leaked_gen_group', ind, brand, ','.join(src_list), target_new),
                    'kind': 'model_leaked_series',
                    'industry': ind,
                    'brand': brand,
                    'sourceSeries': src_list,
                    'models': mods,
                    'targetBrand': brand,
                    'targetSeries': target_new,
                    'reason': f'{len(src_list)} 个单型号按代际拆成独立系列，建议收拢为「{target_new}」',
                })

    if needle:
        filtered = []
        for s in suggestions:
            hay = ' '.join([
                s['industry'], s['brand'], s['targetBrand'], s['targetSeries'],
                *s['sourceSeries'], *s['models'],
            ]).lower()
            if needle in hay:
                filtered.append(s)
        suggestions = filtered

    kind_rank = {'cross_brand_series': 0, 'duplicate_series': 1, 'model_leaked_series': 2}
    suggestions.sort(key=lambda x: (
        kind_rank.get(x['kind'], 9),
        -len(x['models']),
        x['industry'],
        x['brand'],
        x['targetSeries'],
    ))
    return suggestions


def _build_model_member(ind, brand, model, series_counter_by_ibm, dash_stats_by_ibm, tree_configs_by_ibm):
    key = (ind, brand, model)
    sc = series_counter_by_ibm.get(key)
    series = sc.most_common(1)[0][0] if sc else ''
    ds = dash_stats_by_ibm.get(key)
    if ds:
        countries = sorted(ds['countries'])
        wks = sorted(ds['weeks'], key=_week_num)
        usds = ds['usdVals']
        med_u = round(statistics.median(usds), 1) if usds else None
        min_u = round(min(usds), 1) if usds else None
        max_u = round(max(usds), 1) if usds else None
        top_cfgs = [c for c, _ in ds['configs'].most_common(5)]
        if not top_cfgs:
            tc = tree_configs_by_ibm.get(key)
            top_cfgs = [c for c, _ in tc.most_common(5)] if tc else []
        return {
            'model': model,
            'series': series,
            'dashRows': ds['dashRows'],
            'countryCount': len(countries),
            'countries': countries,
            'weekMin': wks[0] if wks else '',
            'weekMax': wks[-1] if wks else '',
            'medianUsd': med_u,
            'minUsd': min_u,
            'maxUsd': max_u,
            'topConfigs': top_cfgs,
        }
    tc = tree_configs_by_ibm.get(key)
    top_cfgs = [c for c, _ in tc.most_common(5)] if tc else []
    return {
        'model': model,
        'series': series,
        'dashRows': 0,
        'countryCount': 0,
        'countries': [],
        'weekMin': '',
        'weekMax': '',
        'medianUsd': None,
        'minUsd': None,
        'maxUsd': None,
        'topConfigs': top_cfgs,
    }


def _detect_model_suggestions(
    models_by_ib,
    series_counter_by_ibm,
    dash_stats_by_ibm,
    tree_configs_by_ibm,
    tree_row_counts_by_ibm,
    ind_f,
    brand_f,
    needle,
):
    suggestions = []

    for (ind, brand), model_set in sorted(models_by_ib.items()):
        if ind_f and ind != ind_f:
            continue
        if brand_f and brand.lower() != brand_f:
            continue
        models = sorted(model_set)
        if len(models) < 2:
            continue

        members_map = {
            m: _build_model_member(ind, brand, m, series_counter_by_ibm, dash_stats_by_ibm, tree_configs_by_ibm)
            for m in models
        }

        def _target_rank(m):
            mem = members_map[m]
            return (
                mem['dashRows'],
                mem['countryCount'],
                tree_row_counts_by_ibm.get((ind, brand, m), 0),
                -len(m),
                m,
            )

        def _orient(ma, mb):
            if _target_rank(ma) >= _target_rank(mb):
                return mb, ma
            return ma, mb

        emitted_pairs = set()

        # 2a) exact_alias (high)
        exact_groups = collections.defaultdict(list)
        for m in models:
            ek = _norm_model_exact(m, brand)
            if ek:
                exact_groups[ek].append(m)
        exact_absorbed = set()
        for _, grp in sorted(exact_groups.items()):
            if len(grp) < 2:
                continue
            target_m = max(grp, key=_target_rank)
            for src_m in sorted(grp):
                if src_m == target_m:
                    continue
                pair_k = tuple(sorted((src_m, target_m)))
                if pair_k in emitted_pairs:
                    continue
                emitted_pairs.add(pair_k)
                exact_absorbed.add(src_m)
                m_src, m_dst = members_map[src_m], members_map[target_m]
                pdiff = _price_diff_pct(m_src['medianUsd'], m_dst['medianUsd'])
                suggestions.append({
                    'id': _stable_id('m', 'exact', ind, brand, src_m, target_m),
                    'kind': 'exact_alias',
                    'confidence': 'high',
                    'industry': ind,
                    'brand': brand,
                    'sourceModel': src_m,
                    'targetModel': target_m,
                    'priceDiffPct': pdiff,
                    'reason': '忽略大小写、空白、标点及品牌前缀后与目标型号完全一致',
                    'members': [m_src, m_dst],
                })

        # 2b) suffix_variant (high / review)
        suffix_groups = collections.defaultdict(list)
        suffix_flags = {}
        for m in models:
            if m in exact_absorbed:
                continue
            sk, has_mesh, has_fold = _norm_model_suffix(m, brand)
            suffix_flags[m] = (has_mesh, has_fold)
            if sk:
                suffix_groups[sk].append(m)

        suffix_pairs_covered = set()
        for _, grp in sorted(suffix_groups.items()):
            if len(grp) < 2:
                continue
            target_m = max(grp, key=_target_rank)
            t_mesh, t_fold = suffix_flags[target_m]
            for src_m in sorted(grp):
                if src_m == target_m:
                    continue
                pair_k = tuple(sorted((src_m, target_m)))
                if pair_k in emitted_pairs:
                    continue
                emitted_pairs.add(pair_k)
                for other_m in grp:
                    if other_m != src_m:
                        suffix_pairs_covered.add(tuple(sorted((src_m, other_m))))
                m_src, m_dst = members_map[src_m], members_map[target_m]
                pdiff = _price_diff_pct(m_src['medianUsd'], m_dst['medianUsd'])
                s_mesh, s_fold = suffix_flags[src_m]
                is_mesh_or_fold = (s_mesh != t_mesh) or (s_fold != t_fold)
                is_tiny_close = (
                    m_src['dashRows'] <= 2
                    and pdiff is not None
                    and pdiff <= 15.0
                )
                conf = 'high' if (is_mesh_or_fold or is_tiny_close) else 'review'
                if s_fold != t_fold:
                    why = '仅多出「Fold」形态后缀，实为同款折叠机'
                elif s_mesh != t_mesh:
                    why = '仅多出前置「Mesh」词缀，实为同款路由'
                elif is_tiny_close:
                    why = f'仅差制式/形态后缀，且源型号仅 {m_src["dashRows"]} 条记录、价差 {pdiff}%'
                else:
                    why = '仅差 4G/5G/LTE/WiFi/NFC 等制式后缀，请结合价差与规格确认是否同款'
                suggestions.append({
                    'id': _stable_id('m', 'suffix', ind, brand, src_m, target_m),
                    'kind': 'suffix_variant',
                    'confidence': conf,
                    'industry': ind,
                    'brand': brand,
                    'sourceModel': src_m,
                    'targetModel': target_m,
                    'priceDiffPct': pdiff,
                    'reason': why,
                    'members': [m_src, m_dst],
                })

        # 2c) similar_name (review)
        rem_models = [m for m in models if m not in exact_absorbed]
        for i in range(len(rem_models)):
            for j in range(i + 1, len(rem_models)):
                ma, mb = rem_models[i], rem_models[j]
                pair_k = tuple(sorted((ma, mb)))
                if pair_k in emitted_pairs or pair_k in suffix_pairs_covered:
                    continue
                ok, why = _check_similar_model_pair(ma, mb)
                if not ok:
                    continue
                emitted_pairs.add(pair_k)
                src_m, target_m = _orient(ma, mb)
                m_src, m_dst = members_map[src_m], members_map[target_m]
                pdiff = _price_diff_pct(m_src['medianUsd'], m_dst['medianUsd'])
                suggestions.append({
                    'id': _stable_id('m', 'similar', ind, brand, src_m, target_m),
                    'kind': 'similar_name',
                    'confidence': 'review',
                    'industry': ind,
                    'brand': brand,
                    'sourceModel': src_m,
                    'targetModel': target_m,
                    'priceDiffPct': pdiff,
                    'reason': why,
                    'members': [m_src, m_dst],
                })

    if needle:
        filtered = []
        for s in suggestions:
            hay = ' '.join([
                s['industry'], s['brand'], s['sourceModel'], s['targetModel'],
                *(m.get('series') or '' for m in s['members']),
            ]).lower()
            if needle in hay:
                filtered.append(s)
        suggestions = filtered

    conf_rank = {'high': 0, 'review': 1}
    kind_rank = {'exact_alias': 0, 'suffix_variant': 1, 'similar_name': 2}
    suggestions.sort(key=lambda x: (
        conf_rank.get(x['confidence'], 9),
        kind_rank.get(x['kind'], 9),
        -(x['members'][1]['dashRows'] if len(x['members']) > 1 else 0),
        x['industry'],
        x['brand'],
        x['sourceModel'],
    ))
    return suggestions


def _spec_tuple_6(row):
    return tuple(T._effective_slot_val(row, c) for c in T.CONFIG_COLS)


def _spec_label_6(spec6):
    return ' / '.join(x for x in spec6 if x) or '（无规格）'


def scan_taxonomy_splits(tables, industry='', brand='', q=''):
    """扫描产品树与关联表，返回全量型号明细（modelCatalog）、系列名录（seriesCatalog）及历史兼容建议字段。"""
    tree_rows = tables.get('产品树') or ()
    dash_rows = tables.get(T.DASHBOARD_PRICE_TABLE) or ()

    ind_f = (industry or '').strip()
    brand_f = (brand or '').strip().lower()
    needle = (q or '').strip().lower()

    industries_set = set()
    brands_under_ind = set()
    known_brands_by_ind = collections.defaultdict(dict)

    tree_by_ib = collections.defaultdict(lambda: collections.defaultdict(set))
    series_row_counts = collections.defaultdict(collections.Counter)
    models_by_ib = collections.defaultdict(set)
    series_counter_by_ibm = collections.defaultdict(collections.Counter)
    tree_configs_by_ibm = collections.defaultdict(collections.Counter)
    tree_spec6_by_ibm = collections.defaultdict(collections.Counter)
    tree_row_counts_by_ibm = collections.Counter()
    tree_meta_by_ibm = {}
    known_inds_by_bm = collections.defaultdict(set)

    for r in tree_rows:
        r_ind = (r.get('产业') or '').strip()
        r_brand = (r.get('品牌') or '').strip()
        r_model = (r.get('型号') or '').strip()
        r_series = (r.get('系列') or '').strip()
        if not r_ind or not r_brand:
            continue
        industries_set.add(r_ind)
        known_brands_by_ind[r_ind].setdefault(r_brand.upper(), r_brand)
        if not ind_f or r_ind == ind_f:
            brands_under_ind.add(r_brand)
        if not r_model:
            continue
        key = (r_ind, r_brand, r_model)
        known_inds_by_bm[(r_brand, r_model)].add(r_ind)
        tree_by_ib[(r_ind, r_brand)][r_series].add(r_model)
        series_row_counts[(r_ind, r_brand)][r_series] += 1
        models_by_ib[(r_ind, r_brand)].add(r_model)
        if r_series:
            series_counter_by_ibm[key][r_series] += 1
        tree_row_counts_by_ibm[key] += 1
        meta = tree_meta_by_ibm.setdefault(key, {'marketingName': '', 'prevGen': ''})
        mkt = (r.get('传播名') or '').strip()
        if mkt and not meta['marketingName']:
            meta['marketingName'] = mkt
        prev_g = (r.get('上一代产品') or '').strip()
        if prev_g and not meta['prevGen']:
            meta['prevGen'] = prev_g
        cfg_lbl = _config_label(r)
        if cfg_lbl:
            tree_configs_by_ibm[key][cfg_lbl] += 1
        tree_spec6_by_ibm[key][_spec_tuple_6(r)] += 1

    dash_stats_by_ibm = collections.defaultdict(lambda: {
        'dashRows': 0,
        'countries': set(),
        'weeks': set(),
        'usdVals': [],
        'configs': collections.Counter(),
        'specStats': collections.defaultdict(lambda: {'dashRows': 0, 'usdVals': []}),
    })

    for r in dash_rows:
        r_ind = (r.get('产业') or '').strip()
        r_brand = (r.get('品牌') or '').strip()
        r_model = (r.get('型号') or '').strip()
        if not r_ind or not r_brand or not r_model:
            continue
        key = (r_ind, r_brand, r_model)
        industries_set.add(r_ind)
        known_brands_by_ind[r_ind].setdefault(r_brand.upper(), r_brand)
        if not ind_f or r_ind == ind_f:
            brands_under_ind.add(r_brand)
        known_inds_by_bm[(r_brand, r_model)].add(r_ind)
        models_by_ib[(r_ind, r_brand)].add(r_model)
        st = dash_stats_by_ibm[key]
        st['dashRows'] += 1
        cc = (r.get('国家编码') or '').strip().upper()
        if cc:
            st['countries'].add(cc)
        wk = (r.get('周') or '').strip()
        if wk:
            st['weeks'].add(wk)
        usd = _usd_of(r)
        if usd is not None:
            st['usdVals'].append(usd)
        cfg_lbl = _config_label(r)
        if cfg_lbl:
            st['configs'][cfg_lbl] += 1
        s6 = _spec_tuple_6(r)
        sst = st['specStats'][s6]
        sst['dashRows'] += 1
        if usd is not None:
            sst['usdVals'].append(usd)

    # 其余 6 张关联表按 (产业, 品牌, 型号) 的精确影响行数，供型号明细列表与删除确认提示使用
    raw_counts = collections.Counter()
    for r in (tables.get('价格主表') or ()):
        ri = (r.get('产业') or '').strip()
        rb = (r.get('品牌') or '').strip()
        rm = (r.get('型号') or '').strip()
        if ri and rb and rm:
            raw_counts[(ri, rb, rm)] += 1
            known_inds_by_bm[(rb, rm)].add(ri)

    default_counts = collections.Counter()
    for r in (tables.get('国家产业默认呈现') or ()):
        ri = (r.get('产业') or '').strip()
        rb = (r.get('主品牌') or '').strip()
        rm = (r.get('主型号') or '').strip()
        if ri and rb and rm:
            default_counts[(ri, rb, rm)] += 1

    link_counts = collections.Counter()
    for r in (tables.get('链接运营表') or ()):
        ri = (r.get('产业') or '').strip()
        rb = (r.get('品牌') or '').strip()
        rm = (r.get('型号') or '').strip()
        if not rb or not rm:
            continue
        if ri:
            link_counts[(ri, rb, rm)] += 1
        else:
            for ki in known_inds_by_bm.get((rb, rm)) or ():
                link_counts[(ki, rb, rm)] += 1

    sales_counts = collections.Counter()
    for r in (tables.get('销量表') or ()):
        ri = (r.get('产业') or '').strip()
        rb = (r.get('品牌') or '').strip()
        rm = (r.get('型号') or '').strip()
        if ri and rb and rm:
            sales_counts[(ri, rb, rm)] += 1

    task_counts = collections.Counter()
    for r in (tables.get('补采任务') or ()):
        ri = (r.get('产业') or '').strip()
        rb = (r.get('品牌') or '').strip()
        rm = (r.get('型号') or '').strip()
        if ri and rb and rm:
            task_counts[(ri, rb, rm)] += 1

    bench_counts = collections.Counter()
    for r in (tables.get('对标表') or ()):
        mb = (r.get('主品牌') or '').strip()
        mm = (r.get('主型号') or '').strip()
        cb = (r.get('竞品品牌') or '').strip()
        cm = (r.get('竞品型号') or '').strip()
        m_inds = known_inds_by_bm.get((mb, mm)) or set()
        c_inds = known_inds_by_bm.get((cb, cm)) or set()
        hit_keys = set()
        if mb and mm:
            target_inds = (m_inds & c_inds) if (len(m_inds) > 1 and c_inds) else m_inds
            for ki in target_inds:
                hit_keys.add((ki, mb, mm))
        if cb and cm:
            target_inds = (c_inds & m_inds) if (len(c_inds) > 1 and m_inds) else c_inds
            for ki in target_inds:
                hit_keys.add((ki, cb, cm))
        for hk in hit_keys:
            bench_counts[hk] += 1

    series_suggestions = _detect_series_suggestions(
        tree_by_ib, series_row_counts, known_brands_by_ind, ind_f, brand_f, needle,
    )
    model_suggestions = _detect_model_suggestions(
        models_by_ib,
        series_counter_by_ibm,
        dash_stats_by_ibm,
        tree_configs_by_ibm,
        tree_row_counts_by_ibm,
        ind_f,
        brand_f,
        needle,
    )

    series_catalog = []
    for (ind, brand), smap in sorted(tree_by_ib.items()):
        if ind_f and ind != ind_f:
            continue
        if brand_f and brand.lower() != brand_f:
            continue
        rc_map = series_row_counts[(ind, brand)]
        for s, mod_set in sorted(smap.items(), key=lambda kv: (1 if not kv[0] else 0, kv[0])):
            mods = sorted(mod_set)
            if needle:
                hay = ' '.join([ind, brand, s or '未指定系列', *mods]).lower()
                if needle not in hay:
                    continue
            series_catalog.append({
                'industry': ind,
                'brand': brand,
                'series': s,
                'modelCount': len(mods),
                'models': mods,
                'rowCount': rc_map.get(s, 0),
            })

    # 全量型号明细清单（按 产业 × 品牌 × 系列 × 型号 聚合）
    model_catalog = []
    for (ind, brand), mod_set in sorted(models_by_ib.items()):
        if ind_f and ind != ind_f:
            continue
        if brand_f and brand.lower() != brand_f:
            continue
        for model in sorted(mod_set):
            key = (ind, brand, model)
            sc = series_counter_by_ibm.get(key)
            ser = sc.most_common(1)[0][0] if sc else ''
            meta = tree_meta_by_ibm.get(key) or {'marketingName': '', 'prevGen': ''}
            ds = dash_stats_by_ibm.get(key)
            if ds:
                countries = sorted(ds['countries'])
                wks = sorted(ds['weeks'], key=_week_num)
                usds = ds['usdVals']
                med_u = round(statistics.median(usds), 1) if usds else None
                min_u = round(min(usds), 1) if usds else None
                max_u = round(max(usds), 1) if usds else None
                configs_list = []
                for s6, sst in ds['specStats'].items():
                    s_usds = sst['usdVals']
                    configs_list.append({
                        'spec': list(s6),
                        'label': _spec_label_6(s6),
                        'dashRows': sst['dashRows'],
                        'medianUsd': round(statistics.median(s_usds), 1) if s_usds else None,
                    })
                configs_list.sort(key=lambda x: (-x['dashRows'], x['label']))
            else:
                countries = []
                wks = []
                med_u = min_u = max_u = None
                configs_list = []
                for s6, cnt in (tree_spec6_by_ibm.get(key) or {}).items():
                    configs_list.append({
                        'spec': list(s6),
                        'label': _spec_label_6(s6),
                        'dashRows': 0,
                        'medianUsd': None,
                    })
                configs_list.sort(key=lambda x: x['label'])

            if needle:
                hay = ' '.join([
                    ind,
                    brand,
                    ser or '未指定系列',
                    model,
                    meta['marketingName'],
                    meta['prevGen'],
                    *(c['label'] for c in configs_list),
                ]).lower()
                if needle not in hay:
                    continue

            model_catalog.append({
                'industry': ind,
                'brand': brand,
                'series': ser,
                'model': model,
                'marketingName': meta['marketingName'],
                'prevGen': meta['prevGen'],
                'treeRows': tree_row_counts_by_ibm.get(key, 0),
                'dashRows': ds['dashRows'] if ds else 0,
                'rawRows': raw_counts.get(key, 0),
                'benchRows': bench_counts.get(key, 0),
                'defaultRows': default_counts.get(key, 0),
                'linkRows': link_counts.get(key, 0),
                'salesRows': sales_counts.get(key, 0),
                'taskRows': task_counts.get(key, 0),
                'countryCount': len(countries),
                'countries': countries,
                'weekMin': wks[0] if wks else '',
                'weekMax': wks[-1] if wks else '',
                'medianUsd': med_u,
                'minUsd': min_u,
                'maxUsd': max_u,
                'configs': configs_list,
            })

    model_catalog.sort(key=lambda x: (
        x['industry'],
        x['brand'],
        1 if not x['series'] else 0,
        x['series'],
        x['model'],
    ))

    return {
        'summary': {
            'totalModels': len(model_catalog),
            'totalSeries': len(series_catalog),
            'unassignedSeriesModels': sum(1 for x in model_catalog if not x['series']),
            'seriesSuggestionCount': len(series_suggestions),
            'modelSuggestionCount': len(model_suggestions),
            'highConfidenceModelCount': sum(1 for x in model_suggestions if x['confidence'] == 'high'),
        },
        'seriesSuggestions': series_suggestions,
        'modelSuggestions': model_suggestions,
        'seriesCatalog': series_catalog,
        'modelCatalog': model_catalog,
        'brands': sorted(brands_under_ind),
        'industries': sorted(industries_set),
    }


# ---------------- 跨 7 表原子治理执行 ----------------


def _rewrite_prev_gen_text(text, source_model, target_model, own_model):
    """更新产品树「上一代产品」字段（支持裸型号、'型号 | 配置' 以及分号分隔多条目），并防止自引用。"""
    raw = (text or '').strip()
    if not raw or source_model not in raw:
        return raw
    items = re.split(r'[；;]', raw)
    out_items = []
    changed = False
    for item in items:
        item_s = item.strip()
        if not item_s:
            continue
        parts = [p.strip() for p in item_s.split('|')]
        if parts and parts[0] == source_model:
            changed = True
            if own_model == target_model:
                # 避免归并后形成自引用循环
                continue
            parts[0] = target_model
            rebuilt = ' | '.join(parts)
            if rebuilt not in out_items:
                out_items.append(rebuilt)
        else:
            if item_s not in out_items:
                out_items.append(item_s)
    if not changed:
        return raw
    return '; '.join(out_items)


def _format_sales_sum(val_a, val_b):
    fa = _to_float(val_a)
    fb = _to_float(val_b)
    if fa is None and fb is None:
        return (val_a or val_b or '').strip()
    total = (fa or 0.0) + (fb or 0.0)
    if abs(total - round(total)) < 1e-9:
        return str(int(round(total)))
    return f'{round(total, 4):g}'


def _dedup_product_tree(tagged_rows):
    """产品树自然键去重：未改写的目标行优先保留原行ID与元数据，被改写撞键的源行补齐缺失元数据后折叠。"""
    by_tk = {}
    for was_mod, r in tagged_rows:
        if not was_mod:
            by_tk.setdefault(T.row_key_of('产品树', r), dict(r))
    dedup = []
    emitted = set()
    for was_mod, r in tagged_rows:
        tk = T.row_key_of('产品树', r)
        if tk in emitted:
            keeper = by_tk[tk]
            for mcol in ('系列', '传播名', '上一代产品'):
                if not (keeper.get(mcol) or '').strip() and (r.get(mcol) or '').strip():
                    keeper[mcol] = (r.get(mcol) or '').strip()
            continue
        emitted.add(tk)
        if tk in by_tk and was_mod and by_tk[tk].get('行ID') != r.get('行ID'):
            keeper = by_tk[tk]
            for mcol in ('系列', '传播名', '上一代产品'):
                if not (keeper.get(mcol) or '').strip() and (r.get(mcol) or '').strip():
                    keeper[mcol] = (r.get(mcol) or '').strip()
            dedup.append(keeper)
        else:
            keeper = by_tk.setdefault(tk, dict(r))
            dedup.append(keeper)
    return dedup


def _cascade_brand_model_rename(
    work_tables,
    store,
    industry,
    src_brand,
    model_map,
    dst_brand,
    is_direct_dash,
    manual_locks_ref,
    changed_counts,
):
    """将 (industry, src_brand, src_m) -> (industry, dst_brand, dst_m) 级联应用至其余 6 张关联表
    （价格主表 / 看板价格表 / 对标表 / 国家产业默认呈现 / 链接运营表 / 销量表）。"""
    if not model_map:
        return

    affected_dst_models = set(model_map.values())

    # 预先采集 (品牌, 型号) -> {产业} 索引供无产业列的对标表做安全消歧
    known_inds_by_bm = collections.defaultdict(set)
    for tname in ('产品树', '价格主表', T.DASHBOARD_PRICE_TABLE):
        for r in (work_tables.get(tname) or ()):
            b_v = (r.get('品牌') or '').strip()
            m_v = (r.get('型号') or '').strip()
            i_v = (r.get('产业') or '').strip()
            if b_v and m_v and i_v:
                known_inds_by_bm[(b_v, m_v)].add(i_v)

    def _bm_belongs(b_v, m_v, partner_b, partner_m):
        if b_v != src_brand or m_v not in model_map:
            return False
        inds = known_inds_by_bm.get((b_v, m_v)) or set()
        if len(inds) <= 1:
            return (not inds) or (industry in inds)
        p_inds = known_inds_by_bm.get((partner_b, partner_m)) or set()
        return industry in inds and (not p_inds or industry in p_inds)

    # 1) 价格主表（16 列自然键碰撞消解 + 同候选组多采信消解）
    if '价格主表' in work_tables:
        old_price = work_tables['价格主表']
        used_rks = {}
        flags = []
        for r in old_price:
            if (
                (r.get('产业') or '').strip() == industry
                and (r.get('品牌') or '').strip() == src_brand
                and (r.get('型号') or '').strip() in model_map
            ):
                dst_m = model_map[(r.get('型号') or '').strip()]
                if dst_brand != src_brand or dst_m != (r.get('型号') or '').strip():
                    flags.append(dst_m)
                    continue
            flags.append(None)
            used_rks.setdefault(T.row_key_of('价格主表', r), r)

        if any(f is not None for f in flags):
            new_price = []
            price_changed_n = 0
            for r, dst_m in zip(old_price, flags):
                if dst_m is None:
                    new_price.append(r)
                    continue
                price_changed_n += 1
                r_new = dict(r)
                r_new['品牌'] = dst_brand
                r_new['型号'] = dst_m
                rk = T.row_key_of('价格主表', r_new)
                hit = used_rks.get(rk)
                if hit is None:
                    used_rks[rk] = r_new
                    new_price.append(r_new)
                elif spec_governance._price_obs_sig(r_new) == spec_governance._price_obs_sig(hit):
                    continue
                else:
                    ver_n = 2
                    while True:
                        r_new['版本'] = str(ver_n)
                        rk_cand = T.row_key_of('价格主表', r_new)
                        cand_hit = used_rks.get(rk_cand)
                        if cand_hit is None:
                            used_rks[rk_cand] = r_new
                            new_price.append(r_new)
                            break
                        if spec_governance._price_obs_sig(r_new) == spec_governance._price_obs_sig(cand_hit):
                            break
                        ver_n += 1

            # 消解合并后同候选组出现 >=2 条 采信='是'
            trusted_by_gk = collections.defaultdict(list)
            for idx_r, r in enumerate(new_price):
                if (
                    (r.get('产业') or '').strip() == industry
                    and (r.get('品牌') or '').strip() == dst_brand
                    and (r.get('型号') or '').strip() in affected_dst_models
                    and (r.get('采信') or '').strip() == '是'
                ):
                    trusted_by_gk[T.candidate_group_key_of(r)].append((idx_r, r))
            for _, idx_pairs in trusted_by_gk.items():
                if len(idx_pairs) < 2:
                    continue
                t_rows = [p[1] for p in idx_pairs]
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
                for idx_r, r in idx_pairs:
                    rid = (r.get('行ID') or '').strip()
                    if not kept_one and (r is winner or (winner_rid and rid == winner_rid)):
                        kept_one = True
                        continue
                    r_copy = dict(r)
                    r_copy['采信'] = ''
                    new_price[idx_r] = r_copy

            work_tables['价格主表'] = new_price
            changed_counts['价格主表'] += price_changed_n

    # 2) 看板价格表（direct-maintained 模式：直接更名 + 12 列唯一键收敛）
    if is_direct_dash and T.DASHBOARD_PRICE_TABLE in work_tables:
        old_dash = work_tables[T.DASHBOARD_PRICE_TABLE]
        rewritten_dash = []
        dash_changed_n = 0
        for r in old_dash:
            if (
                (r.get('产业') or '').strip() == industry
                and (r.get('品牌') or '').strip() == src_brand
                and (r.get('型号') or '').strip() in model_map
            ):
                dst_m = model_map[(r.get('型号') or '').strip()]
                if dst_brand != src_brand or dst_m != (r.get('型号') or '').strip():
                    old_uk_str = '\x1f'.join(T.dashboard_unit_key_of(r))
                    r_new = dict(r)
                    r_new['品牌'] = dst_brand
                    r_new['型号'] = dst_m
                    if manual_locks_ref['locks'] is not None and old_uk_str in manual_locks_ref['locks']:
                        manual_locks_ref['locks'].discard(old_uk_str)
                        manual_locks_ref['locks'].add('\x1f'.join(T.dashboard_unit_key_of(r_new)))
                        manual_locks_ref['changed'] = True
                    rewritten_dash.append(r_new)
                    dash_changed_n += 1
                    continue
            rewritten_dash.append(r)

        if dash_changed_n:
            uk_counts = collections.Counter(T.dashboard_unit_key_of(r) for r in rewritten_dash)
            if any(cnt > 1 for cnt in uk_counts.values()):
                colliding_rows = [r for r in rewritten_dash if uk_counts[T.dashboard_unit_key_of(r)] > 1]
                folded, _ = pack_builder.pick_dashboard_price_rows(
                    colliding_rows, source_file=f'{T.DASHBOARD_PRICE_TABLE}.csv',
                )
                folded_by_uk = {T.dashboard_unit_key_of(r): r for r in folded}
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
                work_tables[T.DASHBOARD_PRICE_TABLE] = collapsed_dash
            else:
                work_tables[T.DASHBOARD_PRICE_TABLE] = rewritten_dash
            changed_counts[T.DASHBOARD_PRICE_TABLE] += dash_changed_n

    # 3) 对标表（主品牌/主型号 & 竞品品牌/竞品型号双侧级联 + 移除自对标 + 去重自然键）
    if '对标表' in work_tables:
        old_bench = work_tables['对标表']
        tagged_bench = []
        bench_changed_n = 0
        for r in old_bench:
            mb = (r.get('主品牌') or '').strip()
            mm = (r.get('主型号') or '').strip()
            cb = (r.get('竞品品牌') or '').strip()
            cm = (r.get('竞品型号') or '').strip()
            r_mod = None
            if _bm_belongs(mb, mm, cb, cm):
                dst_m = model_map[mm]
                if dst_brand != mb or dst_m != mm:
                    r_mod = dict(r)
                    r_mod['主品牌'] = dst_brand
                    r_mod['主型号'] = dst_m
            if _bm_belongs(cb, cm, mb, mm):
                dst_cm = model_map[cm]
                if dst_brand != cb or dst_cm != cm:
                    r_mod = dict(r_mod or r)
                    r_mod['竞品品牌'] = dst_brand
                    r_mod['竞品型号'] = dst_cm
            if r_mod is not None:
                bench_changed_n += 1
                # 若归并后变成自己对标自己，则剔除
                m_side = (
                    (r_mod.get('主品牌') or '').strip(),
                    (r_mod.get('主型号') or '').strip(),
                    *((r_mod.get('主' + c) or '').strip() for c in T.CONFIG_COLS),
                )
                c_side = (
                    (r_mod.get('竞品品牌') or '').strip(),
                    (r_mod.get('竞品型号') or '').strip(),
                    *((r_mod.get('竞品' + c) or '').strip() for c in T.CONFIG_COLS),
                )
                if m_side == c_side:
                    continue
                tagged_bench.append((True, r_mod))
            else:
                tagged_bench.append((False, r))
        if bench_changed_n:
            untouched_bks = {
                T.row_key_of('对标表', r) for was_mod, r in tagged_bench if not was_mod
            }
            seen_bks = set()
            dedup_bench = []
            for was_mod, r in tagged_bench:
                bk = T.row_key_of('对标表', r)
                if bk in seen_bks:
                    continue
                if was_mod and bk in untouched_bks:
                    continue
                seen_bks.add(bk)
                dedup_bench.append(r)
            work_tables['对标表'] = dedup_bench
            changed_counts['对标表'] += bench_changed_n

    # 4) 国家产业默认呈现（主品牌/主型号级联 + 去重自然键）
    if '国家产业默认呈现' in work_tables:
        old_pres = work_tables['国家产业默认呈现']
        tagged_pres = []
        pres_changed_n = 0
        for r in old_pres:
            if (
                (r.get('产业') or '').strip() == industry
                and (r.get('主品牌') or '').strip() == src_brand
                and (r.get('主型号') or '').strip() in model_map
            ):
                dst_m = model_map[(r.get('主型号') or '').strip()]
                if dst_brand != src_brand or dst_m != (r.get('主型号') or '').strip():
                    r_new = dict(r)
                    r_new['主品牌'] = dst_brand
                    r_new['主型号'] = dst_m
                    tagged_pres.append((True, r_new))
                    pres_changed_n += 1
                    continue
            tagged_pres.append((False, r))
        if pres_changed_n:
            untouched_pks = {
                T.row_key_of('国家产业默认呈现', r) for was_mod, r in tagged_pres if not was_mod
            }
            seen_pks = set()
            dedup_pres = []
            for was_mod, r in tagged_pres:
                pk = T.row_key_of('国家产业默认呈现', r)
                if pk in seen_pks:
                    continue
                if was_mod and pk in untouched_pks:
                    continue
                seen_pks.add(pk)
                dedup_pres.append(r)
            work_tables['国家产业默认呈现'] = dedup_pres
            changed_counts['国家产业默认呈现'] += pres_changed_n

    # 5) 链接运营表（品牌/型号级联 + 人工链接优先去重）
    if '链接运营表' in work_tables:
        old_links = work_tables['链接运营表']
        tagged_links = []
        links_changed_n = 0
        for r in old_links:
            r_ind = (r.get('产业') or '').strip()
            if (
                (not r_ind or r_ind == industry)
                and (r.get('品牌') or '').strip() == src_brand
                and (r.get('型号') or '').strip() in model_map
            ):
                dst_m = model_map[(r.get('型号') or '').strip()]
                if dst_brand != src_brand or dst_m != (r.get('型号') or '').strip():
                    r_new = dict(r)
                    r_new['品牌'] = dst_brand
                    r_new['型号'] = dst_m
                    tagged_links.append((True, r_new))
                    links_changed_n += 1
                    continue
            tagged_links.append((False, r))
        if links_changed_n:
            link_by_key = {}
            link_order = []
            for was_mod, r in tagged_links:
                lk = T.row_key_of('链接运营表', r)
                if lk not in link_by_key:
                    link_by_key[lk] = (was_mod, r)
                    link_order.append(lk)
                else:
                    prev_mod, prev_r = link_by_key[lk]
                    selected = T.preferred_merged_link(
                        prev_r, r, prefer_incoming=not was_mod and prev_mod, independent=store.independent_links,
                    )
                    if selected is r:
                        link_by_key[lk] = (was_mod, r)
            work_tables['链接运营表'] = [link_by_key[lk][1] for lk in link_order]
            changed_counts['链接运营表'] += links_changed_n

    # 6) 销量表（品牌/型号级联 + 撞键时销量求和去重）
    if '销量表' in work_tables:
        old_sales = work_tables['销量表']
        tagged_sales = []
        sales_changed_n = 0
        for r in old_sales:
            if (
                (r.get('产业') or '').strip() == industry
                and (r.get('品牌') or '').strip() == src_brand
                and (r.get('型号') or '').strip() in model_map
            ):
                dst_m = model_map[(r.get('型号') or '').strip()]
                if dst_brand != src_brand or dst_m != (r.get('型号') or '').strip():
                    r_new = dict(r)
                    r_new['品牌'] = dst_brand
                    r_new['型号'] = dst_m
                    tagged_sales.append((True, r_new))
                    sales_changed_n += 1
                    continue
            tagged_sales.append((False, r))
        if sales_changed_n:
            by_sk = {}
            sk_order = []
            for was_mod, r in tagged_sales:
                sk = T.row_key_of('销量表', r)
                if sk not in by_sk:
                    by_sk[sk] = (was_mod, dict(r) if was_mod else r)
                    sk_order.append(sk)
                else:
                    prev_mod, prev_r = by_sk[sk]
                    summed = _format_sales_sum(prev_r.get('销量'), r.get('销量'))
                    # 优先保留未改写目标行的 行ID 与 来源
                    if not was_mod and prev_mod:
                        keeper = dict(r)
                        keeper['销量'] = summed
                        by_sk[sk] = (False, keeper)
                    else:
                        keeper = dict(prev_r)
                        keeper['销量'] = summed
                        by_sk[sk] = (prev_mod, keeper)
            work_tables['销量表'] = [by_sk[sk][1] for sk in sk_order]
            changed_counts['销量表'] += sales_changed_n

    # 7) 补采任务（品牌/型号级联 + 去重自然键）
    if '补采任务' in work_tables:
        old_tasks = work_tables['补采任务']
        tagged_tasks = []
        tasks_changed_n = 0
        for r in old_tasks:
            if (
                (r.get('产业') or '').strip() == industry
                and (r.get('品牌') or '').strip() == src_brand
                and (r.get('型号') or '').strip() in model_map
            ):
                dst_m = model_map[(r.get('型号') or '').strip()]
                if dst_brand != src_brand or dst_m != (r.get('型号') or '').strip():
                    r_new = dict(r)
                    r_new['品牌'] = dst_brand
                    r_new['型号'] = dst_m
                    tagged_tasks.append((True, r_new))
                    tasks_changed_n += 1
                    continue
            tagged_tasks.append((False, r))
        if tasks_changed_n:
            untouched_rks = {
                T.row_key_of('补采任务', r) for was_mod, r in tagged_tasks if not was_mod
            }
            seen_rks = set()
            dedup_tasks = []
            for was_mod, r in tagged_tasks:
                rk = T.row_key_of('补采任务', r)
                if rk in seen_rks:
                    continue
                if was_mod and rk in untouched_rks:
                    continue
                seen_rks.add(rk)
                dedup_tasks.append(r)
            work_tables['补采任务'] = dedup_tasks
            changed_counts['补采任务'] += tasks_changed_n


def _strip_prev_gen_models(text, deleted_models):
    """删除型号时移除其他型号「上一代产品」中指向已删型号的悬空引用。"""
    raw = (text or '').strip()
    if not raw or not deleted_models:
        return raw
    items = re.split(r'[；;]', raw)
    out_items = []
    changed = False
    for item in items:
        item_s = item.strip()
        if not item_s:
            continue
        parts = [p.strip() for p in item_s.split('|')]
        if parts and parts[0] in deleted_models:
            changed = True
            continue
        if item_s not in out_items:
            out_items.append(item_s)
    if not changed:
        return raw
    return '; '.join(out_items)


def _cascade_delete_models(
    work_tables,
    targets,
    is_direct_dash,
    manual_locks_ref,
    changed_counts,
):
    """将一组 (产业, 品牌, 型号) 从全部 8 张关联表级联删除，并清理 产品树 上一代引用与人工展示锁定。"""
    if not targets:
        return

    # 预采集 (品牌, 型号) -> {产业} 索引（在删表前，供对标表与无产业链接行做安全消歧）
    known_inds_by_bm = collections.defaultdict(set)
    for tname in ('产品树', '价格主表', T.DASHBOARD_PRICE_TABLE):
        for r in (work_tables.get(tname) or ()):
            b_v = (r.get('品牌') or '').strip()
            m_v = (r.get('型号') or '').strip()
            i_v = (r.get('产业') or '').strip()
            if b_v and m_v and i_v:
                known_inds_by_bm[(b_v, m_v)].add(i_v)

    deleted_by_ib = collections.defaultdict(set)
    deleted_by_bm = collections.defaultdict(set)
    for ind, brand, model in targets:
        deleted_by_ib[(ind, brand)].add(model)
        deleted_by_bm[(brand, model)].add(ind)

    def _bm_deleted(b_v, m_v, partner_b, partner_m):
        del_inds = deleted_by_bm.get((b_v, m_v))
        if not del_inds:
            return False
        inds = known_inds_by_bm.get((b_v, m_v)) or set()
        if len(inds) <= 1:
            return (not inds) or bool(inds & del_inds)
        p_inds = known_inds_by_bm.get((partner_b, partner_m)) or set()
        effective = (inds & p_inds) if p_inds else inds
        return bool(effective & del_inds)

    # 1) 产品树（删行 + 清理剩余行的悬空 上一代产品 引用）
    if '产品树' in work_tables:
        old_tree = work_tables['产品树']
        new_tree = []
        tree_changed_n = 0
        for r in old_tree:
            ri = (r.get('产业') or '').strip()
            rb = (r.get('品牌') or '').strip()
            rm = (r.get('型号') or '').strip()
            if (ri, rb, rm) in targets:
                tree_changed_n += 1
                continue
            del_mods = deleted_by_ib.get((ri, rb))
            r_prev = (r.get('上一代产品') or '').strip()
            if del_mods and r_prev:
                next_prev = _strip_prev_gen_models(r_prev, del_mods)
                if next_prev != r_prev:
                    r_copy = dict(r)
                    r_copy['上一代产品'] = next_prev
                    new_tree.append(r_copy)
                    tree_changed_n += 1
                    continue
            new_tree.append(r)
        if tree_changed_n:
            work_tables['产品树'] = new_tree
            changed_counts['产品树'] += tree_changed_n

    # 2) 价格主表
    if '价格主表' in work_tables:
        old_price = work_tables['价格主表']
        new_price = []
        removed = 0
        for r in old_price:
            k = ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
            if k in targets:
                removed += 1
                continue
            new_price.append(r)
        if removed:
            work_tables['价格主表'] = new_price
            changed_counts['价格主表'] += removed

    # 3) 看板价格表（direct-maintained 模式）+ 清理 manualDisplayLocks
    if is_direct_dash and T.DASHBOARD_PRICE_TABLE in work_tables:
        old_dash = work_tables[T.DASHBOARD_PRICE_TABLE]
        new_dash = []
        removed = 0
        for r in old_dash:
            k = ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
            if k in targets:
                removed += 1
                if manual_locks_ref['locks'] is not None:
                    uk_str = '\x1f'.join(T.dashboard_unit_key_of(r))
                    if uk_str in manual_locks_ref['locks']:
                        manual_locks_ref['locks'].discard(uk_str)
                        manual_locks_ref['changed'] = True
                continue
            new_dash.append(r)
        if removed:
            work_tables[T.DASHBOARD_PRICE_TABLE] = new_dash
            changed_counts[T.DASHBOARD_PRICE_TABLE] += removed

    # 4) 对标表（主侧或竞品侧任一命中均剔除）
    if '对标表' in work_tables:
        old_bench = work_tables['对标表']
        new_bench = []
        removed = 0
        for r in old_bench:
            mb = (r.get('主品牌') or '').strip()
            mm = (r.get('主型号') or '').strip()
            cb = (r.get('竞品品牌') or '').strip()
            cm = (r.get('竞品型号') or '').strip()
            if _bm_deleted(mb, mm, cb, cm) or _bm_deleted(cb, cm, mb, mm):
                removed += 1
                continue
            new_bench.append(r)
        if removed:
            work_tables['对标表'] = new_bench
            changed_counts['对标表'] += removed

    # 5) 国家产业默认呈现
    if '国家产业默认呈现' in work_tables:
        old_pres = work_tables['国家产业默认呈现']
        new_pres = []
        removed = 0
        for r in old_pres:
            k = ((r.get('产业') or '').strip(), (r.get('主品牌') or '').strip(), (r.get('主型号') or '').strip())
            if k in targets:
                removed += 1
                continue
            new_pres.append(r)
        if removed:
            work_tables['国家产业默认呈现'] = new_pres
            changed_counts['国家产业默认呈现'] += removed

    # 6) 链接运营表
    if '链接运营表' in work_tables:
        old_links = work_tables['链接运营表']
        new_links = []
        removed = 0
        for r in old_links:
            ri = (r.get('产业') or '').strip()
            rb = (r.get('品牌') or '').strip()
            rm = (r.get('型号') or '').strip()
            hit = (ri, rb, rm) in targets if ri else bool(deleted_by_bm.get((rb, rm)))
            if hit:
                removed += 1
                continue
            new_links.append(r)
        if removed:
            work_tables['链接运营表'] = new_links
            changed_counts['链接运营表'] += removed

    # 7) 销量表
    if '销量表' in work_tables:
        old_sales = work_tables['销量表']
        new_sales = []
        removed = 0
        for r in old_sales:
            k = ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
            if k in targets:
                removed += 1
                continue
            new_sales.append(r)
        if removed:
            work_tables['销量表'] = new_sales
            changed_counts['销量表'] += removed

    # 8) 补采任务
    if '补采任务' in work_tables:
        old_tasks = work_tables['补采任务']
        new_tasks = []
        removed = 0
        for r in old_tasks:
            k = ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
            if k in targets:
                removed += 1
                continue
            new_tasks.append(r)
        if removed:
            work_tables['补采任务'] = new_tasks
            changed_counts['补采任务'] += removed


def _validate_model_targets(raw_models, action_name):
    if not isinstance(raw_models, list) or not raw_models:
        raise ValueError(f'{action_name} 的 models 必须是非空数组')
    out = []
    seen = set()
    for m in raw_models:
        if not isinstance(m, dict):
            raise ValueError(f'{action_name} 的 models 项必须是对象')
        ind = str(m.get('industry') or '').strip()
        br = str(m.get('brand') or '').strip()
        mod = str(m.get('model') or '').strip()
        if not ind or not br or not mod:
            raise ValueError(f'{action_name} 的每个型号项必须包含 industry / brand / model')
        k = (ind, br, mod)
        if k not in seen:
            seen.add(k)
            out.append({'industry': ind, 'brand': br, 'model': mod})
    return out


def _validate_single_action(item):
    if not isinstance(item, dict):
        raise ValueError('治理操作项必须是对象')
    action = str(item.get('action') or '').strip()
    if action == 'merge_series':
        industry = str(item.get('industry') or '').strip()
        brand = str(item.get('brand') or '').strip()
        clear_series = bool(item.get('clearSeries'))
        target_series = '' if clear_series else str(item.get('targetSeries') or '').strip()
        raw_sources = item.get('sourceSeries')
        if not industry or not brand or (not clear_series and not target_series):
            raise ValueError('merge_series 缺少 industry / brand / targetSeries 参数')
        if not isinstance(raw_sources, list) or not raw_sources:
            raise ValueError('merge_series 的 sourceSeries 必须是非空数组')
        # 允许 sourceSeries 包含空串 ''（把「未指定系列」归入某系列）
        source_series = []
        seen_s = set()
        for x in raw_sources:
            s_val = str(x if x is not None else '').strip()
            if s_val in seen_s:
                continue
            if not s_val and clear_series:
                continue
            seen_s.add(s_val)
            source_series.append(s_val)
        if not source_series:
            raise ValueError('merge_series 的 sourceSeries 不能为空')
        target_brand = str(item.get('targetBrand') or '').strip() or brand
        raw_only = item.get('onlyModels')
        if raw_only is not None and not isinstance(raw_only, list):
            raise ValueError('onlyModels 必须是数组')
        only_models = [str(x or '').strip() for x in (raw_only or ()) if str(x or '').strip()]
        return {
            'action': 'merge_series',
            'industry': industry,
            'brand': brand,
            'sourceSeries': source_series,
            'targetSeries': target_series,
            'clearSeries': clear_series,
            'targetBrand': target_brand,
            'onlyModels': only_models,
        }
    if action == 'merge_models':
        industry = str(item.get('industry') or '').strip()
        brand = str(item.get('brand') or '').strip()
        source_model = str(item.get('sourceModel') or '').strip()
        target_model = str(item.get('targetModel') or '').strip()
        if not industry or not brand or not source_model or not target_model:
            raise ValueError('merge_models 缺少 industry / brand / sourceModel / targetModel 参数')
        target_brand = str(item.get('targetBrand') or '').strip() or brand
        target_series = str(item.get('targetSeries') or '').strip()
        if target_brand == brand and source_model == target_model and not target_series:
            raise ValueError('merge_models 源型号与目标型号相同')
        return {
            'action': 'merge_models',
            'industry': industry,
            'brand': brand,
            'sourceModel': source_model,
            'targetModel': target_model,
            'targetBrand': target_brand,
            'targetSeries': target_series,
        }
    if action == 'edit_model':
        industry = str(item.get('industry') or '').strip()
        brand = str(item.get('brand') or '').strip()
        model = str(item.get('model') or '').strip()
        if not industry or not brand or not model:
            raise ValueError('edit_model 缺少 industry / brand / model 参数')
        target_brand = str(item.get('targetBrand') or '').strip() or brand
        target_model = str(item.get('targetModel') or '').strip() or model
        has_series = 'targetSeries' in item
        target_series = str(item.get('targetSeries') if item.get('targetSeries') is not None else '').strip() if has_series else None
        has_mkt = 'marketingName' in item
        marketing_name = str(item.get('marketingName') if item.get('marketingName') is not None else '').strip() if has_mkt else None
        has_prev = 'prevGen' in item
        prev_gen = str(item.get('prevGen') if item.get('prevGen') is not None else '').strip() if has_prev else None
        return {
            'action': 'edit_model',
            'industry': industry,
            'brand': brand,
            'model': model,
            'targetBrand': target_brand,
            'targetModel': target_model,
            'targetSeries': target_series,
            'marketingName': marketing_name,
            'prevGen': prev_gen,
        }
    if action == 'batch_set_series':
        models = _validate_model_targets(item.get('models'), 'batch_set_series')
        target_series = str(item.get('targetSeries') if item.get('targetSeries') is not None else '').strip()
        return {
            'action': 'batch_set_series',
            'models': models,
            'targetSeries': target_series,
        }
    if action == 'delete_models':
        models = _validate_model_targets(item.get('models'), 'delete_models')
        return {
            'action': 'delete_models',
            'models': models,
        }
    raise ValueError(f'不支持的产品树治理操作：{action}')


def _execute_single_action(work_tables, store, act, is_direct_dash, manual_locks_ref, changed_counts):
    action = act['action']

    if action == 'delete_models':
        targets = {(m['industry'], m['brand'], m['model']) for m in act['models']}
        _cascade_delete_models(
            work_tables, targets, is_direct_dash, manual_locks_ref, changed_counts,
        )
        return

    if action == 'batch_set_series':
        targets = {(m['industry'], m['brand'], m['model']) for m in act['models']}
        target_series = act['targetSeries']
        old_tree = work_tables.get('产品树') or []
        new_tree = []
        tree_changed_n = 0
        seen_in_tree = set()
        for r in old_tree:
            k = ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
            if k in targets:
                seen_in_tree.add(k)
                if (r.get('系列') or '').strip() != target_series:
                    r_new = dict(r)
                    r_new['系列'] = target_series
                    new_tree.append(r_new)
                    tree_changed_n += 1
                    continue
            new_tree.append(r)
        # 若某目标型号仅存在于价格表而未在产品树登记，设置非空系列时补建 1 行产品树记录
        if target_series:
            for m in act['models']:
                k = (m['industry'], m['brand'], m['model'])
                if k not in seen_in_tree:
                    new_tree.append({
                        '行ID': T.next_row_id('产品树', new_tree),
                        '产业': m['industry'],
                        '品牌': m['brand'],
                        '型号': m['model'],
                        '系列': target_series,
                        '传播名': '',
                        '配置1': '',
                        '配置2': '',
                        '配置3': '',
                        '配置4': '',
                        '配置5': '',
                        '上一代产品': '',
                    })
                    tree_changed_n += 1
        if tree_changed_n:
            work_tables['产品树'] = new_tree
            changed_counts['产品树'] += tree_changed_n
        return

    if action == 'edit_model':
        industry = act['industry']
        brand = act['brand']
        model = act['model']
        target_brand = act['targetBrand']
        target_model = act['targetModel']
        target_series = act['targetSeries']
        marketing_name = act['marketingName']
        prev_gen = act['prevGen']
        renaming = (target_brand != brand or target_model != model)

        old_tree = work_tables.get('产品树') or []
        tagged_tree = []
        tree_changed_n = 0
        matched_src = False
        for r in old_tree:
            r_ind = (r.get('产业') or '').strip()
            r_brand = (r.get('品牌') or '').strip()
            r_model = (r.get('型号') or '').strip()
            r_prev = (r.get('上一代产品') or '').strip()

            is_src = (r_ind == industry and r_brand == brand and r_model == model)
            r_mod = None
            if is_src:
                matched_src = True
                r_cand = dict(r)
                changed = False
                if r_cand.get('品牌') != target_brand:
                    r_cand['品牌'] = target_brand
                    changed = True
                if r_cand.get('型号') != target_model:
                    r_cand['型号'] = target_model
                    changed = True
                if target_series is not None and (r_cand.get('系列') or '').strip() != target_series:
                    r_cand['系列'] = target_series
                    changed = True
                if marketing_name is not None and (r_cand.get('传播名') or '').strip() != marketing_name:
                    r_cand['传播名'] = marketing_name
                    changed = True
                if prev_gen is not None and (r_cand.get('上一代产品') or '').strip() != prev_gen:
                    r_cand['上一代产品'] = prev_gen
                    changed = True
                if changed:
                    r_mod = r_cand

            # 更名/合并型号时，同步更新其他型号对源型号的「上一代产品」引用
            if renaming and not is_src:
                cur_row = r_mod or r
                cur_own_model = (cur_row.get('型号') or '').strip()
                if r_ind == industry and r_brand in (brand, target_brand) and r_prev and model in r_prev:
                    next_prev = _rewrite_prev_gen_text(r_prev, model, target_model, cur_own_model)
                    if next_prev != r_prev:
                        r_mod = dict(cur_row)
                        r_mod['上一代产品'] = next_prev

            if r_mod is not None:
                tagged_tree.append((True, r_mod))
                tree_changed_n += 1
            else:
                tagged_tree.append((False, r))

        if not matched_src:
            # 型号此前仅出现在价格表、未登记产品树：补写 1 条产品树记录以便保存系列/传播名/上一代
            new_row = {
                '行ID': T.next_row_id('产品树', old_tree),
                '产业': industry,
                '品牌': target_brand,
                '型号': target_model,
                '系列': target_series or '',
                '传播名': marketing_name or '',
                '配置1': '',
                '配置2': '',
                '配置3': '',
                '配置4': '',
                '配置5': '',
                '上一代产品': prev_gen or '',
            }
            tagged_tree.append((True, new_row))
            tree_changed_n += 1

        if tree_changed_n:
            work_tables['产品树'] = _dedup_product_tree(tagged_tree) if renaming else [r for _, r in tagged_tree]
            changed_counts['产品树'] += tree_changed_n

        if renaming:
            _cascade_brand_model_rename(
                work_tables,
                store,
                industry,
                brand,
                {model: target_model},
                target_brand,
                is_direct_dash,
                manual_locks_ref,
                changed_counts,
            )
        return

    industry = act['industry']
    brand = act['brand']

    if action == 'merge_series':
        source_set = set(act['sourceSeries'])
        only_set = set(act['onlyModels'])
        target_brand = act['targetBrand']
        target_series = act['targetSeries']
        cross_brand = target_brand != brand

        old_tree = work_tables.get('产品树') or []
        tagged_tree = []
        affected_models = set()
        tree_changed_n = 0
        for r in old_tree:
            r_ind = (r.get('产业') or '').strip()
            r_brand = (r.get('品牌') or '').strip()
            r_series = (r.get('系列') or '').strip()
            r_model = (r.get('型号') or '').strip()
            if (
                r_ind == industry
                and r_brand == brand
                and r_series in source_set
                and (not only_set or r_model in only_set)
            ):
                if cross_brand or r_series != target_series:
                    r_new = dict(r)
                    r_new['品牌'] = target_brand
                    r_new['系列'] = target_series
                    tagged_tree.append((True, r_new))
                    tree_changed_n += 1
                    if r_model:
                        affected_models.add(r_model)
                    continue
            tagged_tree.append((False, r))

        if tree_changed_n:
            work_tables['产品树'] = _dedup_product_tree(tagged_tree)
            changed_counts['产品树'] += tree_changed_n

        if cross_brand:
            if only_set:
                affected_models.update(only_set)
            if affected_models:
                model_map = {m: m for m in affected_models}
                _cascade_brand_model_rename(
                    work_tables,
                    store,
                    industry,
                    brand,
                    model_map,
                    target_brand,
                    is_direct_dash,
                    manual_locks_ref,
                    changed_counts,
                )
        return

    # action == 'merge_models'
    source_model = act['sourceModel']
    target_model = act['targetModel']
    target_brand = act['targetBrand']
    explicit_target_series = act['targetSeries']

    old_tree = work_tables.get('产品树') or []
    # 若未显式指定 targetSeries，优先继承目标型号在产品树中既有的非空系列
    inferred_target_series = explicit_target_series
    if not inferred_target_series:
        for r in old_tree:
            if (
                (r.get('产业') or '').strip() == industry
                and (r.get('品牌') or '').strip() == target_brand
                and (r.get('型号') or '').strip() == target_model
            ):
                ts = (r.get('系列') or '').strip()
                if ts:
                    inferred_target_series = ts
                    break

    tagged_tree = []
    tree_changed_n = 0
    for r in old_tree:
        r_ind = (r.get('产业') or '').strip()
        r_brand = (r.get('品牌') or '').strip()
        r_model = (r.get('型号') or '').strip()
        r_series = (r.get('系列') or '').strip()
        r_prev = (r.get('上一代产品') or '').strip()

        is_src = (r_ind == industry and r_brand == brand and r_model == source_model)
        is_dst = (r_ind == industry and r_brand == target_brand and r_model == target_model)

        r_mod = None
        if is_src:
            r_mod = dict(r)
            r_mod['品牌'] = target_brand
            r_mod['型号'] = target_model
            if inferred_target_series:
                r_mod['系列'] = inferred_target_series
        elif is_dst and explicit_target_series and r_series != explicit_target_series:
            r_mod = dict(r)
            r_mod['系列'] = explicit_target_series

        # 同步更新「上一代产品」引用（同产业同品牌/目标品牌下指向 source_model 的条目）
        cur_row = r_mod or r
        cur_own_model = (cur_row.get('型号') or '').strip()
        if r_ind == industry and r_brand in (brand, target_brand) and r_prev and source_model in r_prev:
            next_prev = _rewrite_prev_gen_text(r_prev, source_model, target_model, cur_own_model)
            if next_prev != r_prev:
                r_mod = dict(cur_row)
                r_mod['上一代产品'] = next_prev

        if r_mod is not None:
            tagged_tree.append((True, r_mod))
            tree_changed_n += 1
        else:
            tagged_tree.append((False, r))

    if tree_changed_n:
        work_tables['产品树'] = _dedup_product_tree(tagged_tree)
        changed_counts['产品树'] += tree_changed_n

    if target_brand != brand or target_model != source_model:
        _cascade_brand_model_rename(
            work_tables,
            store,
            industry,
            brand,
            {source_model: target_model},
            target_brand,
            is_direct_dash,
            manual_locks_ref,
            changed_counts,
        )


def apply_taxonomy_action(store, payload, operator='system', expected_version=None):
    """执行产品树分类治理（merge_series / merge_models / batch）：
    单次写前备份 + 跨 7 表原子提交（CSV / MySQL 双模）+ 重打包与看板发布层同步。"""
    if not isinstance(payload, dict):
        raise ValueError('请求体必须是 JSON 对象')
    top_action = str(payload.get('action') or '').strip()
    if top_action == 'batch':
        raw_actions = payload.get('actions')
        if not isinstance(raw_actions, list) or not raw_actions:
            raise ValueError('batch 的 actions 必须是非空数组')
        actions = [_validate_single_action(item) for item in raw_actions]
    elif top_action in ('merge_series', 'merge_models', 'edit_model', 'batch_set_series', 'delete_models'):
        actions = [_validate_single_action(payload)]
    else:
        raise ValueError(f'不支持的产品树治理操作：{top_action}')

    with store._publish_lock:
        with store.lock:
            store._check_expected_version_locked(expected_version)

            is_direct_dash = (
                getattr(store, '_explicit_dash_source', 'from-raw') == 'direct-maintained'
                and T.DASHBOARD_PRICE_TABLE in store.tables
            )

            # 浅拷贝表列表，绝不原地修改 store.tables 中的旧行 dict（确保备份与 MySQL smart-diff 完整准确）
            work_tables = {}
            for tname in CASCADE_TABLES:
                if tname in store.tables:
                    work_tables[tname] = list(store.tables.get(tname) or ())

            cur_manual_locks = set(store._get_manual_display_locks_locked())
            manual_locks_ref = {
                'locks': set(cur_manual_locks) if cur_manual_locks else None,
                'changed': False,
            }
            changed_counts = collections.Counter()

            for act in actions:
                _execute_single_action(
                    work_tables, store, act, is_direct_dash, manual_locks_ref, changed_counts,
                )

            # 若产品树发生系列变更，同步将最新「系列」下沉刷新到价格主表与直维看板价格表，确保两层系列永不漂移
            if '产品树' in work_tables and changed_counts.get('产品树', 0) > 0:
                latest_series_by_m = {}
                seen_models_in_tree = set()
                for tr in work_tables['产品树']:
                    mk = ((tr.get('产业') or '').strip(), (tr.get('品牌') or '').strip(), (tr.get('型号') or '').strip())
                    if not mk[0] or not mk[1] or not mk[2]:
                        continue
                    seen_models_in_tree.add(mk)
                    sv = (tr.get('系列') or '').strip()
                    if sv and mk not in latest_series_by_m:
                        latest_series_by_m[mk] = sv
                for pt_name in ('价格主表', T.DASHBOARD_PRICE_TABLE):
                    if pt_name not in work_tables:
                        continue
                    if pt_name == T.DASHBOARD_PRICE_TABLE and not is_direct_dash:
                        continue
                    pt_rows = work_tables[pt_name]
                    next_pt_rows = []
                    pt_ser_changed = 0
                    for pr in pt_rows:
                        mk = ((pr.get('产业') or '').strip(), (pr.get('品牌') or '').strip(), (pr.get('型号') or '').strip())
                        if mk in seen_models_in_tree:
                            want_ser = latest_series_by_m.get(mk, '')
                            if (pr.get('系列') or '').strip() != want_ser:
                                pr_new = dict(pr)
                                pr_new['系列'] = want_ser
                                next_pt_rows.append(pr_new)
                                pt_ser_changed += 1
                                continue
                        next_pt_rows.append(pr)
                    if pt_ser_changed:
                        work_tables[pt_name] = next_pt_rows
                        changed_counts[pt_name] += pt_ser_changed

            staged = {}
            updated_tables = []
            for tname in CASCADE_TABLES:
                if tname not in work_tables:
                    continue
                if tname == T.DASHBOARD_PRICE_TABLE and not is_direct_dash:
                    continue
                cols = list(store.columns.get(tname) or T.schema_of(tname)['columns'])
                old_rows = store.tables.get(tname) or []
                new_rows = work_tables[tname]
                if _rows_differ(cols, old_rows, new_rows):
                    staged[tname] = (cols, new_rows)
                    updated_tables.append(tname)

            updated_tables_map = {t: max(1, int(changed_counts[t])) for t in updated_tables}
            total_changed_rows = sum(updated_tables_map.values())
            backup_id = None
            published = False

            if staged:
                touched = list(staged.keys())
                row_counts = {t: len(store.tables.get(t, [])) for t in touched}
                if top_action == 'batch':
                    reason_str = f'产品树批量治理({len(actions)}项)-{total_changed_rows}行'
                elif top_action == 'merge_series':
                    a0 = actions[0]
                    dst_lbl = a0['targetSeries'] or '不指定系列'
                    reason_str = f'产品树系列归一-{a0["brand"]}->{a0["targetBrand"]}/{dst_lbl}-{total_changed_rows}行'
                elif top_action == 'edit_model':
                    a0 = actions[0]
                    reason_str = f'产品树型号编辑-{a0["brand"]} {a0["model"]}->{a0["targetBrand"]} {a0["targetModel"]}-{total_changed_rows}行'
                elif top_action == 'batch_set_series':
                    a0 = actions[0]
                    dst_lbl = a0['targetSeries'] or '不指定系列'
                    reason_str = f'产品树批量设系列({len(a0["models"])}款)->{dst_lbl}-{total_changed_rows}行'
                elif top_action == 'delete_models':
                    a0 = actions[0]
                    reason_str = f'产品树级联删型号({len(a0["models"])}款)-{total_changed_rows}行'
                else:
                    a0 = actions[0]
                    reason_str = f'产品树型号归并-{a0["brand"]} {a0["sourceModel"]}->{a0["targetModel"]}-{total_changed_rows}行'

                backup_id = store._create_backup_with_gov_locked(
                    touched, reason_str, operator, row_counts=row_counts,
                )
                store._commit(staged)
                if manual_locks_ref['changed'] and manual_locks_ref['locks'] is not None:
                    store._save_manual_display_locks_locked(manual_locks_ref['locks'])

                for tname, payload_t in staged.items():
                    store.columns[tname] = list(payload_t[0])
                    store.tables[tname] = payload_t[1]

                folded_dash = None
                if not is_direct_dash and '价格主表' in staged:
                    folded_dash, _ = pack_builder.pick_dashboard_price_rows(store.tables.get('价格主表') or [])
                    store.tables[T.DASHBOARD_PRICE_TABLE] = folded_dash
                    store._prune_load_state_locked(set(staged.keys()) | {T.DASHBOARD_PRICE_TABLE})
                else:
                    store._prune_load_state_locked(staged.keys())

                store._refresh_versions_locked(folded_dash_rows=folded_dash)
                store._repack()

                sync_touched = set(staged.keys())
                if not is_direct_dash and '价格主表' in staged:
                    sync_touched.add(T.DASHBOARD_PRICE_TABLE)
                if any(t == T.DASHBOARD_PRICE_TABLE or t in T.DASHBOARD_SHARED_TABLES for t in sync_touched):
                    manifest = store._sync_live_dashboard_locked(
                        operator=operator, allow_empty=True, touched_tables=sync_touched,
                    )
                    published = manifest is not None

            if not updated_tables:
                msg = '未命中需要修改的记录，数据未变更'
            elif top_action == 'batch':
                msg = f'已完成 {len(actions)} 项产品树批量操作（更新 {len(updated_tables)} 张表、{total_changed_rows} 行，已自动备份）'
            elif top_action == 'merge_series':
                a0 = actions[0]
                src_lbl = '、'.join(s or '未指定系列' for s in a0['sourceSeries'])
                dst_lbl = a0['targetSeries'] or '不指定系列'
                if a0['targetBrand'] != a0['brand']:
                    msg = (
                        f'已将 {a0["brand"]} 系列「{src_lbl}」跨表迁移至 '
                        f'{a0["targetBrand"]} /「{dst_lbl}」（更新 {len(updated_tables)} 张表、{total_changed_rows} 行）'
                    )
                elif not a0['targetSeries']:
                    msg = f'已清空 {a0["brand"]}「{src_lbl}」的系列标注（设为不指定系列，更新 {total_changed_rows} 行）'
                else:
                    msg = (
                        f'已将 {a0["brand"]} 系列「{src_lbl}」归一至「{dst_lbl}」'
                        f'（更新 {total_changed_rows} 行）'
                    )
            elif top_action == 'edit_model':
                a0 = actions[0]
                if a0['targetBrand'] != a0['brand'] or a0['targetModel'] != a0['model']:
                    msg = (
                        f'已将 {a0["brand"]}「{a0["model"]}」更新并跨表级联至 '
                        f'{a0["targetBrand"]}「{a0["targetModel"]}」（更新 {len(updated_tables)} 张表、{total_changed_rows} 行）'
                    )
                else:
                    msg = f'已更新 {a0["brand"]}「{a0["model"]}」产品树信息（更新 {total_changed_rows} 行）'
            elif top_action == 'batch_set_series':
                a0 = actions[0]
                if a0['targetSeries']:
                    msg = f'已将 {len(a0["models"])} 款型号的系列设为「{a0["targetSeries"]}」（更新 {total_changed_rows} 行）'
                else:
                    msg = f'已清空 {len(a0["models"])} 款型号的系列（设为不指定系列，更新 {total_changed_rows} 行）'
            elif top_action == 'delete_models':
                a0 = actions[0]
                msg = (
                    f'已从 {len(updated_tables)} 张关联表中级联删除 {len(a0["models"])} 款型号'
                    f'（共清理 {total_changed_rows} 行，可一键撤销）'
                )
            else:
                a0 = actions[0]
                msg = (
                    f'已将 {a0["brand"]}「{a0["sourceModel"]}」跨表归并至 '
                    f'{a0["targetBrand"]}「{a0["targetModel"]}」（更新 {len(updated_tables)} 张表、{total_changed_rows} 行）'
                )

            return {
                'ok': True,
                'backupId': backup_id,
                'tablesVersion': store.tables_version(),
                'updatedTables': updated_tables_map,
                'totalChangedRows': total_changed_rows,
                'published': published,
                'message': msg,
            }
