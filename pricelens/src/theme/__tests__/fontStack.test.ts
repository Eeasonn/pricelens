// ============================================================
// 自托管字体栈锁测（2026-12-04，Eason：Windows 端启用鸿蒙黑体，Mac 保持苹方）：
// 1. tokens.font.family 与 index.css 保持逐字一致，顺序锁定：
//    "Inter Variable" → Inter → -apple-system → "PingFang SC" → "HarmonyOS Sans SC" → "Microsoft YaHei"
//    （Mac 命中本地苹方零下载中文字体；Windows 命中自托管 Inter Variable + HarmonyOS Sans SC）。
// 2. main.tsx 在 index.css 之前引入自托管 fonts.css。
// 3. fonts.css 声明 Inter Variable（100 900）与 HarmonyOS Sans SC（400 / 500 / 600），
//    且每一条 url(...) 指向的本地 .woff2 文件真实存在（内网离线包自包含，不依赖外网 CDN）。
// ============================================================
import { beforeAll, describe, expect, it } from 'vitest';
import { font } from '../tokens';

interface FsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
  existsSync(path: string): boolean;
}
const fsOf = async (): Promise<FsLike> => (await import(/* @vite-ignore */ 'node:fs' as string)) as FsLike;
const urlOf = async (): Promise<{ fileURLToPath(u: URL): string }> =>
  (await import(/* @vite-ignore */ 'node:url' as string)) as { fileURLToPath(u: URL): string };

let fs: FsLike;
let srcRoot = '';
let indexCss = '';
let mainTsx = '';
let fontsCss = '';

// 按声明读取，避免把一个字体的字重误计到其他字体上。
function declarations(block: string): Map<string, string> {
  const entries = block.replace(/\/\*[\s\S]*?\*\//g, '').split(';').flatMap((decl) => {
    const idx = decl.indexOf(':');
    return idx > 0 ? [[decl.slice(0, idx).trim(), decl.slice(idx + 1).trim()] as const] : [];
  });
  return new Map(entries);
}

beforeAll(async () => {
  fs = await fsOf();
  const { fileURLToPath } = await urlOf();
  srcRoot = fileURLToPath(new URL('../../', import.meta.url));
  indexCss = fs.readFileSync(`${srcRoot}index.css`, 'utf8');
  mainTsx = fs.readFileSync(`${srcRoot}main.tsx`, 'utf8');
  fontsCss = fs.readFileSync(`${srcRoot}assets/fonts/fonts.css`, 'utf8');
});

describe('Windows 自托管字体栈（Inter Variable + HarmonyOS Sans SC）', () => {
  it('tokens.font.family 顺序：Inter Variable → PingFang SC → HarmonyOS Sans SC → Microsoft YaHei', () => {
    const f = font.family;
    const iInterVar = f.indexOf('"Inter Variable"');
    const iPingFang = f.indexOf('"PingFang SC"');
    const iHarmony = f.indexOf('"HarmonyOS Sans SC"');
    const iYaHei = f.indexOf('"Microsoft YaHei"');
    expect(iInterVar).toBeGreaterThanOrEqual(0);
    expect(iPingFang).toBeGreaterThan(iInterVar);
    expect(iHarmony).toBeGreaterThan(iPingFang);
    expect(iYaHei).toBeGreaterThan(iHarmony);
  });

  it('index.css body font-family 与 tokens.font.family 完全一致', () => {
    const body = indexCss.match(/^\s*body\s*\{([^}]*)\}/m);
    expect(declarations(body?.[1] ?? '').get('font-family')).toBe(font.family);
  });

  it('main.tsx 在 index.css 之前引入自托管 fonts.css', () => {
    const iFonts = mainTsx.indexOf("import './assets/fonts/fonts.css'");
    const iIndex = mainTsx.indexOf("import './index.css'");
    expect(iFonts).toBeGreaterThanOrEqual(0);
    expect(iIndex).toBeGreaterThan(iFonts);
  });

  it('fonts.css 声明 Inter Variable（100 900）与 HarmonyOS Sans SC（400/500/600），且所有 woff2 文件均存在', () => {
    const faces = Array.from(fontsCss.matchAll(/@font-face\s*\{([^}]*)\}/g), (m) => declarations(m[1]));
    const weightsOf = (name: string) => new Set(faces
      .filter((face) => face.get('font-family')?.replace(/^['"]|['"]$/g, '') === name)
      .map((face) => face.get('font-weight')));
    expect(weightsOf('Inter Variable')).toContain('100 900');
    for (const w of ['400', '500', '600']) {
      expect(weightsOf('HarmonyOS Sans SC')).toContain(w);
    }
    expect(fontsCss).not.toMatch(/https?:\/\/[^)]*\.woff2/i);

    const urls = Array.from(fontsCss.matchAll(/url\(['"](\.\/[^'"]+\.woff2)['"]\)/g), (m) => m[1]);
    expect(urls.length).toBeGreaterThanOrEqual(80);
    const fontsDir = `${srcRoot}assets/fonts/`;
    const missing = urls.filter((rel) => !fs.existsSync(`${fontsDir}${rel.slice(2)}`));
    expect(missing).toEqual([]);
  });
});
