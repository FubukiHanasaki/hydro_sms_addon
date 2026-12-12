import { revokeGrants } from './src/mcp/lifecycle';
import { Access as McpAccess } from './src/mcp/access';
import { installMcp } from './src/mcp/server';
import { installVectorAccess } from './src/vector-access';
import { NameService, installNames } from './src/names';
import { installActivation } from './src/activation-hydro';
import { randomBytes } from 'node:crypto';
import { ExamService } from './src/exams';
import { examHost, installExams } from './src/exam-hydro';
import { installProblemPermissions } from './src/problem-hydro';
import { installNativeBoundary } from './src/native-boundary';
import { installErrorPages } from './src/error-pages';
import { MemberImportService } from './src/member-import';
import { AcademicService } from './src/academic';
import { ScheduleBatchService } from './src/schedule-batch';
import { ExportService } from './src/exports';
import { StudentImportService } from './src/student-import';
import { BulkService } from './src/bulk';
import { TeacherService } from './src/teachers';
import { TeachingService } from './src/teaching';
import { AttendanceImportService } from './src/attendance-import';
import { RatingService } from './src/rating';
import { hydroContestGateway, installRating } from './src/rating-hydro';
import { AccountManagement } from './src/account-management';
import { disableNativeDomainManagement } from './src/native-domains';
import { OrganizationService, MAX_BULLETIN_LENGTH } from './src/organization';
import { DomainMaterials } from './src/domain-materials';
import { object, text } from './src/validation';
import { Context, Handler, PRIV, ForbiddenError, UserModel, DomainModel, TokenModel, Types, PERM, StorageModel } from 'hydrooj';
import { HydroAccounts } from './src/accounts';
import { StudentService } from './src/service';
import { SmsError } from './src/types';

export const name = 'hydro-sms-addon';

export async function apply(ctx: Context) {
  installErrorPages(ctx);
  const studentAccount=async(mail:string,username:string,password:string,joinActivationPool?:boolean)=>{
    const pending=joinActivationPool??!!(await ctx.db.db.collection('sms_activation_control').findOne({_id:'global' as any}))?.enabled;
    const uid=await UserModel.create(mail,username,pending?randomBytes(32).toString('base64url'):password,undefined,'127.0.0.1',pending?PRIV.PRIV_DEFAULT&~PRIV.PRIV_USER_PROFILE:PRIV.PRIV_DEFAULT);
    if(pending)await ctx.db.db.collection('sms_activation_accounts').updateOne({_id:uid as any},{$setOnInsert:{status:'pending',originalUsername:username,createdAt:new Date()}},{upsert:true});
    return uid;
  };
  const service = new StudentService(ctx.db.db, new HydroAccounts(ctx.db.db, studentAccount));
  await service.init();
  installNativeBoundary(ctx, service);
  const organization = new OrganizationService(ctx.db.db, service, {
    create: (id, owner, name, bulletin) => DomainModel.add(id, owner, name, bulletin),
    edit: (id, data) => DomainModel.edit(id, data),
    join: (id, uid, joined) => DomainModel.setJoin(id, uid, joined),
  });
  await organization.init();
  const materials = new DomainMaterials(ctx.db.db, service, organization, StorageModel);
  await materials.init();
  const memberImports = new MemberImportService(ctx.db.db, service, organization);
  await memberImports.init();
  const teachers = new TeacherService(ctx.db.db, service, organization);
  await teachers.init();
  const accounts = new AccountManagement(ctx.db.db, service, {
    create: (mail, username, password) => UserModel.create(mail, username, password, undefined, '127.0.0.1', PRIV.PRIV_DEFAULT),
    rename: (uid, username) => UserModel.setUname(uid, username), password: (uid, password) => UserModel.setPassword(uid, password),
    privileges: (uid, priv) => UserModel.setPriv(uid, priv), revoke: (uid) => Promise.all([TokenModel.delByUid(uid),revokeGrants(ctx.db.db,uid,'账号安全设置变更')]),
    normalizeUsername: (value) => { if (!Types.Username[1](value)) throw new SmsError(400, '用户名无效'); return Types.Username[0](value); },
    profilePrivilege: PRIV.PRIV_USER_PROFILE, defaultPrivileges: PRIV.PRIV_DEFAULT,
  });
  await accounts.init();
  const bulk = new BulkService(ctx.db.db, service, accounts, new HydroAccounts(ctx.db.db, studentAccount));
  await bulk.init();
  ctx.on('handler/before-prepare', async handler => { if (handler.user?._id > 0) await organization.ensureMainMembers(handler.user._id); });
  disableNativeDomainManagement(ctx, organization);
  const rating = new RatingService(ctx.db.db, service, hydroContestGateway(ctx), () => UserModel._deleteUserCache(true, true));
  await rating.init();
  const activation = await installActivation(ctx,service,rating);
  async function withActivationState<T extends { generatedAccount?: { activationPending?: boolean }; joinActivationPool?: boolean }>(result: T) {
    if (!result.generatedAccount?.activationPending && !result.joinActivationPool) return result;
    // A transient SMS outage must not turn a successful write into an error.
    const activationOpen = await activation.enabled().then(enabled => enabled && activation.phone.ready()).catch(() => null);
    return { ...result, activationOpen };
  }
  const exams = new ExamService(ctx.db.db, service, organization, rating, examHost());
  await exams.init();
  await installExams(ctx, exams);
  installVectorAccess(ctx, ctx.db.db, service, exams);
  let recoveringDeletions=false;
  const recoverDeletions=async()=>{if(recoveringDeletions)return;recoveringDeletions=true;try{await exams.deletion.recover();}finally{recoveringDeletions=false;}};
  ctx.on('app/started',recoverDeletions);
  ctx.effect(()=>{const timer=setInterval(()=>void recoverDeletions().catch(e=>console.error('[sms-exam-delete]',e)),15000);timer.unref();return()=>clearInterval(timer);});
  installProblemPermissions(ctx, service);
  const studentImport = new StudentImportService(ctx.db.db, service, accounts, new HydroAccounts(ctx.db.db, studentAccount), rating);
  await studentImport.init();
  installRating(ctx, rating, organization);
  const teaching = new TeachingService(ctx.db.db, service, organization, rating, exams);
  const attendanceImports = new AttendanceImportService(ctx.db.db, service, organization, teaching);
  await teaching.init();
  const academic = new AcademicService(ctx.db.db,service,organization,teaching);
  const scheduleBatches = new ScheduleBatchService(ctx.db.db, service, organization, teaching);
  await scheduleBatches.init();
  const mcpAccess = new McpAccess(ctx.db.db,service,organization,activation);
  const exports = new ExportService(ctx.db.db, service, organization, teaching, rating, accounts, bulk, studentImport, scheduleBatches, academic, exams);
  await installMcp(ctx,mcpAccess,{teachers,teaching,academic,exams,studentImport,rating,materials,accounts,activation,bulk,scheduleBatches,attendanceImports,memberImports,exports});
  UserModel._deleteUserCache(true, true);

  function privateResponse(handler: Handler) {
    handler.response.addHeader('Cache-Control', 'private, no-store');
    handler.response.addHeader('Vary', 'Cookie, Authorization');
  }
  async function domainWorkspace(handler:Handler,id:string){
    if(!await organization.canManage(handler.user._id,id))throw new ForbiddenError();
    const domain=await organization.classDetail(handler.user._id,id),tabs=[];
    for(const [tab,label,icon,code]of [['students','学生档案','user','students.read'],['exams','模拟赛管理','award','exams.read'],['courses','课程管理','book','courses.read']])if(await service.authorization.can(handler.user._id,code,[id]))tabs.push({tab,label,icon,url:`/sms?manageDomain=${encodeURIComponent(id)}#${tab}`});
    return {id,name:domain.name,teachers:domain.teachers.map(t=>t.name||t.username).join('、')||'—',memberCount:domain.memberCount,url:`/d/${encodeURIComponent(id)}/sms/domain`,home:`/d/${encodeURIComponent(id)}/`,tabs};
  }
  function workspaceNavigation(handler:Handler,id:string){
    const ui=(globalThis as unknown as {Hydro:{ui:{getNodes:(name:string)=>Array<{name:string;args:Record<string,unknown>;checker:Function}>}}}).Hydro.ui;
    handler.response.body.page_name='sms_domain_workspace';
    // Copy only this request's navigation; other users and global SMS stay intact.
    handler.response.body.overrideNav=ui.getNodes('Nav').map(node=>node.name==='sms_domain_manage'?{...node,args:{...node.args,domainId:id},checker:()=>true}:node);
  }
  class SmsPanelHandler extends Handler {
    async get() {
      this.checkPriv(PRIV.PRIV_USER_PROFILE);
      privateResponse(this);
      this.response.template = 'sms_panel.html';
      this.response.body = { smsAgent: await mcpAccess.eligible(this.user._id), smsApi: this.url('sms_api_students'), smsExams: this.url('sms_api_exams'), smsMe: this.url('sms_api_me'), smsPermissions: this.url('sms_api_permissions'), smsAudit: this.url('sms_api_audit'), smsUsers: this.url('sms_api_users'), smsFilters: this.url('sms_api_student_filters'), smsDomains: this.url('sms_api_domains'), smsClasses: this.url('sms_api_classes'), smsAccounts: this.url('sms_api_accounts'), smsRating: this.url('sms_api_rating_board'), smsRatingHistory: this.url('sms_api_rating_history', { uid: 0 }).replace(/\/0$/, ''), smsRatingImport: this.url('sms_api_rating_import'), smsRatingContests: this.url('sms_api_rating_contests') };
      if(this.context.query.manageDomain){const id=text(this.context.query.manageDomain,160,'子域 ID');this.response.body.smsWorkspace=await domainWorkspace(this,id);workspaceNavigation(this,id);}
    }
  }
  class SmsDomainManageHandler extends Handler {
    // Managing class metadata is a plugin grant, independent of permission to
    // browse a private domain's problems. This exception applies to this page
    // only; every mutation still uses the existing scoped plugin API.
    noCheckPermView = true;
    async get() {
      this.checkPriv(PRIV.PRIV_USER_PROFILE);
      if (!await organization.canManage(this.user._id, this.domain._id)) throw new ForbiddenError();
      privateResponse(this);
      this.response.template = 'sms_domain_manage.html';
      this.response.body = {
        smsWorkspace:await domainWorkspace(this,this.domain._id),
        smsManageDomain: this.domain._id,
        smsMe: this.url('sms_api_me', { domainId: 'system' }), smsApi: this.url('sms_api_students', { domainId: 'system' }),
        smsClasses: this.url('sms_api_classes', { domainId: 'system' }), smsDomains: this.url('sms_api_domains', { domainId: 'system' }), smsUsers: this.url('sms_api_users', { domainId: 'system' }),
      };
      workspaceNavigation(this,this.domain._id);
    }
  }
  class SmsApiHandler extends Handler {
    writeContentType = 'application/json';
    async prepare() {
      privateResponse(this);
      // Keep APIs as actual 403 JSON responses rather than Hydro's UI login redirect.
      if (!this.user?._id || !this.user.hasPriv(PRIV.PRIV_USER_PROFILE)) throw new ForbiddenError();
      if (this.context.method !== 'GET') {
        const origin = this.context.get('origin');
        // Koa 3's request.origin is the untrusted Origin header itself. Build
        // the destination origin from the configured proxy-aware protocol/host.
        const destination = `${this.context.request.protocol}://${this.context.request.host}`;
        if (this.context.get('x-sms-request') !== '1' || !origin || origin !== destination) throw new ForbiddenError();
        if (!this.context.is(this.writeContentType)) throw new ForbiddenError();
      }
    }
    async run(work: () => Promise<unknown>) {
      try {
        this.response.body = { data: await work() };
      } catch (error) {
        if (!(error instanceof SmsError)) throw error;
        this.response.status = error.status;
        this.response.body = { message: error.message };
      }
      this.response.type = 'application/json';
    }
    body() { return this.context.request.body; }
  }
  class SmsDomainBulletinHandler extends SmsApiHandler {
    async post() { await this.run(() => organization.bulletinSave(this.user._id, this.context.params.id, this.body())); }
  }
  class SmsDomainBulletinPreviewHandler extends SmsApiHandler {
    async post() { await this.run(async () => {
      const domain = await organization.canonicalDomain(this.context.params.id);
      if (!await organization.canManage(this.user._id, domain._id)) throw new SmsError(403, '无权预览该子域公告');
      const input = this.body() as Record<string, unknown>;
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'text')) throw new SmsError(400, '预览格式无效');
      return { html: await this.renderHTML('sms_bulletin_preview.html', { text: text(input.text, MAX_BULLETIN_LENGTH, '子域公告') }) };
    }); }
  }
  class SmsDomainMaterialsHandler extends SmsApiHandler {
    writeContentType = 'multipart/form-data';
    async get() { await this.run(() => materials.list(this.user._id, this.context.params.id)); }
    async post() { await this.run(async () => {
      const files = this.request.files, file = files?.file;
      if (!file || Array.isArray(file) || Object.keys(files).length !== 1 || Object.keys((this.body() as object) || {}).length) throw new SmsError(400, '请一次上传一份学习资料');
      return materials.upload(this.user._id, this.context.params.id, file);
    }); }
  }
  class SmsDomainMaterialDownloadHandler extends Handler {
    noCheckPermView = true;
    async get() {
      this.checkPriv(PRIV.PRIV_USER_PROFILE); privateResponse(this);
      try {
        const file = await materials.download(this.user._id, this.context.params.id);
        this.response.type = file.mime;
        this.response.addHeader('X-Content-Type-Options', 'nosniff');
        this.response.addHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        const filename = encodeURIComponent(file.filename).replace(/[!'()*]/g, value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`);
        this.response.addHeader('Content-Disposition', `${file.image ? 'inline' : 'attachment'}; filename="download"; filename*=UTF-8''${filename}`);
        this.response.body = file.body;
      } catch (error) { if (!(error instanceof SmsError)) throw error; this.response.status = error.status; this.response.type = 'application/json'; this.response.body = { message: error.message }; }
    }
  }
  ctx.Route('sms_api_domain_bulletin', '/sms/api/domains/:id/bulletin', SmsDomainBulletinHandler);
  ctx.Route('sms_api_domain_bulletin_preview', '/sms/api/domains/:id/bulletin/preview', SmsDomainBulletinPreviewHandler);
  ctx.Route('sms_api_domain_materials', '/sms/api/domains/:id/materials', SmsDomainMaterialsHandler);
  ctx.Route('sms_domain_material', '/sms/materials/:id', SmsDomainMaterialDownloadHandler);
  class SmsExportHandler extends SmsApiHandler {
    async get() {
      const kind = this.context.params.kind;
      if (['rating', 'rating-history'].includes(kind)) this.checkPerm(PERM.PERM_VIEW_RANKING);
      try {
        const file = await exports.download(this.user._id, kind, this.context.query, this.domain._id);
        this.response.type = file.type;
        this.response.addHeader('Content-Disposition', `attachment; filename="export.${file.filename.split('.').at(-1)}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
        this.response.addHeader('X-Content-Type-Options', 'nosniff');
        this.response.body = file.bytes;
      } catch (e) {
        if (!(e instanceof SmsError)) throw e;
        this.response.status=e.status;this.response.type='application/json';this.response.body={message:e.message};
      }
    }
  }
  ctx.Route('sms_api_export','/sms/api/exports/:kind',SmsExportHandler);
  class SmsAuthorizationHandler extends SmsApiHandler {
    async get(){await this.run(()=>service.authorization.manage(this.user._id));}
    async post(){await this.run(()=>service.authorization.update(this.user._id,this.body()));}
  }
  class SmsEffectiveHandler extends SmsApiHandler {async get(){await this.run(()=>(async()=>{const target=Number(this.context.query.uid||this.user._id);if(target!==this.user._id)await service.requireAdmin(this.user._id);if(!Number.isSafeInteger(target)||target<=0)throw new SmsError(400,'UID 无效');return service.authorization.snapshot(target);})());}}
  class SmsAcademicHandler extends SmsApiHandler {async get(){await this.run(()=>academic.board(this.user._id,this.context.query));}}
  class SmsAuthorizationAccountsHandler extends SmsApiHandler {async get(){await this.run(()=>service.authorization.searchAccounts(this.user._id,this.context.query.q));}}
  ctx.Route('sms_api_authorization_accounts','/sms/api/authorization/accounts',SmsAuthorizationAccountsHandler);
  ctx.Route('sms_api_authorization','/sms/api/authorization',SmsAuthorizationHandler);
  ctx.Route('sms_api_effective','/sms/api/authorization/effective',SmsEffectiveHandler);
  ctx.Route('sms_api_academic','/sms/api/teaching/academic',SmsAcademicHandler);
  class SmsRosterCandidatesHandler extends SmsApiHandler {async get(){await this.run(()=>academic.candidates(this.user._id,this.context.params.id,this.context.query.q));}}
  ctx.Route('sms_api_roster_candidates','/sms/api/classes/:id/roster-candidates',SmsRosterCandidatesHandler);
  class SmsMeHandler extends SmsApiHandler {
    async get() { await this.run(() => service.me(this.user._id)); }
  }
  class SmsStudentsHandler extends SmsApiHandler {
    async get() { await this.run(() => service.list(this.user._id, this.context.query.q, this.context.query.page, this.context.query.status, { grade: this.context.query.grade, school: this.context.query.school, domainId: this.context.query.domainId })); }
    async post() { await this.run(async () => withActivationState(await service.create(this.user._id, this.body()))); }
  }
  class SmsStudentHandler extends SmsApiHandler {
    async get() { await this.run(() => service.detail(this.user._id, this.context.params.id)); }
    async post() { await this.run(() => service.update(this.user._id, this.context.params.id, this.body())); }
  }
  class SmsPermissionsHandler extends SmsApiHandler {
    async get() { await this.run(() => service.permissions(this.user._id)); }
    async post() { await this.run(() => service.setGrant(this.user._id, this.body())); }
  }
  class SmsAuditHandler extends SmsApiHandler {
    async get() { await this.run(() => service.auditList(this.user._id)); }
  }
  class SmsUsersHandler extends SmsApiHandler {
    async get() { await this.run(() => service.searchUsers(this.user._id, this.context.query.q, this.context.query.studentId, this.context.query.classId)); }
  }
  class SmsStudentFiltersHandler extends SmsApiHandler {
    async get() { await this.run(() => service.filterOptions(this.user._id)); }
  }

  class SmsExamsHandler extends SmsApiHandler {
    async get(){await this.run(()=>exams.list(this.user._id,this.context.query));}
    async post(){await this.run(()=>exams.save(this.user._id,this.body()));}
  }
  class SmsExamCandidatesHandler extends SmsApiHandler {async get(){await this.run(()=>exams.candidates(this.user._id,this.context.query.domainId));}}
  class SmsExamDetailHandler extends SmsApiHandler {async get(){await this.run(()=>exams.detail(this.user._id,this.context.params.domain,this.context.params.id));}async post(){await this.run(()=>exams.archive(this.user._id,this.context.params.domain,this.context.params.id,this.body()));}}
  class SmsExamDeleteHandler extends SmsApiHandler {async get(){await this.run(()=>exams.deletion.preview(this.user._id,this.context.params.domain,this.context.params.id));}async post(){await this.run(()=>exams.deletion.confirm(this.user._id,this.context.params.domain,this.context.params.id,this.body()));}}
  class SmsExamReviewHandler extends SmsApiHandler {async post(){await this.run(async()=>{await exams.model(this.user._id,this.context.params.domain,this.context.params.id);return rating.reviewPreview(this.user._id,this.context.params.domain,this.context.params.id);});}}
  class SmsExamStandingsHandler extends SmsApiHandler {async get(){await this.run(()=>exams.standings(this.user._id,this.context.params.domain,this.context.params.id,this.context.query.top??10));}}
  class SmsExamReviewConfirmHandler extends SmsApiHandler {async post(){await this.run(async()=>{const p=await ctx.db.db.collection('sms_rating_reviews').findOne({_id:this.context.params.review as any,actor:this.user._id});if(!p)throw new SmsError(404,'核验预览不存在');await exams.model(this.user._id,p.domainId,p.contestId);return rating.reviewConfirm(this.user._id,this.context.params.review);});}}
  class SmsExamInitializeHandler extends SmsApiHandler {async get(){await this.run(()=>exams.initializationPreview(this.user._id));}async post(){await this.run(()=>exams.initializationConfirm(this.user._id,this.body()));}}
  ctx.Route('sms_api_exams','/sms/api/exams',SmsExamsHandler);
  ctx.Route('sms_api_exam_candidates','/sms/api/exams/candidates',SmsExamCandidatesHandler);
  ctx.Route('sms_api_exam_initialize','/sms/api/exams/initialize',SmsExamInitializeHandler);
  ctx.Route('sms_api_exam_review_confirm','/sms/api/exams/reviews/:review',SmsExamReviewConfirmHandler);
  ctx.Route('sms_api_exam_delete','/sms/api/exams/:domain/:id/delete',SmsExamDeleteHandler);
  ctx.Route('sms_api_exam_detail','/sms/api/exams/:domain/:id',SmsExamDetailHandler);
  ctx.Route('sms_api_exam_review','/sms/api/exams/:domain/:id/review',SmsExamReviewHandler);
  ctx.Route('sms_api_exam_standings','/sms/api/exams/:domain/:id/standings',SmsExamStandingsHandler);
  class SmsRatingBoardHandler extends SmsApiHandler {
    async get() { this.checkPerm(PERM.PERM_VIEW_RANKING); await this.run(async () => { const scope = await organization.ratingScope(this.user._id, this.domain._id, this.context.query.classId); return { ...await rating.publicBoard(scope.domainId, this.context.query.q, this.context.query.page ?? 1, this.context.query.mode ?? 'all', this.context.query.grade, this.context.query.school, this.user._id), classScope: scope }; }); }
  }
  class SmsRatingHistoryHandler extends SmsApiHandler {
    async get() { this.checkPerm(PERM.PERM_VIEW_RANKING); await this.run(() => rating.visibleHistory(this.user._id, this.context.params.uid, this.context.query.page ?? 1)); }
  }
  class SmsRatingImportHandler extends SmsApiHandler {
    async post() { await this.run(() => rating.importRecords(this.user._id, this.body())); }
  }
  class SmsRatingContestsHandler extends SmsApiHandler {
    async get() { await this.run(() => rating.configList(this.user._id)); }
    async post() { await this.run(() => rating.configure(this.user._id, this.body())); }
  }
  class SmsRatingRecalculateHandler extends SmsApiHandler {
    async post() { await this.run(async () => { await service.requireAction(this.user._id,'rating.recalculate'); await rating.sync(this.user._id); return { revision: (await rating.head()).revision }; }); }
  }
  ctx.Route('sms_api_rating_board', '/sms/api/rating/board', SmsRatingBoardHandler);
  ctx.Route('sms_api_rating_history', '/sms/api/rating/users/:uid', SmsRatingHistoryHandler);
  ctx.Route('sms_api_rating_import', '/sms/api/rating/import', SmsRatingImportHandler);
  ctx.Route('sms_api_rating_contests', '/sms/api/rating/contests', SmsRatingContestsHandler);
  ctx.Route('sms_api_rating_recalculate', '/sms/api/rating/recalculate', SmsRatingRecalculateHandler);
  class SmsAccountsHandler extends SmsApiHandler {
    async get() { await this.run(() => accounts.list(this.user._id, this.context.query.q, this.context.query.enabled, this.context.query.page)); }
    async post() { await this.run(() => accounts.create(this.user._id, this.body())); }
  }
  class SmsAccountHandler extends SmsApiHandler {
    async post() { await this.run(() => accounts.update(this.user._id, this.context.params.uid, this.body())); }
  }
  class SmsBulkHandler extends SmsApiHandler {
    async get() { await this.run(() => bulk.history(this.user._id)); }
    async post() { await this.run(async () => withActivationState(await bulk.preview(this.user._id, this.body()))); }
  }
  class SmsBulkJobHandler extends SmsApiHandler {
    async get() { await this.run(() => bulk.detail(this.user._id, this.context.params.id)); }
    async post() { await this.run(() => bulk.execute(this.user._id, this.context.params.id, this.body())); }
  }
  class SmsBulkUndoHandler extends SmsApiHandler {
    async post() { await this.run(() => bulk.undo(this.user._id, this.context.params.id)); }
  }
  class SmsImportParseHandler extends SmsApiHandler { async post() { await this.run(() => studentImport.parse(this.user._id, this.body())); } }
  class SmsImportPreviewHandler extends SmsApiHandler { async post() { await this.run(async () => withActivationState(await studentImport.preview(this.user._id, this.body()))); } }
  class SmsImportsHandler extends SmsApiHandler { async get() { await this.run(() => studentImport.history(this.user._id)); } }
  class SmsImportJobHandler extends SmsApiHandler {
    async get() { await this.run(() => studentImport.detail(this.user._id, this.context.params.id)); }
    async post() { await this.run(() => studentImport.execute(this.user._id, this.context.params.id)); }
  }
  ctx.Route('sms_api_import_parse', '/sms/api/student-import/parse', SmsImportParseHandler);
  ctx.Route('sms_api_import_preview', '/sms/api/student-import/preview', SmsImportPreviewHandler);
  ctx.Route('sms_api_import_history', '/sms/api/student-import', SmsImportsHandler);
  ctx.Route('sms_api_import_job', '/sms/api/student-import/:id', SmsImportJobHandler);
  ctx.Route('sms_api_bulk', '/sms/api/bulk', SmsBulkHandler);
  ctx.Route('sms_api_bulk_job', '/sms/api/bulk/:id', SmsBulkJobHandler);
  ctx.Route('sms_api_bulk_undo', '/sms/api/bulk/:id/undo', SmsBulkUndoHandler);
  ctx.Route('sms_api_accounts', '/sms/api/accounts', SmsAccountsHandler);
  ctx.Route('sms_api_account', '/sms/api/accounts/:uid', SmsAccountHandler);
  class SmsDomainsHandler extends SmsApiHandler {
    async get() { await this.run(() => organization.domainList(this.user._id)); }
    async post() { await this.run(() => organization.domainSave(this.user._id, this.body())); }
  }
  class SmsDomainMembersHandler extends SmsApiHandler {
    async get() { await this.run(() => organization.domainMembers(this.user._id, this.context.params.id, this.context.query.q, this.context.query.page)); }
    async post() { await this.run(() => organization.domainMembership(this.user._id, this.context.params.id, this.body())); }
  }
  class SmsClassPinHandler extends SmsApiHandler {
    async post() { await this.run(() => organization.setPin(this.user._id, this.context.params.id, this.body())); }
  }
  class SmsClassesHandler extends SmsApiHandler {
    async get() { await this.run(() => organization.classList(this.user._id, this.context.query.q, this.context.query.domainId, this.context.query.status, this.context.query.page)); }
    async post() { await this.run(() => organization.classSave(this.user._id, null, this.body())); }
  }
  class SmsClassHandler extends SmsApiHandler {
    async get() { await this.run(() => organization.classDetail(this.user._id, this.context.params.id)); }
    async post() { await this.run(() => organization.classSave(this.user._id, this.context.params.id, this.body())); }
  }
  class SmsTeachersHandler extends SmsApiHandler {
    async get() { await this.run(() => teachers.list(this.user._id, this.context.query.q, this.context.query.status, this.context.query.page)); }
    async post() { await this.run(() => teachers.save(this.user._id, this.body())); }
  }
  class SmsTeacherHandler extends SmsApiHandler {
    async get() { await this.run(() => teachers.detail(this.user._id, this.context.params.id)); }
    async post() { await this.run(() => teachers.save(this.user._id, this.body(), this.context.params.id)); }
  }
  ctx.Route('sms_api_teachers', '/sms/api/teachers', SmsTeachersHandler);
  ctx.Route('sms_api_teacher', '/sms/api/teachers/:id', SmsTeacherHandler);
  class SmsScheduleBoardHandler extends SmsApiHandler {
    async get() { await this.run(() => teaching.scheduleBoard(this.user._id, this.context.query.teacherUid, this.context.query.from, this.context.query.to)); }
  }
  class SmsScheduleBatchHandler extends SmsApiHandler {
    async get() { await this.run(() => scheduleBatches.history(this.user._id)); }
    async post() { await this.run(() => scheduleBatches.preview(this.user._id, this.body())); }
  }
  class SmsScheduleBatchParseHandler extends SmsApiHandler { async post() { await this.run(() => scheduleBatches.parse(this.user._id, this.body())); } }
  class SmsScheduleBatchDetailHandler extends SmsApiHandler {
    async get() { await this.run(() => scheduleBatches.detail(this.user._id, this.context.params.batch)); }
    async post() { await this.run(() => scheduleBatches.confirm(this.user._id, this.context.params.batch)); }
  }
  class SmsScheduleBatchCancelHandler extends SmsApiHandler { async post() { await this.run(() => scheduleBatches.cancel(this.user._id, this.context.params.batch)); } }
  ctx.Route('sms_api_schedule_batch_parse','/sms/api/teaching/schedule-batches/parse',SmsScheduleBatchParseHandler);
  ctx.Route('sms_api_schedule_batch','/sms/api/teaching/schedule-batches',SmsScheduleBatchHandler);
  ctx.Route('sms_api_schedule_batch_detail','/sms/api/teaching/schedule-batches/:batch',SmsScheduleBatchDetailHandler);
  ctx.Route('sms_api_schedule_batch_cancel','/sms/api/teaching/schedule-batches/:batch/cancel',SmsScheduleBatchCancelHandler);
  ctx.Route('sms_api_schedule_board', '/sms/api/teaching/schedules', SmsScheduleBoardHandler);
  class SmsTeachingClassesHandler extends SmsApiHandler {
    async get() { await this.run(() => teaching.classes(this.user._id)); }
  }
  ctx.Route('sms_api_teaching_classes', '/sms/api/teaching/classes', SmsTeachingClassesHandler);
  class SmsTeachingHandler extends SmsApiHandler {
    async get() { await this.run(() => teaching.overview(this.user._id, this.context.params.id, this.context.query.from, this.context.query.to)); }
  }
  class SmsCourseSaveHandler extends SmsApiHandler {
    async post() { await this.run(() => teaching.saveCourse(this.user._id, this.context.params.id, this.body())); }
  }
  class SmsScheduleSaveHandler extends SmsApiHandler {
    async post() { await this.run(() => { const body=object(this.body()); return body.action ? teaching.managePlan(this.user._id, this.context.params.id, body) : teaching.savePlan(this.user._id, this.context.params.id, body); }); }
  }
  class SmsLessonSaveHandler extends SmsApiHandler {
    async post() { await this.run(() => teaching.changeLesson(this.user._id, this.context.params.id, this.context.params.lessonId, this.body())); }
  }
  ctx.Route('sms_api_teaching', '/sms/api/classes/:id/teaching', SmsTeachingHandler);
  class SmsAttendanceImportHandler extends SmsApiHandler {
    async post() { await this.run(() => attendanceImports.preview(this.user._id, this.context.params.id, this.body())); }
  }
  ctx.Route('sms_api_attendance_import', '/sms/api/classes/:id/attendance-import', SmsAttendanceImportHandler);
  class SmsAttendanceRosterHandler extends SmsApiHandler {
    async get(){await this.run(()=>teaching.courseRoster(this.user._id,this.context.params.id,this.context.query.date));}
    async post(){await this.run(()=>teaching.saveRoster(this.user._id,this.context.params.id,this.body()));}
  }
  ctx.Route('sms_api_attendance_roster','/sms/api/classes/:id/attendance-roster',SmsAttendanceRosterHandler);
  ctx.Route('sms_api_courses_save', '/sms/api/classes/:id/courses', SmsCourseSaveHandler);
  ctx.Route('sms_api_schedules_save', '/sms/api/classes/:id/schedules', SmsScheduleSaveHandler);
  ctx.Route('sms_api_lessons_save', '/sms/api/classes/:id/lessons/:lessonId', SmsLessonSaveHandler);
  ctx.Route('sms_api_domains', '/sms/api/domains', SmsDomainsHandler);
  class SmsMemberImportHandler extends SmsApiHandler {
    async post() { await this.run(() => memberImports.preview(this.user._id, this.context.params.id, this.body())); }
  }
  class SmsMemberImportConfirmHandler extends SmsApiHandler {
    async post() { await this.run(() => memberImports.confirm(this.user._id, this.context.params.id, this.context.params.batch)); }
  }
  class SmsMemberImportCancelHandler extends SmsApiHandler {
    async post() { await this.run(() => memberImports.cancel(this.user._id, this.context.params.id, this.context.params.batch)); }
  }
  ctx.Route('sms_api_member_import', '/sms/api/domains/:id/member-import', SmsMemberImportHandler);
  ctx.Route('sms_api_member_import_confirm', '/sms/api/domains/:id/member-import/:batch/confirm', SmsMemberImportConfirmHandler);
  ctx.Route('sms_api_member_import_cancel', '/sms/api/domains/:id/member-import/:batch/cancel', SmsMemberImportCancelHandler);
  ctx.Route('sms_api_domain_members', '/sms/api/domains/:id/members', SmsDomainMembersHandler);
  ctx.Route('sms_api_classes', '/sms/api/classes', SmsClassesHandler);
  ctx.Route('sms_api_class_pin', '/sms/api/classes/:id/pin', SmsClassPinHandler);
  ctx.Route('sms_api_class', '/sms/api/classes/:id', SmsClassHandler);
  ctx.Route('sms_panel', '/sms', SmsPanelHandler);
  ctx.Route('sms_domain_manage', '/sms/domain', SmsDomainManageHandler);
  ctx.Route('sms_api_me', '/sms/api/me', SmsMeHandler);
  ctx.Route('sms_api_students', '/sms/api/students', SmsStudentsHandler);
  ctx.Route('sms_api_student', '/sms/api/students/:id', SmsStudentHandler);
  ctx.Route('sms_api_permissions', '/sms/api/permissions', SmsPermissionsHandler);
  ctx.Route('sms_api_audit', '/sms/api/audit', SmsAuditHandler);
  ctx.Route('sms_api_users', '/sms/api/users', SmsUsersHandler);
  ctx.Route('sms_api_student_filters', '/sms/api/student-filters', SmsStudentFiltersHandler);
  ctx.injectUI('Nav', 'sms_panel', { prefix: 'sms_panel' }, PRIV.PRIV_USER_PROFILE);
  ctx.injectUI('Nav', 'sms_domain_manage', { prefix: 'sms_domain', before: 'domain_dashboard' }, (handler: Handler & { smsCanManageDomain?: boolean }) => !!handler.smsCanManageDomain);
  ctx.i18n.load('zh', { sms_panel: '学生管理', sms_domain_manage: '管理域', sms_domain_workspace: '管理域', 'Solved {0} problems': '已通过 {0} 题' });
  ctx.i18n.load('en', { sms_panel: 'Student management', sms_domain_manage: 'Manage domain', sms_domain_workspace: 'Manage domain' });
  ctx.on('handler/after/UserDetail', async (handler) => {
    privateResponse(handler);
    if (!handler.user?._id || !handler.user.hasPriv(PRIV.PRIV_USER_PROFILE)) return;
    const student = await service.byHydroUid(handler.user._id, handler.response.body.udoc._id);
    if (student) handler.response.body.smsStudent = student;
  });
  installNames(ctx, new NameService(ctx.db.db));

}
