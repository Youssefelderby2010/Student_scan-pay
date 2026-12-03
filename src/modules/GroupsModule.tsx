import {Edit3, Plus, UserMinus, UserPlus, Users, X} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {ApiError, apiRequest} from '../lib/api';
import type {AuthUser, GroupRecord, StudentRecord, TeacherRecord} from '../types';
import {GRADE_OPTIONS_BY_STAGE, STAGE_OPTIONS, formatEGP} from '../types';

interface Props {
  user: AuthUser;
  currencyLabel: string;
}

export const GroupsModule: React.FC<Props> = ({user, currencyLabel}) => {
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [teachers, setTeachers] = useState<TeacherRecord[]>([]);
  const [allStudents, setAllStudents] = useState<StudentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{type: 'success' | 'error'; text: string} | null>(null);

  // Create/Edit Group Modal
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<GroupRecord | null>(null);
  const [name, setName] = useState('');
  const [teacherId, setTeacherId] = useState('');
  const [stage, setStage] = useState<string>('الثانوية');
  const [grade, setGrade] = useState<string>('الثالث الثانوي');
  const [daysOfWeek, setDaysOfWeek] = useState('السبت، الثلاثاء');
  const [startTime, setStartTime] = useState('16:00');
  const [endTime, setEndTime] = useState('18:00');
  const [monthlyFee, setMonthlyFee] = useState('300');
  const [maxCapacity, setMaxCapacity] = useState('30');
  const [status, setStatus] = useState<'active' | 'inactive' | 'archived'>('active');
  const [saving, setSaving] = useState(false);

  // Enrolled students modal
  const [membersGroup, setMembersGroup] = useState<GroupRecord | null>(null);
  const [members, setMembers] = useState<
    Array<{id: number; student_code: string; full_name: string; phone: string; custom_monthly_fee: number | null}>
  >([]);
  const [enrollStudentId, setEnrollStudentId] = useState('');
  const [enrollCustomFee, setEnrollCustomFee] = useState('');

  const isAdmin = user.role === 'admin';

  const loadData = () => {
    setLoading(true);
    Promise.all([
      apiRequest<{groups: GroupRecord[]}>('/api/groups?include_archived=1'),
      apiRequest<{teachers: TeacherRecord[]}>('/api/teachers'),
      apiRequest<{students: StudentRecord[]}>('/api/students?status=approved'),
    ])
      .then(([gRes, tRes, sRes]) => {
        setGroups(gRes.groups);
        setTeachers(tRes.teachers);
        setAllStudents(sRes.students);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, []);

  const openAdd = () => {
    setEditing(null);
    setName('');
    setTeacherId(teachers[0] ? String(teachers[0].id) : '');
    setStage('الثانوية');
    setGrade('الثالث الثانوي');
    setDaysOfWeek('السبت، الثلاثاء');
    setStartTime('16:00');
    setEndTime('18:00');
    setMonthlyFee('300');
    setMaxCapacity('30');
    setStatus('active');
    setFormOpen(true);
  };

  const openEdit = (g: GroupRecord) => {
    setEditing(g);
    setName(g.name);
    setTeacherId(String(g.teacher_id));
    setStage(g.stage);
    setGrade(g.grade);
    setDaysOfWeek(g.days_of_week);
    setStartTime(g.start_time);
    setEndTime(g.end_time);
    setMonthlyFee(String(g.monthly_fee));
    setMaxCapacity(String(g.max_capacity));
    setStatus(g.status);
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const payload = {
        name,
        teacher_id: Number(teacherId),
        stage,
        grade,
        days_of_week: daysOfWeek,
        start_time: startTime,
        end_time: endTime,
        monthly_fee: Number(monthlyFee),
        max_capacity: Number(maxCapacity),
        status,
      };
      if (editing) {
        const res = await apiRequest<{message: string}>(`/api/groups/${editing.id}`, {
          method: 'PUT',
          body: payload,
        });
        setBanner({type: 'success', text: res.message});
      } else {
        const res = await apiRequest<{message: string}>('/api/groups', {
          method: 'POST',
          body: payload,
        });
        setBanner({type: 'success', text: res.message});
      }
      setFormOpen(false);
      loadData();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر حفظ المجموعة.'});
    } finally {
      setSaving(false);
    }
  };

  const openMembersModal = async (g: GroupRecord) => {
    setMembersGroup(g);
    setEnrollStudentId('');
    setEnrollCustomFee('');
    try {
      const res = await apiRequest<{
        students: Array<{
          id: number;
          student_code: string;
          full_name: string;
          phone: string;
          custom_monthly_fee: number | null;
        }>;
      }>(`/api/groups/${g.id}/students`);
      setMembers(res.students);
    } catch {
      setMembers([]);
    }
  };

  const handleEnroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!membersGroup || !enrollStudentId) return;
    try {
      await apiRequest(`/api/groups/${membersGroup.id}/enroll`, {
        method: 'POST',
        body: {
          student_id: Number(enrollStudentId),
          custom_monthly_fee: enrollCustomFee === '' ? null : Number(enrollCustomFee),
        },
      });
      await openMembersModal(membersGroup);
      loadData();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تسكين الطالب.'});
    }
  };

  const handleRemoveMember = async (studentId: number) => {
    if (!membersGroup) return;
    try {
      await apiRequest(`/api/groups/${membersGroup.id}/students/${studentId}`, {method: 'DELETE'});
      await openMembersModal(membersGroup);
      loadData();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر إزالة الطالب.'});
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-slate-400">
          يمكن للطالب الانتماء لأكثر من مجموعة، ولكل مجموعة سجل حضور واشتراك شهري مستقل.
        </p>
        {isAdmin && (
          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-500 shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>إضافة مجموعة</span>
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
          جاري تحميل المجموعات...
        </div>
      ) : groups.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-12 text-center">
          <p className="text-sm font-semibold text-white">لا توجد مجموعات دراسية حتى الآن</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {groups.map((g) => (
            <div key={g.id} className="rounded-xl border border-slate-800 bg-[#111831] p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-white">{g.name}</h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {g.teacher_name} · {g.stage} — {g.grade}
                    </p>
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      g.status === 'active'
                        ? 'text-emerald-400'
                        : g.status === 'inactive'
                          ? 'text-amber-400'
                          : 'text-slate-500'
                    }`}
                  >
                    {g.status === 'active' ? 'نشطة' : g.status === 'inactive' ? 'موقوفة' : 'مؤرشفة'}
                  </span>
                </div>

                <div className="mt-4 space-y-2 border-t border-slate-800 pt-3.5 text-xs text-slate-300">
                  <div className="flex justify-between">
                    <span className="text-slate-500">الأيام والموعد</span>
                    <span>
                      {g.days_of_week} · <span className="font-mono-num">{g.start_time} - {g.end_time}</span>
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">الاشتراك الشهري</span>
                    <span className="font-mono-num font-bold text-violet-300">
                      {formatEGP(g.monthly_fee, currencyLabel)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">العدد / السعة القصوى</span>
                    <span className="font-mono-num text-white">
                      {g.enrolled_count} / {g.max_capacity} طالب
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-slate-800 pt-3">
                <button
                  type="button"
                  onClick={() => openMembersModal(g)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-300 hover:text-violet-200"
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>طلاب المجموعة ({g.enrolled_count})</span>
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => openEdit(g)}
                    className="rounded-md border border-slate-700 bg-[#0B1124] p-1.5 text-slate-300 hover:text-white"
                    title="تعديل المجموعة"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Group Create/Edit Modal */}
      {formOpen && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/75 p-4 flex items-center justify-center">
          <div className="w-full max-w-xl rounded-xl border border-slate-700 bg-[#0F172A] p-6 shadow-2xl my-8">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <h3 className="font-display text-lg font-bold text-white">
                {editing ? 'تعديل المجموعة الدراسية' : 'إنشاء مجموعة دراسية جديدة'}
              </h3>
              <button type="button" onClick={() => setFormOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-300 mb-1">اسم المجموعة *</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-300 mb-1">المعلم المسؤول *</label>
                  <select
                    required
                    value={teacherId}
                    onChange={(e) => setTeacherId(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                  >
                    <option value="">— اختر المعلم —</option>
                    {teachers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.full_name} {t.subject ? `(${t.subject})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">المرحلة *</label>
                  <select
                    value={stage}
                    onChange={(e) => {
                      setStage(e.target.value);
                      setGrade((GRADE_OPTIONS_BY_STAGE[e.target.value] || [])[0] || '');
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                  >
                    {STAGE_OPTIONS.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">الصف الدراسي *</label>
                  <select
                    value={grade}
                    onChange={(e) => setGrade(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                  >
                    {(GRADE_OPTIONS_BY_STAGE[stage] || []).map((gr) => (
                      <option key={gr} value={gr}>
                        {gr}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-300 mb-1">أيام الأسبوع *</label>
                  <input
                    type="text"
                    required
                    placeholder="مثال: السبت، الثلاثاء"
                    value={daysOfWeek}
                    onChange={(e) => setDaysOfWeek(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">وقت البداية *</label>
                  <input
                    type="time"
                    required
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">وقت النهاية *</label>
                  <input
                    type="time"
                    required
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    الاشتراك الشهري ({currencyLabel}) *
                  </label>
                  <input
                    type="number"
                    required
                    min="0"
                    step="1"
                    value={monthlyFee}
                    onChange={(e) => setMonthlyFee(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">السعة القصوى *</label>
                  <input
                    type="number"
                    required
                    min="1"
                    value={maxCapacity}
                    onChange={(e) => setMaxCapacity(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white"
                  />
                </div>
                {editing && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-300 mb-1">حالة المجموعة</label>
                    <select
                      value={status}
                      onChange={(e) => setStatus(e.target.value as typeof status)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                    >
                      <option value="active">نشطة</option>
                      <option value="inactive">موقوفة مؤقتاً</option>
                      <option value="archived">مؤرشفة</option>
                    </select>
                  </div>
                )}
              </div>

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
                  {saving ? 'جاري الحفظ...' : 'حفظ المجموعة'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Group Members Modal */}
      {membersGroup && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/75 p-4 flex items-center justify-center">
          <div className="w-full max-w-2xl rounded-xl border border-slate-700 bg-[#0F172A] p-6 space-y-5 my-8 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="font-display text-lg font-bold text-white">طلاب مجموعة: {membersGroup.name}</h3>
                <p className="text-xs text-slate-400">
                  {membersGroup.teacher_name} · الاشتراك الأساسي: {formatEGP(membersGroup.monthly_fee, currencyLabel)}
                </p>
              </div>
              <button type="button" onClick={() => setMembersGroup(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            {isAdmin && (
              <form onSubmit={handleEnroll} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                <div className="sm:col-span-6">
                  <label className="block text-[11px] text-slate-400 mb-1">إضافة طالب للمجموعة</label>
                  <select
                    required
                    value={enrollStudentId}
                    onChange={(e) => setEnrollStudentId(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-white"
                  >
                    <option value="">— اختر الطالب —</option>
                    {allStudents.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.student_code} — {s.full_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[11px] text-slate-400 mb-1">سعر مخصص (اختياري)</label>
                  <input
                    type="number"
                    min="0"
                    placeholder={String(membersGroup.monthly_fee)}
                    value={enrollCustomFee}
                    onChange={(e) => setEnrollCustomFee(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-mono-num text-white"
                  />
                </div>
                <div className="sm:col-span-3">
                  <button
                    type="submit"
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-xs font-bold text-white hover:bg-violet-500"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>تسكين</span>
                  </button>
                </div>
              </form>
            )}

            <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-800">
              {members.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-500">لا يوجد طلاب مسجلون في هذه المجموعة.</p>
              ) : (
                <table className="w-full text-right text-xs">
                  <thead className="bg-[#0B1124] text-slate-400">
                    <tr>
                      <th className="py-2.5 px-3">الكود</th>
                      <th className="py-2.5 px-3">اسم الطالب</th>
                      <th className="py-2.5 px-3">الهاتف</th>
                      <th className="py-2.5 px-3">الاشتراك</th>
                      {isAdmin && <th className="py-2.5 px-3"></th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {members.map((m) => (
                      <tr key={m.id}>
                        <td className="py-2.5 px-3 font-mono-num text-violet-300">{m.student_code}</td>
                        <td className="py-2.5 px-3 font-semibold text-white">{m.full_name}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-400">{m.phone}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-200">
                          {formatEGP(m.custom_monthly_fee ?? membersGroup.monthly_fee, currencyLabel)}
                        </td>
                        {isAdmin && (
                          <td className="py-2.5 px-3 text-left">
                            <button
                              type="button"
                              onClick={() => handleRemoveMember(m.id)}
                              className="text-rose-400 hover:text-rose-300 p-1"
                              title="إلغاء تسجيل الطالب من المجموعة"
                            >
                              <UserMinus className="w-4 h-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
