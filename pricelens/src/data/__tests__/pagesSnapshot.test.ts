// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { verifyPagesSnapshot } from '../pagesSnapshot';

const abc = new Uint8Array([97, 98, 99]).buffer;
const current = { v: 1, size: 3, rows: 1, publishedAt: '2026-12-21T00:00:00Z',
  sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };

describe('GitHub.io 公开文件完整性', () => {
  it('只接受长度与 SHA-256 均符合的文件', async () => {
    await expect(verifyPagesSnapshot(abc, current)).resolves.toBeUndefined();
    await expect(verifyPagesSnapshot(abc.slice(0, 2), current)).rejects.toThrow('未下载完整');
    await expect(verifyPagesSnapshot(new Uint8Array([97, 98, 100]).buffer, current)).rejects.toThrow('校验失败');
  });
});
