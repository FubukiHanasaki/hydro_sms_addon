# 按学员查询班级的索引

学员筛选页按 `sms_students.hydroUid` 关联 `domain.user.uid`，成员权限查询按 `uid` 和 `join` 取 `domainId`。现有唯一索引 `{domainId: 1, uid: 1}` 继续负责成员唯一性与按班级查询。增量迁移仅补充普通索引 `sms_uid_join_domain_v1`，键顺序为 `{uid: 1, join: 1, domainId: 1}`。

## 验证

- 隔离测试使用独立本地 MongoDB，地址为 `127.0.0.1:37192`，专用库为 `sms_membership_synthetic`。仅在全新空测试库运行 `node scripts/verify-membership-index.cjs`。该脚本通过真实的 StudentService 执行合成数据测试，核对五类身份、六组成员结果、重复执行和执行计划。测试库由启动测试的环境负责回收。
- 已有环境用 `node scripts/index-membership.cjs check /path/to/hydro/config.json` 查看是否已有匹配索引。使用 `node scripts/measure-membership-index.cjs measure /path/to/hydro/config.json` 可只读核对筛选服务耗时、关联扫描次数及单个在班账号的成员查询。统计输出不包含名单或登录信息。

## 部署

在低负载时选择一次性对照迁移 `node scripts/measure-membership-index.cjs compare-apply /path/to/hydro/config.json`。它要求当前评测队列为空、旧查询仍反复扫描并且目标索引缺失。先预热并采样三次，再调用迁移、重新采样并核对筛选结果和成员集合。采样计时只包括服务方法调用。对照时若有转班等并发写入，应重新核实结果是否受业务变化影响。

只需幂等迁移时可用 `node scripts/index-membership.cjs apply /path/to/hydro/config.json`。脚本保留现有索引，遇到冲突会停止。无需重启应用。尚未执行迁移的新库不会自动调整。若需撤回，先核对迁移前目录和该库的创建记录，只对本次新建的同名同键索引执行隐藏验证或移除，保留原有 uid、rp 和 _id_ 索引。回退 Git 提交不会自动改变已部署的数据库索引。
