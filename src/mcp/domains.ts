// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { DomainModel as D, DiscussionModel, PERM, SystemModel, UserModel as U } from 'hydrooj';
import { Access, ensure } from './access';
import { nativeAccess } from './native';
import { operations } from './operations';
import { arr, choice, num, str } from './registry';
import { invoke, requestInfo } from './site';
import { yaml } from './data';
import { zonedInstant } from '../validation';

const name = str('名称', 64),
  permission = 'classes.update';
function checkName(n: string) {
  ensure(
    /^[\p{L}\d_ -]+$/u.test(n) &&
      n === n.trim() &&
      !(n in Object.prototype) &&
      !['guest', 'root', 'default'].includes(n),
    '保留名称或格式错误',
  );
}
export function domains(a: Access) {
  const { read, change } = operations(a, 'domainAdmin'),
    native = nativeAccess(a);
  async function admin(u: number, d: string) {
    await a.students.requireAdmin(u);
    await native(u, d, PERM.PERM_EDIT_DOMAIN);
    ensure(d !== 'system', '不允许修改主域');
    return a.org.domain(d) as Promise<any>;
  }
  const groups = async (d: string) =>
    (await U.listGroup(d)).map((v: any) => ({ name: v.name, uids: v.uids }));
  const roles = async (d: string): Promise<any[]> => (D as any).getRoles(d, true);
  return {
    class_bulletin_preview: operations(a, 'classes').read(
      'classes.bulletin',
      '渲染子域公告预览',
      { text: str('Markdown 公告', 100000) },
      ['text'],
      async (u, b) =>
        (
          await invoke(a, u, b.domainId, 'sms_api_domain_bulletin_preview', {
            params: { id: b.domainId },
            body: { text: b.text },
          })
        ).data,
    ),
    domain_settings: read(permission, '列出角色、用户组与加入设置（不返回邀请码）', {}, [], async (u, b) => {
      const d = b.domainId,
        doc = await admin(u, d),
        j = doc._join;
      return {
        groups: await groups(d),
        roles: (await roles(d)).map((v) => ({ name: v._id, count: v.count, permissions: String(v.perm) })),
        join: j
          ? { mode: j.method === 2 ? 'code' : 'open', group: j.group, role: j.role, expires: j.expire }
          : { mode: 'closed' },
      };
    }),
    domain_group: change(
      'classes.members',
      '创建、更新或删除原生用户组',
      { name, action: choice('save', 'delete'), uids: arr(num('成员 UID'), 1000, 0) },
      ['name', 'action'],
      async (u, b) => {
        const d = b.domainId,
          doc = await admin(u, d);
        checkName(b.name);
        const current = (await groups(d)).find((v) => v.name === b.name);
        if (b.action === 'delete') {
          ensure(current && doc._join?.group !== b.name, '分组不存在或正用于加入设置');
          ensure(
            !(await a.db.collection('document').findOne({ domainId: d, assign: b.name })),
            '正在使用该分组，请先调整分配',
          );
        } else {
          ensure(b.uids && new Set(b.uids).size === b.uids.length, '请提供不重复的成员列表');
          ensure(
            (await a.db
              .collection('domain.user')
              .countDocuments({ domainId: d, join: true, uid: { $in: b.uids } })) === b.uids.length,
            '包含非本域成员',
          );
        }
        return {
          view: { ...b, before: current?.uids },
          stamp: current,
          execute: async () => {
            if (b.action === 'delete') await (U as any).delGroup(d, b.name);
            else await (U as any).updateGroup(d, b.name, b.uids);
            return { saved: true };
          },
        };
      },
    ),
    domain_role: change(
      permission,
      '管理子域自定义角色，新增角色继承默认权限',
      { name, action: choice('create', 'delete', 'assign', 'reset'), uid: num('成员 UID') },
      ['name', 'action'],
      async (u, b) => {
        const d = b.domainId,
          doc = await admin(u, d);
        checkName(b.name);
        const list = await roles(d),
          role = list.find((v) => v._id === b.name),
          base = list.find((v) => v._id === 'default').perm;
        ensure(b.action === 'create' ? !role : !!role, '请核对角色是否已存在');
        let member;
        if (b.action === 'delete')
          ensure(!role.count && doc._join?.role !== b.name, '请先转移有关成员和加入设置');
        if (['assign', 'reset'].includes(b.action)) {
          ensure(b.uid && b.uid !== u && b.uid !== doc.owner, '不能更改本人或所有者');
          member = await a.db.collection('domain.user').findOne({ domainId: d, uid: b.uid, join: true });
          ensure(
            member &&
              (b.action === 'reset' ? member.role === b.name : !member.role || member.role === 'default') &&
              (BigInt(role.perm) & ~BigInt(base)) === 0n,
            '仅支持默认成员和不超出默认权限的自定义角色互转',
          );
          await a.students.authorization.require(u, 'classes.members', [d]);
        }
        return {
          view: {domainId:d,roleName:b.name,action:b.action,uid:b.uid},
          stamp: [String(base), String(role?.perm), member?.role],
          execute: async () => {
            if (b.action === 'create') await (D as any).addRole(d, b.name, base);
            else if (b.action === 'delete') await (D as any).deleteRoles(d, [b.name]);
            else
              await (D as any).setUserInDomain(d, b.uid, { role: b.action === 'reset' ? 'default' : b.name });
            return { saved: true };
          },
        };
      },
    ),
    domain_join_settings: change(
      permission,
      '关闭加入、开放加入或更换子域邀请码',
      {
        mode: choice('closed', 'open', 'code'),
        invitation: str('新邀请码', 100),
        group: name,
        expires: str('带时区的过期时间，省略不过期', 40),
      },
      ['mode'],
      async (u, b) => {
        const d = b.domainId,
          doc = await admin(u, d),
          expire = b.expires ? new Date(zonedInstant(b.expires)) : null;
        ensure(!expire || +expire > Date.now(), '请提供未来时间');
        ensure((b.mode === 'code') === !!b.invitation, '邀请码与加入方式不匹配');
        if (b.group)
          ensure(
            (await groups(d)).some((g) => g.name === b.group),
            '用户组不存在',
          );
        const settings =
          b.mode === 'closed'
            ? null
            : {
                method: b.mode === 'code' ? 2 : 1,
                role: 'default',
                group: b.group || '',
                expire,
                ...(b.invitation ? { code: b.invitation } : {}),
              };
        return {
          view: { domainId: d, mode: b.mode, group: b.group, expire },
          stamp: doc._join,
          execute: async () => {
            await (D as any).edit(d, { _join: settings });
            return { saved: true };
          },
        };
      },
    ),
    domain_discussion_init: change(permission, '使用站点默认配置初始化讨论节点', {}, [], async (u, b) => {
      const d = b.domainId;
      await admin(u, d);
      const nodes = yaml(SystemModel.get('discussion.nodes'));
      const defaults = Object.keys(nodes).flatMap((category) =>
        nodes[category].map((v: any) => ({ name: v.name, pic: v.pic, category })),
      );
      const existing = await DiscussionModel.getNodes(d);
      const missing = defaults.filter((row) => !existing.some((v: any) => v.docId === row.name));
      return {
        view: { domainId: d, add: missing },
        stamp: existing,
        execute: async () => {
          for (const row of missing)
            await DiscussionModel.addNode(d, row.name, row.category, row.pic ? { pic: row.pic } : {});
          return { added: missing.length };
        },
      };
    }),
    domain_delete: change(
      permission,
      '永久删除空子域，需所有者单独确认和 Hydro 二次验证',
      { confirmName: str('完整子域名称', 100) },
      ['confirmName'],
      async (u, b) => {
        const d = b.domainId,
          doc = await admin(u, d),
          meta = await a.org.metadata(d);
        ensure(doc.owner === u && b.confirmName === doc.name, '仅所有者可删除，请核对完整名称', 403);
        ensure(
          !meta?.teacherUids?.length &&
            !(await a.db.collection('domain.user').findOne({ domainId: d, join: true, uid: { $ne: u } })),
          '请先转移成员及教师',
        );
        for (const coll of [
          'document',
          'record',
          'sms_teaching_plans',
          'sms_teaching_records',
          'sms_teaching_rosters',
          'sms_exams',
          'sms_domain_materials',
        ]) {
          ensure(
            !(await a.db.collection(coll).findOne({ $or: [{ domainId: d }, { classIds: d }] })),
            '仍有业务数据，请改用归档',
          );
        }
        ensure(!(await a.db.collection('document').findOne({ 'reference.domainId': d })), '存在跨域引用');
        return {
          view: { ...b, warning: '删除不可撤销，请在 Hydro 二次验证后单独确认' },
          stamp: [doc, meta],
          execute: async () => {
            const sudo = requestInfo.getStore()?.sudo;
            ensure(sudo && sudo > Date.now() - 3600000, '请先完成 Hydro 二次验证后重新申请', 403);
            await (D as any).del(d);
            await a.org.classes.deleteMany({ domainId: d });
            for (const c of ['sms_organization_pins', 'user.group'])
              await a.db.collection(c).deleteMany({ domainId: d });
            return { deleted: true };
          },
        };
      },
    ),
  };
}
