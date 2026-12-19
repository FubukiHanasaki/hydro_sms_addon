// Narrow compile-time boundary for the Hydro 5.0 plugin API used here.
// Hydro ships implementation .ts files; importing its complete type graph would
// type-check the host and every upstream package under this plugin's settings.
// Runtime compatibility is covered by an isolated Hydro integration run.
import type { Db } from 'mongodb';
export interface Context {
  db: { db: Db };
  server: { addServerLayer(name: string, layer: (context: any, next: () => Promise<void>) => Promise<void>): void; addLayer(name: string, layer: (context: any, next: () => Promise<void>) => Promise<void>): void };
  Route(name: string, path: string, handler: typeof Handler): void;
  injectUI(node: string, name: string, args: Record<string, unknown>, privilege: number | ((handler: Handler) => boolean)): void;
  i18n: { load(language: string, entries: Record<string, string>): void };
  on(event: 'contest/list', callback: (filter: Record<string, any>, handler: Handler) => Promise<void>): void;
  on(event: 'handler/error', callback: (handler: Handler, error: Error) => Promise<void>): void;
  on(event: string, callback: (handler: Handler) => Promise<void | string>): void;
  effect(callback: () => (() => void)): void;
}
export class Handler {
  args: Record<string, any>;
  domain: { _id: string };
  user: { _id: number; scope?: bigint; hasPriv(privilege: number): boolean };
  request: { files?: Record<string, any>; path?: string; json?: boolean; websocket?: boolean };
  context: {
    pendingError?: Error;
    cookies: { get(name: string): string | undefined };
    originalPath?: string;
    method: string;
    params: Record<string, string>;
    query: Record<string, string | string[] | undefined>;
    request: { body: unknown; protocol: string; host: string };
    get(name: string): string;
    is(type: string): string | false | null;
  };
  response: {
    body: any;
    status: number;
    type: string;
    template?: string;
    redirect?: string;
    addHeader(name: string, value: string): void;
  };
  checkPerm(permission: bigint): void;
  checkPriv(privilege: number): void;
  url(name: string, args?: Record<string, unknown>): string;
  renderHTML(template: string, body: Record<string, unknown>): Promise<string>;
}
export const PRIV: { PRIV_SEND_MESSAGE:number; PRIV_USER_PROFILE: number; PRIV_DEFAULT: number; PRIV_VIEW_ALL_DOMAIN: number; PRIV_READ_RECORD_CODE: number; PRIV_MANAGE_ALL_DOMAIN: number; PRIV_JUDGE: number };
export const APIS: Record<string, any>;
export const UserModel: {
  getById(domain: string, uid: number): Promise<any>;
  listGroup(domain: string, uid?: number, names?: string[]): Promise<any[]>;
  create(mail: string, username: string, password: string, uid?: number, ip?: string, priv?: number): Promise<number>;
  setUname(uid: number, username: string): Promise<unknown>;
  setPassword(uid: number, password: string): Promise<unknown>;
  _deleteUserCache(value: true, receiver?: boolean): void;
  setPriv(uid: number, priv: number): Promise<unknown>;
};
export const TokenModel: { TYPE_SESSION: number; get(id: string, type: number): Promise<any>; delByUid(uid: number): Promise<unknown> };
export const Types: { Username: [(value: string) => string, (value: string) => boolean] };
export class UserFacingError extends Error { code: number; params: unknown[] }
export class ForbiddenError extends UserFacingError {}
export class ValidationError extends ForbiddenError {}

export const DomainModel: {
  incUserInDomain:Function;
  getDomainUser(id:string,user:{_id:number;priv:number}): Promise<{perm?:bigint}>;
  get(id: string): Promise<any>;
  add(id: string, owner: number, name: string, bulletin: string): Promise<unknown>;
  edit(id: string, data: { name: string; bulletin: string }): Promise<unknown>;
  setJoin(id: string, uid: number, join: boolean): Promise<unknown>;
};

export const SettingModel: { langs: Record<string, any> };
export const SystemModel: { get(key: string): any };
export const postJudge:Function;
export const STATUS: { STATUS_CANCELED:number; STATUS_WAITING: number; STATUS_WRONG_ANSWER: number };
export const ContestModel: {
  getMultiBalloon:Function;updateBalloon:Function;getBalloon:Function; getMultiPrintTask:Function; updatePrintTask:Function;PrintTaskStatus:any;
  unlockScoreboard:Function; cancelAttend:Function; getMultiClarification:Function; addClarification:Function; addClarificationReply:Function;
  add(domain:string,title:string,content:string,owner:number,rule:string,begin:Date,end:Date,pids:number[],rated:boolean,data?:Record<string,unknown>):Promise<import("mongodb").ObjectId>;
  edit(domain:string,id:import('mongodb').ObjectId,changes:Record<string,unknown>):Promise<any>;
  recalcStatus(domain:string,id:import('mongodb').ObjectId):Promise<unknown>;
  setStatus(domainId: string, id: import('mongodb').ObjectId, uid: number, payload: Record<string, unknown>|null,unset?:Record<string,unknown>): Promise<unknown>;
  updateStatus(domainId: string, id: import('mongodb').ObjectId, uid: number, rid: import('mongodb').ObjectId, pid: number, payload: Record<string, unknown>): Promise<unknown>;
  attend(domainId:string,id:import('mongodb').ObjectId,uid:number,payload?:any):Promise<any>; getTeamVid(domainId:string,id:import('mongodb').ObjectId,uid:number):Promise<number|null>; del(domainId:string,id:import('mongodb').ObjectId):Promise<void>; getMulti(domainId: string, query: any): import('mongodb').FindCursor<any>; getListStatus(domainId: string, uid: number, ids: import('mongodb').ObjectId[]): Promise<Record<string, any>>; get(domainId: string, id: import('mongodb').ObjectId): Promise<any>; getStatus(domainId: string, id: import('mongodb').ObjectId, uid: number): Promise<any>; getMultiStatus(domainId: string, query: any): any; RULES: Record<string, any>; canShowScoreboard: any; canShowRecord: any; canShowSelfRecord: any; applyProjection: any; };
export const TrainingModel:any, SolutionModel:any, MessageModel:any, TaskModel:any;
export const ProblemModel: {
  inc:Function;setStar:Function;getStatus:Function;
  addTestdata:Function;delTestdata:Function;addAdditionalFile:Function;delAdditionalFile:Function;
  renameTestdata:Function;renameAdditionalFile:Function;copy:Function;del:Function; add(domain:string,pid:string,title:string,content:string,owner:number,tags:string[],meta:{hidden:boolean}):Promise<number>; edit(domain:string,pid:number,changes:Record<string,unknown>):Promise<any>; get(domainId:string,pid:number|string, projection?:string[],raw?:boolean):Promise<any> };
export const PERM: {
  PERM_EDIT_DOMAIN:bigint;PERM_CREATE_PROBLEM_SOLUTION:bigint;PERM_REPLY_PROBLEM_SOLUTION:bigint;PERM_CREATE_DISCUSSION:bigint;
  PERM_REPLY_DISCUSSION:bigint; PERM_VIEW_DISCUSSION:bigint;
  PERM_READ_PROBLEM_DATA:bigint; PERM_VIEW_TRAINING:bigint; PERM_EDIT_TRAINING:bigint;
  PERM_EDIT_TRAINING_SELF:bigint; PERM_CREATE_TRAINING:bigint;
  PERM_ATTEND_CONTEST: bigint; PERM_READ_RECORD_CODE: bigint; PERM_READ_RECORD_CODE_ACCEPT: bigint; PERM_VIEW: bigint;
  PERM_VIEW_RECORD: bigint; PERM_VIEW_RANKING: bigint; PERM_VIEW_CONTEST: bigint; PERM_VIEW_HIDDEN_CONTEST: bigint; PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD: bigint;
  PERM_CREATE_CONTEST: bigint; PERM_EDIT_CONTEST: bigint; PERM_EDIT_CONTEST_SELF: bigint; PERM_CREATE_PROBLEM: bigint;
  PERM_EDIT_PROBLEM: bigint; PERM_EDIT_PROBLEM_SELF: bigint; PERM_REJUDGE_PROBLEM: bigint; PERM_REJUDGE: bigint;
  PERM_VIEW_PROBLEM: bigint; PERM_VIEW_PROBLEM_HIDDEN: bigint; PERM_SUBMIT_PROBLEM: bigint; PERM_VIEW_PROBLEM_SOLUTION: bigint;
  PERM_VIEW_HIDDEN_HOMEWORK:bigint; PERM_VIEW_HOMEWORK_SCOREBOARD:bigint; PERM_VIEW_HOMEWORK_HIDDEN_SCOREBOARD:bigint;
  PERM_CREATE_HOMEWORK:bigint; PERM_EDIT_HOMEWORK:bigint; PERM_EDIT_HOMEWORK_SELF:bigint;
  PERM_VIEW_CONTEST_SCOREBOARD: bigint; PERM_VIEW_HOMEWORK: bigint; PERM_ATTEND_HOMEWORK: bigint;
};
export const RecordModel: any;
export const DiscussionModel: any;
export const StorageModel: import('./domain-materials').MaterialStorage;
