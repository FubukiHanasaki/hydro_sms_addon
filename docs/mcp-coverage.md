# Hydro 网页操作与 MCP 支持对照

FubukiHanasaki · Hydro SMS 0.3.0 · hydro-vector-bank 0.1.0

按当前工作区的 Hydro 5.0.7、学生管理插件及向量题库插件核对。隔离站的全授权管理员可见 **211 个工具**，含 184 个内置工具和 27 个可选向量工具。101 个只读，101 个需要本人确认，9 个可在写入授权下直接执行。子域、角色、授权范围及插件配置都会影响实际可用工具。详见[流程和参数](mcp-workflows.md)。

## P0　配题、迁移和赛务

| 任务 | 工具 | 核对事项 |
| --- | --- | --- |
| 新版向量包入库或原题升级 | `vector_import_preview`、`vector_import_status`、`vector_import_diff`、`vector_import_commit` | 预检只暂存。提交前核对冲突、题面差异和跳过行，升级保留原题号及记录 |
| 筛选适配状态和导出 | `vector_migration`、`vector_migration_export` | 支持 CSV 和待适配材料 ZIP，按权限与筛选范围导出 |
| 单题材料审计和同步 | `vector_audit`、`vector_index_sync`、`vector_index_status` | 审计记录写入与索引同步均需确认 |
| 整题重评 | `judge_rejudge_problem` | 预览影响数量、关联比赛及作业。排除自测、生成、取消和挑战记录 |
| 源码归档 | `contest_code_download`、`homework_code_download` | 结束后申请，支持计分记录和全部提交，单独授权导出源码 |
| 自动隐藏原题 | `paper_create`、`paper_edit`、`paper_get` 的 `autoHide` | 新启用联动会记录原先公开的题。多场共用时等待最后一场结束。已有原生定时任务沿用旧规则 |

## P1　题库、班级和教务

| 任务 | 工具或新增参数 | 核对事项 |
| --- | --- | --- |
| 向量工作台 | `vector_manifest`、`vector_detail`、`vector_asset`、`vector_health`、`vector_projection`、`vector_relations`、`vector_evidence` | 清单、预设、详情、资源、三维坐标、关系图、证据与服务状态，受对应域及证据权限限制 |
| 向量练习 | `vector_students`、`vector_personal`、`vector_personal_save` | 保存时检查原版本，教师分配仍用 `vector_assign` |
| 普通 Hydro 题包 | `problem_import`、`problem_archive_download` | 单次最多 500 题，可明确选择公开、保留作者及历史统计。支持按题号批量下载数据和附件 |
| 班级管理 | `class_bulletin_preview`、`class_pins` | 预览 Markdown，按本人置顶顺序读取授权范围内的班级 |
| 子域管理 | `domain_settings`、`domain_group`、`domain_role`、`domain_join_settings`、`domain_discussion_init`、`domain_delete` | 仅插件管理员且须有原生管理权限。自定义角色限默认权限以内。按需补建讨论板块。删除空子域要求所有者单独确认和二次验证 |
| 学生和教师 | `students_search`、`students_filters`、`students_list.school`、`teachers_list.status`、`activation_parse` | 跨域查询与筛选项需全部范围。激活表解析不改变账号，核对无误后可把 `rows` 传给 `activation_enroll` |
| 成绩报表 | `rating_board_download`、`rating_history_download`、`exam_candidates` | 使用网页导出逻辑，保留匿名规则。候选比赛检查关联班级 |
| 题解与讨论 | `solution_manage`、`discussion_nodes`、`discussion_browse`、`discussion_create`、`discussion_manage` | 支持题解与评论编辑删除、赞踩、跨板块发帖、楼中楼、锁帖、置顶、加精、收藏和表态 |

## P2　本人参赛和个人空间

| 任务 | 工具或新增参数 | 核对事项 |
| --- | --- | --- |
| 参赛与打印 | `contest_participate`、`contest_print_allocate` | 本人开始计时、订阅、提问、打印、提前结束。赛务人员可领取待打印任务 |
| 本人在线答题 | `personal_submit`、`personal_challenge` | 练习、比赛、作业、赛后订正，支持引用题、客观题、答案文件和挑战。沿用原站时限、题型与账号要求 |
| 榜单和离线赛 | `paper_scoreboard.format=png`、`offline_match.language` | 可导出 PNG，在调整目录匹配时可以一并修改语言 |
| 账户资料与消息 | `profile_get`、`profile_update`、`profile_avatar`、`message_delete` | 本人资料和头像，限删除本人发出的普通私信 |
| 个人网盘 | `drive_list`、`drive_upload`、`drive_download`、`drive_delete` | 本人网盘需全部范围授权。文件传输另行勾选 |
| 本人子域 | `domain_favorite`、`domain_leave` | 收藏独立于班级置顶。退出需授权子域高级管理且不能有待交接的管理或教学身份 |

## 本人确认与边界

- 本次新增的写入工具中，只有 `vector_import_preview` 直接生成预检任务。其余新增写入、整包导出和网盘下载都返回待确认申请。原有学生基本资料更新、调课、考勤登记、隐藏草稿创建、文件暂存和离线预览调整沿用原写入授权。
- 令牌签发、编辑、撤销、审批、密码及初始密码清单、短信验证、登录切换和双重认证由本人通过网页处理。教务授权、原生权限矩阵、向量证据授权、外部编码密钥和系统运维由管理员在网页处理。
- 原生子域管理与自助加入网页继续受本站插件限制。MCP 可管理原生加入设置，学生入班沿用教务成员入口。未开放删除有提交或关联的题目、开赛后替换试卷或赛制、任意脚本和远程评测配置。批量考勤仍先核对 `attendance_import` 的匹配结果再调用 `course_save`。
- 原有令牌不会自动获得四个新增模块。同一已授权模块下的新工具会随权限和客户端工具列表刷新生效。查看授权及确认申请请打开 `/sms/agent`。
