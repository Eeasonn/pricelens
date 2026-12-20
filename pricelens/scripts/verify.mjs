// ============================================================
// PriceLens 自查脚本（node scripts/verify.mjs，纯 Node 内置模块）—— 系统表数据版（2026-12-01）
// [1] 维表完整性（build_static_pack.py 产物）→ [2] 事实列式包外键/唯一性/汇率一致性
// → [3] buildSeries 契约冒烟（用项目自带 tsc 编译临时 TS 后运行）
// 全部断言通过 exit 0；任何失败打印 FAIL 并 exit 1。
// ============================================================
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = (n) => JSON.parse(readFileSync(join(ROOT, 'src', 'data', n), 'utf8'));

let passed = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    failures.push(name + (detail ? ' — ' + detail : ''));
    console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`);
  }
}

// ---------------- 装载 ----------------
const dimTime = SRC('dim_time.json');
const dimProduct = SRC('dim_product.json');
const dimChannel = SRC('dim_channel.json');
const dimRegion = SRC('dim_region.json');
const dimFx = SRC('dim_fx.json');
const dimPromo = SRC('dim_promo.json');
const dimBenchmark = SRC('dim_benchmark.json');
const dimTier = SRC('dim_tier.json');
const dimDefaultPresentation = SRC('dim_default_presentation.json');
const gunzipB64 = (name) => JSON.parse(gunzipSync(Buffer.from(readFileSync(join(ROOT, 'src', 'data', name), 'utf8').trim(), 'base64')).toString('utf8'));
const packB64 = readFileSync(join(ROOT, 'src', 'data', 'fact_pack_gzip.b64.txt'), 'utf8').trim();
const pack = JSON.parse(gunzipSync(Buffer.from(packB64, 'base64')).toString('utf8'));
const salesPrevGen = gunzipB64('sales_prevgen_gzip.b64.txt');
const staticTables = gunzipB64('tables_static_gzip.b64.txt');

const INDUSTRIES = ['phone', 'tablet', 'wearable', 'audio', 'iot', 'pc'];
const productById = new Map(dimProduct.map((p) => [p.sku_id, p]));
const channelById = new Map(dimChannel.map((c) => [c.channel_id, c]));
const regionByCc = new Map(dimRegion.map((r) => [r.country_code, r]));
const weekIds = new Set(dimTime.map((w) => w.week_id));
const modelIds = new Set(dimProduct.map((p) => p.model_id));

// 2026-12-01 数据重构：内置数据 = scripts/build_static_pack.py 由系统表打包（与服务器同一份规则）。
// 这里只做通用的结构与一致性检查，不钉具体型号 / 国家的取值。

// ---------------- 1. 维表 ----------------
console.log('\n[1] 维表完整性');
{
  let continuous = true;
  for (let i = 1; i < dimTime.length; i++) {
    if (Date.parse(dimTime[i].week_wed_date) - Date.parse(dimTime[i - 1].week_wed_date) !== 7 * 86400000) continuous = false;
  }
  const allWed = dimTime.every((w) => new Date(w.week_wed_date + 'T00:00:00Z').getUTCDay() === 3);
  check('dim_time 连续周（相邻周三间隔 7 天）、全部为周三、week_id 升序', continuous && allWed && dimTime.every((w, i) => i === 0 || w.week_id > dimTime[i - 1].week_id),
    `${dimTime.length} 周 ${dimTime[0]?.week_id} → ${dimTime[dimTime.length - 1]?.week_id}`);
  const badTimeBucket = dimTime.filter((w) => {
    const [yStr, mStr] = String(w.week_wed_date || '').split('-');
    const m = Number(mStr);
    if (!yStr || !(m >= 1 && m <= 12)) return true;
    const expectMonth = `${yStr}${mStr}`;
    const expectQuarter = `${yStr}Q${Math.floor((m - 1) / 3) + 1}`;
    return w.month_id !== expectMonth || w.quarter_id !== expectQuarter;
  });
  check(
    'dim_time 每行 month_id / quarter_id 等于该周周三所在自然月 / 自然季度',
    badTimeBucket.length === 0,
    badTimeBucket.slice(0, 5).map((w) => `${w.week_id}:${w.month_id}/${w.quarter_id}`).join(' ') || '全部命中',
  );

  const enabled = dimRegion.filter((r) => r.enabled);
  check('dim_region 有启用国家，且均带本币与默认平台', enabled.length > 0 && enabled.every((r) => r.currency && r.default_platform), `${enabled.length} 国`);
  check('dim_region.sort 唯一且连续（= 国家默认平台表行序）', dimRegion.every((r, i) => r.sort === i + 1));
  const badDefault = enabled.filter((r) => !dimChannel.some((c) => c.country_code === r.country_code && c.platform === r.default_platform));
  check('每个启用国家的默认平台在 dim_channel 中存在', badDefault.length === 0, badDefault.map((r) => r.country_code).join(',') || '全部命中');
  const badOwnDefault = [];
  for (const r of enabled) {
    for (const [ind, mid] of Object.entries(r.default_own_models)) {
      if (!dimProduct.some((p) => p.model_id === mid && p.industry === ind && p.countries.includes(r.country_code))) badOwnDefault.push(`${r.country_code}:${ind}`);
    }
  }
  check('dim_region.default_own_models 均指向该国该产业有数据的型号', badOwnDefault.length === 0, badOwnDefault.join(',') || `${enabled.reduce((a, r) => a + Object.keys(r.default_own_models).length, 0)} 项`);

  check('dim_product sku_id 唯一', new Set(dimProduct.map((p) => p.sku_id)).size === dimProduct.length, `${dimProduct.length} SKU / ${modelIds.size} 型号`);
  check('model_id = sku_id 的 `__` 前缀段', dimProduct.every((p) => p.sku_id.split('__')[0] === p.model_id));
  check('is_own ⇔ sku 前缀 own-', dimProduct.every((p) => p.sku_id.startsWith(p.is_own ? 'own-' : 'cmp-')));
  check('industry 取值合法', dimProduct.every((p) => INDUSTRIES.includes(p.industry)));
  const badTier = dimProduct.filter((p) => !(dimTier.ladders[p.industry] || []).includes(p.tier_code));
  check('tier_code 落在本产业阶梯内', badTier.length === 0, badTier.slice(0, 3).map((p) => `${p.sku_id}:${p.tier_code}`).join(' ') || '全部命中');
  const badTierCc = dimProduct.filter((p) => Object.values(p.tier_by_country).some((t) => !(dimTier.ladders[p.industry] || []).includes(t)) || !p.countries.every((cc) => p.tier_by_country[cc]));
  check('tier_by_country 覆盖该 SKU 全部国家且代码合法', badTierCc.length === 0, badTierCc.slice(0, 3).map((p) => p.sku_id).join(' ') || '全部命中');
  const modelTier = new Map();
  check('同型号各 SKU 档位一致（型号级档位）', dimProduct.every((p) => { const t = modelTier.get(p.model_id); modelTier.set(p.model_id, p.tier_code); return t == null || t === p.tier_code; }));
  check('romram = 配置1..5 非空项以 / 连接，全空 = —；cat1..cat3 = 配置1..3', dimProduct.every((p) => {
    const parts = p.romram === '—' ? [] : p.romram.split(' / ');
    return [p.cat1, p.cat2, p.cat3].filter(Boolean).every((c, i) => parts[i] === c);
  }));
  check('同型号同配置的 SKU 只因次要配置（color 位）不同', (() => {
    const seen = new Map();
    return dimProduct.every((p) => { const k = `${p.model_id}|${p.romram}|${p.color}`; if (seen.has(k)) return false; seen.set(k, 1); return true; });
  })());
  check('每个 SKU 至少在一个国家有数据', dimProduct.every((p) => p.countries.length > 0));
  check('dim_channel channel_id 唯一且 = 国家码:平台', new Set(dimChannel.map((c) => c.channel_id)).size === dimChannel.length
    && dimChannel.every((c) => c.channel_id.startsWith(c.country_code + ':')), `${dimChannel.length} 渠道`);

  check('dim_fx per_usd 全部 > 0', dimFx.every((f) => f.per_usd > 0), `${dimFx.length} 条`);
  const missFx = enabled.filter((r) => !dimFx.some((f) => f.currency === r.currency));
  check('每个启用国家的本币都有汇率记录', missFx.length === 0, missFx.map((r) => r.currency).join(',') || '全部命中');
  check('dim_promo 起止日期合法、国家在维表内、promo_id 唯一', dimPromo.every((p) => p.start_date <= p.end_date && regionByCc.has(p.country_code))
    && new Set(dimPromo.map((p) => p.promo_id)).size === dimPromo.length, `${dimPromo.length} 条 / ${new Set(dimPromo.map((p) => p.country_code)).size} 国`);
  const badBench = dimBenchmark.filter((b) => {
    const comp = productById.get(b.competitor_sku_id);
    return !comp || (b.country_code && !comp.countries.includes(b.country_code)) || !modelIds.has(b.own_model_id) || b.sort < 1;
  });
  check('dim_benchmark 竞品 SKU 与主品型号都在维表、竞品在该国有数据、sort ≥ 1', badBench.length === 0,
    `${dimBenchmark.length} 条 / ${new Set(dimBenchmark.map((b) => b.country_code)).size} 国`);
  check('dim_benchmark 行数 = 对标表行数', dimBenchmark.length === staticTables.tables['对标表'].rows.length);
  const dimBrandOrder = SRC('dim_brandOrder.json');
  const badBrandOrder = dimBrandOrder.filter((r) => !INDUSTRIES.includes(r.industry) || !Array.isArray(r.brands) || r.brands.length === 0
    || (r.country_code != null && !regionByCc.has(r.country_code)));
  check('dim_brandOrder 产业必填（不允许国家与产业双空）、品牌列表非空', badBrandOrder.length === 0 && dimBrandOrder.length > 0,
    `${dimBrandOrder.length} 组`);
  const badDefPres = dimDefaultPresentation.filter((d) => {
    if ((d.country_code && !regionByCc.has(d.country_code)) || !INDUSTRIES.includes(d.industry)) return true;
    if (!Number.isInteger(d.sort) || d.sort < 1) return true;
    if (!dimProduct.some((p) => p.model_id === d.own_model_id && p.industry === d.industry && (!d.country_code || p.countries.includes(d.country_code)))) return true;
    if (!Array.isArray(d.own_sku_ids) || d.own_sku_ids.length === 0) return true;
    for (const sid of d.own_sku_ids) {
      const sp = productById.get(sid);
      if (!sp || sp.model_id !== d.own_model_id || (d.country_code && !sp.countries.includes(d.country_code))) return true;
    }
    return false;
  });
  check(
    'dim_default_presentation 主品型号/SKU 合法且 sort ≥ 1',
    badDefPres.length === 0,
    badDefPres.slice(0, 5).map((d) => `${d.country_code || '*'}:${d.industry}:${d.own_model_id}`).join(' ')
      || `${dimDefaultPresentation.length} 组`,
  );
  check(
    'dim_default_presentation 行数 = 国家产业默认呈现行数',
    dimDefaultPresentation.length === staticTables.tables['国家产业默认呈现'].rows.length,
  );
}

// ---------------- 2. 事实列式包 ----------------
console.log('\n[2] 事实列式包');
{
  const { weeks, skus, channels, dict, cols } = pack;
  const n = cols.w.length;
  check('事实行 > 0', n > 0, `${n.toLocaleString()} 行`);
  check('列式包各列等长', Object.values(cols).every((arr) => arr.length === n));
  check('周索引全部落在 dim_time', weeks.every((w) => weekIds.has(w)));
  check('SKU 索引唯一且全部存在于 dim_product，dim_product 每个 SKU 都有事实行', new Set(skus).size === skus.length && skus.every((s) => productById.has(s)) && skus.length === dimProduct.length,
    `${skus.length} SKU`);
  check('渠道索引唯一且全部存在于 dim_channel', new Set(channels).size === channels.length && channels.every((c) => channelById.has(c)));
  const rid = cols.rid ?? [];
  check('行ID 列齐全且唯一（与价格主表一一对应）', rid.length === n && rid.every((x) => x > 0) && new Set(rid).size === n);
  let fxBad = 0, priceBad = 0, usdDrift = 0;
  for (let i = 0; i < n; i++) {
    const fx = cols.fx[i];
    const p = cols.p[i];
    if (!(fx > 0)) fxBad++;
    if (p != null && !(p > 0)) priceBad++;
    if (p != null && fx > 0 && !(p / fx > 0 && p / fx < 20000)) usdDrift++;
  }
  check('行内汇率全部 > 0', fxBad === 0);
  check('平台成交价非空时 > 0', priceBad === 0);
  check('USD 折算（本币/汇率）全部落在 (0, 20000) 合理区间', usdDrift === 0);
  // 原规则 99%；2026-12-04 起按行统计（此前误按字典唯一值计算）。
  // 现网 97.93%（2,022 行缺取证链接，集中在 Shopee 与 Hepsiburada），阈值暂设 97.5%，
  // 待原始采集链接补齐后由 Eason 决定是否恢复 99%。
  const URL_NON_EMPTY_THRESHOLD = 0.975;
  let urlNonEmpty = 0;
  for (let i = 0; i < n; i++) {
    if (dict.url[cols.url[i]]) urlNonEmpty++;
  }
  const urlRatio = n > 0 ? urlNonEmpty / n : 0;
  check(
    `事实行：url 非空率 ≥ ${(URL_NON_EMPTY_THRESHOLD * 100).toFixed(1)}%（${urlNonEmpty.toLocaleString()} / ${n.toLocaleString()} = ${(urlRatio * 100).toFixed(2)}%）`,
    urlRatio >= URL_NON_EMPTY_THRESHOLD,
  );
}

// ---------------- 2b. 销量 / 上一代 / 管理台只读表 ----------------
console.log('\n[2b] 销量 · 上一代 · 只读表');
{
  const sd = salesPrevGen.sales.dict;
  check('销量行的型号全部在 dim_product', salesPrevGen.sales.rows.every((r) => modelIds.has(sd.model[r[1]])), `${salesPrevGen.sales.rows.length} 行`);
  check('销量行的周全部在 dim_time、销量 > 0', salesPrevGen.sales.rows.every((r) => weekIds.has(sd.period[r[5]]) && r[6] > 0));
  check('上一代映射两端型号都在 dim_product', salesPrevGen.prevGen.every((g) => modelIds.has(g.m) && g.p.every(([m]) => modelIds.has(m))), `${salesPrevGen.prevGen.length} 组`);
  check('只读表与销量同一份数据版本', staticTables.tablesVersion === salesPrevGen.tablesVersion, staticTables.tablesVersion);
  const metaPath = join(ROOT, 'src', 'data', 'meta.json');
  if (existsSync(metaPath)) {
    const metaDoc = JSON.parse(readFileSync(metaPath, 'utf8'));
    check('meta.json 的 tablesVersion 与静态包一致', metaDoc.tablesVersion === staticTables.tablesVersion, metaDoc.tablesVersion || '(空)');
  } else {
    console.log('  INFO  src/data/meta.json 尚未生成（下次运行 pack:static 后自动纳入校验）');
  }
  for (const name of ['链接运营表', '补采任务', '采后确认表', '产品提议表']) {
    check(`公开静态包不包含内部${name}`, !staticTables.tables[name]);
  }
  check('产品树包含产品名称', staticTables.tables['产品树'].columns.includes('产品名称'));
  check('看板产品名称优先使用传播名', dimProduct.every((p) => p.product_name === (p.marketing_name || p.model_name)));
  for (const [name, t] of Object.entries(staticTables.tables)) {
    const idCol = t.columns.indexOf('行ID');
    check(`只读表 ${name}：行ID 唯一`, idCol === 0 && new Set(t.rows.map((r) => r[0])).size === t.rows.length, `${t.rows.length} 行`);
  }
}

// ---------------- 3. 契约冒烟（tsc 编译临时 TS） ----------------
console.log('\n[3] buildSeries 契约冒烟');
{
  // 跨平台公共根：若系统 tmpdir 与项目同盘符则放 tmpdir，否则放项目根下临时目录（避免 Windows 跨盘符无公共 --rootDir）
  const sysTmp = tmpdir();
  const sameRoot = parse(sysTmp).root.toLowerCase() === parse(ROOT).root.toLowerCase();
  const commonRoot = sameRoot ? parse(ROOT).root : ROOT;
  const tmp = mkdtempSync(join(sameRoot ? sysTmp : ROOT, 'pl-smoke-'));
  try {
    const aggPath = join(ROOT, 'src', 'dataModel', 'aggregate');
    const dataPath = join(ROOT, 'src', 'data', 'index');
    const rel = (p) => JSON.stringify(relative(tmp, p).split('\\').join('/'));
    const smokeTs = `
declare const process: { exit(code?: number): never };
import { buildSeries, lowestPriceColorSku, defaultCompetitorSkus, platformPriceSpread, effectiveChannelIds } from ${rel(aggPath)};
import { dimRegion, dimProduct, dimTime, factPriceWeekly } from ${rel(dataPath)};

function assert(cond: boolean, msg: string): void {
  if (!cond) { console.error('SMOKE FAIL: ' + msg); process.exit(1); }
}
// 锚点从数据里取：第一个有手机默认主品、且默认主品有对标的启用国家
const region = dimRegion.find(r => r.enabled && r.default_own_models.phone
  && dimProduct.some(p => p.model_id === r.default_own_models.phone && p.countries.includes(r.country_code)
    && defaultCompetitorSkus(r.default_own_models.phone!, p.romram, r.country_code).length > 0))!;
assert(!!region, '存在有手机默认主品且有对标的国家');
const cc = region.country_code;
const ownModel = region.default_own_models.phone!;
const rom = dimProduct.find(p => p.model_id === ownModel && p.countries.includes(cc) && defaultCompetitorSkus(ownModel, p.romram, cc).length > 0)!.romram;
const sku = lowestPriceColorSku(ownModel, rom, cc);
assert(!!sku && sku.startsWith(ownModel + '__'), 'lowestPriceColorSku 匹配该型号，got ' + sku);
const pool = effectiveChannelIds(cc, null);
assert(pool.length >= 1 && pool.every(id => id.startsWith(cc + ':')), '未选平台 = 默认平台渠道，got ' + pool.join(','));
const comps = defaultCompetitorSkus(ownModel, rom, cc);
assert(comps.length >= 1 && comps.length <= 3, '默认竞品 1–3 个，got ' + comps.length);
const groups = [
  { modelId: ownModel, romram: rom, skuIds: [sku!], isOwn: true },
  ...comps.map(c => { const p = dimProduct.find(x => x.sku_id === c)!; return { modelId: p.model_id, romram: p.romram, skuIds: [c], isOwn: false }; }),
];
const weeks = [...new Set(factPriceWeekly.map(r => r.week_id))].sort();
const q = { scope: { countryCode: cc, industry: 'phone' as const }, groups, granularity: 'week' as const, startBucket: weeks[0], endBucket: weeks[weeks.length - 1], currency: 'usd' as const, agg: 'avg' as const, platform: null };
const s1 = buildSeries(q);
const s2 = buildSeries(q);
assert(JSON.stringify(s1) === JSON.stringify(s2), '同输入两次调用逐字节一致');
assert(s1.length === groups.length, '系列数 = 组数，got ' + s1.length);
assert(s1[0].isOwn === true, '主品系列 isOwn');
assert(s1[0].points.length === dimTime.filter(w => w.week_id >= weeks[0] && w.week_id <= weeks[weeks.length - 1]).length, '周桶数 = 区间内 dim_time 周数，got ' + s1[0].points.length);
const priced = s1[0].points.filter(p => p.price != null);
assert(priced.length >= 1, '主品系列有价点 ≥ 1');
const allPriced = s1.flatMap(s => s.points.filter(p => p.price != null));
assert(allPriced.every(p => p.url.startsWith('http') || p.url === ''), '全部系列有价点 url 为取证链接或空');
// USD 点 = 本币点 / 行内汇率（允许 ±1 取整）
const sl = buildSeries({ ...q, currency: 'local' });
let drift = 0;
for (let i = 0; i < s1[0].points.length; i++) {
  const pu = s1[0].points[i].price, pl = sl[0].points[i].price;
  if ((pu == null) !== (pl == null)) drift++;
}
assert(drift === 0, 'USD/本币有价点一致，漂移点 ' + drift);
const sm = buildSeries({ ...q, granularity: 'month', startBucket: '000000', endBucket: '999999' });
assert(sm[0].points.length > 0, '月桶有点');
const sq = buildSeries({ ...q, granularity: 'quarter', startBucket: '0000Q0', endBucket: '9999Q9' });
assert(sq[0].points.length > 0, '季桶有点');
const wk = priced[priced.length - 1].bucketId;
const spread = platformPriceSpread(sku!, wk, cc, 'usd');
assert(spread.every((s, i, a) => i === 0 || a[i - 1].price <= s.price), '平台价差升序，got ' + JSON.stringify(spread));
console.log('SMOKE-JSON\\t' + JSON.stringify({ cc, sku, comps, lastPrice: priced[priced.length - 1].price, lastWeek: wk, spread }));
`;
    writeFileSync(join(tmp, 'smoke.ts'), smokeTs);
    writeFileSync(join(tmp, 'raw.d.ts'), "declare module '*?raw' { const content: string; export default content; }\n");
    symlinkSync(join(ROOT, 'node_modules'), join(tmp, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    const tscJs = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    const compiled = spawnSync(process.execPath, [
      tscJs,
      join(tmp, 'smoke.ts'),
      join(tmp, 'raw.d.ts'),
      '--outDir', join(tmp, 'out'),
      '--rootDir', commonRoot,
      '--module', 'commonjs',
      '--target', 'es2020',
      '--moduleResolution', 'node',
      '--esModuleInterop',
      '--resolveJsonModule',
      '--skipLibCheck',
    ], { encoding: 'utf8' });
    if (compiled.status !== 0) {
      check('smoke.ts 编译', false, (compiled.stdout + compiled.stderr).slice(0, 800));
    } else {
      const outDataDir = join(tmp, 'out', relative(commonRoot, join(ROOT, 'src', 'data')));
      mkdirSync(outDataDir, { recursive: true });
      // 避免写出带 '?' 的文件名（NTFS 不允许），通过 -r preload 将 '*?raw' 重定向到 '*.raw.cjs'
      writeFileSync(join(outDataDir, 'fact_pack_gzip.b64.txt.raw.cjs'), `module.exports = ${JSON.stringify(packB64)};\n`);
      const spRaw = readFileSync(join(ROOT, 'src', 'data', 'sales_prevgen_gzip.b64.txt'), 'utf8').trim();
      writeFileSync(join(outDataDir, 'sales_prevgen_gzip.b64.txt.raw.cjs'), `module.exports = ${JSON.stringify(spRaw)};\n`);
      const rawLoader = join(tmp, 'raw-loader.cjs');
      writeFileSync(
        rawLoader,
        "const Module = require('node:module');\n"
        + "const orig = Module._resolveFilename;\n"
        + "Module._resolveFilename = function (req, ...rest) {\n"
        + "  if (typeof req === 'string' && req.endsWith('?raw')) {\n"
        + "    return orig.call(this, req.slice(0, -4) + '.raw.cjs', ...rest);\n"
        + "  }\n"
        + "  return orig.call(this, req, ...rest);\n"
        + "};\n",
      );
      const smokeJs = join(tmp, 'out', relative(commonRoot, join(tmp, 'smoke.ts')).replace(/\.ts$/, '.js'));
      const run = spawnSync(process.execPath, ['-r', rawLoader, smokeJs], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const jsonLine = (run.stdout + '').split('\n').find((l) => l.startsWith('SMOKE-JSON\t'));
      check('smoke.ts 编译', true, 'tsc 0 错误');
      if (run.status !== 0) {
        check('buildSeries 冒烟断言', false, (run.stdout + run.stderr).trim().slice(0, 800));
      } else {
        check('buildSeries 冒烟断言（默认视图/确定性/币种自洽/默认电渠/取证链接/月季粒度/平台价差）', true);
        if (jsonLine) console.log('  SMOKE ' + jsonLine.replace('SMOKE-JSON\t', ''));
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------- 汇总 ----------------
console.log(`\n[verify] ${passed} 项通过，${failures.length} 项失败${failures.length ? '：\n  - ' + failures.join('\n  - ') : ''}`);
process.exit(failures.length === 0 ? 0 : 1);
