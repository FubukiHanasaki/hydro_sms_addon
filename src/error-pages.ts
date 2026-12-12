/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
import { type Context, type Handler, PERM, UserFacingError, ValidationError } from 'hydrooj';

// Only this plugin's own validation messages are written for direct display.
// Hydro's ordinary validation parameters can contain input or parser errors.
export class SmsValidationError extends ValidationError {}

const destinations = {
  user_login: '去登录', user_lostpass: '找回密码', user_register: '重新注册', sms_activation: '去激活账号',
  problem_main: '打开题库', contest_main: '查看比赛列表', contest_detail: '查看比赛详情',
  homework_main: '查看作业列表', homework_detail: '查看作业详情',
  record_main: '查看提交记录', training_main: '查看训练计划',
};
type Guide = [title: string, advice: string, destination?: keyof typeof destinations];
type PageHandler = Handler & {
  tdoc?: { docId?: unknown; rule?: string; beginAt?: Date; endAt?: Date; duration?: number };
  tsdoc?: { attend?: number; startAt?: Date; endAt?: Date };
};

const guides: Record<string, Guide> = {
  LoginError: ['用户名或密码不正确', '请检查用户名、密码和大小写。如果忘记了密码，可以在登录页找回。', 'user_login'],
  CurrentPasswordError: ['原密码不正确', '请返回重新输入当前密码。如果已经忘记，请联系老师或找回密码。', 'user_lostpass'],
  VerifyPasswordError: ['两次输入的密码不一致', '请返回重新输入，注意大小写和前后的空格。'],
  UserAlreadyExistError: ['这个账号已经注册过了', '如果是你的账号，请直接登录。注册新账号时，请换一个用户名或邮箱。', 'user_login'],
  UserNotFoundError: ['找不到这个用户', '请核对用户名或邮箱。由老师分配的账号，请向老师确认登录名。'],
  BuiltinLoginError: ['暂时不能用密码登录', '请使用登录页提供的其他方式，或向老师确认登录方法。', 'user_login'],
  AuthOperationError: ['验证方式的状态已变化', '请重新打开账号安全设置，检查已启用的验证方式。'],
  AccessDeniedError: ['下载链接无效或已过期', '请返回文件所在的页面，重新点击下载。请不要使用之前保存的下载链接。'],
  CsrfTokenError: ['原来的页面已失效', '请先保存已填写的内容，再重新打开页面。若已退出登录，请先登录。'],
  SendMailError: ['邮件没有发出去', '请核对邮箱地址，稍后再试。如果仍收不到邮件，请联系管理员。'],
  DomainJoinForbiddenError: ['暂时无法加入这个班级', '请核对班级和登录账号，联系老师将你加入班级。'],
  DomainJoinAlreadyMemberError: ['你已经加入这个班级', '无需重复加入。请从“我的子域”打开对应班级。'],
  DomainAlreadyExistsError: ['这个子域标识已被使用', '请核对已有班级。如果确实需要新建，请换一个标识。'],
  RoleAlreadyExistError: ['这个角色已存在', '请修改已有角色的权限，或换一个角色名称。'],
  CannotDeleteSystemDomainError: ['不能删除主站', '请返回班级列表，核对要管理的子域。'],
  OnlyOwnerCanDeleteDomainError: ['只有子域所有者可以删除子域', '请联系该子域的负责人，确认要删除的班级。'],
  CannotEditSuperAdminError: ['无法在网页上修改超级管理员', '请联系负责维护系统的管理员处理。'],
  InvalidJoinInvitationCodeError: ['加入班级的邀请码不正确', '请确认班级，重新输入老师提供的最新邀请码，注意大小写。'],
  ContestNotFoundError: ['找不到这场比赛', '请确认所在班级，从比赛列表重新进入。如果列表里没有，请向老师确认开放时间。', 'contest_main'],
  ContestAlreadyAttendedError: ['你已经报名了', '无需再次报名。请打开比赛详情，查看开始时间和题目入口。', 'contest_detail'],
  ContestAlreadyStartedError: ['比赛已经开始', '这项操作需要在开赛前完成。请查看比赛安排，如有疑问请联系老师。', 'contest_detail'],
  ContestNotEndedError: ['比赛还没结束', '这项内容将在赛后开放。请先查看结束时间，再回来查看。', 'contest_detail'],
  ContestScoreboardHiddenError: ['排行榜暂未开放', '请查看比赛公告，或向老师确认公布成绩的时间。', 'contest_detail'],
  HomeworkNotAttendedError: ['你还没有领取这份作业', '请打开作业详情，先领取作业，再进入题目。', 'homework_detail'],
  ProblemNotFoundError: ['找不到这道题', '请核对题号和所在班级。如果这是比赛题，请从对应的比赛页面进入。', 'problem_main'],
  NoProblemError: ['还没有可用的题目', '请检查题目列表和筛选条件，或向老师确认题目是否已开放。', 'problem_main'],
  ProblemNotAllowSubmitError: ['这道题不支持所选的编程语言', '请先保存代码，再从提交页提供的语言中选择与代码匹配的一项。'],
  ProblemNotAllowPretestError: ['这道题不支持在线自测', '请先在自己的电脑上用样例测试，再提交代码。'],
  ProblemAlreadyUsedByContestError: ['这道题正在用于比赛', '请从比赛页面进入题目，或等比赛结束后再尝试。', 'contest_main'],
  ProblemConfigError: ['这道题暂时无法评测', '请保留代码，把题号发给老师检查题目设置。'],
  RemoteOnlineJudgeError: ['外部评测服务暂时不可用', '请保留代码，稍后查看提交记录。若一直没有结果，请把题号发给老师。', 'record_main'],
  ProblemIsReferencedError: ['这道题引用了其他题目的数据', '请联系原题的出题老师，在原题中管理评测设置和测试数据。'],
  PretestRejudgeFailedError: ['自测记录不能重新评测', '请回到题目页面，重新运行自测。'],
  HackRejudgeFailedError: ['这条挑战记录不能重新评测', '请查看原挑战结果。有疑问时，请将记录编号发给老师。', 'record_main'],
  HackFailedError: ['无法发起挑战', '请确认比赛允许挑战、你已通过这道题，并选择其他选手已通过的提交。'],
  ProblemDataNotFoundError: ['找不到这道题的评测数据', '请把题号发给老师补充数据，暂时不用重复提交。'],
  ProblemAlreadyExistError: ['这个题号已被使用', '请换一个题号，或在题库中找到原题进行编辑。', 'problem_main'],
  ProblemNotAllowCopyError: ['不能复制这道题', '请向出题老师确认题目能否复制到目标班级。'],
  RecordNotFoundError: ['找不到这条提交记录', '请从提交记录中按题号和时间查找，确认是否提交成功。', 'record_main'],
  SolutionNotFoundError: ['找不到这篇题解', '请从题库重新打开对应题目，再查看可用的题解。', 'problem_main'],
  TrainingNotFoundError: ['找不到这个训练计划', '请核对班级，从训练列表重新进入。', 'training_main'],
  TrainingAlreadyEnrollError: ['你已经参加了这个训练', '无需重复报名。请从训练列表进入，继续完成题目。', 'training_main'],
  DiscussionLockedError: ['这条讨论已关闭回复', '你仍可以阅读已有内容。如需继续提问，请联系老师。'],
  AlreadyVotedError: ['你已经投过票了', '本次无需再次投票，请返回查看投票结果。'],
  DiscussionNodeNotFoundError: ['找不到这个讨论区', '请核对所在班级，从讨论列表重新进入。'],
  DiscussionNotFoundError: ['找不到这条讨论', '请从讨论列表重新进入，或向发帖人确认链接。'],
  MessageNotFoundError: ['找不到这条消息', '请返回消息列表，查看最近收到的消息。'],
  FileTooLargeError: ['上传的文件太大', '请查看上传页的大小限制，缩小文件后重新选择。'],
  FileUploadError: ['文件没有上传成功', '请检查网络和文件格式，重新选择文件后再上传。'],
  FileExistsError: ['已经有同名文件', '请先核对已有文件，或给新文件改名后再上传。'],
  OpcountExceededError: ['操作太频繁了', '请稍等一会儿再试，期间不要连续点击或刷新页面。'],
  BlacklistedError: ['当前访问受到限制', '请联系管理员，说明出现提示的时间和正在进行的操作。'],
  RequireProError: ['当前站点未开放这项功能', '请联系管理员确认可用的功能。'],
  NotLaunchedByPM2Error: ['当前环境不支持这项维护操作', '请联系服务器管理员检查服务的启动方式。'],
};

const fields: Record<string, string> = {
  uname: '用户名', mail: '邮箱地址', password: '密码', verifyPassword: '确认密码',
  title: '标题', content: '内容', lang: '编程语言', input: '自测输入',
  file: '上传文件', files: '上传文件', zip: '压缩包', pid: '题号', pids: '题目列表',
  rule: '赛制', beginAt: '开始时间', beginAtDate: '开始日期', beginAtTime: '开始时间',
  endAt: '结束时间', endAtDate: '结束日期', endAtTime: '结束时间', duration: '时长', lockAt: '封榜时间',
};

function validation(error: UserFacingError, path: string): Guide {
  const [key, other] = error.params || [];
  if (error instanceof SmsValidationError && typeof key === 'string') return ['请检查本次操作', key];
  if (key === 'tid') return path.startsWith('/homework')
    ? ['作业链接不完整', '请从作业列表重新打开这份作业。', 'homework_main']
    : ['比赛链接不正确', '请从比赛列表重新打开，或向老师索取完整链接。', 'contest_main'];
  if (key === 'rid') return ['提交记录链接不正确', '请从提交记录列表中重新打开。', 'record_main'];
  if (key === 'zip') return ['压缩包无法读取', '请先在电脑上解压检查，再按导入页面要求重新打包为 ZIP 文件。'];
  if (key === 'files' && error.params[2] === 'Too many files') return ['压缩包里的文件太多', '请减少文件数量或分批导入。'];
  if (key === 'files' && error.params[2] === 'Files too large') return ['文件总大小超出限制', '请移除不需要的文件或分批导入。'];
  if (key === 'file') return ['请检查上传文件', '请重新选择文件，确认文件不为空，格式和大小符合上传要求。'];
  if (key === 'duration' && !other) return ['请检查比赛时长', '请填写大于零的时长，确认结束时间晚于开始时间。'];
  if (key === 'lockAt' && other === 'duration') return ['封榜和个人限时不能同时设置', '请返回比赛设置，保留其中一项后再保存。'];
  if (key === 'code' && path.startsWith('/p/')) return ['请检查提交的代码', '代码可能为空或过长。请先保存代码，再核对提交页的长度和文件限制。'];
  if (key === 'challenge' || key === '2FA') return ['身份验证没有通过', '请重新完成登录验证，使用当前有效的验证码。', 'user_login'];
  const names = [key, other].filter((k): k is string => typeof k === 'string' && Object.hasOwn(fields, k)).map(k => fields[k]);
  if (names.length) return [`请检查${names.join('和')}`, '请返回确认内容已填写，格式符合页面要求，再重新提交。'];
  return ['填写的信息有误', '请返回检查必填项和输入格式。如果是从链接打开的，请确认链接完整。'];
}

function timing(h: PageHandler, homework: boolean): Guide {
  const { tdoc, tsdoc } = h;
  const now = Date.now();
  const what = homework ? '作业' : '比赛';
  const detail = homework ? 'homework_detail' : 'contest_detail';
  if (tdoc?.beginAt instanceof Date && +tdoc.beginAt > now) {
    const when = tdoc.beginAt.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai', dateStyle: 'long', timeStyle: tdoc.beginAt.getSeconds() ? 'medium' : 'short', hour12: false,
    });
    return [`${what}还没开始`, `北京时间 ${when} 开始。届时请从${what}详情进入。`, detail];
  }
  if (tdoc?.endAt && +tdoc.endAt <= now) return [homework ? '作业已截止' : '比赛已经结束', '提交时间已过。你可以查看之前的提交记录，如需补交请联系老师。', 'record_main'];
  if (!homework && ((tsdoc?.endAt && +tsdoc.endAt <= now)
    || (tdoc?.duration && tsdoc?.startAt && +tsdoc.startAt + tdoc.duration * 3600000 <= now))) {
    return ['你的答题时间已用完', '这场比赛限制了每个人的答题时长。你可以查看已提交的记录。', 'record_main'];
  }
  return [`${what}暂未开放`, `请在${what}详情中核对开始时间和截止时间。`, detail];
}

function denied(path: string, permission: unknown): Guide {
  if (permission === PERM.PERM_VIEW || path === '/domain/join') return ['暂时无法进入这个班级', '请确认登录的是自己的账号，并请老师核对班级成员名单。'];
  if (permission === PERM.PERM_VIEW_CONTEST) return ['当前账号不能查看比赛', '请核对所在班级，联系老师确认是否有查看比赛的权限。'];
  if (permission === PERM.PERM_ATTEND_CONTEST) return ['当前账号不能报名参赛', '请确认登录的是参赛账号，或请老师检查报名权限。', 'contest_main'];
  if (permission === PERM.PERM_VIEW_CONTEST_SCOREBOARD || permission === PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD) {
    if (path.startsWith('/record')) return ['比赛提交记录暂未公开', '请在比赛详情中查看成绩公布安排，或稍后再查看记录。', 'contest_main'];
    return guides.ContestScoreboardHiddenError;
  }
  if (permission === PERM.PERM_READ_RECORD_CODE || permission === PERM.PERM_READ_RECORD_CODE_ACCEPT) {
    return ['当前账号不能查看这份代码', '请从提交记录中打开自己的提交。查看他人的代码需要相应权限。', 'record_main'];
  }
  if (permission === PERM.PERM_VIEW_PROBLEM) return ['当前账号不能查看题库', '请核对所在班级，或请老师开通题目访问权限。'];
  if (permission === PERM.PERM_VIEW_PROBLEM_SOLUTION) return ['暂时不能查看题解', '请先尝试独立完成题目，再向老师确认题解开放条件。', 'problem_main'];
  if (permission === PERM.PERM_SUBMIT_PROBLEM) return ['当前账号不能提交代码', '请先保存代码，再联系老师确认这个班级的提交权限。'];
  if (permission === PERM.PERM_VIEW_HOMEWORK || permission === PERM.PERM_ATTEND_HOMEWORK) {
    return ['当前账号无法查看或领取作业', '请核对班级和账号，并请老师确认作业分组与领取权限。'];
  }
  if (path === '/sms/activation') return ['只有管理员能管理账号激活', '如果你是学生，请到账号激活页面，输入自己的姓名查询。', 'sms_activation'];
  if (path === '/sms/domain') return ['当前账号不能管理这个班级', '学生可以从首页进入班级。如果你是任课老师，请联系管理员核对班级管理权限。'];
  if (permission === PERM.PERM_CREATE_CONTEST || permission === PERM.PERM_EDIT_CONTEST || permission === PERM.PERM_EDIT_CONTEST_SELF
    || /^\/contest\/(create|[^/]+\/(edit|management|user|code))\/?$/.test(path)) {
    return ['当前账号不能管理比赛', '参加比赛请从比赛列表进入。如需创建或编辑比赛，请联系管理员核对权限。', 'contest_main'];
  }
  if (permission === PERM.PERM_CREATE_PROBLEM || permission === PERM.PERM_EDIT_PROBLEM || permission === PERM.PERM_EDIT_PROBLEM_SELF
    || path === '/problem/create' || /^\/p\/[^/]+\/(edit|config|files)\/?$/.test(path)) {
    return ['当前账号不能管理题目', '如果要做题，请从题库进入。修改题目或测试数据需要出题权限。', 'problem_main'];
  }
  if (path.startsWith('/record/')) return ['暂时无法查看这条记录', '请从提交记录中打开自己的提交。比赛期间，部分记录可能暂不公开。', 'record_main'];
  if (path.startsWith('/contest/')) return ['暂时无法访问这场比赛', '请在比赛列表中确认开放范围，或请老师检查参赛资格。', 'contest_main'];
  if (path.startsWith('/p/')) return ['暂时无法访问这道题', '请确认班级和题目入口。如果是比赛题，请从比赛页面进入。', 'problem_main'];
  return ['当前账号没有操作权限', '请检查登录账号和所在班级。如果需要使用这个功能，请联系老师或管理员开通权限。'];
}

function explain(h: PageHandler, error: UserFacingError): Guide {
  const { name, code } = error;
  const key = error.params?.[0];
  const path = h.request.path || '';
  const homework = path.startsWith('/homework') || h.tdoc?.rule === 'homework';
  if (name === 'ValidationError') return validation(error, path);
  if (name === 'ContestNotLiveError' || name === 'HomeworkNotLiveError') return timing(h, homework);
  if (name === 'ContestNotFoundError' && homework) return ['找不到这份作业', '请确认班级，从作业列表重新进入。', 'homework_main'];
  if (name === 'ContestNotAttendedError') {
    if (path.endsWith('/user')) return ['这名学生还没有参赛记录', '请检查所选学生和参赛名单，再进行管理操作。', 'contest_detail'];
    if (homework) return guides.HomeworkNotAttendedError;
    if (!h.user?._id) return ['请先登录再参加比赛', '请使用老师分配的账号登录，再打开比赛详情。', 'user_login'];
    if (h.tsdoc?.attend) return ['你还没有开始答题', '请打开比赛详情，确认个人答题时长，准备好后再开始。', 'contest_detail'];
    return ['你还没有参加这场比赛', '请在比赛详情页顶部报名。如果需要邀请码，请向老师索取。', 'contest_detail'];
  }
  if (name === 'NotAssignedError') {
    if (key === 'contest') return ['你不在这场比赛的参赛范围内', '请确认登录的是自己的账号，并请老师核对参赛名单。', 'contest_main'];
    if (key === 'homework') return ['这份作业没有分配给你', '请确认班级和账号，或请老师检查作业分组。', 'homework_main'];
    return ['你不在这个分组中', '请检查所选班级和分组，或请老师核对名单。'];
  }
  if (name === 'InvalidTokenError') {
    if (key === 'Contest Invitation') return ['比赛邀请码不正确', '请确认比赛名称，重新输入老师提供的邀请码，注意大小写和多余的空格。', 'contest_detail'];
    if (key === 'Lost Password') return ['重置密码的链接已失效', '请重新申请找回密码，并打开最新邮件中的链接。', 'user_lostpass'];
    if (key === 'Registration') return ['注册链接已失效', '请重新注册，并使用最新邮件中的链接。', 'user_register'];
    if (key === '2FA') return ['动态验证码不正确', '请使用验证器中最新的验证码，确认设备时间正确。'];
    return ['验证信息无效或已过期', '请重新发起验证，使用最新的链接或验证码。'];
  }
  if (name === 'FileLimitExceededError') return key === 'count'
    ? ['文件数量已达上限', '请减少上传的文件数量，或联系老师整理已有文件。']
    : ['上传空间不足', '请减小文件体积，或联系老师检查剩余空间。'];
  if (name === 'UserNotFoundError' && path === '/login') return guides.LoginError;
  if (Object.hasOwn(guides, name)) return guides[name];
  if (code === 404) {
    if (h.context.pendingError === error) return ['找不到这个班级', '请核对班级链接，或向老师索取最新的班级入口。'];
    return ['找不到这个页面', '链接可能不完整，或页面已被移走。请从首页重新进入。'];
  }
  if (code === 401 || (code === 403 && !h.user?._id)) return ['请先登录', '请使用自己的账号登录，然后重新打开刚才的页面。', 'user_login'];
  if (code === 403) return denied(path, name === 'PermissionError' ? key : null);
  if (code === 405) return ['这个入口不能直接打开', '请从首页进入对应页面，使用页面上的按钮完成操作。'];
  if (code === 413) return guides.FileTooLargeError;
  if (code === 429) return guides.OpcountExceededError;
  if (code && code >= 500) return ['服务暂时不可用', '请稍后再试。如果问题持续，请把操作步骤和发生时间告诉管理员。'];
  return ['这次操作未能完成', '请返回检查填写的内容，或从首页重新进入。如果仍有问题，请联系老师。'];
}

export function installErrorPages(ctx: Context) {
  ctx.on('handler/error', async (h: PageHandler, error) => {
    if (!(error instanceof UserFacingError) || h.request?.json || h.request?.websocket) return;
    const [title, advice, target] = explain(h, error);
    let route = target;
    const tid = String(h.tdoc?.docId || '');
    if (route === 'contest_detail' && !/^[a-f\d]{24}$/i.test(tid)) route = 'contest_main';
    if (route === 'homework_detail' && !/^[a-f\d]{24}$/i.test(tid)) route = 'homework_main';
    const args: Record<string, string> = { domainId: h.domain._id };
    if (route === 'contest_detail' || route === 'homework_detail') args.tid = tid;
    const action = route && { label: destinations[route], url: h.url(route, args) };
    // Hydro still owns status codes, redirects, logging and the response body.
    Object.assign(h, { smsErrorPage: { title, advice, action } });
  });
}
