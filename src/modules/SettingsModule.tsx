import {Check, Copy, Database, Download, Eye, EyeOff, KeyRound, Plus, Shield, Users, X} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {ApiError, apiRequest} from '../lib/api';
import type {AuthUser, TeacherRecord, UserRole} from '../types';
import {ROLE_LABELS, formatTimeArabic} from '../types';

interface StaffUser {
  id: number;
  username: string;
  full_name: string;
  phone: string;
  role: UserRole;
  teacher_id: number | null;
  teacher_name: string | null;
  status: string;
  created_at: string;
}

interface AuditLogRow {
  id: number;
  action: string;
  entity_type: string;
  entity_id: string;
  details_json: string;
  user_name: string | null;
  username: string | null;
  role: string | null;
  created_at: string;
}

interface Props {
  user: AuthUser;
  onSettingsUpdated: () => void;
  onForceLogout?: () => void;
}

export const SettingsModule: React.FC<Props> = ({user, onSettingsUpdated, onForceLogout}) => {
  const [subTab, setSubTab] = useState<'general' | 'users' | 'audit' | 'free-limits'>('general');
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [staff, setStaff] = useState<StaffUser[]>([]);
  const [teachers, setTeachers] = useState<TeacherRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [copiedRegLink, setCopiedRegLink] = useState(false);
  const [banner, setBanner] = useState<{type: 'success' | 'error'; text: string} | null>(null);

  const tenantRegisterUrl =
    user.tenant_slug && user.tenant_slug !== 'default' && user.tenant_slug !== 'main_tenant'
      ? `${window.location.origin}/register?tenant=${encodeURIComponent(user.tenant_slug)}`
      : `${window.location.origin}/register`;

  // New staff user form
  const [newUsername, setNewUsername] = useState('');
  const [newFullName, setNewFullName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('accountant');
  const [newTeacherId, setNewTeacherId] = useState('');

  // Reset staff/teacher password modal
  const [resetUser, setResetUser] = useState<StaffUser | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [resetConfirmVal, setResetConfirmVal] = useState('');
  const [showResetPass, setShowResetPass] = useState(false);
  const [resettingUser, setResettingUser] = useState(false);
  const [resetUserError, setResetUserError] = useState('');

  const loadAll = () => {
    Promise.all([
      apiRequest<{settings: Record<string, string>}>('/api/settings'),
      apiRequest<{users: StaffUser[]}>('/api/users'),
      apiRequest<{teachers: TeacherRecord[]}>('/api/teachers'),
      apiRequest<{logs: AuditLogRow[]}>('/api/audit-logs'),
    ])
      .then(([setRes, uRes, tRes, aRes]) => {
        setSettings(setRes.settings);
        setStaff(uRes.users);
        setTeachers(tRes.teachers);
        setAuditLogs(aRes.logs);
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const res = await apiRequest<{message: string}>('/api/settings', {
        method: 'PUT',
        body: {settings},
      });
      setBanner({type: 'success', text: res.message});
      onSettingsUpdated();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر حفظ الإعدادات.'});
    } finally {
      setSaving(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    try {
      const res = await apiRequest<{message: string}>('/api/users', {
        method: 'POST',
        body: {
          username: newUsername,
          full_name: newFullName,
          phone: newPhone,
          password: newPassword,
          role: newRole,
          teacher_id: newRole === 'teacher' && newTeacherId ? Number(newTeacherId) : null,
        },
      });
      setBanner({type: 'success', text: res.message});
      setNewUsername('');
      setNewFullName('');
      setNewPhone('');
      setNewPassword('');
      loadAll();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر إنشاء المستخدم.'});
    }
  };

  const handleToggleUserStatus = async (u: StaffUser) => {
    try {
      const nextStatus = u.status === 'active' ? 'inactive' : 'active';
      const res = await apiRequest<{message: string}>(`/api/users/${u.id}`, {
        method: 'PUT',
        body: {status: nextStatus},
      });
      setBanner({type: 'success', text: res.message});
      loadAll();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تحديث الحالة.'});
    }
  };

  const openResetUserModal = (u: StaffUser) => {
    setResetUser(u);
    setResetPasswordVal('');
    setResetConfirmVal('');
    setShowResetPass(false);
    setResetUserError('');
  };

  const handleResetUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetUser) return;
    setResetUserError('');
    if (resetPasswordVal.trim().length < 6) {
      setResetUserError('كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.');
      return;
    }
    if (resetPasswordVal !== resetConfirmVal) {
      setResetUserError('كلمتا المرور غير متطابقتين.');
      return;
    }
    setResettingUser(true);
    try {
      const res = await apiRequest<{message: string; selfReset?: boolean}>(
        `/api/users/${resetUser.id}/reset-password`,
        {
          method: 'POST',
          body: {new_password: resetPasswordVal.trim()},
        }
      );
      setBanner({type: 'success', text: res.message});
      setResetUser(null);
      setResetPasswordVal('');
      setResetConfirmVal('');
      if (res.selfReset && onForceLogout) {
        onForceLogout();
        return;
      }
      loadAll();
    } catch (err) {
      setResetUserError(err instanceof ApiError ? err.message : 'تعذر إعادة تعيين كلمة المرور.');
    } finally {
      setResettingUser(false);
    }
  };

  const handleDownloadBackup = async () => {
    try {
      const snapshot = await apiRequest<Record<string, unknown>>('/api/settings/backup');
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], {type: 'application/json'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `student_scan_pay_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setBanner({type: 'success', text: 'تم تنزيل نسخة احتياطية كاملة بصيغة JSON.'});
    } catch {
      setBanner({type: 'error', text: 'تعذر إنشاء النسخة الاحتياطية.'});
    }
  };

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-[#111831] p-1 border border-slate-800">
        {[
          {id: 'general', label: 'إعدادات المركز والنسخ الاحتياطي'},
          {id: 'users', label: 'المستخدمون والصلاحيات'},
          {id: 'audit', label: 'سجل التدقيق الأمني'},
          {id: 'free-limits', label: 'حدود الباقة المجانية (Cloudflare)'},
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id as typeof subTab)}
            className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              subTab === t.id ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {banner && (
        <div
          className={`rounded-lg border px-4 py-3 text-xs ${
            banner.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
          }`}
        >
          {banner.text}
        </div>
      )}

      {subTab === 'general' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleSaveSettings}
            className="lg:col-span-8 rounded-xl border border-slate-800 bg-[#111831] p-6 space-y-4"
          >
            <h3 className="font-display text-base font-bold text-white border-b border-slate-800 pb-3">
              الإعدادات العامة والاشتراكات
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">اسم المركز التعليمي</label>
                <input
                  type="text"
                  value={settings.center_name || ''}
                  onChange={(e) => setSettings({...settings, center_name: e.target.value})}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">هاتف المركز</label>
                <input
                  type="text"
                  dir="ltr"
                  value={settings.center_phone || ''}
                  onChange={(e) => setSettings({...settings, center_phone: e.target.value})}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white text-left"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  الاشتراك الشهري الافتراضي (EGP)
                </label>
                <input
                  type="number"
                  min="0"
                  value={settings.default_monthly_fee || '300'}
                  onChange={(e) => setSettings({...settings, default_monthly_fee: e.target.value})}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">رمز العملة</label>
                <input
                  type="text"
                  value={settings.currency_label || 'ج.م'}
                  onChange={(e) => setSettings({...settings, currency_label: e.target.value})}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1">العنوان</label>
                <input
                  type="text"
                  value={settings.center_address || ''}
                  onChange={(e) => setSettings({...settings, center_address: e.target.value})}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1">تذييل إيصال الدفع</label>
                <input
                  type="text"
                  value={settings.receipt_footer || ''}
                  onChange={(e) => setSettings({...settings, receipt_footer: e.target.value})}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.registration_open === '1'}
                    onChange={(e) =>
                      setSettings({...settings, registration_open: e.target.checked ? '1' : '0'})
                    }
                    className="h-4 w-4 accent-violet-600"
                  />
                  <span>فتح بوابة التسجيل الذاتي للطلاب عبر الرابط العام</span>
                </label>
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-violet-600 px-6 py-2.5 text-xs font-bold text-white hover:bg-violet-500"
              >
                {saving ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
              </button>
            </div>
          </form>

          <div className="lg:col-span-4 rounded-xl border border-slate-800 bg-[#111831] p-6 space-y-4">
            <div className="flex items-center gap-2 text-violet-300">
              <Database className="w-5 h-5" />
              <h3 className="font-display text-base font-bold text-white">النسخ الاحتياطي والبيانات</h3>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              تُحفظ جميع البيانات في قاعدة بيانات SQLite / Cloudflare D1 علائقية دائمة. يمكنك تنزيل نسخة احتياطية JSON في أي وقت.
            </p>
            <button
              type="button"
              onClick={handleDownloadBackup}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-violet-500/40 bg-violet-950/30 py-2.5 text-xs font-bold text-violet-200 hover:bg-violet-900/50"
            >
              <Download className="w-4 h-4" />
              <span>تنزيل نسخة احتياطية (JSON)</span>
            </button>

            <div className="pt-4 border-t border-slate-800 space-y-2">
              <p className="text-xs font-bold text-sky-300">رابط التسجيل الذاتي للطلاب الخاص بمؤسستك</p>
              <p dir="ltr" className="rounded-lg border border-slate-800 bg-[#0B1124] px-3 py-2 font-mono-num text-[11px] text-slate-300 break-all text-left">
                {tenantRegisterUrl}
              </p>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(tenantRegisterUrl).catch(() => {});
                  setCopiedRegLink(true);
                  setTimeout(() => setCopiedRegLink(false), 2000);
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1124] py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/50"
              >
                {copiedRegLink ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedRegLink ? 'تم نسخ الرابط' : 'نسخ رابط التسجيل الذاتي'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {subTab === 'users' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleCreateUser}
            className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#111831] p-6 space-y-4"
          >
            <div className="flex items-center gap-2">
              <Plus className="w-4 h-4 text-violet-400" />
              <h3 className="font-display text-base font-bold text-white">إنشاء حساب موظف / معلم</h3>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">الاسم الكامل *</label>
              <input
                type="text"
                required
                value={newFullName}
                onChange={(e) => setNewFullName(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">اسم المستخدم (إنجليزي) *</label>
              <input
                type="text"
                required
                dir="ltr"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white text-left"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">كلمة المرور *</label>
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">الدور الوظيفي *</label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
              >
                {user.is_super_admin && (
                  <option value="admin">مدير النظام (صلاحيات كاملة)</option>
                )}
                <option value="accountant">محاسب (الاشتراكات والمدفوعات والتقارير)</option>
                <option value="attendance_operator">مسؤول الحضور (ماسح QR وسجل الحضور)</option>
                <option value="teacher">معلم (مجموعاته وطلابه فقط)</option>
              </select>
              {!user.is_super_admin && (
                <p className="text-[11px] text-slate-500 mt-1">
                  ملاحظة: إضافة حسابات مدراء المؤسسات (Admin) تتم من خلال إدارة المنصة فقط.
                </p>
              )}
            </div>
            {newRole === 'teacher' && (
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">ربط بملف المعلم *</label>
                <select
                  required
                  value={newTeacherId}
                  onChange={(e) => setNewTeacherId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                >
                  <option value="">— اختر المعلم —</option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.full_name} ({t.teacher_code})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <button
              type="submit"
              className="w-full rounded-lg bg-violet-600 py-2.5 text-xs font-bold text-white hover:bg-violet-500"
            >
              إنشاء الحساب
            </button>
          </form>

          <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#111831] p-6">
            <div className="flex items-center gap-2 mb-4">
              <Users className="w-4 h-4 text-violet-400" />
              <h3 className="font-display text-base font-bold text-white">حسابات الإدارة والفريق</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="py-2.5 px-2">الاسم</th>
                    <th className="py-2.5 px-2">المعرف</th>
                    <th className="py-2.5 px-2">الدور</th>
                    <th className="py-2.5 px-2">الحالة</th>
                    <th className="py-2.5 px-2">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {staff.map((u) => (
                    <tr key={u.id}>
                      <td className="py-3 px-2 font-semibold text-white">{u.full_name}</td>
                      <td className="py-3 px-2 font-mono-num text-violet-300">{u.username}</td>
                      <td className="py-3 px-2 text-slate-300">
                        {ROLE_LABELS[u.role]}
                        {u.teacher_name ? ` (${u.teacher_name})` : ''}
                      </td>
                      <td className={`py-3 px-2 font-semibold ${u.status === 'active' ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {u.status === 'active' ? 'مفعل' : 'موقوف'}
                      </td>
                      <td className="py-3 px-2">
                        <div className="flex items-center gap-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openResetUserModal(u)}
                            className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-950/30 px-2 py-1 text-[11px] font-semibold text-violet-200 hover:bg-violet-900/50"
                          >
                            <KeyRound className="w-3 h-3" />
                            <span>إعادة تعيين</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleUserStatus(u)}
                            className="text-xs text-slate-300 hover:text-white underline"
                          >
                            {u.status === 'active' ? 'إيقاف' : 'تفعيل'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-5 rounded-lg border border-violet-500/25 bg-violet-950/20 p-3.5 text-[11px] text-slate-300 leading-relaxed">
              <span className="font-bold text-violet-300">استرداد طوارئ لحساب المدير: </span>
              لضمان استرداد حساب المدير في حالة فقدان كلمة المرور دون كشفها، تأكد من ضبط السر المشفر{' '}
              <span className="font-mono-num font-bold text-white">ADMIN_RECOVERY_KEY</span> في إعدادات متغيرات بيئة Cloudflare Pages (بطول 16 حرفاً على الأقل).
            </div>
          </div>
        </div>
      )}

      {subTab === 'audit' && (
        <div className="rounded-xl border border-slate-800 bg-[#111831] overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex items-center gap-2">
            <Shield className="w-4 h-4 text-violet-400" />
            <h3 className="font-display text-base font-bold text-white">سجل التدقيق الأمني والعمليات المالية</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-800 bg-[#0D142B] text-slate-400">
                <tr>
                  <th className="py-2.5 px-3">التوقيت</th>
                  <th className="py-2.5 px-3">المستخدم</th>
                  <th className="py-2.5 px-3">العملية</th>
                  <th className="py-2.5 px-3">الكيان</th>
                  <th className="py-2.5 px-3">التفاصيل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {auditLogs.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2.5 px-3 font-mono-num text-slate-400 whitespace-nowrap">
                      {formatTimeArabic(l.created_at)}
                    </td>
                    <td className="py-2.5 px-3 text-white">{l.user_name || 'زائر / تسجيل ذاتي'}</td>
                    <td className="py-2.5 px-3 font-mono-num text-violet-300">{l.action}</td>
                    <td className="py-2.5 px-3 text-slate-300">
                      {l.entity_type} {l.entity_id ? `#${l.entity_id}` : ''}
                    </td>
                    <td dir="ltr" className="py-2.5 px-3 font-mono-num text-[11px] text-slate-400 max-w-xs truncate text-left">
                      {l.details_json}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'free-limits' && (
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-6 space-y-4 text-xs sm:text-sm text-slate-300 leading-relaxed">
          <h3 className="font-display text-lg font-bold text-white">
            شفافية حدود الباقة المجانية (Cloudflare Pages + D1 + مكتبات مفتوحة المصدر)
          </h3>
          <p className="text-slate-400">
            تم تصميم هذا النظام ليعمل بالكامل على خدمات مجانية ومكتبات مفتوحة المصدر دون الحاجة لبطاقة ائتمان، ولكن لا توجد خدمة سحابية «غير محدودة مجاناً». فيما يلي الحدود الفعلية المعلنة للباقات المجانية:
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
            <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-4 space-y-1.5">
              <h4 className="font-bold text-violet-300">Cloudflare D1 (قاعدة البيانات المجانية)</h4>
              <p>• قراءة حتى 5 ملايين صف يومياً.</p>
              <p>• كتابة حتى 100 ألف صف يومياً.</p>
              <p>• سعة تخزين حتى 5 جيجابايت مجاناً.</p>
              <p className="text-slate-500 text-xs">كافية جداً لآلاف الطلاب وسنوات من سجلات الحضور والمدفوعات.</p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-4 space-y-1.5">
              <h4 className="font-bold text-violet-300">Cloudflare Pages & Functions المجانية</h4>
              <p>• استضافة مجانية للملفات الثابتة مع SSL/HTTPS تلقائي (مطلوب للكاميرا والـ PWA).</p>
              <p>• حتى 100 ألف طلب API يومياً (Workers / Pages Functions Free).</p>
              <p>• حتى 500 عملية بناء ونشر شهرياً من GitHub.</p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-4 space-y-1.5">
              <h4 className="font-bold text-emerald-400">بدائل مجانية للخدمات المدفوعة</h4>
              <p>• بدلاً من SMS/OTP المدفوع: اعتماد الإدارة الداخلي داخل لوحة التحكم.</p>
              <p>• بدلاً من QR API المدفوعة: مكتبة qrcode و html5-qrcode محلياً.</p>
              <p>• بدلاً من Excel/PDF APIs المدفوعة: مكتبتا ExcelJS و jsPDF محلياً.</p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-4 space-y-1.5">
              <h4 className="font-bold text-amber-300">الاستخدام بدون إنترنت (PWA)</h4>
              <p>• التطبيق قابل للتثبيت على أندرويد وآيفون كـ PWA.</p>
              <p>• المعاملات المالية وتسجيل الحضور لا تتم مزامنتها دون اتصال لضمان عدم تكرار القيود أو فقدان الدقة المحاسبية.</p>
            </div>
          </div>
        </div>
      )}
      {/* Reset Staff / Teacher / Admin Password Modal */}
      {resetUser && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/75 p-4 flex items-center justify-center">
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-[#0F172A] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div className="flex items-center gap-2 text-violet-400">
                <KeyRound className="w-5 h-5" />
                <h3 className="font-display text-base font-bold text-white">
                  إعادة تعيين كلمة مرور المستخدم
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setResetUser(null)}
                className="rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5 mb-4 space-y-1 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">الاسم:</span>
                <span className="font-bold text-white">{resetUser.full_name}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">اسم المستخدم:</span>
                <span className="font-mono-num font-bold text-violet-300">{resetUser.username}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">الدور:</span>
                <span className="text-slate-200">{ROLE_LABELS[resetUser.role]}</span>
              </div>
            </div>

            <p className="text-[11px] text-slate-400 mb-4 leading-relaxed">
              سيتم تشفير كلمة المرور الجديدة بـ PBKDF2-SHA256 وإنهاء جميع الجلسات النشطة لهذا الحساب فوراً وتسجيل العملية في سجل التدقيق.
            </p>

            {resetUserError && (
              <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-200">
                {resetUserError}
              </div>
            )}

            <form onSubmit={handleResetUserPassword} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  كلمة المرور الجديدة (6 أحرف على الأقل) *
                </label>
                <div className="relative">
                  <input
                    type={showResetPass ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={resetPasswordVal}
                    onChange={(e) => setResetPasswordVal(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 pl-10 py-2 text-sm text-white focus:border-violet-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowResetPass((v) => !v)}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    aria-label="إظهار أو إخفاء كلمة المرور"
                  >
                    {showResetPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  تأكيد كلمة المرور الجديدة *
                </label>
                <input
                  type={showResetPass ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={resetConfirmVal}
                  onChange={(e) => setResetConfirmVal(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setResetUser(null)}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={resettingUser}
                  className="rounded-lg bg-violet-600 px-5 py-2 text-xs font-bold text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  {resettingUser ? 'جاري التحديث...' : 'حفظ كلمة المرور الجديدة'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
