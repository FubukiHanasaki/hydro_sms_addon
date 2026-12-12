import { NameService } from './names';
import { randomUUID } from 'node:crypto';
import type { Db, Document } from 'mongodb';
import { StudentService } from './service';
import { SmsError } from './types';
import { object, text } from './validation';

export interface DomainGateway {
  create(id: string, owner: number, name: string, bulletin: string): Promise<unknown>;
  edit(id: string, data: { name: string; bulletin: string; avatar?: string; langs?: string; share?: string }): Promise<unknown>;
  join(id: string, uid: number, joined: boolean): Promise<unknown>;
}
interface ClassDoc {
  _id: string; domainId: string; type: string; academicYear: string; schedule: string;
  location: string; status: 'active' | 'archived'; teacherUids: number[]; memberKinds?: Record<string, 'member' | 'teacher' | 'student'>; version: number;
  updatedAt: Date; updatedBy: number; syncState?: 'pending' | 'failed' | 'ready';
}
interface DomainDoc { _id: string; name?: string; bulletin?: string; avatar?: string; langs?: string; share?: string; owner: number }
// Teacher assignment is an extra check on member management, not a standalone
// operation. Do not offer a management page when neither workflow is allowed.
export const MAX_BULLETIN_LENGTH = 100000;
export const DOMAIN_MANAGEMENT_ACTIONS = ['classes.update', 'classes.bulletin', 'classes.members'] as const;
export class OrganizationService {
  constructor(private db: Db, private students: StudentService, private host: DomainGateway) {}
  get classes() { return this.db.collection<ClassDoc>('sms_classes'); }
  get domains() { return this.db.collection<DomainDoc>('domain'); }
  private get pins() { return this.db.collection<{ uid: number; domainId: string; createdAt: Date }>('sms_organization_pins'); }
  async init() {
    // Refuse ambiguous legacy relationships rather than silently choosing a class.
    const duplicate = await this.classes.aggregate([{ $group: { _id: '$domainId', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $limit: 1 }]).next();
    if (duplicate) throw new Error(`班级与子域需要一对一关联，请先核对重复子域：${duplicate._id}`);
    await this.classes.createIndex({ domainId: 1 }, { unique: true });
    await this.classes.createIndex({ teacherUids: 1 });
    await this.pins.createIndex({ uid: 1, domainId: 1 }, { unique: true });
    await this.ensureMainMembers();
  }
  async ensureMainMembers(uid?: number) {
    if (uid !== undefined && (!Number.isSafeInteger(uid) || uid <= 0)) return;
    if (!await this.domains.findOne({ _id: 'system' }, { projection: { _id: 1 } })) return;
    const missing = this.db.collection('user').aggregate<{ _id: number }>([
      { $match: { _id: uid ?? { $gt: 0 } } },
      { $lookup: { from: 'domain.user', localField: '_id', foreignField: 'uid', pipeline: [{ $match: { domainId: 'system', join: true } }, { $limit: 1 }], as: 'membership' } },
      { $match: { 'membership.0': { $exists: false } } }, { $project: { _id: 1 } },
    ]);
    for await (const user of missing) await this.host.join('system', user._id, true);
  }
  async metadata(id: string) { return this.classes.findOne({ $or: [{ _id: id }, { domainId: id }] }); }
  // Hydro preserves the original _id and uses its unique lower index for aliases.
  // Return that stored identity; never use an alias as a foreign key or scope.
  private async storedDomain(id: string) { return await this.domains.findOne({ _id: id }) ?? this.domains.findOne({ lower: id.toLowerCase() }); }
  async canonicalDomain(id: string) { const domain = await this.storedDomain(id); if (!domain) throw new SmsError(404, '子域不存在'); return domain; }
  async canEditBulletin(uid: number, id: string) { return await this.students.authorization.can(uid, 'classes.update', [id]) || await this.students.authorization.can(uid, 'classes.bulletin', [id]); }
  async requireBulletin(uid: number, id: string) { if (!await this.canEditBulletin(uid, id)) throw new SmsError(403, '没有该班级的公告与学习资料管理权限'); }
  async domain(id: string) { const row = await this.domains.findOne({ _id: id }); if (!row) throw new SmsError(404, '班级与子域不存在'); return row; }
  async joined(id: string, uid: number) { return !!await this.db.collection('domain.user').findOne({ domainId: id, uid, join: true }); }
  async access(uid: number, domain: DomainDoc, metadata: ClassDoc | null) {
    const me = await this.students.me(uid);
    const joined = uid > 0 && await this.joined(domain._id, uid);
    const teacher = joined && (await this.students.authorization.teaching(uid)).includes(domain._id);
    const readable = await this.students.authorization.can(uid,'classes.read',[domain._id]) || await this.students.authorization.can(uid,'courses.read',[domain._id]) || await this.students.authorization.can(uid,'schedules.read',[domain._id]) || await this.students.authorization.can(uid,'reports.read',[domain._id]);
    const delegated = (await Promise.all(['classes.update','classes.bulletin','classes.members','classes.teachers','courses.create','courses.update','courses.link','schedules.create','schedules.update','schedules.adjust'].map(code=>this.students.authorization.can(uid,code,[domain._id])))).some(Boolean);
    if (!me.admin && !readable && !delegated) throw new SmsError(404,'班级与子域不存在或无权查看');
    return {me,staff:await this.students.authorization.fullRead(uid,domain._id),teacher};
  }
  async allowedDomains(uid: number) {
    const codes=['classes.read','courses.read','schedules.read','reports.read','classes.update','classes.bulletin','classes.members','classes.teachers','courses.create','courses.update','courses.link','schedules.create','schedules.update','schedules.adjust'];
    const effective=await this.students.authorization.dependencyScopes(uid,undefined,Date.now(),codes),scopes=codes.map(code=>effective.scopes[code]);
    return scopes.includes(null)?null:[...new Set(scopes.flatMap(v=>v??[]))];
  }
  async domainList(uid: number) {
    const ids = await this.allowedDomains(uid);
    return this.domains.find(ids ? { _id: { $in: ids } } : {}).project({ _id: 1, name: 1 }).sort({ _id: 1 }).toArray();
  }
  async canManage(uid: number, id: string) {
    const { scopes } = await this.students.authorization.dependencyScopes(uid, undefined, Date.now(), [...DOMAIN_MANAGEMENT_ACTIONS]);
    return DOMAIN_MANAGEMENT_ACTIONS.some(code => scopes[code] === null || scopes[code].includes(id));
  }
  async managementDomains(uid: number) {
    const { scopes } = await this.students.authorization.dependencyScopes(uid, undefined, Date.now(), [...DOMAIN_MANAGEMENT_ACTIONS]);
    const ids = DOMAIN_MANAGEMENT_ACTIONS.map(code => scopes[code]);
    return this.domains.find(ids.includes(null) ? {} : { _id: { $in: [...new Set(ids.flatMap(scope => scope ?? []))] } }, { projection: { _id: 1, name: 1 } }).sort({ _id: 1 }).toArray();
  }
  async ratingScope(uid: number, currentDomain: string, value: unknown) {
    const selected = text(value ?? '', 64, '班级');
    const classes = uid > 0 ? await this.domainList(uid) : await this.domains.find({ _id: currentDomain }).project({ _id: 1, name: 1 }).toArray();
    if (selected && !classes.some(c => c._id === selected)) throw new SmsError(403, '无权查看该班级排行榜');
    return { domainId: selected || currentDomain, selected, classes, label: currentDomain === 'system' ? '全部班级' : '当前班级' };
  }
  // The two tabs share the same domain identity. Hydro's navigation stars are independent.
  async pinnedDomains(uid: number) {
    const rows = await this.pins.find({ uid }, { projection: { domainId: 1 } }).sort({ createdAt: 1, _id: 1 }).toArray();
    return rows.map(row => row.domainId);
  }
  async setPin(uid: number, id: string, value: unknown) {
    const input = object(value);
    this.fields(input, ['pinned']);
    if (typeof input.pinned !== 'boolean') throw new SmsError(400, '置顶状态无效');
    const domainId = (await this.canonicalDomain(id))._id;
    // “我的子域” shows joined domains even without class management permissions.
    if (!await this.joined(domainId, uid)) {
      const allowed = await this.allowedDomains(uid);
      if (allowed && !allowed.includes(domainId)) throw new SmsError(403, '无权查看该班级或子域');
    }
    if (input.pinned) {
      await this.pins.updateOne({ uid, domainId }, { $setOnInsert: { createdAt: new Date() } }, { upsert: true });
    } else {
      await this.pins.deleteOne({ uid, domainId });
    }
    return { domainId, pinned: input.pinned };
  }
  async classList(uid: number, query: unknown, domainValue: unknown, statusValue: unknown, pageValue: unknown, personalOrder = true) {
    const q = text(query ?? '', 80, '搜索词'); const domainId = text(domainValue ?? '', 64, '子域');
    const status = text(statusValue ?? '', 10, '状态'); const page = this.page(pageValue);
    if (status && !['active', 'archived'].includes(status)) throw new SmsError(400, '状态无效');
    const [allowed, pins] = await Promise.all([this.allowedDomains(uid), personalOrder ? this.pinnedDomains(uid) : []]);
    const conditions: Record<string, unknown>[] = [];
    if (allowed) conditions.push({ _id: { $in: allowed } });
    if (domainId) conditions.push({ _id: domainId });
    if (q) conditions.push({ $or: [{ name: { $regex: this.pattern(q), $options: 'i' } }, { _id: { $regex: this.pattern(q), $options: 'i' } }] });
    const [result] = await this.domains.aggregate([
      { $match: conditions.length ? { $and: conditions } : {} },
      { $lookup: { from: 'sms_classes', localField: '_id', foreignField: 'domainId', as: 'metadata' } },
      { $set: { status: { $ifNull: [{ $first: '$metadata.status' }, 'active'] } } },
      ...status ? [{ $match: { status } }] : [],
      { $facet: { count: [{ $count: 'total' }], rows: [
        { $set: { pinRank: pins.length ? { $indexOfArray: [{ $literal: pins }, '$_id'] } : -1 } },
        { $sort: { pinRank: -1, _id: 1 } }, { $skip: (page - 1) * 20 }, { $limit: 20 },
        { $project: { _id: 1, name: 1, status: 1, metadata: 1, pinRank: 1 } },
      ] } },
    ]).toArray();
    const classes = await Promise.all((result?.rows ?? []).map(async (row: Document) => {
      const meta = row.metadata[0] as ClassDoc | undefined;
      const staff = (await this.access(uid,row as DomainDoc,meta??null)).staff;
      return { _id: row._id, domainId: row._id, pinned: row.pinRank >= 0, name: row.name || row._id, type: meta?.type || '', academicYear: meta?.academicYear || '', status: row.status, canEdit:await this.students.authorization.can(uid,'classes.update',[row._id]), version: meta?.version ?? 0, ...(staff ? { memberCount: await this.db.collection('domain.user').countDocuments({ domainId: row._id, uid: { $gt: 0 }, join: true }) } : {}) };
    }));
    return { total: result?.count[0]?.total ?? 0, page, classes };
  }
  async classDetail(uid: number, id: string) {
    const metadata = await this.metadata(id); const domain = await this.domain(metadata?.domainId || id);
    const { me, staff } = await this.access(uid, domain, metadata);
    const memberships = await this.db.collection('domain.user').find({ domainId: domain._id, uid: { $gt: 0 }, join: true }).project({ uid: 1 }).toArray();
    const uids = memberships.map(m => m.uid as number);
    const teacherUids = (metadata?.teacherUids ?? []).filter(n => uids.includes(n));
    const students = await this.students.students.find({ hydroUid: { $in: staff ? uids : [uid] } }).project({ 'basic.name': 1, 'basic.grade': 1, 'basic.school': 1, hydroUid: 1 }).toArray();
    const teachers = await this.db.collection<{ _id: number; uname: string }>('user').find({ _id: { $in: teacherUids } }).project({ uname: 1 }).toArray();
    const teacherProfiles = await this.db.collection('sms_teachers').find({ hydroUid: { $in: teacherUids } }, { projection: { hydroUid: 1, 'basic.name': 1 } }).toArray();
    return {
      _id: domain._id, domainId: domain._id, name: domain.name || domain._id, description: domain.bulletin || '',
      avatar: domain.avatar || '', langs: domain.langs || '', ...(me.admin ? { share: domain.share || '' } : {}),
      type: metadata?.type || '', academicYear: metadata?.academicYear || '', schedule: metadata?.schedule || '', location: metadata?.location || '', status: metadata?.status || 'active',
      version: metadata?.version ?? 0, syncState: metadata?.syncState || 'ready', canEdit: await this.students.authorization.can(uid,'classes.update',[domain._id]), canEditBulletin: await this.canEditBulletin(uid,domain._id),
      ...(me.admin ? { owner: domain.owner } : {}), ...(staff ? { memberCount: uids.length } : {}),
      students: students.map(s => ({ id: s._id, name: s.basic.name, grade: s.basic.grade, school: s.basic.school, hydroUid: s.hydroUid })),
      teachers: teachers.map(t => ({ uid: t._id, username: t.uname, name: teacherProfiles.find(p => p.hydroUid === t._id)?.basic?.name || t.uname })),
    };
  }
  // A lease serializes plugin operations across workers. An interrupted process
  // releases its lock after two minutes; every host write verifies ownership.
  async locked<T>(id: string, work: (verify: () => Promise<void>) => Promise<T>) {
    const locks = this.db.collection<{ _id: string; token: string; expiresAt: Date }>('sms_org_locks'); const token = randomUUID();
    const expires = () => new Date(Date.now() + 120000);
    try { await locks.findOneAndUpdate({ _id: id, expiresAt: { $lte: new Date() } }, { $set: { token, expiresAt: expires() } }, { upsert: true }); }
    catch (e) { if ((e as { code?: number }).code === 11000) throw new SmsError(409, '班级与子域正在更新，请稍后重试'); throw e; }
    const verify = async () => { const r = await locks.updateOne({ _id: id, token, expiresAt: { $gt: new Date() } }, { $set: { expiresAt: expires() } }); if (!r.matchedCount) throw new SmsError(409, '更新锁已失效，请刷新后重试'); };
    try { return await work(verify); } finally { await locks.deleteOne({ _id: id, token }); }
  }
  async classSave(uid: number, id: string | null, value: unknown) {
    const input = object(value);
    this.fields(input, ['domainId', 'name', 'description', 'type', 'academicYear', 'schedule', 'location', 'status', 'version', 'createDomain', 'avatar', 'langs', 'share']);
    const requestedId = text(input.domainId, 64, '子域 ID');
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(requestedId)) throw new SmsError(400, '子域 ID 仅允许英文、数字、下划线及短横线');
    const name = text(input.name, 100, '名称'); const description = text(input.description ?? '', MAX_BULLETIN_LENGTH, '子域公告');
    const data = { type: text(input.type ?? '', 80, '班型'), academicYear: text(input.academicYear ?? '', 80, '学年'), schedule: text(input.schedule ?? '', 200, '上课安排'), location: text(input.location ?? '', 200, '地点'), status: input.status as ClassDoc['status'] };
    const native: { avatar?: string; langs?: string; share?: string } = {};
    if (input.avatar !== undefined) {
      native.avatar = text(input.avatar, 1000, '域图标');
      if (/^https?:\/\//i.test(native.avatar)) native.avatar = `url:${native.avatar}`;
      if (native.avatar && !/^(?:gravatar:[^\s]+|qq:[1-9]\d{4,}|github:[a-zA-Z0-9-]+|url:(?:https?:\/\/|\/)[^\s]+)$/i.test(native.avatar)) throw new SmsError(400, '域图标格式无效');
    }
    if (input.langs !== undefined) native.langs = text(input.langs, 2000, '允许的语言');
    if (input.share !== undefined) {
      await this.students.requireAdmin(uid);
      native.share = text(input.share, 2000, '题目共享范围');
    }
    if (!name || !['active', 'archived'].includes(data.status)) throw new SmsError(400, '请填写名称并选择有效状态');
    if (input.createDomain !== undefined && typeof input.createDomain !== 'boolean') throw new SmsError(400, '创建标识无效');
    const version = input.version ?? 0; if (!Number.isSafeInteger(version) || (version as number) < 0) throw new SmsError(400, '版本无效');
    const stored = await this.storedDomain(requestedId);
    // New IDs keep the existing lowercase creation policy. Existing IDs, even
    // when submitted through a lowercase URL, must retain their stored spelling.
    const domainId = stored?._id ?? (input.createDomain ? requestedId.toLowerCase() : requestedId);
    const routeMetadata = id ? await this.metadata(id) : null;
    const routeDomain = id ? await this.storedDomain(routeMetadata?.domainId || id) : null;
    return this.locked(domainId, async verify => {
      const previous = await this.metadata(routeMetadata?._id || domainId);
      await this.students.requireAction(uid, input.createDomain ? 'classes.create' : 'classes.update', input.createDomain ? [] : [domainId]);
      if (input.share !== undefined) await this.students.requireAdmin(uid);
      if(previous && previous.status!==data.status) await this.students.requireAction(uid,'classes.archive',[domainId]);
      if (previous && previous.domainId !== domainId) throw new SmsError(400, '不能修改已关联的子域 ID');
      if (id && (routeMetadata ? routeMetadata.domainId !== domainId : routeDomain?._id !== domainId)) throw new SmsError(404, '班级与子域不存在');
      const domain = await this.domains.findOne({ _id: domainId });
      const recoverCreation = !domain && input.createDomain && version === 0 && previous?.syncState !== 'ready';
      if ((previous?.version ?? 0) !== version && !recoverCreation) throw new SmsError(409, '资料已更新，请重新打开后修改');
      if (input.createDomain && domain) throw new SmsError(409, '子域 ID 已存在，请直接编辑已有班级与子域');
      if (!domain && !input.createDomain) throw new SmsError(404, '子域不存在');
      return this.students.mutation(uid, input.createDomain ? 'classes.create' : 'classes.update', domainId, ['name', 'description', ...Object.keys(data), ...Object.keys(native)], async () => {
        const key = previous?._id || domainId;
        await this.classes.updateOne({ _id: key }, { $set: { domainId, ...data, updatedAt: new Date(), updatedBy: uid, syncState: 'pending' }, $setOnInsert: { teacherUids: [] }, $inc: { version: 1 } }, { upsert: true });
        try {
          await verify();
          if (domain) await this.host.edit(domainId, { name, bulletin: description, ...native }); else {
            await this.host.create(domainId, uid, name, description);
            if (Object.keys(native).length) { await verify(); await this.host.edit(domainId, { name, bulletin: description, ...native }); }
          }
          await this.classes.updateOne({ _id: key }, { $set: { syncState: 'ready' } });
        } catch (e) { await this.classes.updateOne({ _id: key }, { $set: { syncState: 'failed' } }); throw e; }
        return this.classDetail(uid, domainId);
      });
    });
  }
  async bulletinSave(uid: number, id: string, value: unknown) {
    const input = object(value); this.fields(input, ['description', 'version']);
    const description = text(input.description, MAX_BULLETIN_LENGTH, '子域公告');
    if (!Number.isSafeInteger(input.version) || (input.version as number) < 0) throw new SmsError(400, '公告保存需要有效版本号');
    const domain = await this.canonicalDomain(id);
    return this.locked(domain._id, async verify => {
      await this.requireBulletin(uid, domain._id);
      const metadata = await this.metadata(domain._id);
      if ((metadata?.version ?? 0) !== input.version) throw new SmsError(409, '资料已更新，请重新载入后修改');
      return this.students.mutation(uid, 'classes.bulletin', domain._id, ['description'], async () => {
        const key = metadata?._id || domain._id;
        await this.classes.updateOne({ _id: key }, { $set: { domainId: domain._id, updatedAt: new Date(), updatedBy: uid, syncState: 'pending' }, $setOnInsert: { type: '', academicYear: '', schedule: '', location: '', status: 'active', teacherUids: [] }, $inc: { version: 1 } }, { upsert: true });
        try {
          await verify(); await this.requireBulletin(uid, domain._id);
          const fresh = await this.domain(domain._id);
          await this.host.edit(domain._id, { name: fresh.name || fresh._id, bulletin: description });
          await this.classes.updateOne({ _id: key }, { $set: { syncState: 'ready' } });
        } catch (error) { await this.classes.updateOne({ _id: key }, { $set: { syncState: 'failed' } }); throw error; }
        return this.classDetail(uid, domain._id);
      });
    });
  }
  async domainSave(uid: number, value: unknown) {
    const input = object(value); this.fields(input, ['action', 'id', 'name', 'bulletin', 'version']);
    if (!['create', 'update'].includes(String(input.action))) throw new SmsError(400, '操作无效');
    const requestedId = text(input.id, 64, '子域 ID');
    const id = (await this.storedDomain(requestedId))?._id ?? requestedId; const meta = await this.metadata(id);
    // Compatibility endpoint uses the same save path; updates require a revision.
    if (input.action === 'update' && input.version === undefined) throw new SmsError(400, '更新需要版本号');
    return this.classSave(uid, input.action === 'create' ? null : id, { domainId: id, name: input.name, description: input.bulletin, type: meta?.type || '', academicYear: meta?.academicYear || '', schedule: meta?.schedule || '', location: meta?.location || '', status: meta?.status || 'active', version: input.version ?? 0, createDomain: input.action === 'create' });
  }
  async domainMembers(uid: number, id: string, query: unknown, pageValue: unknown) {
    const meta = await this.metadata(id); const domain = await this.domain(meta?.domainId || id); const { me, staff } = await this.access(uid, domain, meta);
    if (domain._id === 'system') await this.ensureMainMembers();
    const q = text(query ?? '', 80, '搜索词'); const page = this.page(pageValue);
    const teachers = meta?.teacherUids ?? [];
    const visibleNames=await new NameService(this.db).visibleIds(uid);
    const canManage=await this.students.authorization.can(uid,'classes.members',[domain._id]),canTeachers=await this.students.authorization.can(uid,'classes.teachers',[domain._id]);
    const protectedUids=[...new Set([domain.owner,...teachers,...Object.entries(meta?.memberKinds??{}).filter(([,kind])=>kind==='teacher').map(([id])=>Number(id)),...(await this.students.authorization.policy()).admins])];
    const [result] = await this.db.collection('domain.user').aggregate([
      { $match: { domainId: domain._id, join: true, uid: staff ? { $gt: 0 } : uid } },
      { $lookup: { from: 'user', localField: 'uid', foreignField: '_id', as: 'user' } }, { $unwind: '$user' },
      { $lookup: { from: 'sms_students', localField: 'uid', foreignField: 'hydroUid', pipeline: [{ $project: { 'basic.name': 1 } }], as: 'student' } },
      ...q ? [{ $match: { $or: [{ 'user.uname': { $regex: this.pattern(q), $options: 'i' } }, { 'student.basic.name': { $regex: this.pattern(q), $options: 'i' },...(visibleNames?{uid:{$in:[...visibleNames]}}:{}) }, .../^\d+$/.test(q) ? [{ uid: Number(q) }] : []] } }] : [],
      { $facet: { count: [{ $count: 'total' }], members: [{ $sort: { uid: 1 } }, { $skip: (page - 1) * 20 }, { $limit: 20 }, { $project: { _id: 0, uid: 1, username: '$user.uname', protectedMember:{$or:[{$in:['$uid',protectedUids]},{$ne:[{$ifNull:['$role','default']},'default']}]}, studentName: { $first: '$student.basic.name' }, kind: { $cond: [{ $in: ['$uid', teachers] }, 'teacher', { $cond: [{ $gt: [{ $size: '$student' }, 0] }, 'student', 'member'] }] }, canRemove: { $and: [canManage, { $ne: ['$uid', domain.owner] }, domain._id !== 'system'] } } }] } },
    ]).toArray();
    return { total: result?.count[0]?.total ?? 0, members: (result?.members ?? []).map((member: Document) => ({ ...member, kind: meta?.memberKinds?.[String(member.uid)] ?? member.kind,canEdit:canManage&&(!member.protectedMember||canTeachers),canRemove:member.canRemove&&(!member.protectedMember||canTeachers) })), page, pageSize: 20, version: meta?.version ?? 0, canManage, canTeachers };
  }
  private async requireMemberMutation(uid:number,domain:DomainDoc,meta:ClassDoc|null,target:number,kind:unknown,joined:boolean){
    await this.students.requireAction(uid,'classes.members',[domain._id]);
    const native=await this.db.collection('domain.user').findOne({domainId:domain._id,uid:target});
    const protectedMember=target===domain.owner||meta?.teacherUids.includes(target)||meta?.memberKinds?.[String(target)]==='teacher'||await this.students.authorization.admin(target)||(native?.role&&native.role!=='default');
    if(joined&&kind==='teacher'&&await this.students.authorization.departed(target))throw new SmsError(400,'请先办理教师复职，再分配任课关系');
    if(kind==='teacher'||protectedMember)await this.students.requireAction(uid,'classes.teachers',[domain._id]);
  }
  async domainMembership(uid: number, id: string, value: unknown) {
    const input = object(value); this.fields(input, ['uid', 'joined', 'kind', 'version', 'roleOnly']);
    const target = await this.students.assertUser(input.uid); if (!target || typeof input.joined !== 'boolean') throw new SmsError(400, '请指定有效账号与加入状态');
    const kind = input.kind ?? 'member'; if (!['member', 'teacher', 'student'].includes(String(kind))) throw new SmsError(400, '成员身份无效');
    if (input.roleOnly !== undefined && typeof input.roleOnly !== 'boolean') throw new SmsError(400, '身份修改标识无效');
    if (!Number.isSafeInteger(input.version) || (input.version as number) < 0) throw new SmsError(400, '成员修改需要有效版本号');
    if (input.roleOnly && input.kind === undefined) throw new SmsError(400, '请选择要修改的成员身份');
    const initial = await this.metadata(id); const domainId = initial?.domainId || id;
    await this.students.requireAction(uid,'classes.members',[domainId]);
    await this.requireMemberMutation(uid,await this.domain(domainId),initial,target,kind,input.joined);
    if (domainId !== 'system' && kind === 'student' && !await this.students.students.findOne({ hydroUid: target })) throw new SmsError(400, '该账号尚未绑定学生档案，请先创建或绑定学生');
    return this.locked(domainId, async verify => {
      const domain = await this.domain(domainId); const meta = await this.metadata(domainId);await this.requireMemberMutation(uid,domain,meta,target,kind,input.joined as boolean);
      if ((meta?.version ?? 0) !== input.version) throw new SmsError(409, '成员或资料已更新，请刷新名册后重试');
      if (domainId === 'system' && !input.joined) throw new SmsError(400, '主域所有账号默认加入，不能移除成员');
      if (input.roleOnly && (!input.joined || !await this.joined(domainId, target))) throw new SmsError(400, '只能修改已有成员的身份');
      if (!input.joined && target === domain.owner) throw new SmsError(400, '不能移除班级与子域的所有者');
      return this.students.mutation(uid, input.roleOnly ? 'domains.role' : input.joined ? 'domains.join' : 'domains.leave', `${domainId}/${target}`, ['uid', 'joined', 'kind'], async () => {
        const key = meta?._id || domainId;
        await this.classes.updateOne({ _id: key }, { $set: { domainId, updatedAt: new Date(), updatedBy: uid, syncState: 'pending' }, $setOnInsert: { type: '', academicYear: '', schedule: '', location: '', status: 'active', teacherUids: [] }, $inc: { version: 1 } }, { upsert: true });
        try {
          await verify(); if (!input.roleOnly) await this.host.join(domainId, target, input.joined as boolean);
          const teacherUids = new Set(meta?.teacherUids ?? []); if (input.joined && kind === 'teacher') teacherUids.add(target); else teacherUids.delete(target);
          const memberKinds = { ...meta?.memberKinds }; if (input.joined) memberKinds[String(target)] = kind as 'member' | 'teacher' | 'student'; else delete memberKinds[String(target)];
          await this.classes.updateOne({ _id: key }, { $set: { teacherUids: [...teacherUids], memberKinds, syncState: 'ready' } });
        } catch (e) { await this.classes.updateOne({ _id: key }, { $set: { syncState: 'failed' } }); throw e; }
        return { uid: target, joined: input.joined, version: (meta?.version ?? 0) + 1 };
      });
    });
  }
  page(value: unknown) { const page = Number(value ?? 1); if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new SmsError(400, '页码无效'); return page; }
  pattern(value: string) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  fields(input: Record<string, unknown>, keys: string[]) { if (Object.keys(input).some(k => !keys.includes(k))) throw new SmsError(400, '请求包含未知字段'); }
}
