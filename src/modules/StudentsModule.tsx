import {
  Archive,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileSpreadsheet,
  KeyRound,
  Plus,
  Printer,
  QrCode,
  RotateCcw,
  Search,
  Upload,
  X,
} from 'lucide-react';
import React, {useEffect, useRef, useState} from 'react';
import {QrCardPrintModal} from '../components/QrCardPrintModal';
import {ApiError, apiRequest} from '../lib/api';
import {
  downloadStudentsExcelTemplate,
  exportStudentsListExcel,
  parseStudentsExcelFile,
} from '../lib/exportUtils';
import type {AuthUser, GroupRecord, StudentRecord} from '../types';
import {GRADE_OPTIONS_BY_STAGE, STAGE_OPTIONS, STUDENT_STATUS_META, formatEGP} from '../types';

interface Props {
  user: AuthUser;
  centerName: string;
  currencyLabel: string;
}

export const StudentsModule: React.FC<Props> = ({user, centerName, currencyLabel}) => {
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [groupFilter, setGroupFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [banner, setBanner] = useState<{type: 'success' | 'error'; text: string} | null>(null);

  // Modals
  const [printTargets, setPrintTargets] = useState<StudentRecord[] | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState<StudentRecord | null>(null);
  const [resetTarget, setResetTarget] = useState<StudentRecord | null>(null);
  const [resetPass, setResetPass] = useState('');
  const [resetConfirmPass, setResetConfirmPass] = useState('');
  const [showResetPass, setShowResetPass] = useState(false);
  const [resettingPass, setResettingPass] = useState(false);
  const [resetError, setResetError] = useState('');
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Student form fields
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [parentPhone, setParentPhone] = useState('');
  const [stage, setStage] = useState<string>('الثانوية');
  const [grade, setGrade] = useState<string>('الثالث الثانوي');
  const [schoolName, setSchoolName] = useState('');
  const [address, setAddress] = useState('');
  const [customFee, setCustomFee] = useState('');
  const [password, setPassword] = useState('');
  const [notes, setNotes] = useState('');
  const [formGroupIds, setFormGroupIds] = useState<number[]>([]);

  const isAdmin = user.role === 'admin';

  const loadStudents = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (statusFilter) params.set('status', statusFilter);
    if (groupFilter) params.set('group_id', groupFilter);

    Promise.all([
      apiRequest<{students: StudentRecord[]}>(`/api/students?${params.toString()}`),
      apiRequest<{groups: GroupRecord[]}>('/api/groups'),
    ])
      .then(([sRes, gRes]) => {
        setStudents(sRes.students);
        setGroups(gRes.groups);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadStudents();
  }, [statusFilter, groupFilter]);

  const openAddModal = () => {
    setEditingStudent(null);
    setFullName('');
    setPhone('');
    setParentPhone('');
    setStage('الثانوية');
    setGrade('الثالث الثانوي');
    setSchoolName('');
    setAddress('');
    setCustomFee('');
    setPassword('');
    setNotes('');
    setFormGroupIds([]);
    setFormOpen(true);
  };

  const openEditModal = (s: StudentRecord) => {
    setEditingStudent(s);
    setFullName(s.full_name);
    setPhone(s.phone);
    setParentPhone(s.parent_phone);
    setStage(s.stage);
    setGrade(s.grade);
    setSchoolName(s.school_name || '');
    setAddress(s.address || '');
    setCustomFee(s.custom_monthly_fee != null ? String(s.custom_monthly_fee) : '');
    setPassword('');
    setNotes(s.notes || '');
    setFormGroupIds((s.groups || []).map((g) => g.group_id));
    setFormOpen(true);
  };

  const handleSaveStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const payload = {
        full_name: fullName,
        phone,
        parent_phone: parentPhone,
        stage,
        grade,
        school_name: schoolName,
        address,
        custom_monthly_fee: customFee === '' ? null : Number(customFee),
        notes,
        group_ids: formGroupIds,
        ...(editingStudent
          ? password.trim()
            ? {new_password: password.trim()}
            : {}
          : {password: password.trim() || phone}),
      };

      if (editingStudent) {
        const res = await apiRequest<{message: string}>(`/api/students/${editingStudent.id}`, {
          method: 'PUT',
          body: payload,
        });
        setBanner({type: 'success', text: res.message});
      } else {
        const res = await apiRequest<{message: string}>('/api/students', {
          method: 'POST',
          body: payload,
        });
        setBanner({type: 'success', text: res.message});
      }
      setFormOpen(false);
      loadStudents();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر حفظ بيانات الطالب.'});
    } finally {
      setSaving(false);
    }
  };

  const handleArchiveToggle = async (s: StudentRecord) => {
    setBanner(null);
    try {
      const endpoint = s.status === 'archived' ? `/api/students/${s.id}/restore` : `/api/students/${s.id}/archive`;
      const res = await apiRequest<{message: string}>(endpoint, {method: 'POST'});
      setBanner({type: 'success', text: res.message});
      loadStudents();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'تعذر تنفيذ العملية.'});
    }
  };

  const openResetPasswordModal = (s: StudentRecord) => {
    setResetTarget(s);
    setResetPass('');
    setResetConfirmPass('');
    setShowResetPass(false);
    setResetError('');
  };

  const handleResetStudentPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setResetError('');
    if (resetPass.trim().length < 6) {
      setResetError('كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.');
      return;
    }
    if (resetPass !== resetConfirmPass) {
      setResetError('كلمتا المرور غير متطابقتين.');
      return;
    }
    setResettingPass(true);
    try {
      const res = await apiRequest<{message: string}>(`/api/students/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: {new_password: resetPass.trim()},
      });
      setBanner({type: 'success', text: res.message});
      setResetTarget(null);
      setResetPass('');
      setResetConfirmPass('');
    } catch (err) {
      setResetError(err instanceof ApiError ? err.message : 'تعذر إعادة تعيين كلمة المرور.');
    } finally {
      setResettingPass(false);
    }
  };

  const handleExcelImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBanner(null);
    try {
      const rows = await parseStudentsExcelFile(file);
      if (rows.length === 0) {
        setBanner({type: 'error', text: 'الملف فارغ أو لا يحتوي على صفوف بيانات.'});
        return;
      }
      const res = await apiRequest<{imported: number; errors: Array<{row: number; reason: string}>; message: string}>(
        '/api/students/import',
        {method: 'POST', body: {rows}}
      );
      const errSummary =
        res.errors.length > 0
          ? ` — تخطي ${res.errors.length} صفوف (${res.errors
              .slice(0, 3)
              .map((er) => `صف ${er.row}: ${er.reason}`)
              .join('، ')})`
          : '';
      setBanner({type: 'success', text: `${res.message}${errSummary}`});
      loadStudents();
    } catch (err) {
      setBanner({type: 'error', text: err instanceof ApiError ? err.message : 'فشل استيراد ملف Excel.'});
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const approvedStudents = students.filter((s) => s.status === 'approved');
  const selectedStudents = students.filter((s) => selectedIds.includes(s.id) && s.status === 'approved');

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="no-print rounded-xl border border-slate-800 bg-[#111831] p-4 flex flex-wrap items-center justify-between gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadStudents();
          }}
          className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]"
        >
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="ابحث بالاسم أو الكود (ST-000001) أو الهاتف..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#0B1124] pr-9 pl-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
          >
            <option value="all">النشطون والمعلقون</option>
            <option value="approved">المعتمدون فقط</option>
            <option value="pending">قيد المراجعة</option>
            <option value="rejected">المرفوضون</option>
            <option value="archived">المؤرشفون</option>
          </select>
          <select
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
          >
            <option value="">كل المجموعات</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/60"
          >
            بحث
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <>
              <button
                type="button"
                onClick={openAddModal}
                className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-violet-500 transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>إضافة طالب</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/50"
              >
                <Upload className="w-3.5 h-3.5 text-violet-400" />
                <span>استيراد Excel</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleExcelImport}
                className="hidden"
              />
              <button
                type="button"
                onClick={downloadStudentsExcelTemplate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-semibold text-slate-300 hover:text-white"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-slate-400" />
                <span>نموذج Excel</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => exportStudentsListExcel(students, currencyLabel)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-semibold text-slate-200 hover:border-emerald-500/50"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span>تصدير Excel</span>
          </button>

          <button
            type="button"
            disabled={approvedStudents.length === 0}
            onClick={() => setPrintTargets(selectedStudents.length > 0 ? selectedStudents : approvedStudents)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-950/30 px-3 py-2 text-xs font-semibold text-violet-200 hover:bg-violet-900/40 disabled:opacity-40"
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>
              {selectedStudents.length > 0
                ? `طباعة بطاقات (${selectedStudents.length})`
                : 'طباعة جماعية QR'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-semibold text-slate-200 hover:text-white"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>طباعة القائمة</span>
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`no-print rounded-lg border px-4 py-3 text-xs ${
            banner.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Students Table */}
      <div className="rounded-xl border border-slate-800 bg-[#111831] overflow-hidden print:border-slate-300 print:bg-white">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-400">جاري تحميل بيانات الطلاب...</div>
        ) : students.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-sm font-semibold text-white">لا يوجد طلاب مطابقون للبحث</p>
            {isAdmin && (
              <button
                type="button"
                onClick={openAddModal}
                className="mt-3 rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white"
              >
                إضافة أول طالب
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-800 bg-[#0D142B] text-slate-400 print:bg-slate-100 print:text-slate-900">
                <tr>
                  <th className="no-print py-3 px-3 w-8">
                    <input
                      type="checkbox"
                      checked={selectedIds.length > 0 && selectedIds.length === approvedStudents.length}
                      onChange={(e) =>
                        setSelectedIds(e.target.checked ? approvedStudents.map((s) => s.id) : [])
                      }
                      className="h-3.5 w-3.5 accent-violet-600"
                    />
                  </th>
                  <th className="py-3 px-3">الكود الدائم</th>
                  <th className="py-3 px-3">اسم الطالب</th>
                  <th className="py-3 px-3">الهاتف</th>
                  <th className="py-3 px-3">الصف</th>
                  <th className="py-3 px-3">المجموعات</th>
                  <th className="py-3 px-3">المتبقي</th>
                  <th className="py-3 px-3">الحالة</th>
                  <th className="no-print py-3 px-3 text-left">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 print:divide-slate-200">
                {students.map((s) => {
                  const stMeta = STUDENT_STATUS_META[s.status] || STUDENT_STATUS_META.approved;
                  return (
                    <tr key={s.id} className="hover:bg-slate-800/25 transition-colors">
                      <td className="no-print py-3 px-3">
                        {s.status === 'approved' && (
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(s.id)}
                            onChange={() => toggleSelect(s.id)}
                            className="h-3.5 w-3.5 accent-violet-600"
                          />
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono-num font-bold text-violet-300 print:text-slate-900 whitespace-nowrap">
                        {s.student_code}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-white print:text-slate-900">{s.full_name}</div>
                        <div className="text-[11px] text-slate-500">ولي الأمر: {s.parent_phone}</div>
                      </td>
                      <td className="py-3 px-3 font-mono-num text-slate-300 print:text-slate-700 whitespace-nowrap">
                        {s.phone}
                      </td>
                      <td className="py-3 px-3 text-slate-300 print:text-slate-700 whitespace-nowrap">
                        {s.grade}
                      </td>
                      <td className="py-3 px-3 text-slate-300 print:text-slate-700 max-w-[200px] truncate">
                        {s.groups && s.groups.length > 0
                          ? s.groups.map((g) => g.group_name).join('، ')
                          : '—'}
                      </td>
                      <td
                        className={`py-3 px-3 font-mono-num font-semibold whitespace-nowrap ${
                          (s.outstanding_balance || 0) > 0 ? 'text-rose-400' : 'text-emerald-400'
                        }`}
                      >
                        {formatEGP(s.outstanding_balance, currencyLabel)}
                      </td>
                      <td className={`py-3 px-3 font-semibold whitespace-nowrap ${stMeta.textClass}`}>
                        {stMeta.label}
                      </td>
                      <td className="no-print py-3 px-3">
                        <div className="flex items-center justify-end gap-1.5">
                          {s.status === 'approved' && (
                            <button
                              type="button"
                              onClick={() => setPrintTargets([s])}
                              title="عرض وطباعة بطاقة QR"
                              className="rounded-md border border-slate-700 bg-[#0B1124] p-1.5 text-violet-300 hover:border-violet-500"
                            >
                              <QrCode className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {isAdmin && (
                            <>
                              {s.status !== 'archived' && s.status !== 'rejected' && (
                                <button
                                  type="button"
                                  onClick={() => openResetPasswordModal(s)}
                                  title="إعادة تعيين كلمة مرور الطالب"
                                  className="rounded-md border border-violet-500/40 bg-violet-950/30 p-1.5 text-violet-300 hover:bg-violet-900/50 hover:text-white"
                                >
                                  <KeyRound className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditModal(s)}
                                title="تعديل بيانات الطالب"
                                className="rounded-md border border-slate-700 bg-[#0B1124] p-1.5 text-slate-300 hover:text-white"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleArchiveToggle(s)}
                                title={s.status === 'archived' ? 'استعادة الطالب' : 'أرشفة الطالب'}
                                className="rounded-md border border-slate-700 bg-[#0B1124] p-1.5 text-slate-300 hover:text-amber-300"
                              >
                                {s.status === 'archived' ? (
                                  <RotateCcw className="w-3.5 h-3.5" />
                                ) : (
                                  <Archive className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Student Modal */}
      {formOpen && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/75 p-4 flex items-center justify-center">
          <div className="w-full max-w-2xl rounded-xl border border-slate-700 bg-[#0F172A] p-6 shadow-2xl my-8">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-5">
              <h3 className="font-display text-lg font-bold text-white">
                {editingStudent
                  ? `تعديل الطالب (${editingStudent.student_code})`
                  : 'إضافة طالب جديد يدوياً'}
              </h3>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveStudent} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-300 mb-1">الاسم الكامل *</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white focus:border-violet-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">هاتف الطالب *</label>
                  <input
                    type="tel"
                    required
                    dir="ltr"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">هاتف ولي الأمر *</label>
                  <input
                    type="tel"
                    required
                    dir="ltr"
                    value={parentPhone}
                    onChange={(e) => setParentPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                  />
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
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">المدرسة</label>
                  <input
                    type="text"
                    value={schoolName}
                    onChange={(e) => setSchoolName(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    اشتراك شهري مخصص ({currencyLabel}) — اختياري
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    placeholder="يترك فارغاً لاستخدام سعر المجموعة"
                    value={customFee}
                    onChange={(e) => setCustomFee(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm font-mono-num text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">العنوان</label>
                  <input
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    {editingStudent ? 'تغيير كلمة مرور الطالب (اختياري)' : 'كلمة مرور الحساب (افتراضياً رقم الهاتف)'}
                  </label>
                  <input
                    type="password"
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  المجموعات المسجل بها الطالب (يمكن اختيار أكثر من مجموعة)
                </label>
                <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-800 bg-[#0B1124] p-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {groups.map((g) => (
                    <label key={g.id} className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer p-1">
                      <input
                        type="checkbox"
                        checked={formGroupIds.includes(g.id)}
                        onChange={() =>
                          setFormGroupIds((prev) =>
                            prev.includes(g.id) ? prev.filter((id) => id !== g.id) : [...prev, g.id]
                          )
                        }
                        className="h-4 w-4 accent-violet-600"
                      />
                      <span className="truncate">
                        {g.name} ({g.teacher_name})
                      </span>
                    </label>
                  ))}
                </div>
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
                  className="rounded-lg bg-violet-600 px-6 py-2 text-xs font-bold text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ البيانات'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Student Password Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/75 p-4 flex items-center justify-center">
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-[#0F172A] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div className="flex items-center gap-2 text-violet-400">
                <KeyRound className="w-5 h-5" />
                <h3 className="font-display text-base font-bold text-white">
                  إعادة تعيين كلمة مرور الطالب
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5 mb-4 space-y-1 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">اسم الطالب:</span>
                <span className="font-bold text-white">{resetTarget.full_name}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">رقم الطالب الدائم:</span>
                <span className="font-mono-num font-bold text-violet-300">{resetTarget.student_code}</span>
              </div>
            </div>

            <p className="text-[11px] text-slate-400 mb-4 leading-relaxed">
              لا يمكن عرض كلمة المرور القديمة لأنها مشفرة. عند الحفظ سيتم استبدالها بكلمة المرور الجديدة وإنهاء جميع جلسات الطالب السابقة تلقائياً.
            </p>

            {resetError && (
              <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-200">
                {resetError}
              </div>
            )}

            <form onSubmit={handleResetStudentPassword} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  كلمة المرور الجديدة (6 أحرف على الأقل) *
                </label>
                <div className="relative">
                  <input
                    type={showResetPass ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={resetPass}
                    onChange={(e) => setResetPass(e.target.value)}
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
                  value={resetConfirmPass}
                  onChange={(e) => setResetConfirmPass(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={resettingPass}
                  className="rounded-lg bg-violet-600 px-5 py-2 text-xs font-bold text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  {resettingPass ? 'جاري التحديث...' : 'تعيين كلمة المرور'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {printTargets && (
        <QrCardPrintModal
          students={printTargets}
          centerName={centerName}
          onClose={() => setPrintTargets(null)}
        />
      )}
    </div>
  );
};
