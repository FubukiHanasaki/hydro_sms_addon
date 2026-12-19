# 用 Agent 完成配题、验题、组卷和批量教务

FubukiHanasaki · Hydro SMS 0.3.0

## 接入和确认

在 /sms/agent 编辑本人的现有授权，选中目标域、所需模块和「允许写入」。旧令牌不会自动获得新增模块。保存后让客户端重新获取 tools/list。授权页按账号权限、模块、班级范围和读写模式过滤工具，执行前仍会核对实际业务权限、资源归属及 Hydro 权限。执行全局操作需要「账号有权访问的全部范围」及对应全局业务权限。

收到 state=pending 后核对授权页的申请内容。可以勾选多项再点「确认所选」。页面按提交先后执行，遇错停止，前面完成的变更会保留。不同申请之间没有事务保证。涉及同一资源的连续修改，请等上一项成功后再读取最新状态并申请。10 分钟内用原客户端调用 agent_status 并传 requestId 可查执行结果。审批后再用返回的编号串接下一步。网络中断时先查询结果，避免重复建赛和重复提交。

| 任务 | 建议勾选的模块 | 常用工具 |
| --- | --- | --- |
| 配题、验题和组卷 | 题目管理、配题与数据、文件传输、验题与重评、组卷与赛务、模拟赛 | problem_search、problem_import、problem_files、judge_trial、paper_create |
| 题面查重 | 向量题库，上传文件时另加文件传输 | vector_duplicate_check、vector_duplicate_status |
| 训练与作业 | 训练计划、作业管理、批量教务、文件传输 | training_save、training_progress、homework_create、homework_settings |
| 学生、课表、班级表格 | 批量教务、文件传输，按需加学生档案、班级与子域、课程与考勤、排课管理 | student_import、schedule_import、class_member_import、attendance_import |
| 公开成绩与教务报表 | 批量教务、教务报表、文件传输，按需加 Rating 或组卷与赛务 | standings_download、report_download、report_global_download、rating_import |
| 离线代码 | 离线评测、文件传输，设置题名或 IO 时加组卷与赛务 | offline_preview、offline_match、offline_submit、offline_recover、paper_io |
| 账号与档案 | 账号与审计，确需访问联系信息时另选档案联系方式与内部备注 | accounts_list、account_status、account_permissions、student_binding |
| 个人与交流 | 本人练习与报名、交流与发布，报名和领取另选模拟赛或作业管理 | practice_submit、contest_join、homework_claim、solution_publish、discussion_publish |

## 向量题库查重

同时更新学生管理插件和向量题库插件。主域 `system` 需启用 `nativeSource`，后端需支持网页查重。授权勾选「向量题库」并包含主域，账号需要主域 Hydro 上传题目权限和 SMS `problems.create`。直接提交文本只需只读令牌。若用文件，另授「文件传输」并允许上传。修改授权后重新获取 `tools/list`。

1. 调用 `vector_duplicate_status`，传入 `{"domainId":"system"}`。`semantic` 表示是否已配置编码服务，不保证此刻可连通。
2. 调用 `vector_duplicate_check`。默认只在站点内比对题面原文。以下示例仅传工具参数。

```json
{"domainId":"system","statement":"给定两个整数，求它们的和。"}
```

3. 确认可以将本次输入发送到站点配置的外部编码服务后，设置 `semantic=true`。省略 `solution` 只比较题意，附上题解可同时比较解法。编码服务异常时返回错误，原文查重仍可单独使用。

```json
{"domainId":"system","statement":"给定两个整数，求它们的和。","semantic":true,"solution":"读入两个整数并输出它们的和。"}
```

4. 可用 `file_stage` 或 `file_upload` 暂存 UTF-8 的 .md、.markdown、.txt 文件，将同一授权的文件编号分别填入 `statementFileId` 和 `solutionFileId`。每段内容在文本与文件中选一种，题面必填。每文件最多 128 KiB，每段最多 32,000 个 UTF-16 代码单元。MCP 按账号每分钟最多查重 12 次。

范围为授权覆盖的已建索引原生域中带题意向量的新版题，含隐藏题的匹配摘要。仅勾选主域就只查主域。结果中的 `count` 是参与比对的题目总数，`domains` 是有候选题的域数，`exact` 是原文一致的总数。`items` 最多 10 条，原文一致优先。原文会统一换行并处理 BOM，保留其他空白。没有可查题目时 `count=0`，不能据此判定题目原创。

`semantic` 和 `combined` 表示本次实际执行的模式。每项的 `statement`、`solution` 是相似度分值，未计算时为 null。`score` 在有解法分时按题意 75%、解法 25% 计算，否则采用题意分。相似度供人工判断。查重不会导入、修改或合并题目。打开返回的站内链接仍需原生访问权限。

## 文件上传和下载

小文件可直接用 file_stage，传 domainId、name 和 text 或 base64。返回的 fileId 是临时编号，上传文件不会自动修改题库。大文件可直接调用 file_upload，也可以用随插件提供的 Node.js 22 脚本，避免把文件内容放进聊天。

Windows PowerShell 在插件目录执行以下命令。先通过本机凭据管理配置 BCFOJ_TOKEN，值为本人专用的有效 Bearer 令牌，脚本会添加 Bearer 前缀。

~~~powershell
$env:SMS_MCP_URL = 'https://bigcodeforce.cn/sms/mcp'
node .\scripts\mcp-file.mjs upload 'D:\出题\模拟赛.zip'
node .\scripts\mcp-file.mjs upload 'D:\出题\模拟赛.zip' '上次的续传编号'
node .\scripts\mcp-file.mjs download '导出工具返回的文件编号' 'D:\成绩\模拟赛.xlsx'
~~~

第二条 upload 命令只用于断点续传。脚本仅允许 HTTPS 或本机回环 HTTP，不会覆盖已有本地文件。若网关只转发 /sms/mcp，还须转发同源的 /sms/mcp/files，允许至少 1 MiB 的 JSON 请求。使用 MCP 工具本身传输时，按 start 返回的 block 字节分片，put 的 index 从 0 开始，最后调用 finish。下载时通过 file_status 获取分片大小、总字节数和 SHA-256，使用 file_fetch 逐片解码后拼接并校验。

- 每个文件最多 256 MiB，每个账号临时文件合计最多 768 MiB、300 个。编号绑定原授权和版本，有效期最多 1 小时。修改或撤销授权后，旧编号不能继续用。已导出的文件相当于保留到过期的下载副本。
- 测试数据 ZIP 解压总量最多 256 MiB 和 4096 个条目。实际还受站点文件配额约束。重名、目录穿越、链接、加密和损坏的 ZIP 会被拒绝。
- 离线代码包的 fileId 入口最多 10 MiB，旧版内联 Base64 入口最多 5 MiB。表格导入沿用 2 MiB 限制。分片传输也受每分钟请求数限制，脚本收到 429 会等待后重试。

## 从四题压缩包到定时公开的模拟赛

1. **导入隐藏草稿**。每题放一个目录，包含 problem.yaml、problem.md 或 problem_zh.md、testdata/ 和可选的 additional_file/。题包内的所有者、历史通过数和提交数不会写入新题。用 problem_import 传 domainId、fileId，一批最多 50 题。确认后从 agent_status.result.pids 读取新数字题号。
2. **核对和补数据**。用 problem_data 检查题面、文件、config 和 parsed.count。problem_files 的 kind 用 testdata 或 additional_file，单文件传 fileId，压缩包再加 unzip=true。展开后按文件名合并。覆盖需要 replace=true。rename 和 remove 可与完整的 configYaml 一起提交。problem_download 支持下载指定文件。引用题请在源域操作。
3. **试跑和验题**。judge_languages 列出语言 ID。judge_trial 的 mode=verify 按测试数据验题，pretest 另传 input 字符串数组，generate 另传数据区里的 generator 和 standard 文件名。生成数据会修改数据区。用回执 rid 调 judge_detail 跟踪结果。排队中不能视为已通过。建议分别提交标程和预期错误解，实际判题依赖运行中的 HydroJudge。practice_submit 会计入本人普通练习统计。
4. **组卷**。用 paper_create 指定题目顺序和分值，或用 cloneFrom 克隆同域试卷。默认为隐藏。用 paper_get 复核，paper_edit 修改试卷或关联已有比赛。限时公开用 visibility=until 和 visibleAt。公开时默认参赛需要没有邀请码和分组限制。默认资格与正式提交人数分开统计。比赛公开与题库公开是两个独立开关。
5. **赛前与赛后**。paper_io 设置题目英文名和文件 IO，已有提交后遵循原站锁定规则。paper_live 和 paper_manage 用于参赛者和澄清。paper_scoreboard 支持分页、匿名、CSV、XLSX 和 SVG。管理端实时成绩需要额外榜单权限。正式结束后可用 standings_download 导出。开赛后不支持通过 MCP 换题或换赛制。删除题目只限无提交、无关联的隐藏草稿。

以下参数适用于已有题的定时公开模拟赛。请替换域名、题号和时间。

~~~json
{
  "domainId": "class-a",
  "title": "进阶组周测",
  "content": "独立完成全部题目。",
  "rule": "oi",
  "pids": [101, 102, 103, 104],
  "scores": [100, 100, 100, 100],
  "begin": "2027-01-10T09:00:00+08:00",
  "end": "2027-01-10T12:00:00+08:00",
  "visibility": "until",
  "visibleAt": "2027-01-09T18:00:00+08:00",
  "defaultAttend": true,
  "rated": false
}
~~~

下面的 config.yaml 需要上传同名输入和输出文件。配置检查会核对显式引用，不会运行特殊评测程序。远程评测和跳转配置不在此入口内。

~~~yaml
time: 1s
memory: 256m
subtasks:
  - id: 1
    score: 40
    type: min
    cases:
      - {input: 1.in, output: 1.out}
  - id: 2
    if: [1]
    score: 60
    type: min
    cases:
      - {input: 2.in, output: 2.out}
~~~

## 教学、批量操作和边界

- 上传学生表后，用 student_import_columns 查看识别结果。student_import 可用 columns 数组指定 key 和从零开始的 index，配合 skipRows 和 allowNewRows 解决同名行。联系方式和内部备注需要专门授权。通过 student_import_history 查询，student_import_resume 用于继续本人中断的正式批次。
- schedule_import 先看冲突，核对后再确认。attendance_import 只返回匹配结果，需要将核对过的完整名单交给 course_save。跨班候选、报表和批量操作各自受账号权限约束。
- 训练节点按先修顺序排列，包含 _id、title、requireNids 和 pids。创建训练需作业创建与修改权限及原生训练权限。向量工具需同时更新并启用独立的 hydro-vector-bank 插件、配置目标域和后端。未安装时不列出 vector_*，不会影响普通题库。
- 账号创建使用服务端随机密码，Agent 无法读取。首次使用前通过网页单独设置密码。账号授权、登录、短信、密码管理、系统运行管理和审批仍由本人处理。站内消息发送、发帖和启停账号都需本人确认。普通学生不能签发教务令牌，个人操作只以持有授权的本人身份执行。不提供代学生参赛、提交作业或赛后订正。
- 申请和文件并非跨服务事务。替换、删除或导入发生异常时，先查申请状态和实际文件、批次、成绩，确定剩余步骤再继续。请勿在普通消息中粘贴令牌、测试数据或个人隐私。
