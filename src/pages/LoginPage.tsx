import {ArrowLeft, Eye, EyeOff, Lock, QrCode, ShieldCheck, User, UserPlus} from 'lucide-react';
import React, {useState} from 'react';
import {PWAInstallButton} from '../components/PWAInstallButton';
import {ApiError, apiRequest, setAuthToken} from '../lib/api';
import type {AuthUser} from '../types';

interface Props {
  needsInitialSetup: boolean;
  centerName: string;
  registrationOpen: boolean;
  onAuthSuccess: (user: AuthUser) => void;
  onGoRegister: () => void;
}

export const LoginPage: React.FC<Props> = ({
  needsInitialSetup,
  centerName,
  registrationOpen,
  onAuthSuccess,
  onGoRegister,
}) => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);

  // First-run admin setup fields
  const [adminFullName, setAdminFullName] = useState('');
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminPhone, setAdminPhone] = useState('');
  const [setupCenterName, setSetupCenterName] = useState(centerName || 'Student Scan & Pay');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiRequest<{token: string; user: AuthUser}>('/api/auth/login', {
        method: 'POST',
        body: {identifier, password},
        skipAuth: true,
      });
      setAuthToken(res.token);
      onAuthSuccess(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تسجيل الدخول.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleInitialSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (adminPassword !== adminConfirmPassword) {
      setError('كلمتا المرور غير متطابقتين.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{token: string; user: AuthUser}>('/api/auth/setup-admin', {
        method: 'POST',
        body: {
          full_name: adminFullName,
          username: adminUsername,
          phone: adminPhone,
          center_name: setupCenterName,
          password: adminPassword,
        },
        skipAuth: true,
      });
      setAuthToken(res.token);
      onAuthSuccess(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إتمام الإعداد الأولي.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070B19] text-[#F1F5F9] flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-slate-800/80 bg-[#0B1124]/90 px-4 sm:px-8 py-4">
        <div className="mx-auto max-w-6xl flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-violet-600/20 border border-violet-500/40 flex items-center justify-center">
              <QrCode className="w-5 h-5 text-violet-400" />
            </div>
            <span className="font-display text-lg font-bold text-white whitespace-nowrap">
              {centerName}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <PWAInstallButton compact />
            {registrationOpen && !needsInitialSetup && (
              <button
                type="button"
                onClick={onGoRegister}
                className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 transition-colors whitespace-nowrap"
              >
                <UserPlus className="w-4 h-4" />
                <span>تسجيل طالب جديد</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          {/* Right Identity Panel */}
          <section className="lg:col-span-6 rounded-2xl border border-slate-800/90 bg-[#0D142B] p-8 flex flex-col justify-between">
            <div>
              <p className="text-xs font-semibold text-violet-400 mb-3">
                نظام إدارة تعليمية مجاني ومفتوح المصدر · الجنيه المصري (EGP)
              </p>
              <h1 className="font-display text-3xl sm:text-4xl font-bold text-white leading-tight">
                إدارة الطلاب، حضور الـ QR، والاشتراكات الشهرية بدقة عالية
              </h1>
              <p className="mt-4 text-sm sm:text-base text-slate-300 leading-relaxed">
                منصة عربية متكاملة للمراكز التعليمية والمعلمين: تسجيل ذاتي للطلاب مع اعتماد الإدارة، توليد رقم تعريفي دائم وبطاقة QR لكل طالب، مسح الحضور بالكاميرا، ومتابعة المدفوعات الجزئية والتقارير المالية.
              </p>

              <div className="mt-8 space-y-4 border-t border-slate-800 pt-6">
                <div className="flex items-start gap-3">
                  <span className="font-mono-num text-xs font-semibold text-violet-400 mt-0.5">01</span>
                  <div>
                    <h2 className="text-sm font-bold text-white">تسجيل ذاتي واعتماد إداري دون SMS مدفوع</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      يمنح النظام رقماً دائماً مثل ST-000001 ويُفعّل الحساب فور مراجعة الإدارة.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <span className="font-mono-num text-xs font-semibold text-violet-400 mt-0.5">02</span>
                  <div>
                    <h2 className="text-sm font-bold text-white">حضور بالـ QR ومنع التكرار تلقائياً</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      مسح فوري بكاميرا الهاتف مع إظهار حالة الاشتراك الشهري للمجموعة.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <span className="font-mono-num text-xs font-semibold text-violet-400 mt-0.5">03</span>
                  <div>
                    <h2 className="text-sm font-bold text-white">اشتراكات شهرية وإيصالات PDF وتصدير Excel</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      دعم السداد الكامل والجزئي والإعفاءات وعكس القيود دون حذف السجل المالي.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {registrationOpen && !needsInitialSetup && (
              <div className="mt-8 pt-6 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-400">
                  هل أنت طالب جديد وترغب في الانضمام لمجموعة؟
                </div>
                <button
                  type="button"
                  onClick={onGoRegister}
                  className="inline-flex items-center gap-2 text-sm font-bold text-violet-400 hover:text-violet-300 transition-colors"
                >
                  <span>افتح نموذج التسجيل الذاتي</span>
                  <ArrowLeft className="w-4 h-4" />
                </button>
              </div>
            )}
          </section>

          {/* Left Auth / Setup Form */}
          <section className="lg:col-span-6 rounded-2xl border border-slate-800/90 bg-[#111831] p-8 flex flex-col justify-center">
            {needsInitialSetup ? (
              <form onSubmit={handleInitialSetup} className="space-y-4">
                <div className="flex items-center gap-2.5 text-violet-400 mb-1">
                  <ShieldCheck className="w-5 h-5" />
                  <span className="text-xs font-bold">التهيئة الأولى للنظام</span>
                </div>
                <h2 className="font-display text-2xl font-bold text-white">
                  إنشاء حساب مدير النظام
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  لا توجد كلمات مرور افتراضية ثابتة. قم بإنشاء حساب المدير الأول الآن، وسيُغلق هذا النموذج تلقائياً بعد الإنشاء.
                </p>

                {error && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
                    {error}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">اسم المركز / المنصة</label>
                    <input
                      type="text"
                      required
                      value={setupCenterName}
                      onChange={(e) => setSetupCenterName(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">الاسم الكامل للمدير</label>
                    <input
                      type="text"
                      required
                      placeholder="مثال: أ. محمد محمود"
                      value={adminFullName}
                      onChange={(e) => setAdminFullName(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">اسم المستخدم (إنجليزي)</label>
                    <input
                      type="text"
                      required
                      dir="ltr"
                      value={adminUsername}
                      onChange={(e) => setAdminUsername(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">رقم الهاتف (اختياري)</label>
                    <input
                      type="tel"
                      dir="ltr"
                      placeholder="010xxxxxxxx"
                      value={adminPhone}
                      onChange={(e) => setAdminPhone(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">كلمة المرور</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">تأكيد كلمة المرور</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={adminConfirmPassword}
                      onChange={(e) => setAdminConfirmPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-violet-600 py-3 text-sm font-bold text-white hover:bg-violet-500 disabled:opacity-60 transition-colors"
                >
                  {submitting ? 'جاري تهيئة النظام...' : 'إنشاء حساب المدير والبدء'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleLogin} className="space-y-5">
                <div>
                  <h2 className="font-display text-2xl font-bold text-white">تسجيل الدخول</h2>
                  <p className="text-xs text-slate-400 mt-1">
                    للإدارة والمعلمين والمحاسبين ومسؤولي الحضور والطلاب المعتمدين.
                  </p>
                </div>

                {error && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200 leading-relaxed">
                    {error}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    اسم المستخدم أو كود الطالب (ST-000001) أو رقم الهاتف
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      required
                      dir="ltr"
                      placeholder="admin أو ST-000001 أو 010..."
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] pr-10 pl-3.5 py-3 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">كلمة المرور</label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type={showPass ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] pr-10 pl-10 py-3 text-sm text-white focus:border-violet-500 focus:outline-none"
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

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-violet-600 py-3 text-sm font-bold text-white hover:bg-violet-500 disabled:opacity-60 transition-colors"
                >
                  {submitting ? 'جاري التحقق...' : 'دخول إلى الحساب'}
                </button>

                <div className="pt-4 border-t border-slate-800 text-xs text-slate-400 leading-relaxed">
                  حسابات الطلاب تُفعّل تلقائياً فور موافقة الإدارة على طلب التسجيل. يمكنك تسجيل الدخول بكود الطالب الدائم أو رقم هاتفك المسجل.
                </div>
              </form>
            )}
          </section>
        </div>
      </main>
    </div>
  );
};
