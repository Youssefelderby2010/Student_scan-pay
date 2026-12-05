import {ArrowRight, Camera, CheckCircle2, ClipboardCheck, Eye, EyeOff, QrCode, ShieldAlert} from 'lucide-react';
import React, {useEffect, useMemo, useState} from 'react';
import {AppFooter} from '../components/AppFooter';
import {ApiError, apiRequest} from '../lib/api';
import {GRADE_OPTIONS_BY_STAGE, STAGE_OPTIONS} from '../types';

interface Props {
  tenantSlug: string | null;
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

  const maxDim = 420;
  let {width, height} = img;
  if (width > maxDim || height > maxDim) {
    if (width >= height) {
      height = Math.round((height * maxDim) / width);
      width = maxDim;
    } else {
      width = Math.round((width * maxDim) / height);
      height = maxDim;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.78);
}

export const PublicRegisterPage: React.FC<Props> = ({tenantSlug, onBackToLogin}) => {
  const [loading, setLoading] = useState(Boolean(tenantSlug));
  const [centerName, setCenterName] = useState('Scan & Pay');
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [loadError, setLoadError] = useState('');

  // Form fields (strictly student registration — no tenant_id input, no exposed teachers/students)
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [parentPhone, setParentPhone] = useState('');
  const [stage, setStage] = useState<string>(STAGE_OPTIONS[0]);
  const [grade, setGrade] = useState<string>(GRADE_OPTIONS_BY_STAGE[STAGE_OPTIONS[0]][0]);
  const [schoolName, setSchoolName] = useState('');
  const [address, setAddress] = useState('');
  const [photoData, setPhotoData] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [consentAccepted, setConsentAccepted] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [submittedResult, setSubmittedResult] = useState<{
    student_code: string;
    message: string;
  } | null>(null);

  const availableGrades = useMemo(
    () => GRADE_OPTIONS_BY_STAGE[stage] || [],
    [stage]
  );

  useEffect(() => {
    if (!availableGrades.includes(grade) && availableGrades.length > 0) {
      setGrade(availableGrades[0]);
    }
  }, [stage, availableGrades, grade]);

  useEffect(() => {
    if (!tenantSlug) {
      setLoading(false);
      setRegistrationOpen(false);
      setLoadError('التسجيل العام الموحد غير متاح. لكل مؤسسة تعليمية رابط تسجيل مستقل خاص بها من إدارة المركز.');
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setSubmittedResult(null);

    apiRequest<{
      registrationOpen: boolean;
      centerName: string;
      tenantSlug: string;
      error?: string;
    }>(`/api/public/register/${encodeURIComponent(tenantSlug)}`, {skipAuth: true})
      .then((res) => {
        if (cancelled) return;
        setCenterName(res.centerName || 'Scan & Pay');
        setRegistrationOpen(Boolean(res.registrationOpen));
        if (!res.registrationOpen) {
          setLoadError(res.error || 'بوابة التسجيل الذاتي مغلقة حالياً من قِبل إدارة هذا المركز.');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setRegistrationOpen(false);
        setLoadError(
          err instanceof ApiError
            ? err.message
            : 'رابط التسجيل غير صحيح أو غير متاح حالياً.'
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tenantSlug]);

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('يرجى اختيار صورة بصيغة JPG أو PNG أو WebP فقط.');
      return;
    }
    try {
      const compressed = await compressImageFile(file);
      setPhotoData(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر معالجة الصورة.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantSlug) return;
    setError('');

    if (fullName.trim().length < 4) {
      setError('يرجى إدخال الاسم الثلاثي أو الرباعي بشكل صحيح.');
      return;
    }
    if (password.length < 6) {
      setError('كلمة المرور يجب أن لا تقل عن 6 أحرف.');
      return;
    }
    if (password !== confirmPassword) {
      setError('كلمتا المرور غير متطابقتين.');
      return;
    }
    if (!consentAccepted) {
      setError('يجب الموافقة على إقرار صحة البيانات قبل إرسال الطلب.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{student_code: string; message: string}>(
        `/api/public/register/${encodeURIComponent(tenantSlug)}`,
        {
          method: 'POST',
          skipAuth: true,
          body: {
            full_name: fullName.trim(),
            phone: phone.trim(),
            parent_phone: parentPhone.trim(),
            stage,
            grade,
            school_name: schoolName.trim(),
            address: address.trim(),
            photo_data: photoData,
            password,
            consent_accepted: consentAccepted,
          },
        }
      );
      setSubmittedResult({student_code: res.student_code, message: res.message});
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إتمام التسجيل. يرجى المحاولة مجدداً.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070B19] text-[#F1F5F9] flex flex-col">
      <header className="border-b border-slate-800/80 bg-[#0B1124]/90 px-4 sm:px-6 lg:px-8 py-3">
        <div className="mx-auto max-w-4xl flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-violet-600/20 border border-violet-500/40 flex items-center justify-center shrink-0">
              <QrCode className="w-4 h-4 text-violet-400" />
            </div>
            <div className="min-w-0">
              <span className="font-display text-sm sm:text-base font-bold text-white block truncate">
                {centerName}
              </span>
              {tenantSlug && registrationOpen && (
                <span className="text-[11px] text-sky-300 block truncate">
                  بوابة تسجيل الطلاب الخاصة بالمؤسسة
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onBackToLogin}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111831] px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-violet-500/50 hover:text-white transition-colors shrink-0"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            <span>تسجيل الدخول</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8">
        {loading ? (
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#111831] p-8 text-center text-sm text-slate-300">
            جاري التحقق من رابط المؤسسة...
          </div>
        ) : !tenantSlug || !registrationOpen ? (
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#111831] p-6 sm:p-8 text-center space-y-5">
            <div className="w-14 h-14 rounded-2xl bg-amber-950/50 border border-amber-500/40 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-7 h-7 text-amber-400" />
            </div>
            <div className="space-y-2">
              <h1 className="font-display text-xl sm:text-2xl font-bold text-white">
                {!tenantSlug ? 'التسجيل العام غير متاح' : 'التسجيل غير متاح حالياً'}
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                {loadError || 'يرجى التواصل مع إدارة المركز للحصول على رابط التسجيل الصحيح.'}
              </p>
            </div>
            <button
              type="button"
              onClick={onBackToLogin}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-violet-600 py-3 text-sm font-bold text-white hover:bg-violet-500 transition-colors"
            >
              <ArrowRight className="w-4 h-4" />
              <span>العودة إلى صفحة تسجيل الدخول</span>
            </button>
          </div>
        ) : submittedResult ? (
          <div className="w-full max-w-lg rounded-2xl border border-emerald-500/35 bg-[#111831] p-6 sm:p-8 text-center space-y-5">
            <div className="w-14 h-14 rounded-2xl bg-emerald-950/60 border border-emerald-500/40 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-7 h-7 text-emerald-400" />
            </div>
            <div className="space-y-1.5">
              <h1 className="font-display text-xl sm:text-2xl font-bold text-white">
                تم استلام طلب التسجيل في {centerName}
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                {submittedResult.message}
              </p>
            </div>
            <div className="rounded-xl border border-violet-500/35 bg-[#0B1124] p-4 space-y-1">
              <p className="text-xs text-slate-400">رقمك التعريفي الدائم (احتفظ به لتسجيل الدخول)</p>
              <p dir="ltr" className="font-mono-num text-2xl font-bold text-violet-300 tracking-wider">
                {submittedResult.student_code}
              </p>
            </div>
            <button
              type="button"
              onClick={onBackToLogin}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-violet-600 py-3 text-sm font-bold text-white hover:bg-violet-500 transition-colors"
            >
              <ArrowRight className="w-4 h-4" />
              <span>الانتقال إلى صفحة تسجيل الدخول</span>
            </button>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="w-full max-w-2xl rounded-2xl border border-slate-800/90 bg-[#111831] p-5 sm:p-7 space-y-5"
          >
            <div className="border-b border-slate-800 pb-4 space-y-1">
              <div className="flex items-center gap-2 text-violet-400 text-xs font-bold">
                <ClipboardCheck className="w-4 h-4" />
                <span>نموذج تسجيل طالب جديد · {centerName}</span>
              </div>
              <h1 className="font-display text-xl sm:text-2xl font-bold text-white">
                التسجيل في {centerName}
              </h1>
              <p className="text-xs text-slate-400 leading-relaxed">
                أدخل بياناتك بدقة لإنشاء حساب طالب مرتبط مباشرة بهذه المؤسسة. سيقوم مسؤول المركز بمراجعة الطلب وتفعيل الحساب وتسكينك في المجموعة المناسبة.
              </p>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200 leading-relaxed">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  الاسم الكامل للطالب (ثلاثي أو رباعي) *
                </label>
                <input
                  type="text"
                  required
                  minLength={4}
                  maxLength={140}
                  placeholder="مثال: أحمد محمد محمود علي"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  رقم هاتف الطالب *
                </label>
                <input
                  type="tel"
                  required
                  dir="ltr"
                  placeholder="010xxxxxxxx"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  رقم هاتف ولي الأمر *
                </label>
                <input
                  type="tel"
                  required
                  dir="ltr"
                  placeholder="010xxxxxxxx"
                  value={parentPhone}
                  onChange={(e) => setParentPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  المرحلة الدراسية *
                </label>
                <select
                  required
                  value={stage}
                  onChange={(e) => setStage(e.target.value)}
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
                  الصف الدراسي *
                </label>
                <select
                  required
                  value={grade}
                  onChange={(e) => setGrade(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                >
                  {availableGrades.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  اسم المدرسة (اختياري)
                </label>
                <input
                  type="text"
                  maxLength={140}
                  value={schoolName}
                  onChange={(e) => setSchoolName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  العنوان (اختياري)
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  كلمة مرور حساب الطالب (6 أحرف+) *
                </label>
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    required
                    minLength={6}
                    maxLength={128}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 pl-10 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((v) => !v)}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    aria-label="إظهار أو إخفاء كلمة المرور"
                  >
                    {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  تأكيد كلمة المرور *
                </label>
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  minLength={6}
                  maxLength={128}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  صورة الطالب (اختياري لبطاقة الـ QR)
                </label>
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/50 cursor-pointer">
                    <Camera className="w-4 h-4 text-violet-400" />
                    <span>{photoData ? 'تغيير الصورة' : 'رفع صورة شخصية'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={handlePhotoChange}
                      className="hidden"
                    />
                  </label>
                  {photoData && (
                    <div className="flex items-center gap-2">
                      <img
                        src={photoData}
                        alt="معاينة الصورة"
                        className="w-10 h-10 rounded-lg object-cover border border-slate-700"
                      />
                      <button
                        type="button"
                        onClick={() => setPhotoData('')}
                        className="text-xs text-rose-400 hover:text-rose-300"
                      >
                        حذف
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-slate-300 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={consentAccepted}
                onChange={(e) => setConsentAccepted(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-violet-600 shrink-0"
              />
              <span>
                أقرّ بأن جميع البيانات المدخلة صحيحة، وأوافق على مراجعة الطلب واعتماده من إدارة {centerName}.
              </span>
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-violet-600 py-3 text-sm font-bold text-white hover:bg-violet-500 disabled:opacity-60 transition-colors"
            >
              {submitting ? 'جاري إرسال طلب التسجيل...' : 'إرسال طلب التسجيل'}
            </button>
          </form>
        )}
      </main>

      <AppFooter />
    </div>
  );
};
