import {Archive, BarChart3, Edit3, Plus, RotateCcw, X} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {ApiError, apiRequest} from '../lib/api';
import type {AuthUser, TeacherRecord} from '../types';
import {formatEGP, getCurrentMonthStr} from '../types';

interface TeacherReportData {
  teacher: TeacherRecord;
  billingMonth: string;
  groups: Array<{
    id: number;
    name: string;
    days_of_week: string;
    monthly_fee: number;
    student_count: number;
    attendance_count: number;
    collected_amount: number;
    remaining_amount: number;
  }>;
  students: Array<{
    id: number;
    student_code: string;
    full_name: string;
    phone: string;
    stage: string;
    grade: string;
    group_name: string;
  }>;
}

interface Props {
  user: AuthUser;
  currencyLabel: string;
}

export const TeachersModule: React.FC<Props> = ({user, currencyLabel}) => {
  const [teachers, setTeachers] = useState<TeacherRecord[]>([]);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{type: 'success' | 'error'; text: string} | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<TeacherRecord | null>(null);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [subject, setSubject] = useState('');
  const [notes, setNotes] = useState('');
  const [createAccount, setCreateAccount] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);

  const [reportData, setReportData] = useState<TeacherReportData | null>(null);
  const [reportMonth, setReportMonth] = useState(getCurrentMonthStr());

  const isAdmin = user.role === 'admin';

  const loadTeachers = () => {
    setLoading(true);
    apiRequest<{teachers: TeacherRecord[]}>(
      `/api/teachers?include_archived=${includeArchived ? '1' : '0'}`
    )
      .then((res) => setTeachers(res.teachers))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadTeachers();
  }, [includeArchived]);

  const openAdd = () => {
    setEditing(null);
    setFullName('');
    setPhone('');
    setSubject('');
    setNotes('');
    setCreateAccount(false);
    setUsername('');
    setPassword('');
    setFormOpen(true);
  };

  const openEdit = (t: TeacherRecord) => {
    setEditing(t);
    setFullName(t.full_name);
    setPhone(t.phone);
    setSubject(t.subject || '');
    setNotes(t.notes || '');
    setCreateAccount(false);
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      if (editing) {
        const res = await apiRequest<{message: string}>(`/api/teachers/${editing.id}`, {
          method: 'PUT',
          body: {full_name: fullName, phone, subject, notes},
        });
        setBanner({type: 'success', text: res.message});
      } else {
        const res = await apiRequest<{message: string}>('/api/teachers', {
          method: 'POST',
          body: {
            full_name: fullName,
            phone,
            subject,
            notes,
            create_account: createAccount,
            username,
            password,
          },
        });
        setBanner({type: 'success', text: res.message});
      }
      setFormOpen(false);
      loadTeachers();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر حفظ المعلم.'});
    } finally {
      setSaving(false);
    }
  };

  const handleArchiveToggle = async (t: TeacherRecord) => {
    try {
      const nextStatus = t.status === 'archived' ? 'active' : 'archived';
      const res = await apiRequest<{message: string}>(`/api/teachers/${t.id}/archive`, {
        method: 'POST',
        body: {status: nextStatus},
      });
      setBanner({type: 'success', text: res.message});
      loadTeachers();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تحديث الحالة.'});
    }
  };

  const openReport = async (teacherId: number, month = reportMonth) => {
    try {
      const res = await apiRequest<TeacherReportData>(
        `/api/teachers/${teacherId}/report?billing_month=${month}`
      );
      setReportData(res);
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تحميل التقرير.'});
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => setIncludeArchived(e.target.checked)}
            className="h-4 w-4 accent-violet-600"
          />
          <span>إظهار المعلمين المؤرشفين</span>
        </label>

        {isAdmin && (
          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-500"
          >
            <Plus className="w-4 h-4" />
            <span>إضافة معلم جديد</span>
          </button>
        )}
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

      {loading ? (
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-10 text-center text-sm text-slate-400">
          جاري تحميل المعلمين...
        </div>
      ) : teachers.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-12 text-center">
          <p className="text-sm font-semibold text-white">لا يوجد معلمون مسجلون حالياً</p>
          {isAdmin && (
            <button
              type="button"
              onClick={openAdd}
              className="mt-3 rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white"
            >
              إضافة أول معلم
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {teachers.map((t) => (
            <div key={t.id} className="rounded-xl border border-slate-800 bg-[#111831] p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-white">{t.full_name}</h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      <span className="font-mono-num text-violet-300">{t.teacher_code}</span>
                      {t.subject ? ` · ${t.subject}` : ''} ·{' '}
                      <span className={t.status === 'active' ? 'text-emerald-400' : 'text-slate-500'}>
                        {t.status === 'active' ? 'نشط' : 'مؤرشف'}
                      </span>
                    </p>
                  </div>
                  <span className="font-mono-num text-xs text-slate-400">{t.phone}</span>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-800 pt-4 text-xs">
                  <div>
                    <p className="text-slate-500">المجموعات / الطلاب</p>
                    <p className="font-mono-num font-bold text-white mt-0.5">
                      {t.group_count ?? 0} مجموعة · {t.student_count ?? 0} طالب
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">تحصيل الشهر الحالي</p>
                    <p className="font-mono-num font-bold text-emerald-400 mt-0.5">
                      {formatEGP(t.monthly_revenue, currencyLabel)}
                    </p>
                  </div>
                  <div className="col-span-2">
                    <p className="text-slate-500">
                      حضور الشهر: <span className="font-mono-num text-slate-200 font-semibold">{t.monthly_attendance ?? 0}</span> تسجيل
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-slate-800 pt-3">
                <button
                  type="button"
                  onClick={() => openReport(t.id)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-300 hover:text-violet-200"
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>الطلاب والتقرير المالي</span>
                </button>
                {isAdmin && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEdit(t)}
                      className="rounded-md border border-slate-700 bg-[#0B1124] p-1.5 text-slate-300 hover:text-white"
                      title="تعديل"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleArchiveToggle(t)}
                      className="rounded-md border border-slate-700 bg-[#0B1124] p-1.5 text-slate-300 hover:text-amber-300"
                      title={t.status === 'archived' ? 'استعادة' : 'أرشفة'}
                    >
                      {t.status === 'archived' ? <RotateCcw className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add/Edit Teacher Modal */}
      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#0F172A] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <h3 className="font-display text-lg font-bold text-white">
                {editing ? 'تعديل بيانات المعلم' : 'إضافة معلم جديد'}
              </h3>
              <button type="button" onClick={() => setFormOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">اسم المعلم الكامل *</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">رقم الهاتف *</label>
                  <input
                    type="tel"
                    required
                    dir="ltr"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white text-left"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">المادة الدراسية</label>
                  <input
                    type="text"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                />
              </div>

              {!editing && (
                <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5 space-y-3">
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={createAccount}
                      onChange={(e) => setCreateAccount(e.target.checked)}
                      className="h-4 w-4 accent-violet-600"
                    />
                    <span>إنشاء حساب دخول للمعلم (يسمح له بمتابعة مجموعاته وطلابه فقط)</span>
                  </label>
                  {createAccount && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">اسم المستخدم (إنجليزي)</label>
                        <input
                          type="text"
                          required
                          dir="ltr"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#111831] px-3 py-2 text-xs font-mono-num text-white text-left"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">كلمة المرور</label>
                        <input
                          type="password"
                          required
                          minLength={6}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#111831] px-3 py-2 text-xs text-white"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-violet-600 px-6 py-2 text-xs font-bold text-white hover:bg-violet-500"
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Teacher Report Modal */}
      {reportData && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/80 p-4 flex items-center justify-center">
          <div className="w-full max-w-3xl rounded-xl border border-slate-700 bg-[#0F172A] p-6 space-y-5 my-8 shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="font-display text-lg font-bold text-white">
                  تقرير المعلم: {reportData.teacher.full_name}
                </h3>
                <p className="text-xs text-slate-400">
                  {reportData.teacher.teacher_code} · {reportData.teacher.subject || '—'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="month"
                  value={reportMonth}
                  onChange={(e) => {
                    setReportMonth(e.target.value);
                    openReport(reportData.teacher.id, e.target.value);
                  }}
                  className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-1.5 text-xs font-mono-num text-white"
                />
                <button type="button" onClick={() => setReportData(null)} className="text-slate-400 hover:text-white">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div>
              <h4 className="text-xs font-bold text-violet-300 mb-2">
                إحصاءات المجموعات والايرادات لشهر {reportData.billingMonth}
              </h4>
              <div className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="w-full text-right text-xs">
                  <thead className="bg-[#0B1124] text-slate-400">
                    <tr>
                      <th className="py-2.5 px-3">المجموعة</th>
                      <th className="py-2.5 px-3">الطلاب</th>
                      <th className="py-2.5 px-3">الحضور</th>
                      <th className="py-2.5 px-3">المحصل</th>
                      <th className="py-2.5 px-3">المتبقي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {reportData.groups.map((g) => (
                      <tr key={g.id}>
                        <td className="py-2.5 px-3 font-semibold text-white">{g.name}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-300">{g.student_count}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-300">{g.attendance_count}</td>
                        <td className="py-2.5 px-3 font-mono-num font-bold text-emerald-400">
                          {formatEGP(g.collected_amount, currencyLabel)}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-rose-400">
                          {formatEGP(g.remaining_amount, currencyLabel)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h4 className="text-xs font-bold text-violet-300 mb-2">
                الطلاب المسجلون مع المعلم ({reportData.students.length})
              </h4>
              <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-800">
                <table className="w-full text-right text-xs">
                  <thead className="bg-[#0B1124] text-slate-400 sticky top-0">
                    <tr>
                      <th className="py-2 px-3">الكود</th>
                      <th className="py-2 px-3">الطالب</th>
                      <th className="py-2 px-3">المجموعة</th>
                      <th className="py-2 px-3">الهاتف</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {reportData.students.map((s) => (
                      <tr key={`${s.id}-${s.group_name}`}>
                        <td className="py-2 px-3 font-mono-num text-violet-300">{s.student_code}</td>
                        <td className="py-2 px-3 text-white">{s.full_name}</td>
                        <td className="py-2 px-3 text-slate-300">{s.group_name}</td>
                        <td className="py-2 px-3 font-mono-num text-slate-400">{s.phone}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
