// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { Uint8ArrayReader, ZipReader, type Entry, type FileEntry } from '@zip.js/zip.js';
import { sourceFamily } from './languages';
import { parse } from 'csv-parse/sync';
import { ImportError, LIMITS, type InputRow } from './types';
const bad = (message: string): never => { throw new ImportError(400, message); };
export function safePath(value: string, directory = false): string {
  if (typeof value !== 'string' || value.length > 240 || !value || /[\\:\x00-\x1f\x7f]/.test(value) || value.startsWith('/') || value !== value.normalize('NFC')) bad('压缩包包含不安全的文件路径');
  const name = directory && value.endsWith('/') ? value.slice(0, -1) : value;
  if (name.split('/').some(p => !p || p === '.' || p === '..' || p.trim() !== p || p.endsWith('.'))) bad('压缩包包含不安全的文件路径');
  return name;
}
export function decodeSource(bytes:Uint8Array,name:string,encoding:unknown='auto'):{code:string;encoding:string}{
  if(typeof encoding!=='string'||!['auto','utf-8','gb18030','big5','utf-16le','utf-16be'].includes(encoding))return bad('代码编码选项无效');
  const bom=bytes[0]===0xff&&bytes[1]===0xfe?'utf-16le':bytes[0]===0xfe&&bytes[1]===0xff?'utf-16be':null;
  const choices=encoding==='auto'?(bom?[bom]:['utf-8','gb18030']):[encoding];
  for(const chosen of choices){
    let code:string;try{code=new TextDecoder(chosen,{fatal:true}).decode(bytes);}catch{continue;}
    // Decode text only; never accept binary payloads through fallback encodings.
    if(/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(code))return bad(`${name} 包含二进制内容`);
    return {code:code.replace(/^\uFEFF/,''),encoding:chosen};
  }
  return bad(`${name} 无法识别代码编码，请检查源文件是否为有效文本`);
}
export async function readArchive(bytes: Uint8Array,encoding:unknown='auto', flexible = false): Promise<InputRow[] & { ignoredFiles: string[] }> {
  decodeSource(new Uint8Array(), '代码', encoding);
  if (!bytes.length || bytes.length > LIMITS.zip) bad('ZIP 必须为 1 字节至 10 MB');
  return inspectZip(bytes,encoding,LIMITS.entries,LIMITS.expanded,async(files,directories,read)=>{
    const metadata = (p:string) => p.split('/').some(part => part.startsWith('.') || part === '__MACOSX');
    const paths = [...directories, ...files.keys()].filter(path => !metadata(path.split('/')[0]));
    const top = new Set(paths.filter(p => p.includes('/')).map(p => p.split('/')[0]));
    const outer = flexible && top.size === 1 ? [...top][0] + '/' : '';
    const manifestName = files.has('submissions.csv') ? 'submissions.csv' : outer + 'submissions.csv';
    const manifest = files.get(manifestName);
    if (!manifest) {
      const extensions:Record<string,string>={cpp:'cpp',cc:'cpp',cxx:'cpp',c:'c',pas:'pas',py:'py3',java:'java',rs:'rs'};
      const hasSrc = (base: string) => paths.some(path => path.startsWith(base + 'src/'));
      const sourcePaths = paths.filter(path => !metadata(path) && files.has(path) && sourceFamily(path));
      const direct = sourcePaths.some(p => !p.startsWith('src/') && p.split('/').length <= 3);
      const wrapped = hasSrc('') && (!direct || sourcePaths.some(p => p.startsWith('src/')));
      const root = wrapped ? 'src/' : outer && hasSrc(outer) ? outer + 'src/' : '';
      const peopleInArchive = new Set<string>(), people = new Set<string>();
      const rows:InputRow[] = [], unsupported = new Map<string,string>();
      for (const path of paths) {
        if (!path.startsWith(root) || path === root.slice(0,-1)) continue;
        const parts = path.slice(root.length).split('/');
        const person = parts[0];
        if (metadata(person)) continue;
        if (directories.has(path) || parts.length >= 2) peopleInArchive.add(person);
        if (directories.has(path) || parts.length < 2 || metadata(path)) continue;
        const file = parts.at(-1)!, dot = file.lastIndexOf('.');
        const ext = file.slice(dot+1).toLowerCase(), stem = file.slice(0,dot);
        if (dot < 1 || !(flexible ? sourceFamily(file) : Object.hasOwn(extensions,ext))) continue;
        const problem = parts.length === 2 && flexible ? stem : parts.length === 3 ? parts[1] : '';
        const valid = flexible ? problem.length > 0 && problem.length <= 80
          && (stem.toLowerCase() === problem.toLowerCase() || stem.toLowerCase() === 'main')
          : /^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(problem) && stem === problem;
        if (!valid) {
          if (flexible) unsupported.set(person,path);
          continue;
        }
        const decoded=decodeSource(await read(files.get(path)!,LIMITS.code),path,encoding),code=decoded.code;if(Buffer.byteLength(code)>LIMITS.code)bad(`${path} 转换后的代码超出大小限制`);
        rows.push({line:rows.length+1,uid:0,contestantName:person,problemFolder:problem,problem,language:extensions[ext] || 'auto',file:path,code:code.trim()?code:'',...!code.trim()?{blank:true}:{},encoding:decoded.encoding,hash:createHash('sha256').update(code.trim()?code:'').digest('hex')});people.add(person);
        if(rows.length>LIMITS.rows)bad('每批最多500条提交');
      }

      if (!peopleInArchive.size) bad('未找到选手目录，请将每位选手的代码放在独立目录内');
      for (const [person,path] of unsupported) {
        if (!people.has(person)) bad(`无法识别 ${path}，请使用「选手/题目.cpp」或「选手/题目/main.cpp」，以免误记为空白提交`);
      }
      const selected = new Set(rows.map(r => r.file));
      const ignoredFiles = [...files.keys()].filter(p => !selected.has(p));
      for(const person of peopleInArchive)if(!people.has(person))rows.push({line:rows.length+1,uid:0,contestantName:person,problem:'',file:'',language:'',code:'',hash:'',blank:true,directoryOnly:true});
      if(rows.length>LIMITS.rows)bad('每批最多500条提交');
      return Object.assign(rows,{ignoredFiles});
    }
    const csv = decodeSource(await read(manifest!, LIMITS.manifest), 'submissions.csv',encoding).code;
    let records: string[][];
    try { records = parse(csv, { bom: true, trim: flexible, skip_empty_lines: true, max_record_size: 4096, relax_column_count: false }); }
    catch { return bad('submissions.csv 格式错误'); }
    if (records.length < 2 || records.length > LIMITS.rows + 1) bad('每批需要 1–500 条提交');
    if ((flexible ? records[0].map(h=>h.trim().toLowerCase()) : records[0]).join(',') !== 'uid,problem,file,language') bad('表头必须为 uid,problem,file,language');
    const rows: InputRow[] = [], used = new Set<string>();
    for (const [index, cells] of records.slice(1).entries()) {
      const [uidText, rawProblem, rawFile, rawLanguage] = cells;
      const problem = flexible ? rawProblem.toUpperCase() : rawProblem;
      const filename = rawFile && manifestName !== 'submissions.csv' ? outer + rawFile : rawFile;
      const language = flexible && filename && !rawLanguage ? 'auto' : rawLanguage;
      if (!/^[1-9]\d{0,9}$/.test(uidText) || !Number.isSafeInteger(+uidText)) bad(`第 ${index + 2} 行 UID 无效`);
      if (!problem && !filename && !language) {
        rows.push({ line: index + 2, uid: +uidText, problem: '', file: '', language: '', code: '', hash: '', blank:true });
        continue;
      }
      if (!/^(?:[A-Z]{1,3}|[1-9]\d{0,9})$/.test(problem)) bad(`第 ${index + 2} 行题号无效`);
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,63}$/.test(language)) bad(`第 ${index + 2} 行语言无效`);
      safePath(filename);
      if (filename === manifestName || used.has(filename)) bad('每个代码文件只能引用一次');
      const entry = files.get(filename);
      if (!entry) bad(`第 ${index + 2} 行对应代码文件不存在`);
      const decoded = decodeSource(await read(entry!, LIMITS.code), filename,encoding),code=decoded.code;
      if (Buffer.byteLength(code)>LIMITS.code) bad(`${filename} 转换后的代码超出大小限制`);
      used.add(filename);
      rows.push({ line: index + 2, uid: +uidText, problem, file: filename, language, code:code.trim()?code:'',...!code.trim()?{blank:true}:{}, encoding:decoded.encoding, hash: createHash('sha256').update(code.trim()?code:'').digest('hex') });
    }
    return Object.assign(rows,{ignoredFiles:[...files.keys()].filter(p=>p!==manifestName&&!used.has(p))});
  });
}

export function unpackData(bytes:Uint8Array){
  const max=256*1024*1024;
  return inspectZip(bytes,'auto',4096,max,async(files,_,read)=>{
    const data=new Map<string,Buffer>();
    for(const [name,entry] of files){
      if(name.split('/').some(n=>n.startsWith('.')||n==='__MACOSX'))continue;
      data.set(name,Buffer.from((await read(entry,max)).buffer as ArrayBuffer));
    }
    if(!data.size)bad('压缩包没有可用文件');
    return data;
  });
}
async function inspectZip<T>(bytes:Uint8Array,encoding:unknown,maxEntries:number,max:number,
  work:(files:Map<string,FileEntry>,directories:Set<string>,read:(entry:Entry,limit:number)=>Promise<Uint8Array>)=>Promise<T>){
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false, filenameEncoding: encoding==='big5'?'big5':'gb18030' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  let expanded = 0;
  try {
    const files = new Map<string, FileEntry>();
    const names = new Set<string>(),directories=new Set<string>();
    let count = 0, declared = 0;
    for await (const entry of reader.getEntriesGenerator()) {
      if (++count > maxEntries) bad('ZIP 条目过多');
      const name = safePath(entry.filename, entry.directory);
      const key = name.toLocaleLowerCase('en-US');
      if (names.has(key)) bad('ZIP 存在重复路径或大小写冲突');
      names.add(key);
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (mode && mode !== 0x8000 && mode !== 0x4000) bad('ZIP 不允许链接或特殊文件');
      if (entry.encrypted) bad('不支持加密 ZIP');
      if (entry.directory) {directories.add(name);continue;}
      if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) bad('ZIP 文件大小无效');
      const limit = name === 'submissions.csv' ? LIMITS.manifest : max;
      if (entry.uncompressedSize > limit) bad(`${name} 超出大小限制`);
      if (![0, 8].includes(entry.compressionMethod)) bad('仅支持普通存储或 Deflate ZIP');
      if ((declared += entry.uncompressedSize) > max) bad('ZIP 解压总大小超过限制');
      files.set(name, entry);
    }
    async function read(entry: Entry, limit: number): Promise<Uint8Array> {
      if (entry.directory) return bad('不能读取目录');
      if (entry.uncompressedSize > limit) return bad(`${entry.filename} 超出大小限制`);
      const chunks: Uint8Array[] = [];
      let length = 0;
      await entry.getData(new WritableStream<Uint8Array>({
        write(chunk) {
          length += chunk.byteLength; expanded += chunk.byteLength;
          if (length > limit || expanded > max) { controller.abort(); bad('实际解压大小超过限制'); }
          chunks.push(chunk.slice());
        },
      }), { checkSignature: true, signal: controller.signal, useWebWorkers: false });
      if (length !== entry.uncompressedSize) bad('ZIP 文件大小与声明不一致');
      const result = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
      return result;
    }
    return await work(files,directories,read);
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError(400, 'ZIP 无法读取、校验失败或处理超时');
  } finally { clearTimeout(timer); await reader.close().catch(() => {}); }
}
