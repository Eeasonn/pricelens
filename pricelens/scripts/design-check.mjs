#!/usr/bin/env node
/**
 * PriceLens design-system contract check.
 *
 * This deliberately uses Node's standard library only. It keeps the design
 * contract useful in CI even when the optional Impeccable CLI is not installed.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = join(PROJECT, '..');
const failures = [];
const warnings = [];

function fail(message) {
  failures.push(message);
  console.error(`FAIL  ${message}`);
}

function pass(message) {
  console.log(`PASS  ${message}`);
}

function warn(message) {
  warnings.push(message);
  console.warn(`WARN  ${message}`);
}

function readText(path, label) {
  if (!existsSync(path)) {
    fail(`${label} 不存在：${path}`);
    return '';
  }
  return readFileSync(path, 'utf8');
}

console.log('[design] PriceLens design-system contract');

const design = readText(join(PROJECT, 'DESIGN.md'), 'DESIGN.md');
const productPath = existsSync(join(PROJECT, 'PRODUCT.md')) ? join(PROJECT, 'PRODUCT.md') : join(REPO, 'PRODUCT.md');
const product = readText(productPath, 'PRODUCT.md');
const tokens = readText(join(PROJECT, 'src', 'theme', 'tokens.ts'), 'tokens.ts');
const configPaths = [
  join(REPO, '.impeccable', 'config.json'),
  join(PROJECT, '.impeccable', 'config.json'),
];

if (design) {
  if (design.trim().length < 400) fail('DESIGN.md 过短；请记录可执行的色彩、字体、布局和组件规则。');
  else pass('DESIGN.md 已记录正式设计语言');

  for (const [label, pattern] of [
    ['token 真源引用', /tokens\.ts|设计 token/i],
    ['颜色规则', /颜色|color/i],
    ['字体规则', /字体|typography|font/i],
    ['布局或间距规则', /布局|间距|spacing|layout/i],
    ['组件规则', /组件|component/i],
  ]) {
    if (pattern.test(design)) pass(`DESIGN.md 包含${label}`);
    else fail(`DESIGN.md 缺少${label}`);
  }
}

if (product) {
  if (product.trim().length < 240) warn('PRODUCT.md 内容较短；可补充受众、核心任务和业务边界。');
  else pass('PRODUCT.md 已记录产品上下文');
  if (/PriceLens/i.test(product)) pass('PRODUCT.md 指向 PriceLens');
  else fail('PRODUCT.md 未明确产品名称 PriceLens');
}

if (tokens) {
  for (const name of ['color', 'brandColor', 'font', 'fontSize', 'space', 'radius', 'shadow']) {
    if (new RegExp(`export\\s+const\\s+${name}\\b`).test(tokens)) pass(`tokens.ts 导出 ${name}`);
    else fail(`tokens.ts 缺少导出 ${name}`);
  }
  if (/export\s+const\s+BRAND_EXTENDED_PALETTE/.test(tokens)) {
    warn('tokens.ts 含扩展品牌色板；新增品牌需确认是否属于正式产品色。');
  }
}

for (const configPath of configPaths) {
  const label = configPath.slice(REPO.length + 1);
  const configText = readText(configPath, label);
  if (!configText) continue;
  try {
    const config = JSON.parse(configText);
    if (configPath === configPaths[0]) {
      if (!Array.isArray(config.projectRoots) || !config.projectRoots.includes('pricelens')) {
        fail(`${label} 的 projectRoots 必须包含 pricelens`);
      } else pass(`${label} projectRoots 指向 pricelens`);
    }
    if (config.detector?.designSystem?.enabled === false) {
      fail(`${label} 的 Impeccable design-system 检查被关闭；正式 CI 不应关闭。`);
    } else pass(`${label} 的 Impeccable design-system 检查已启用`);
  } catch (error) {
    fail(`${label} 不是合法 JSON：${error.message}`);
  }
}

// 2026-12-01（Eason）：周次 / 日期 / 时点 / 价格等用户可见数字一律界面字体 + tabular-nums，
// 不得用等宽字体。等宽（tokens font.mono）只允许出现在管理台（行ID）。此前 DESIGN.md 把周次 ID 列为
// 「技术标记」，新写的摆位图时点、下钻面包屑都被标成了 Geist Mono——这里用静态扫描兜住。
{
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) return ent.name === '__tests__' || ent.name === 'roadshowDemo' ? [] : walk(full);
    return /\.(ts|tsx)$/.test(ent.name) ? [full] : [];
  });
  const files = ['chart', 'components', 'pages'].flatMap((d) => walk(join(PROJECT, 'src', d)));
  const offenders = files
    .filter((f) => !f.includes(`${join('pages', 'admin')}`))
    .filter((f) => /className=\{?["'][^"']*\bmono\b|font\.mono\b|className=\{[^}]*'mono'/.test(readFileSync(f, 'utf8')))
    .map((f) => relative(PROJECT, f));
  if (offenders.length) fail(`等宽字体只允许用于管理台行ID；这些文件把周次 / 数字设成了 mono：${offenders.join('、')}`);
  else pass(`可见数字未使用等宽字体（扫了 ${files.length} 个源文件；mono 只在管理台）`);
  // 筛选条时间选择器的周期值不得再被压小字号（2026-11-13 单值化后为放下两段文字压的 11px 已撤）
  const css = readText(join(PROJECT, 'src', 'index.css'), 'src/index.css');
  if (css && /\.ant-picker-input\s*>\s*input\s*\{[^}]*font-size:\s*1[0-2]px/.test(css)) fail('筛选条时间选择器的周期值被压到 12px 以下，与筛选条其他控件字号不一致');
  else if (css) pass('筛选条时间选择器的周期值未被压小字号');
}

if (warnings.length) console.log(`\n${warnings.length} 个提醒不会阻断检查。`);
if (failures.length) {
  console.error(`\n设计契约失败：${failures.length} 项`);
  process.exit(1);
}
console.log('\n设计契约通过。');
