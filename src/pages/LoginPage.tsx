import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  GraduationCap,
  KeyRound,
  Lock,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  User,
  UserPlus,
  Users,
} from 'lucide-react';
import React, {useState} from 'react';
import {AppFooter} from '../components/AppFooter';
import {PWAInstallButton} from '../components/PWAInstallButton';
import {ApiError, apiRequest, setAuthToken} from '../lib/api';
import type {AuthUser} from '../types';

interface Props {
  needsInitialSetup: boolean;
  centerName: string;
  registrationOpen: boolean;
  tenantSlug: string;
  onAuthSuccess: (user: AuthUser) => void;
  onGoRegister: () => void;
}

type RecoveryTab = 'student' | 'staff' | 'admin';

export const LoginPage: React.FC<Props> = ({
  needsInitialSetup,
  centerName,
  registrationOpen,
  tenantSlug,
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
  const [setupCenterName, setSetupCenterName] = useState(centerName || 'Scan & Pay');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');

  // Forgot password / recovery mode
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [recoveryTab, setRecoveryTab] = useState<RecoveryTab>('student');
  const [resetIdentifier, setResetIdentifier] = useState('');
  const [resetNote, setResetNote] = useState('');
  const [recoveryAdminUsername, setRecoveryAdminUsername] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');
  const [recoveryNewPass, setRecoveryNewPass] = useState('');
  const [recoveryConfirmPass, setRecoveryConfirmPass] = useState('');
  const [showRecoveryKey, setShowRecoveryKey] = useState(false);
  const [showRecoveryPass, setShowRecoveryPass] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const openRecoveryMode = () => {
    setError('');
    setSuccessMsg('');
    setRecoveryTab('student');
    setResetIdentifier('');
    setResetNote('');
    setRecoveryAdminUsername('');
    setRecoveryKey('');
    setRecoveryNewPass('');
    setRecoveryConfirmPass('');
    setRecoveryMode(true);
  };

  const closeRecoveryMode = (preserveSuccess = false) => {
    setError('');
    if (!preserveSuccess) setSuccessMsg('');
    setRecoveryKey('');
    setRecoveryNewPass('');
    setRecoveryConfirmPass('');
    setRecoveryMode(false);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    setSubmitting(true);
    try {
      const res = await apiRequest<{token: string; user: AuthUser}>('/api/auth/login', {
        method: 'POST',
        body: {identifier, password, tenant_slug: tenantSlug},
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
          tenant_slug: tenantSlug,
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

  const handleRequestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    setSubmitting(true);
    try {
      const res = await apiRequest<{success: boolean; message: string}>('/api/auth/request-password-reset', {
        method: 'POST',
        body: {
          account_type: recoveryTab === 'staff' ? 'staff' : 'student',
          identifier: resetIdentifier.trim(),
          note: resetNote.trim(),
          tenant_slug: tenantSlug,
        },
        skipAuth: true,
      });
      setSuccessMsg(res.message);
      setResetIdentifier('');
      setResetNote('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إرسال طلب الاستعادة.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdminRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    if (recoveryNewPass.length < 8) {
      setError('يجب أن لا تقل كلمة مرور المدير الجديدة عن 8 أحرف.');
      return;
    }
    if (recoveryNewPass !== recoveryConfirmPass) {
      setError('كلمتا المرور غير متطابقتين.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{success: boolean; message: string}>('/api/auth/admin-recovery', {
        method: 'POST',
        body: {
          username: recoveryAdminUsername.trim(),
          recovery_key: recoveryKey.trim(),
          new_password: recoveryNewPass,
          tenant_slug: tenantSlug,
        },
        skipAuth: true,
      });
      setIdentifier(recoveryAdminUsername.trim());
      setPassword('');
      setSuccessMsg(res.message);
      closeRecoveryMode(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر التحقق من بيانات الاسترداد.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070B19] text-[#F1F5F9] flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-slate-800/80 bg-[#0B1124]/90 px-3.5 sm:px-6 lg:px-8 py-2.5 sm:py-3.5">
        <div className="mx-auto max-w-6xl flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-violet-600/20 border border-violet-500/40 flex items-center justify-center shrink-0">
              <QrCode className="w-4 h-4 sm:w-5 sm:h-5 text-violet-400" />
            </div>
            <span className="font-display text-base sm:text-lg font-bold text-white whitespace-nowrap truncate">
              {centerName}
            </span>
          </div>
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <PWAInstallButton compact />
            {registrationOpen && !needsInitialSetup && (
              <button
                type="button"
                onClick={onGoRegister}
                className="inline-flex items-center gap-1.5 sm:gap-2 rounded-lg bg-violet-600 px-3 sm:px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 transition-colors whitespace-nowrap"
              >
                <UserPlus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                <span>تسجيل طالب جديد</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex items-center justify-center px-3.5 sm:px-6 py-4 sm:py-6 lg:py-8">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 lg:gap-7 items-stretch">
          {/* Right Identity Panel (Compact Mobile-First Hero) */}
          <section className="lg:col-span-6 rounded-2xl border border-slate-800/90 bg-[#0D142B] p-4 sm:p-6 lg:p-7 flex flex-col justify-between">
            <div>
              <p className="text-[11px] sm:text-xs font-semibold text-violet-400 mb-1.5 sm:mb-2">
                نظام إدارة تعليمية مجاني ومفتوح المصدر · الجنيه المصري (EGP)
              </p>
              <h1 className="font-display text-2xl sm:text-[1.75rem] lg:text-[2rem] font-bold text-white leading-snug text-balance">
                إدارة الطلاب، حضور الـ QR، والاشتراكات الشهرية بدقة عالية
              </h1>
              <p className="mt-2.5 sm:mt-3 text-[13px] sm:text-sm text-slate-300 leading-relaxed">
                منصة عربية متكاملة للمراكز التعليمية والمعلمين: تسجيل ذاتي للطلاب مع اعتماد الإدارة، توليد رقم تعريفي دائم وبطاقة QR لكل طالب، مسح الحضور بالكاميرا، ومتابعة المدفوعات الجزئية والتقارير المالية.
              </p>

              <div className="mt-4 sm:mt-5 space-y-2.5 sm:space-y-3 border-t border-slate-800 pt-3.5 sm:pt-4">
                <div className="flex items-start gap-2.5">
                  <span className="font-mono-num text-[11px] font-semibold text-violet-400 mt-0.5 shrink-0">01</span>
                  <div>
                    <h2 className="text-[13px] sm:text-sm font-bold text-white leading-snug">
                      تسجيل ذاتي واعتماد إداري دون SMS مدفوع
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5 leading-snug">
                      يمنح النظام رقماً دائماً مثل ST-000001 ويُفعّل الحساب فور مراجعة الإدارة.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <span className="font-mono-num text-[11px] font-semibold text-violet-400 mt-0.5 shrink-0">02</span>
                  <div>
                    <h2 className="text-[13px] sm:text-sm font-bold text-white leading-snug">
                      حضور بالـ QR ومنع التكرار تلقائياً
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5 leading-snug">
                      مسح فوري بكاميرا الهاتف مع إظهار حالة الاشتراك الشهري للمجموعة.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <span className="font-mono-num text-[11px] font-semibold text-violet-400 mt-0.5 shrink-0">03</span>
                  <div>
                    <h2 className="text-[13px] sm:text-sm font-bold text-white leading-snug">
                      اشتراكات شهرية وإيصالات PDF وتصدير Excel
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5 leading-snug">
                      دعم السداد الكامل والجزئي والإعفاءات وعكس القيود دون حذف السجل المالي.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {registrationOpen && !needsInitialSetup && (
              <div className="mt-4 sm:mt-6 pt-3.5 sm:pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-slate-400">
                  هل أنت طالب جديد وترغب في الانضمام لمجموعة؟
                </div>
                <button
                  type="button"
                  onClick={onGoRegister}
                  className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-violet-400 hover:text-violet-300 transition-colors whitespace-nowrap"
                >
                  <span>افتح نموذج التسجيل الذاتي</span>
                  <ArrowLeft className="w-4 h-4" />
                </button>
              </div>
            )}
          </section>

          {/* Left Auth / Setup / Recovery Form */}
          <section className="lg:col-span-6 rounded-2xl border border-slate-800/90 bg-[#111831] p-5 sm:p-6 lg:p-7 flex flex-col justify-center">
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
            ) : recoveryMode ? (
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-violet-400">
                    <KeyRound className="w-5 h-5" />
                    <h2 className="font-display text-xl font-bold text-white">استعادة كلمة المرور</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => closeRecoveryMode(false)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-violet-300 transition-colors"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>العودة لتسجيل الدخول</span>
                  </button>
                </div>

                {/* Account Type Tabs */}
                <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-800 bg-[#0B1124] p-1">
                  {[
                    {id: 'student' as const, label: 'طالب', icon: GraduationCap},
                    {id: 'staff' as const, label: 'موظف / معلم', icon: Users},
                    {id: 'admin' as const, label: 'طوارئ المدير', icon: ShieldAlert},
                  ].map((tab) => {
                    const Icon = tab.icon;
                    const active = recoveryTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setRecoveryTab(tab.id);
                          setError('');
                          setSuccessMsg('');
                        }}
                        className={`flex items-center justify-center gap-1.5 rounded-lg py-2 px-2 text-xs font-semibold transition-colors ${
                          active
                            ? 'bg-violet-600 text-white shadow-sm'
                            : 'text-slate-400 hover:text-white hover:bg-slate-800/50'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>

                {error && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200 leading-relaxed">
                    {error}
                  </div>
                )}

                {successMsg && (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-4 py-3 text-xs text-emerald-200 leading-relaxed flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{successMsg}</span>
                  </div>
                )}

                {recoveryTab === 'student' || recoveryTab === 'staff' ? (
                  <form onSubmit={handleRequestReset} className="space-y-4">
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {recoveryTab === 'student'
                        ? 'أدخل رقمك التعريفي الدائم (مثل ST-000001) أو رقم هاتفك المسجل لإرسال طلب إعادة تعيين كلمة المرور إلى إدارة المركز.'
                        : 'أدخل اسم المستخدم الخاص بك لإرسال تنبيه لإدارة المركز لإعادة تعيين كلمة المرور من لوحة التحكم.'}
                    </p>

                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        {recoveryTab === 'student'
                          ? 'كود الطالب (ST-000001) أو رقم الهاتف *'
                          : 'اسم المستخدم *'}
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          required
                          dir="ltr"
                          placeholder={recoveryTab === 'student' ? 'ST-000001' : 'username'}
                          value={resetIdentifier}
                          onChange={(e) => setResetIdentifier(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#0B1124] pr-10 pl-3.5 py-2.5 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        ملاحظة للإدارة (اختياري)
                      </label>
                      <input
                        type="text"
                        maxLength={200}
                        placeholder="مثال: رقم التواصل أو وقت الحصة"
                        value={resetNote}
                        onChange={(e) => setResetNote(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full rounded-lg bg-violet-600 py-3 text-sm font-bold text-white hover:bg-violet-500 disabled:opacity-60 transition-colors"
                    >
                      {submitting ? 'جاري إرسال الطلب...' : 'إرسال طلب إعادة التعيين للإدارة'}
                    </button>

                    <div className="pt-3 border-t border-slate-800 text-[11px] text-slate-400 leading-relaxed">
                      حرصاً على أمان حسابك، لا يتم كشف كلمة المرور القديمة أبداً؛ ستقوم إدارة المركز بتعيين كلمة مرور جديدة وتزويدك بها مباشرة.
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleAdminRecovery} className="space-y-4">
                    <div className="rounded-lg border border-violet-500/30 bg-violet-950/25 px-3.5 py-2.5 text-[11px] text-violet-200 leading-relaxed">
                      هذه الآلية مخصصة لطوارئ حساب المدير فقط وتتطلب مفتاح الاسترداد السري المضبوط في إعدادات بيئة Cloudflare (<span className="font-mono-num font-bold">ADMIN_RECOVERY_KEY</span>).
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        اسم مستخدم المدير *
                      </label>
                      <input
                        type="text"
                        required
                        dir="ltr"
                        placeholder="admin"
                        value={recoveryAdminUsername}
                        onChange={(e) => setRecoveryAdminUsername(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        مفتاح الاسترداد السري (ADMIN_RECOVERY_KEY) *
                      </label>
                      <div className="relative">
                        <KeyRound className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type={showRecoveryKey ? 'text' : 'password'}
                          required
                          dir="ltr"
                          autoComplete="off"
                          value={recoveryKey}
                          onChange={(e) => setRecoveryKey(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#0B1124] pr-10 pl-10 py-2.5 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowRecoveryKey((v) => !v)}
                          className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                          aria-label="إظهار أو إخفاء مفتاح الاسترداد"
                        >
                          {showRecoveryKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                          كلمة المرور الجديدة (8 أحرف+) *
                        </label>
                        <div className="relative">
                          <input
                            type={showRecoveryPass ? 'text' : 'password'}
                            required
                            minLength={8}
                            value={recoveryNewPass}
                            onChange={(e) => setRecoveryNewPass(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 pl-9 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowRecoveryPass((v) => !v)}
                            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                            aria-label="إظهار أو إخفاء كلمة المرور"
                          >
                            {showRecoveryPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                          تأكيد كلمة المرور الجديدة *
                        </label>
                        <input
                          type={showRecoveryPass ? 'text' : 'password'}
                          required
                          minLength={8}
                          value={recoveryConfirmPass}
                          onChange={(e) => setRecoveryConfirmPass(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full rounded-lg bg-violet-600 py-3 text-sm font-bold text-white hover:bg-violet-500 disabled:opacity-60 transition-colors"
                    >
                      {submitting ? 'جاري التحقق وإعادة التعيين...' : 'إعادة تعيين كلمة مرور المدير'}
                    </button>
                  </form>
                )}
              </div>
            ) : (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <h2 className="font-display text-xl sm:text-2xl font-bold text-white">تسجيل الدخول</h2>
                  <p className="text-xs text-slate-400 mt-1">
                    للإدارة والمعلمين والمحاسبين ومسؤولي الحضور والطلاب المعتمدين.
                  </p>
                </div>

                {error && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-2.5 text-xs text-rose-200 leading-relaxed">
                    {error}
                  </div>
                )}

                {successMsg && (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-4 py-2.5 text-xs text-emerald-200 leading-relaxed flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{successMsg}</span>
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
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] pr-10 pl-3.5 py-2.5 text-sm font-mono-num text-white text-left focus:border-violet-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label className="block text-xs font-semibold text-slate-300">كلمة المرور</label>
                    <button
                      type="button"
                      onClick={openRecoveryMode}
                      className="text-xs font-semibold text-violet-400 hover:text-violet-300 transition-colors"
                    >
                      نسيت كلمة المرور؟
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type={showPass ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1124] pr-10 pl-10 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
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
                  className="w-full rounded-lg bg-violet-600 py-2.5 sm:py-3 text-sm font-bold text-white hover:bg-violet-500 disabled:opacity-60 transition-colors"
                >
                  {submitting ? 'جاري التحقق...' : 'دخول إلى الحساب'}
                </button>

                <div className="pt-3 border-t border-slate-800 text-xs text-slate-400 leading-relaxed">
                  حسابات الطلاب تُفعّل تلقائياً فور موافقة الإدارة على طلب التسجيل. يمكنك تسجيل الدخول بكود الطالب الدائم أو رقم هاتفك المسجل.
                </div>
              </form>
            )}
          </section>
        </div>
      </main>

      <AppFooter />
    </div>
  );
};

