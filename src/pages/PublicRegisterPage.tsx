import {ArrowRight, Camera, CheckCircle2, ClipboardCheck, QrCode, ShieldAlert} from 'lucide-react';
import React, {useEffect, useMemo, useState} from 'react';
import {AppFooter} from '../components/AppFooter';
import {ApiError, apiRequest} from '../lib/api';
import {GRADE_OPTIONS_BY_STAGE, STAGE_OPTIONS, formatEGP} from '../types';

interface TeacherOpt {
  id: number;
  teacher_code: string;
  full_name: string;
  subject: string;
}

interface GroupOpt {
  id: number;
  name: string;
  teacher_id: number;
  teacher_name: string;
  stage: string;
  grade: string;
  days_of_week: string;
  start_time: string;
  end_time: string;
  monthly_fee: number;
  max_capacity: number;
  enrolled_count: number;
}

interface Props {
  onBackToLogin: () => void;
}

async function compressImageFile(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('تعذر قراءة الصورة'));
    reader.readAsDataURL(file);
  });

  const img = new Image();
  img.src = dataUrl;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('صورة غير صالحة'));
  });

  const maxDim = 320;
  let {width, height} = img;
  if (width > height && width > maxDim) {
    height = Math.round((height * maxDim) / width);
    width = maxDim;
  } else if (height > maxDim) {
    width = Math.round((width * maxDim) / height);
    height = maxDim;
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.78);
}

export const PublicRegisterPage: React.FC<Props> = ({onBackToLogin}) => {
  const tenantSlug = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('tenant') || 'default').trim().toLowerCase() || 'default';
  }, []);

  const [step, setStep] = useState<'form' | 'review' | 'done'>('form');
  const [loadingOpts, setLoadingOpts] = useState(true);
  const [registrationOpen, setRegistrationOpen] = useState(true);
  const [centerName, setCenterName] = useState('Scan & Pay');
  const [currencyLabel, setCurrencyLabel] = useState('ج.م');
  const [teachers, setTeachers] = useState<TeacherOpt[]>([]);
  const [groups, setGroups] = useState<GroupOpt[]>([]);

  // Form fields
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [parentPhone, setParentPhone] = useState('');
  const [stage, setStage] = useState<string>('الثانوية');
  const [grade, setGrade] = useState<string>('الثالث الثانوي');
  const [schoolName, setSchoolName] = useState('');
  const [address, setAddress] = useState('');
  const [photoData, setPhotoData] = useState('');
  const [preferredTeacherId, setPreferredTeacherId] = useState<string>('');
  const [preferredGroupId, setPreferredGroupId] = useState<string>('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(false);

  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [createdResult, setCreatedResult] = useState<{student_code: string; message: string} | null>(null);

  useEffect(() => {
    apiRequest<{
      registrationOpen: boolean;
      centerName: string;
      currencyLabel: string;
      teachers: TeacherOpt[];
      groups: GroupOpt[];
    }>(`/api/public/registration-options?tenant=${encodeURIComponent(tenantSlug)}`, {skipAuth: true})
      .then((res) => {
        setRegistrationOpen(res.registrationOpen);
        const rawName = (res.centerName || '').trim();
        setCenterName(
          !rawName || /^(student\s+scan\s*&\s*pay|arqam|arqm|أرقام)$/i.test(rawName)
            ? 'Scan & Pay'
            : rawName
        );
        setCurrencyLabel(res.currencyLabel);
        setTeachers(res.teachers);
        setGroups(res.groups);
      })
      .catch((err) => {
        setRegistrationOpen(false);
        setError(
          err instanceof ApiError
            ? err.message
            : 'تعذر تحميل خيارات المعلمين والمجموعات. تأكد من صحة رابط المؤسسة.'
        );
      })
      .finally(() => setLoadingOpts(false));
  }, [tenantSlug]);

  const filteredGroups = useMemo(() => {
    return groups.filter((g) => {
      if (preferredTeacherId && String(g.teacher_id) !== preferredTeacherId) return false;
      return true;
    });
  }, [groups, preferredTeacherId]);

  const selectedTeacher = teachers.find((t) => String(t.id) === preferredTeacherId);
  const selectedGroup = groups.find((g) => String(g.id) === preferredGroupId);

  const handleStageChange = (newStage: string) => {
    setStage(newStage);
    const list = GRADE_OPTIONS_BY_STAGE[newStage] || [];
    setGrade(list[0] || '');
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    try {
      const compressed = await compressImageFile(file);
      setPhotoData(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر معالجة الصورة.');
    }
  };

  const handleGoReview = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (fullName.trim().length < 4) {
      setError('يرجى إدخال الاسم العربي الثلاثي أو الرباعي.');
      return;
    }
    if (password.length < 6) {
      setError('كلمة مرور حساب الطالب يجب ألا تقل عن 6 أحرف.');
      return;
    }
    if (password !== confirmPassword) {
      setError('كلمتا المرور غير متطابقتين.');
      return;
    }
    setStep('review');
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  const handleConfirmRegistration = async () => {
    setError('');
    if (!consentAccepted) {
      setError('يجب الموافقة على إقرار صحة البيانات قبل تأكيد التسجيل.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{student_code: string; message: string}>('/api/public/register', {
        method: 'POST',
        skipAuth: true,
        body: {
          tenant_slug: tenantSlug,
          full_name: fullName,
          phone,
          parent_phone: parentPhone,
          stage,
          grade,
          school_name: schoolName,
          address,
          photo_data: photoData,
          preferred_teacher_id: preferredTeacherId ? Number(preferredTeacherId) : null,
          preferred_group_id: preferredGroupId ? Number(preferredGroupId) : null,
          password,
          consent_accepted: consentAccepted,
        },
      });
      setCreatedResult(res);
      setStep('done');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إرسال طلب التسجيل.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070B19] text-[#F1F5F9] flex flex-col">
      {/* Header */}
      <header className="border-b border-slate-800/80 bg-[#0B1124] px-3.5 sm:px-6 lg:px-8 py-3 sm:py-3.5">
        <div className="mx-auto max-w-4xl flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-violet-600/20 border border-violet-500/40 flex items-center justify-center shrink-0">
              <QrCode className="w-4 h-4 sm:w-5 sm:h-5 text-violet-400" />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-sm sm:text-base font-bold text-white truncate">{centerName}</h1>
              <p className="text-[11px] sm:text-xs text-slate-400 truncate">بوابة التسجيل الذاتي للطلاب</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onBackToLogin}
            className="inline-flex items-center gap-1.5 sm:gap-2 rounded-lg border border-slate-700 bg-[#111831] px-3 sm:px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/50 hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowRight className="w-4 h-4" />
            <span>تسجيل الدخول</span>
          </button>
        </div>
      </header>

      <main className="flex-1 w-full mx-auto max-w-3xl px-3.5 sm:px-6 py-5 sm:py-7">
        {loadingOpts ? (
          <div className="rounded-xl border border-slate-800 bg-[#111831] p-10 text-center text-sm text-slate-400">
            جاري تحميل استمارة التسجيل...
          </div>
        ) : !registrationOpen ? (
          <div className="rounded-xl border border-amber-500/40 bg-[#111831] p-8 text-center">
            <ShieldAlert className="w-10 h-10 text-amber-400 mx-auto mb-3" />
            <h2 className="text-lg font-bold text-white">التسجيل الذاتي مغلق حالياً</h2>
            <p className="text-sm text-slate-400 mt-2">يرجى التواصل مع إدارة المركز لإتمام تسجيلك.</p>
          </div>
        ) : step === 'done' && createdResult ? (
          <div className="rounded-2xl border border-emerald-500/40 bg-[#111831] p-8 text-center space-y-5">
            <CheckCircle2 className="w-14 h-14 text-emerald-400 mx-auto" />
            <div>
              <h2 className="font-display text-2xl font-bold text-white">تم إرسال طلب التسجيل بنجاح</h2>
              <p className="mt-2 text-sm text-slate-300 leading-relaxed max-w-xl mx-auto">
                {createdResult.message}
              </p>
            </div>

            <div className="mx-auto max-w-sm rounded-xl border border-violet-500/40 bg-[#0B1124] p-5">
              <p className="text-xs text-slate-400">الرقم التعريفي الدائم للطالب (احتفظ به)</p>
              <p className="mt-2 font-mono-num text-3xl font-bold tracking-wider text-violet-300">
                {createdResult.student_code}
              </p>
              <p className="mt-2 text-xs text-amber-300">الحالة الحالية: قيد مراجعة واعتماد الإدارة</p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-4 text-xs text-slate-400 text-right space-y-1.5">
              <p>• لا يتم إرسال رسائل SMS أو أكواد تحقق مدفوعة؛ يتم التحقق عبر موافقة الإدارة مباشرة.</p>
              <p>• بعد اعتماد الإدارة، يمكنك تسجيل الدخول بكودك الدائم ({createdResult.student_code}) وكلمة المرور التي اخترتها لعرض رمز الـ QR الخاص بك.</p>
            </div>

            <div className="flex flex-wrap justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={onBackToLogin}
                className="rounded-lg bg-violet-600 px-6 py-2.5 text-sm font-bold text-white hover:bg-violet-500 transition-colors"
              >
                الانتقال لصفحة تسجيل الدخول
              </button>
              <button
                type="button"
                onClick={() => {
                  setStep('form');
                  setCreatedResult(null);
                  setFullName('');
                  setPhone('');
                  setParentPhone('');
                  setPassword('');
                  setConfirmPassword('');
                  setConsentAccepted(false);
                }}
                className="rounded-lg border border-slate-700 bg-[#0B1124] px-5 py-2.5 text-sm font-semibold text-slate-200 hover:text-white"
              >
                تسجيل طالب آخر
              </button>
            </div>
          </div>
        ) : step === 'review' ? (
          <div className="rounded-2xl border border-slate-800 bg-[#111831] p-6 sm:p-8 space-y-6">
            <div className="flex items-center gap-3 border-b border-slate-800 pb-4">
              <ClipboardCheck className="w-6 h-6 text-violet-400" />
              <div>
                <h2 className="font-display text-xl font-bold text-white">مراجعة البيانات وتأكيد التسجيل</h2>
                <p className="text-xs text-slate-400">راجع جميع بياناتك بدقة قبل إرسال الطلب للإدارة.</p>
              </div>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5">
                <p className="text-xs text-slate-400">الاسم الكامل</p>
                <p className="font-bold text-white mt-1">{fullName}</p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5">
                <p className="text-xs text-slate-400">رقم موبايل الطالب</p>
                <p className="font-mono-num font-semibold text-white mt-1">{phone}</p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5">
                <p className="text-xs text-slate-400">رقم هاتف ولي الأمر</p>
                <p className="font-mono-num font-semibold text-white mt-1">{parentPhone}</p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5">
                <p className="text-xs text-slate-400">المرحلة والصف الدراسي</p>
                <p className="font-semibold text-white mt-1">
                  {stage} · {grade}
                </p>
              </div>
              {schoolName && (
                <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5">
                  <p className="text-xs text-slate-400">المدرسة</p>
                  <p className="text-white mt-1">{schoolName}</p>
                </div>
              )}
              {address && (
                <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5">
                  <p className="text-xs text-slate-400">العنوان</p>
                  <p className="text-white mt-1">{address}</p>
                </div>
              )}
              <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5">
                <p className="text-xs text-slate-400">المعلم المفضل</p>
                <p className="text-white mt-1">{selectedTeacher ? selectedTeacher.full_name : 'لم يُحدد'}</p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0B1124] p-3.5">
                <p className="text-xs text-slate-400">المجموعة المفضلة</p>
                <p className="text-white mt-1">
                  {selectedGroup
                    ? `${selectedGroup.name} (${formatEGP(selectedGroup.monthly_fee, currencyLabel)} / شهر)`
                    : 'لم تُحدد'}
                </p>
              </div>
            </div>

            <label className="flex items-start gap-3 rounded-lg border border-violet-500/30 bg-violet-950/20 p-4 text-xs sm:text-sm text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={consentAccepted}
                onChange={(e) => setConsentAccepted(e.target.checked)}
                className="mt-1 h-4 w-4 rounded accent-violet-600 shrink-0"
              />
              <span>
                أقر بأن جميع البيانات المدخلة أعلاه صحيحة، وأوافق على تسجيل طلبي للمراجعة والاعتماد من قبل الإدارة وتوليد رقم تعريفي دائم ورمز QR لمتابعة الحضور والاشتراكات.
              </span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <button
                type="button"
                onClick={() => setStep('form')}
                className="rounded-lg border border-slate-700 bg-[#0B1124] px-5 py-2.5 text-sm font-semibold text-slate-200 hover:text-white"
              >
                تعديل البيانات
              </button>
              <button
                type="button"
                disabled={submitting || !consentAccepted}
                onClick={handleConfirmRegistration}
                className="rounded-lg bg-violet-600 px-7 py-2.5 text-sm font-bold text-white hover:bg-violet-500 disabled:opacity-50 transition-colors"
              >
                {submitting ? 'جاري تأكيد التسجيل...' : 'تأكيد التسجيل'}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleGoReview} className="rounded-2xl border border-slate-800 bg-[#111831] p-6 sm:p-8 space-y-6">
            <div className="border-b border-slate-800 pb-4">
              <h2 className="font-display text-xl font-bold text-white">استمارة تسجيل طالب جديد</h2>
              <p className="text-xs text-slate-400 mt-1">
                بعد إرسال الطلب ستحصل على رقم تعريفي دائم، ويتم تفعيل الحساب بعد موافقة الإدارة.
              </p>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  الاسم الكامل باللغة العربية <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="الاسم الثلاثي أو الرباعي"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  رقم موبايل الطالب <span className="text-rose-400">*</span>
                </label>
                <input
                  type="tel"
                  required
                  dir="ltr"
                  placeholder="01012345678"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  رقم هاتف ولي الأمر <span className="text-rose-400">*</span>
                </label>
                <input
                  type="tel"
                  required
                  dir="ltr"
                  placeholder="01112345678"
                  value={parentPhone}
                  onChange={(e) => setParentPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  المرحلة التعليمية <span className="text-rose-400">*</span>
                </label>
                <select
                  value={stage}
                  onChange={(e) => handleStageChange(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                >
                  {STAGE_OPTIONS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  الصف الدراسي <span className="text-rose-400">*</span>
                </label>
                <select
                  value={grade}
                  onChange={(e) => setGrade(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                >
                  {(GRADE_OPTIONS_BY_STAGE[stage] || []).map((gr) => (
                    <option key={gr} value={gr}>
                      {gr}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">اسم المدرسة (اختياري)</label>
                <input
                  type="text"
                  value={schoolName}
                  onChange={(e) => setSchoolName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">العنوان (اختياري)</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">المعلم المفضل</label>
                <select
                  value={preferredTeacherId}
                  onChange={(e) => {
                    setPreferredTeacherId(e.target.value);
                    setPreferredGroupId('');
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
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
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">المجموعة التعليمية المفضلة</label>
                <select
                  value={preferredGroupId}
                  onChange={(e) => setPreferredGroupId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                >
                  <option value="">— اختر المجموعة —</option>
                  {filteredGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} — {g.days_of_week} ({g.start_time}) · {formatEGP(g.monthly_fee, currencyLabel)}
                    </option>
                  ))}
                </select>
              </div>

              {/* Photo upload */}
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  الصورة الشخصية (اختياري — تظهر على بطاقة الطالب)
                </label>
                <div className="flex items-center gap-4">
                  {photoData ? (
                    <img
                      src={photoData}
                      alt="معاينة الصورة"
                      className="w-14 h-14 rounded-lg object-cover border border-violet-500/40"
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-lg border border-dashed border-slate-700 bg-[#0B1124] flex items-center justify-center text-slate-500">
                      <Camera className="w-5 h-5" />
                    </div>
                  )}
                  <label className="rounded-lg border border-slate-700 bg-[#0B1124] px-4 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/50 cursor-pointer">
                    <span>{photoData ? 'تغيير الصورة' : 'رفع صورة شخصية'}</span>
                    <input type="file" accept="image/*" onChange={handlePhotoUpload} className="hidden" />
                  </label>
                  {photoData && (
                    <button
                      type="button"
                      onClick={() => setPhotoData('')}
                      className="text-xs text-rose-400 hover:text-rose-300"
                    >
                      حذف الصورة
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  كلمة مرور لحساب الطالب <span className="text-rose-400">*</span>
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  placeholder="6 أحرف على الأقل"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  تأكيد كلمة المرور <span className="text-rose-400">*</span>
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                className="rounded-lg bg-violet-600 px-7 py-3 text-sm font-bold text-white hover:bg-violet-500 transition-colors"
              >
                مراجعة البيانات
              </button>
            </div>
          </form>
        )}
      </main>

      <AppFooter />
    </div>
  );
};
