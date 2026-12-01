// GSAP 独立 chunk（2026-12-01 C3）：只经 useTierFrames 的 import() 按需加载，不进首屏 bundle。
// 文件名即 chunk 名（dist/assets/gsapChunk-*.js），build 后可直接核对 index chunk 不含 gsap。
export { gsap } from 'gsap';
