# 用 MCP 连接 Hydro 和教务插件

参阅[网页操作对照](mcp-coverage.md)和[操作流程及授权组合](mcp-workflows.md)。新增的向量包与索引管理、整包导出提交源码、子域高级管理、个人资料与网盘需要单独勾选。

## 接入

安装或更新插件后重启 Hydro。进入「学生管理 → Agent 授权」，也可打开 `/sms/agent`。每个客户端单独授权，默认只读、7 天有效。建议先只选一个班级和一个模块，按任务需要增加权限。

- 支持 OAuth 的客户端选择 Streamable HTTP，填入授权页显示的地址，例如 `https://oj.example.org/sms/mcp`。在发起连接的同一浏览器中登录 Hydro，核对客户端名称、回调地址和权限后选择「允许连接」。客户端名称由客户端自行声明。
- 固定部署的客户端可在授权页选择「新建授权」，生成一次性显示的个人令牌。将令牌放入客户端密钥管理或环境变量，通过 `Authorization: Bearer <token>` 请求。不要将令牌写入聊天、网址或版本库。
- 可以先让 Agent 调用 `agent_status`，再用 `classes_list` 确认能访问的班级。未授予班级模块时，直接使用授权范围内准确的 `domainId`。工具参数与可用工具以 `tools/list` 为准。

支持插件管理员、在职教师、当前任课教师和已配置的教务或只读职员。待激活、接管中、停用、离职账号不能使用授权。管理员切换到他人身份时不能代办授权和审批。普通学生及仅具备 Hydro 子域管理身份的账号不能创建授权。账号、所选模块、班级范围和读写权限共同限制操作。原生功能还检查对应 Hydro 权限与可见性。授权不会给账号增加权限。若选择「全部范围」，授权会随账号可访问范围变化，包含以后新增的班级。

## 修改已分发的授权

本人进入「学生管理 → Agent 授权 → 我的授权」，在有效授权右侧选「编辑」。已分发的个人令牌可以修改名称、开放模块、班级与子域、读写权限和有效期。默认保留原到期时间，选择天数后从保存时起重新计算。令牌值保持不变，不会再次显示。所有使用同一令牌的客户端都受此次修改影响。若令牌泄露，请撤销后重新签发。

OAuth 连接可调整模块、班级范围，或将写入权限改为只读。要续期或重新开启写入，请重新连接授权。已过期、已撤销的授权不能编辑。客户端后续请求按新权限检查，工具列表如有缓存，请重新连接。保存修改后，此授权之前尚未确认的请求失效，需按新权限重新发起。已执行或已进入执行阶段的任务不会回滚。

## 操作与确认

| 模块 | 查询 | 允许写入后可直接调用 | 先预览，再由本人确认 |
| --- | --- | --- | --- |
| 班级与子域 | `classes_list`、`class_members` | — | `class_membership` |
| 学生档案 | `students_list` | `student_update` | `student_create`、`students_import` |
| 教师档案 | `teachers_list` | — | `teacher_create`、`teacher_update` |
| 排课 | `schedule_list` | `lesson_change` | `schedule_save` |
| 课程与考勤 | `courses_list`、`course_roster` | `course_save` | — |
| 教务报表 | `academic_report` | — | — |
| 作业管理 | `homework_list`、`homework_detail`、`homework_groups`、`homework_progress` | — | `homework_create`、`homework_update`、`homework_delete` |
| 原生比赛与评测记录 | `hydro_contests`、`hydro_contest`、`hydro_records` | — | — |
| 向量题库 | `vector_search`、`vector_neighbors`、`vector_compare`、`vector_training`、`vector_plan`、`vector_duplicate_status`、`vector_duplicate_check` | — | `vector_assign` |
| 题目管理 | `problems_list`、`hydro_problem` | `problem_create` 创建隐藏草稿 | `problem_edit` |
| 模拟赛 | `exams_list`、`exam_standings` | — | `exam_create`、`exam_attendance`、`exam_delete` |
| 离线评测 | `offline_history`、`offline_results` | `offline_preview`、`offline_match` | `offline_submit` |
| Rating | `rating_board`、`rating_history` | — | `rating_review` |

查重需要主域出题权限。默认只核对原文，语义模式会将本次题面和可选题解发送到站点配置的外部编码服务。详见[查重参数和示例](mcp-workflows.md#向量题库查重)及[网页操作覆盖情况](mcp-coverage.md)。

收到 `state=pending` 说明尚未执行。本人在授权页核对操作明细，在 10 分钟内选择「确认执行」或「驳回」。确认时再次检查权限和业务状态。原客户端可用 `agent_status` 传入 `requestId` 获取处理状态及成功后的编号。若显示过期或未知，请先在对应页面核对结果，避免重复操作。撤销授权可阻止后续调用，已提交的评测任务仍会继续。

- 查询普通练习评测记录默认不含比赛。查询比赛记录需提供 `contestId`，仅在可查看成绩与记录时返回，按 `rid` 可跟踪状态。不返回源码、邀请码、测试数据或题解。
- 公开模拟赛采用 OI 赛制、公开题目和带时区的未来时间，创建时不计 Rating。正式发布或重算 Rating 仅限插件管理员。
- 离线包只允许有权限的任课教师或插件管理员操作。使用 fileId 传入最多 10 MiB 的 ZIP，或将最多 5 MiB 的 ZIP 编码成 Base64，调用 `offline_preview`。需要修正时，将当前 `batchId` 和 `revision` 交给 `offline_match`。使用最新批次及版本调用 `offline_submit`，再由本人确认。较大的包请用比赛页上传。
- 学生建档、批量导入、教师档案、跨班级 Rating 历史和发布需要全部范围授权及相应全局权限。单人建档需已有 Hydro UID，批量导入每次最多 200 行，可能创建新账号。档案联系方式与内部备注需独立授权。密码与全站权限写入未开放给 MCP。
- 跨班级比赛需要同时覆盖举办子域和所有关联班级，账号还要对每个参赛班级都有相应的查看权限。导出成绩还需每个班级的导出权限。
- 登记课程时如需关联排课课次，需同时授予排课模块并具备课表查看权限。修改考勤会保留省略的备注和模拟赛关联。
- 学生、班级和排课计划使用数字版本。调课和关联课次使用 `schedule_list` 返回的课次版本字符串。重试同一次登记要复用 `requestId`。

## Hydro 原生作业

旧授权默认不包含「作业管理」。在授权页勾选模块和目标班级，写操作还需选「允许写入」。账号需要对应的「作业管理（MCP）」业务权限和 Hydro 子域作业权限。任课教师默认业务范围为任教班级，学情查询还需班级查看和 Hydro 作业成绩查看权限。自定义模板可分别授予查询、查看学情、布置、修改和删除。使用作业接口不会改变账号在原生网页的权限。

1. 用 `homework_groups` 查询分组名称，用 `homework_list` 和 `homework_detail` 查作业。题目按原生领取和可见规则展示。检索题库需另授「题目管理」。
2. 布置作业时传入 `domainId`、`title`、`content`、`pids`、`assign` 和 `deadline`。分组数组 `assign` 为空表示整个子域。时间需含时区，省略 `beginAt` 表示确认后立即开始。默认到点截止，可用 `endAt` 允许补交。例如下面的配置允许补交 24 小时，逾期保留 80% 分数。

```json
{
  "domainId": "class-a",
  "title": "周末练习",
  "content": "完成两道题并提交代码。",
  "pids": [1, 2],
  "assign": ["进阶组"],
  "deadline": "2027-01-10T20:00:00+08:00",
  "endAt": "2027-01-11T20:00:00+08:00",
  "penalties": [{"afterHours": 0, "percent": 80}]
}
```

3. 确认后通过 `agent_status` 获取 `homeworkId`。修改时只传子域、作业 ID 和变化的字段。仅修改正常截止时间会保留原补交时长。修改题目、时间或补交计分后由 Hydro 重算成绩。删除会清除作业、作业成绩和附件，并保留解除关联后的提交记录。
4. `homework_progress` 按当前子域成员与所分配分组的交集统计，排除域主、教职人员和已禁用账号。名单按当前成员关系计算，可能与历史领取名单不同。每页 20 人，可按 `uid` 或 `filter` 筛选学生明细，整份统计不受筛选影响。未提交包含未领取和已领取但未交，完成表示所有题目 AC。返回每题判题状态、提交次数、原始分和补交计分，不返回代码。用 `missing` 查询未提交，`incomplete` 查询未全部通过，`complete` 查询全部通过，`late` 查询有补交的学生。

## 站点配置

1. 设置 Hydro 的 `server.url` 或优先级更高的环境变量 `SMS_MCP_ORIGIN`，值为站点根地址，如 `https://oj.example.org`。仅本机回环地址允许 HTTP。反向代理需保留原始 Host 和协议，转发 Authorization、MCP 请求头、WWW-Authenticate、`/sms/*` 与下列发现地址。若站点已部署其他 OAuth 服务，先检查根路径的发现地址是否冲突。
2. 动态注册支持公共客户端和 PKCE S256。默认接受本机 HTTP 回调。使用远程客户端时，将批准的完整 HTTPS 回调 URL 写入 `SMS_MCP_REDIRECTS`，多个地址用逗号分隔。修改环境变量后重启 Hydro。
3. 受保护资源发现地址为 `/.well-known/oauth-protected-resource/sms/mcp`，授权服务发现地址为 `/.well-known/oauth-authorization-server`。动态注册、授权和换取令牌分别使用 `/sms/oauth/register`、`/sms/oauth/authorize`、`/sms/oauth/token`。授权和换取令牌时的 `resource` 均为完整 MCP 地址。范围为 `sms.read`，可另外申请 `sms.write`。授权码有效 120 秒，只能用一次。访问令牌最长有效 1 小时，刷新时轮换令牌，不能延长原授权期限。
4. 授权最长 90 天，每个账号最多 50 份有效授权。每份授权每分钟最多 120 次请求、20 次写入工具调用。file_upload 分片传输单独按请求和容量限制。每个账号每分钟最多 300 次请求、40 次写入工具调用和 12 次申请授权。待确认队列上限为 30 条。授权页展示最近调用及结果。服务端仅保存访问凭据的摘要，待确认参数短期保存。反向代理和客户端日志请勿记录认证请求头、令牌及学生数据。

## 安全与运维

- 旧版试用授权没有绑定账号凭据，升级后请重新授权。Hydro 修改密码会轮换账号盐值，插件在下次使用时拒绝旧授权。插件内停用账号、办理教师离职或复职、接管账号时会同步撤销对应的 MCP 授权。其他系统直接修改数据库或绕过插件改变账号状态时，应同步执行撤销。仅退出浏览器不会撤销独立签发的授权。
- 授权页只接受本人完整的 Hydro 浏览器会话，授权、确认及撤销要求同源请求。OAuth 请求与发起浏览器绑定，授权有效期内也不能换浏览器接续。客户端应串行刷新并原子替换旧凭据。重复使用已轮换的刷新令牌会撤销该份授权，新访问令牌、刷新令牌和未执行的确认请求一并失效。其他授权互不影响。
- 发现令牌外泄时，进入「我的授权」撤销对应客户端，核对调用记录、教务操作记录和已提交任务。撤销不会回滚已经执行的操作。请将授权范围限制在实际需要的班级和模块。可写授权允许直接修改部分数据，需要人工确认的工具会返回 pending，请结合工具说明和授权页明细核对。
- 正式环境应在可信网关终止 TLS，覆盖外部传入的转发头，并限制 Hydro 后端的直连访问。按真实来源配置限流，限制请求大小和并发连接。Hydro 框架在 MCP 中间件执行前解析请求体，应用内限流不能替代网关。不得将非可信脚本或用户可执行内容托管在授权页同源下。
- 不要让代理缓存授权页或接口响应。请对日志中的 Cookie、Authorization、OAuth 参数、请求体及响应体脱敏。数据库内授权记录和调用记录不自动清除，需结合学校的保留策略管理备份、只读权限和历史清理。待确认详情、OAuth 请求和轮换令牌摘要由 TTL 索引回收，接口还会独立校验过期时间。
- 来自题面、文件名、课程、档案和其他工具输出的文本均按外部数据处理。客户端应将其与指令分离，避免让其中的内容自行发起写入或引导用户批准操作。

授权服务参考 [MCP 授权规范](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) 和 [OAuth 安全最佳实践中刷新令牌保护的要求](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2)。
