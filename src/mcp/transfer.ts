// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { Access, ensure } from './access';
import { sha, transfer } from './files';
import { operations } from './operations';
import { choice, num, str } from './registry';

export function transferTools(a: Access) {
  const { read } = operations(a, 'files'),
    perm = 'classes.read';
  const fileId = str('本授权的文件编号', 64),
    name = str('文件名', 200),
    index = num('从零开始的分片序号', 0, 1000);
  const base64 = str('标准 Base64，分片大小以 start 返回的 block 为准', 983040);
  return {
    file_stage: {
      ...read(
        perm,
        '暂存单个文本或小文件并获取 fileId',
        { name, text: { ...str('UTF-8 文本，允许空文件', 170000), minLength: 0 }, base64 },
        ['name'],
        async (u, b, g) => {
          ensure('text' in b !== !!b.base64, '提供 text 或 base64 其中一项');
          const bytes = b.base64 ? Buffer.from(b.base64, 'base64') : Buffer.from(b.text, 'utf8');
          ensure(!b.base64 || bytes.toString('base64') === b.base64, 'Base64 无效');
          const result = await transfer(a, g, {
            action: 'start',
            name: b.name,
            sha256: sha(bytes),
            size: bytes.length,
          });
          if (bytes.length)
            await transfer(a, g, { action: 'put', fileId: result.fileId, index: 0, data: bytes.toString('base64') });
          return transfer(a, g, { action: 'finish', fileId: result.fileId });
        },
      ),
      write: true,
    },
    file_upload: {
      ...read(
        perm,
        '分片暂存大文件，依次使用 start、put、finish',
        {
          action: choice('start', 'put', 'finish'),
          name,
          fileId,
          index,
          size: num('完整文件字节数', 0, 268435456),
          sha256: str('完整文件 SHA-256 小写十六进制', 64),
          base64,
        },
        ['action'],
        (u, b, g) => transfer(a, g, { ...b, data: b.base64 }),
      ),
      write: true,
    },
    file_status: read(perm, '查看文件元数据、到期时间和已传分片', { fileId }, ['fileId'], (u, b, g) =>
      transfer(a, g, { action: 'status', fileId: b.fileId }),
    ),
    file_fetch: read(
      perm,
      '读取导出文件或附件的 Base64 分片，按序拼接并校验 SHA-256',
      { fileId, index },
      ['fileId', 'index'],
      (u, b, g) => transfer(a, g, { action: 'read', fileId: b.fileId, index: b.index }),
    ),
  };
}
