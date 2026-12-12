// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { load } from 'js-yaml';
import { StorageModel, SystemModel } from 'hydrooj';
import { unpackData } from '../offline-judge/archive';
import { ensure } from './access';
import { filename } from './files';

export const utf8 = (data: Buffer) => new TextDecoder('utf8', { fatal: true }).decode(data);
export function yaml(text: string) {
  ensure(Buffer.byteLength(text) <= 512 * 1024, 'YAML 超过 512 KiB');
  let v: any;
  try {
    v = load(text, { maxAliases: 0, maxDepth: 24 });
  } catch {
    ensure(false, '请检查 YAML 语法、重复键、别名和缩进');
  }
  ensure(v && typeof v === 'object' && !Array.isArray(v), 'YAML 顶层应为键值对');
  return v;
}
export async function stored(path: string) {
  const m = await StorageModel.getMeta(path);
  ensure(m && m.size <= 256 * 1024 * 1024, '文件不存在或超过 256 MiB');
  const parts: Buffer[] = [];
  for await (const chunk of await StorageModel.get(path)) parts.push(Buffer.from(chunk));
  return Buffer.concat(parts);
}
export async function flatZip(data: Buffer) {
  const files = new Map<string, Buffer>();
  for (const [path, bytes] of await unpackData(data)) {
    const name = filename(path.split('/').pop());
    ensure(!files.has(name), '压缩包存在同名文件 ' + name);
    files.set(name, bytes);
  }
  return files;
}
export function checkQuota(sizes: number[], kind = 'problem') {
  const limit = (key: string, def: number) => Number(SystemModel.get('limit.' + kind + '_files_max' + key)) || def;
  ensure(
    sizes.length <= limit('', 1000) && sizes.reduce((a, b) => a + b, 0) <= limit('_size', 256 * 1024 * 1024),
    '超过站点文件数量或容量限制',
  );
}
const isConfig = (s: string) => /^config\.ya?ml$/i.test(s);
export function validateData(files: Map<string, Buffer>, oldConfig?: string) {
  const configs = [...files.keys()].filter(isConfig);
  ensure(
    configs.length <= 1 &&
      (!configs.length || ['config.yaml', 'config.yml', 'Config.yaml', 'Config.yml'].includes(configs[0])),
    '仅保留一份 config.yaml',
  );
  const text = configs.length ? (files.get(configs[0]) ? utf8(files.get(configs[0])!) : oldConfig) : undefined;
  const cfg = text ? yaml(text) : {};
  const allowed = new Set(
    'type subType time memory score filename checker checker_type validator interactor manager num_processes user_extra_files judge_extra_files langs subtasks cases answers time_limit_rate memory_limit_rate multi_pass detail'.split(
      ' ',
    ),
  );
  for (const key of Object.keys(cfg)) ensure(allowed.has(key), '不支持配置项 ' + key);
  ensure(
    ['default', 'interactive', 'communication', 'submit_answer', 'objective'].includes(cfg.type ?? 'default'),
    '不支持该评测类型',
  );
  const file = (x: any) => {
    const n = filename(x);
    ensure(files.has(n), '缺少引用文件 ' + n);
  };
  if (cfg.filename) filename(cfg.filename);
  for (const k of ['checker', 'validator', 'interactor', 'manager']) {
    const v = cfg[k];
    if (v != null) {
      const target = typeof v === 'object' ? v.file : v;
      if (k === 'checker' && typeof target === 'string' && /^[A-Za-z0-9_-]+$/.test(target)) continue;
      file(target);
    }
  }
  if (cfg.type === 'objective') ensure(!cfg.checker && !cfg.interactor && !cfg.validator, '客观题不能使用评测程序');
  if (cfg.type === 'interactive') ensure(cfg.interactor, '交互题缺少 interactor');
  if (cfg.type === 'communication') ensure(cfg.manager, '通信题缺少 manager');
  if (cfg.checker_type && !['default', 'strict'].includes(cfg.checker_type))
    ensure(cfg.checker, '特殊评测缺少 checker');
  for (const k of ['judge_extra_files', 'user_extra_files', 'langs', 'subtasks', 'cases']) {
    if (cfg[k] != null) ensure(Array.isArray(cfg[k]), k + ' 应是列表');
    if (k.endsWith('_files')) (cfg[k] || []).forEach(file);
  }
  function limits(v: any) {
    ensure(v && typeof v === 'object' && !Array.isArray(v), '无效的测试点或子任务');
    if (v.score != null) ensure(Number.isFinite(v.score) && v.score >= 0, '分值应是非负数');
    for (const key of ['time', 'memory'])
      if (v[key] != null) {
        const pattern = key === 'time' ? /^\d+(\.\d+)?(ms|s)?$/i : /^\d+(\.\d+)?([kmgt]b?)?$/i;
        ensure(pattern.test(String(v[key])) && parseFloat(v[key]) > 0, '不合法的 ' + key + ' 限制');
      }
  }
  limits(cfg);
  ensure(!(cfg.subtasks && cfg.cases), 'cases 和 subtasks 只能设置一项');
  const pairs = [...files.keys()].filter(
    (n) => /\.in$/i.test(n) && ['out', 'ans'].some((e) => files.has(n.slice(0, -2) + e)),
  );
  const groups = new Set<number>();
  let cases = 0;
  for (const t of cfg.subtasks || [{ cases: cfg.cases || [] }]) {
    limits(t);
    if (cfg.subtasks) {
      const id = t.id ?? groups.size + 1;
      ensure(Number.isSafeInteger(id) && id >= 0 && !groups.has(id), '子任务编号无效或重复');
      ensure(!t.if || (Array.isArray(t.if) && t.if.every((n: number) => groups.has(n))), '依赖子任务须先定义');
      ensure(!t.type || ['min', 'max', 'sum'].includes(t.type), '子任务计分应为 min、max 或 sum');
      groups.add(id);
    }
    ensure(Array.isArray(t.cases), '子任务缺少 cases');
    for (const c of t.cases) {
      limits(c);
      if (c.input != '/dev/null') file(c.input);
      if (!c.output && !cfg.checker && (!cfg.type || cfg.type === 'default'))
        ensure(false, '普通评测的测试点缺少 output');
      if (c.output && c.output != '/dev/null') file(c.output);
      cases++;
    }
  }
  return {
    type: cfg.type || 'default',
    subtasks: cfg.subtasks?.length || 0,
    explicitCases: cases,
    pairedInputs: pairs.length,
    time: cfg.time,
    memory: cfg.memory,
    filename: cfg.filename,
    checker: cfg.checker_type,
  };
}
