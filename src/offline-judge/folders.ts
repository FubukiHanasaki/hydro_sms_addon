// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { ImportError, type Contest, type InputRow } from './types';
export function matchesFolderFile(row:InputRow):boolean {
  if(!row.contestantName)return true;
  if(row.blank&&!row.file&&!row.problemFolder&&!row.code)return true;
  if(!row.problemFolder||!row.file)return false;
  const file=row.file.split('/').pop()!,dot=file.lastIndexOf('.');
  const stem=file.slice(0,dot).toLowerCase();
  return dot>0 && (stem===row.problemFolder.toLowerCase() || stem==='main');
}
export function applyFolderMapping(rows: InputRow[], contest: Contest, value: unknown): InputRow[] {
  if (value === undefined) return rows;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !['people','problems','files','languages'].includes(k))) throw new ImportError(400,'匹配设置无效');
  const data=value as Record<string,unknown>,people=data.people??{},problems=data.problems??{},files=data.files??{},languages=data.languages??{};
  for(const group of [people,problems,files,languages])if(!group||typeof group!=='object'||Array.isArray(group)||Object.keys(group).length>500)throw new ImportError(400,'匹配设置无效');
  const names=new Set(rows.map(r=>r.contestantName)),folders=new Set(rows.map(r=>r.problemFolder));
  for(const [key,v]of Object.entries(people))if(!names.has(key)||!Number.isSafeInteger(v)||(v as number)<=0)throw new ImportError(400,'选手匹配需要有效 UID');
  for(const [key,v]of Object.entries(problems))if(!folders.has(key)||!Number.isSafeInteger(v)||!contest.pids.includes(v as number))throw new ImportError(400,'题目匹配超出当前比赛');
  const paths=new Set(rows.filter(r=>r.file).map(r=>r.file));
  for(const [key,v]of Object.entries(files))if(!paths.has(key)||typeof v!=='boolean')throw new ImportError(400,'文件选择无效');
  for(const [key,v] of Object.entries(languages))
    if (!paths.has(key) || typeof v !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,63}$/.test(v)) throw new ImportError(400,'文件语言无效');
  return rows.map(row=>({...row,
    ...row.file && Object.hasOwn(languages,row.file) ? {language:(languages as Record<string,string>)[row.file]} : {},
    ...row.file&&Object.hasOwn(files,row.file)?{excluded:!(files as Record<string,boolean>)[row.file]}:{},...row.contestantName&&Object.hasOwn(people,row.contestantName)?{uid:(people as Record<string,number>)[row.contestantName],manualUid:true,...row.directoryOnly?{excluded:false}:{}}:{},...row.problemFolder&&Object.hasOwn(problems,row.problemFolder)?{problem:String((problems as Record<string,number>)[row.problemFolder]),manualProblem:true}:{}}));
}
