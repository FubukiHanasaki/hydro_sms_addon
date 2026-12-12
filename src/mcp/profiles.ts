// Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later.
import { Access, ensure } from './access';
import { operations } from './operations';
import { flag, num, obj, str } from './registry';
import type { Services } from './tools';

const id = str('档案 ID'),
  version = num('版本', 0),
  contact = { ...str('联系方式，传空字符串可清除', 160), minLength: 0 };
const internalNote = { ...str('内部备注', 3000), minLength: 0 };
const studentFields = {
  phone: contact,
  wechat: contact,
  birthday: contact,
  parentName: contact,
  parentPhone: contact,
  address: contact,
};
export function profilesTools(a: Access, { teachers }: Services) {
  const { read, change } = operations(a, 'privateProfiles', true);
  return {
    student_private: read('students.sensitive', '按档案 ID 读取授权的学生联系资料', { id }, ['id'], (u, b) =>
      a.students.detail(u, b.id),
    ),
    teacher_private: read('teachers.sensitive', '按档案 ID 读取授权的教师联系资料', { id }, ['id'], (u, b) =>
      teachers.detail(u, b.id),
    ),
    student_contact_update: change(
      'students.sensitive',
      '修改学生联系资料',
      { id, version, sensitive: obj(studentFields), internalNote },
      ['id', 'version'],
      async (u, { id, version, ...values }) => {
        const row = await a.students.detail(u, id);
        ensure(
          row.sensitive && row.version === version && Object.keys(values).length && row.capabilities.editSensitive,
          '版本不符或不可编辑',
        );
        if (values.sensitive) values.sensitive = { ...row.sensitive, ...values.sensitive };
        return {
          view: { id, version, name: row.basic.name, ...values },
          execute: async () => {
            await a.students.update(u, id, { version, ...values });
            return { id, saved: true };
          },
        };
      },
    ),
    teacher_contact_update: change(
      'teachers.sensitive',
      '修改教师联系资料',
      { id, version, sensitive: obj({ phone: contact, wechat: contact }), internalNote },
      ['id', 'version'],
      async (u, { id, version, ...values }) => {
        const row = await teachers.detail(u, id);
        ensure(
          row.sensitive && row.version === version && Object.keys(values).length && row.canEdit,
          '版本不符或不可编辑',
        );
        if (values.sensitive) values.sensitive = { ...row.sensitive, ...values.sensitive };
        return {
          view: { id, version, name: row.basic.name, ...values },
          execute: async () => {
            await teachers.save(u, { version, basic: row.basic, hydroUid: row.hydroUid, ...values }, id);
            return { id, saved: true };
          },
        };
      },
    ),
    student_binding: operations(a, 'administration', true).change(
      'students.bind',
      '修改学生档案与账号的绑定',
      { id, version, uid: num('目标 UID'), unbind: flag('解除绑定') },
      ['id', 'version'],
      async (u, b) => {
        const row = await a.students.detail(u, b.id);
        ensure(
          !!b.uid !== !!b.unbind && row.version === b.version && row.capabilities.bind,
          '核对绑定操作、版本和权限',
        );
        if (b.uid) await a.students.assertUser(b.uid);
        return {
          view: { ...b, name: row.basic.name, previousUid: row.hydroUid },
          execute: async () => {
            await a.students.update(u, b.id, { version: b.version, hydroUid: b.uid ?? null });
            return { id: b.id, saved: true };
          },
        };
      },
    ),
  };
}
