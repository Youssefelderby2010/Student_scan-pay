import {
  AlertCircle,
  ArrowUpLeft,
  BarChart3,
  BookOpen,
  Calendar,
  CalendarCheck,
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  GraduationCap,
  Link2,
  QrCode,
  RefreshCw,
  TrendingUp,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
} from 'lucide-react';
import React, {useEffect, useMemo, useState} from 'react';
import {apiRequest} from '../lib/api';
import type {AuthUser} from '../types';
import {
  PAYMENT_METHOD_LABELS,
  STUDENT_STATUS_META,
  SUBSCRIPTION_STATUS_META,
  formatEGP,
} from '../types';

export type NavSection =
  | 'super_admin'
  | 'dashboard'
  | 'registrations'
  | 'students'
  | 'scanner'
  | 'attendance'
  | 'teachers'
  | 'groups'
  | 'collection'
  | 'subscriptions'
  | 'payments'
  | 'reports'
  | 'tenant_subscription'
  | 'settings';

interface MonthlyTrendPoint {
  billing_month: string;
  collected: number;
  billed: number;
  remaining: number;
  tx_count: number;
}

interface SubscriptionSummaryItem {
  status: 'paid' | 'partial' | 'unpaid' | 'exempt';
  count: number;
  total_billed: number;
  total_paid: number;
  total_remaining: number;
}

interface RecentStudentItem {
  request_id?: number;
  student_id: number;
  student_code: string;
  full_name: string;
  phone: string;
  stage: string;
  grade: string;
  status: string;
  created_at: string;
  preferred_group_name: string | null;
}

interface DashboardPayload {
  kpis: {
    totalStudents: number;
    pendingRequests: number;
    approvedStudents: number;
    totalTeachers: number;
    totalGroups: number;
    todayAttendance: number;
    monthlyCollected: number;
    totalCollected?: number;
    monthlyBilled?: number;
    outstandingBalance: number;
  };
  currentMonth: string;
  today: string;
  recentRegistrations: RecentStudentItem[];
  recentStudents?: RecentStudentItem[];
  recentPayments: Array<{
    id: number;
    transaction_number: string;
    amount: number;
    payment_method: string;
    payment_date: string;
    billing_month: string;
    is_reversed?: number;
    student_name: string;
    student_code: string;
    group_name: string;
  }>;
  monthlyTrend?: MonthlyTrendPoint[];
  subscriptionSummary?: SubscriptionSummaryItem[];
}

interface Props {
  user: AuthUser;
  currencyLabel: string;
  onNavigate: (section: NavSection) => void;
  onPreviewTenantRegister: () => void;
}

function formatArabicToday(isoDate: string): string {
  const parsed = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function formatMonthShort(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('ar-EG', {month: 'short', year: '2-digit'});
}

function formatShortDate(iso: string): string {
  if (!iso) return '—';
  return iso.slice(0, 10);
}

export const DashboardModule: React.FC<Props> = ({
  user,
  currencyLabel,
  onNavigate,
  onPreviewTenantRegister,
}) => {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [copiedRegUrl, setCopiedRegUrl] = useState(false);
  const [activeTrendIdx, setActiveTrendIdx] = useState<number | null>(null);

  const tenantRegistrationUrl = `${window.location.origin}/register/${encodeURIComponent(
    user.tenant_slug
  )}`;

  const handleCopyRegistrationUrl = async () => {
    try {
      await navigator.clipboard.writeText(tenantRegistrationUrl);
      setCopiedRegUrl(true);
      setTimeout(() => setCopiedRegUrl(false), 2000);
    } catch {
      // Clipboard fallback ignored gracefully
    }
  };

  const loadData = (isManualRefresh = false) => {
    if (isManualRefresh) setRefreshing(true);
    else setLoading(true);
    setError('');
    apiRequest<DashboardPayload>('/api/dashboard')
      .then((res) => {
        setData(res);
        setActiveTrendIdx(null);
      })
      .catch(() => {
        setError('تعذر تحميل إحصائيات لوحة التحكم. يرجى المحاولة مجدداً.');
      })
      .finally(() => {
        setLoading(false);
        setRefreshing(false);
      });
  };

  useEffect(() => {
    loadData();
  }, []);

  // Merge recent self-registration requests and manually added students without duplicates
  const recentStudentActivity = useMemo(() => {
    if (!data) return [];
    const seen = new Set<number>();
    const combined: RecentStudentItem[] = [];
    for (const item of [...(data.recentRegistrations || []), ...(data.recentStudents || [])]) {
      if (!seen.has(item.student_id)) {
        seen.add(item.student_id);
        combined.push(item);
      }
    }
    return combined
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, 6);
  }, [data]);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="h-32 rounded-2xl border border-slate-800/80 bg-[#0F172E] animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-4">
          {Array.from({length: 6}).map((_, i) => (
            <div key={i} className="h-32 rounded-2xl border border-slate-800/80 bg-[#0F172E] animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          <div className="xl:col-span-7 h-72 rounded-2xl border border-slate-800/80 bg-[#0F172E] animate-pulse" />
          <div className="xl:col-span-5 h-72 rounded-2xl border border-slate-800/80 bg-[#0F172E] animate-pulse" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-2xl border border-rose-500/30 bg-[#0F172E] p-8 text-center space-y-4">
        <AlertCircle className="w-8 h-8 text-rose-400 mx-auto" />
        <p className="text-sm font-semibold text-white">{error || 'تعذر تحميل البيانات.'}</p>
        <button
          type="button"
          onClick={() => loadData(true)}
          className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-violet-500 transition-colors"
        >
          <RefreshCw className="w-4 h-4" />
          <span>إعادة المحاولة</span>
        </button>
      </div>
    );
  }

  const {kpis} = data;
  const totalCollected = kpis.totalCollected ?? kpis.monthlyCollected;
  const monthlyBilled = kpis.monthlyBilled ?? 0;
  const monthlyTrend = data.monthlyTrend || [];
  const subscriptionSummary = data.subscriptionSummary || [];

  const totalFinancialScope = totalCollected + kpis.outstandingBalance;
  const collectionRate =
    monthlyBilled > 0
      ? Math.min(100, Math.round((kpis.monthlyCollected / monthlyBilled) * 100))
      : totalFinancialScope > 0
        ? Math.min(100, Math.round((totalCollected / totalFinancialScope) * 100))
        : 0;

  const statCards = [
    {
      id: 'total-students',
      label: 'إجمالي الطلاب',
      value: kpis.totalStudents.toLocaleString('en-US'),
      sub:
        kpis.pendingRequests > 0
          ? `طلبات معلقة للمراجعة: ${kpis.pendingRequests}`
          : 'لا توجد طلبات معلقة',
      icon: Users,
      iconBg: 'bg-violet-500/15 text-violet-300 border-violet-500/25',
      valueColor: 'text-white',
      onClick: () =>
        user.role === 'attendance_operator' ? onNavigate('attendance') : onNavigate('students'),
    },
    {
      id: 'active-students',
      label: 'الطلاب النشطون',
      value: kpis.approvedStudents.toLocaleString('en-US'),
      sub: `حضور اليوم (${data.today}): ${kpis.todayAttendance}`,
      icon: UserCheck,
      iconBg: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25',
      valueColor: 'text-white',
      onClick: () =>
        user.role === 'attendance_operator' ? onNavigate('attendance') : onNavigate('students'),
    },
    {
      id: 'total-teachers',
      label: 'إجمالي المدرسين',
      value: kpis.totalTeachers.toLocaleString('en-US'),
      sub: 'الكادر التعليمي النشط',
      icon: GraduationCap,
      iconBg: 'bg-sky-500/15 text-sky-300 border-sky-500/25',
      valueColor: 'text-white',
      onClick: () =>
        user.role === 'admin' || user.role === 'accountant' ? onNavigate('teachers') : undefined,
    },
    {
      id: 'total-groups',
      label: 'إجمالي المجموعات',
      value: kpis.totalGroups.toLocaleString('en-US'),
      sub: 'مجموعات دراسية مفعلة',
      icon: BookOpen,
      iconBg: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/25',
      valueColor: 'text-white',
      onClick: () =>
        user.role !== 'attendance_operator' ? onNavigate('groups') : onNavigate('scanner'),
    },
    {
      id: 'total-collections',
      label: 'إجمالي التحصيلات',
      value: formatEGP(totalCollected, currencyLabel),
      sub: `تحصيل شهر ${data.currentMonth}: ${formatEGP(kpis.monthlyCollected, currencyLabel)}`,
      icon: Wallet,
      iconBg: 'bg-violet-500/15 text-sky-300 border-sky-500/25',
      valueColor: 'text-sky-200',
      onClick: () => (user.role !== 'attendance_operator' ? onNavigate('payments') : undefined),
    },
    {
      id: 'outstanding-balance',
      label: 'المبالغ المتبقية',
      value: formatEGP(kpis.outstandingBalance, currencyLabel),
      sub:
        kpis.outstandingBalance > 0
          ? 'اشتراكات غير مسددة أو جزئية'
          : 'جميع الاشتراكات مسددة بالكامل',
      icon: AlertCircle,
      iconBg:
        kpis.outstandingBalance > 0
          ? 'bg-rose-500/15 text-rose-300 border-rose-500/25'
          : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25',
      valueColor: kpis.outstandingBalance > 0 ? 'text-rose-300' : 'text-emerald-300',
      onClick: () => (user.role !== 'attendance_operator' ? onNavigate('subscriptions') : undefined),
    },
  ];

  const allQuickActions: Array<{
    id: string;
    label: string;
    hint: string;
    icon: React.FC<{className?: string}>;
    accentClass: string;
    roles: AuthUser['role'][];
    onClick: () => void;
  }> = [
    {
      id: 'new-student',
      label: 'إضافة طالب جديد',
      hint: 'إضافة وإدارة الطلاب',
      icon: UserPlus,
      accentClass: 'bg-violet-500/15 text-violet-300 border-violet-500/25',
      roles: ['admin', 'teacher', 'accountant'],
      onClick: () => onNavigate('students'),
    },
    {
      id: 'add-teacher',
      label: 'إضافة مدرس',
      hint: 'إدارة المعلمين',
      icon: GraduationCap,
      accentClass: 'bg-sky-500/15 text-sky-300 border-sky-500/25',
      roles: ['admin', 'accountant'],
      onClick: () => onNavigate('teachers'),
    },
    {
      id: 'create-group',
      label: 'إنشاء مجموعة',
      hint: 'المواعيد والرسوم',
      icon: BookOpen,
      accentClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/25',
      roles: ['admin', 'teacher', 'accountant'],
      onClick: () => onNavigate('groups'),
    },
    {
      id: 'record-payment',
      label: user.role === 'teacher' ? 'سجل المدفوعات' : 'تحصيل الاشتراكات',
      hint: user.role === 'teacher' ? 'عرض المدفوعات' : 'مسح QR وتسجيل دفعة',
      icon: CreditCard,
      accentClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25',
      roles: ['admin', 'accountant', 'teacher'],
      onClick: () => onNavigate(user.role === 'teacher' ? 'payments' : 'collection'),
    },
    {
      id: 'record-attendance',
      label: 'تسجيل حضور وغياب',
      hint: 'مسح QR أو يدوي',
      icon: QrCode,
      accentClass: 'bg-purple-500/15 text-purple-300 border-purple-500/25',
      roles: ['admin', 'teacher', 'attendance_operator'],
      onClick: () => onNavigate('scanner'),
    },
    {
      id: 'view-reports',
      label: 'عرض التقارير',
      hint: 'تقارير مالية وPDF',
      icon: BarChart3,
      accentClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/25',
      roles: ['admin', 'accountant', 'teacher'],
      onClick: () => onNavigate('reports'),
    },
  ];

  const quickActions = allQuickActions.filter((a) => a.roles.includes(user.role));

  // Chart calculations (100% real data from D1/SQLite)
  const maxTrendValue = Math.max(
    1,
    ...monthlyTrend.map((m) => Math.max(m.collected, m.billed))
  );
  const selectedTrend =
    activeTrendIdx !== null && monthlyTrend[activeTrendIdx]
      ? monthlyTrend[activeTrendIdx]
      : monthlyTrend[monthlyTrend.length - 1] || null;

  const totalSubRecords = subscriptionSummary.reduce((acc, s) => acc + s.count, 0);
  const statusOrder: Array<'paid' | 'partial' | 'unpaid' | 'exempt'> = [
    'paid',
    'partial',
    'unpaid',
    'exempt',
  ];
  const statusBarColor: Record<string, string> = {
    paid: 'bg-emerald-400',
    partial: 'bg-amber-400',
    unpaid: 'bg-rose-400',
    exempt: 'bg-sky-400',
  };

  // Ring geometry
  const ringRadius = 46;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - collectionRate / 100);

  return (
    <div className="space-y-6">
      {/* 1. Welcome Hero Strip + Today's Date + Public Registration Link */}
      <section className="rounded-2xl border border-slate-800/90 bg-gradient-to-l from-[#141B3A] via-[#0F1730] to-[#0B1226] p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
              مرحباً، {user.full_name}
            </h2>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:text-sm text-slate-300">
              <span className="inline-flex items-center gap-1.5 text-sky-300 font-medium">
                <Calendar className="w-3.5 h-3.5 shrink-0" />
                <span>{formatArabicToday(data.today)}</span>
              </span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span>
                الشهر المالي:{' '}
                <strong className="font-mono-num text-white">{data.currentMonth}</strong>
              </span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 text-emerald-300">
                <CalendarCheck className="w-3.5 h-3.5 shrink-0" />
                <span>
                  حضور اليوم: <strong className="font-mono-num">{kpis.todayAttendance}</strong>
                </span>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => loadData(true)}
              disabled={refreshing}
              className="min-h-[42px] inline-flex items-center gap-2 rounded-xl border border-slate-700/80 bg-[#0B1124]/80 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-sky-400/50 hover:text-white transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-sky-400 ${refreshing ? 'animate-spin' : ''}`} />
              <span>تحديث البيانات</span>
            </button>
          </div>
        </div>

        {user.role === 'admin' && kpis.pendingRequests > 0 && (
          <div className="mt-4 pt-3.5 border-t border-slate-800/70 flex flex-wrap items-center justify-between gap-3 text-xs">
            <p className="text-amber-200">
              يوجد{' '}
              <strong className="font-mono-num text-amber-300">{kpis.pendingRequests}</strong>{' '}
              طلب تسجيل جديد بانتظار المراجعة والاعتماد.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('registrations')}
              className="inline-flex items-center gap-1 font-bold text-sky-300 hover:text-sky-200 whitespace-nowrap"
            >
              <span>مراجعة الطلبات الآن</span>
              <ArrowUpLeft className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* Tenant-Scoped Student Registration Link Card (Admin Only — Read-Only Tenant Identity) */}
      {user.role === 'admin' && user.tenant_slug && (
        <section className="rounded-2xl border border-violet-500/30 bg-[#0F172E] p-4 sm:p-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="min-w-0 space-y-1.5 flex-1">
              <div className="flex items-center gap-2 text-violet-300">
                <Link2 className="w-4 h-4 shrink-0" />
                <h3 className="font-display text-sm sm:text-base font-bold text-white">
                  رابط تسجيل الطلاب
                </h3>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                هذا الرابط مخصص لمؤسستك فقط ({user.tenant_name}). أي طالب يسجل من خلاله يُربط تلقائياً بمؤسستك ويصل طلبه لقائمة الاعتماد.
              </p>
              <div
                dir="ltr"
                className="rounded-xl border border-slate-800 bg-[#080E20] px-3.5 py-2.5 font-mono-num text-xs text-sky-300 break-all text-left select-all"
              >
                {tenantRegistrationUrl}
              </div>
            </div>
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleCopyRegistrationUrl}
                className="min-h-[42px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[#0B1124] px-4 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/60 hover:text-white transition-colors whitespace-nowrap"
              >
                {copiedRegUrl ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-violet-400" />
                )}
                <span>{copiedRegUrl ? 'تم نسخ الرابط' : 'نسخ الرابط'}</span>
              </button>
              <button
                type="button"
                onClick={onPreviewTenantRegister}
                className="min-h-[42px] inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-violet-600 to-indigo-600 px-4 py-2 text-xs font-bold text-white hover:from-violet-500 hover:to-indigo-500 transition-all whitespace-nowrap shadow-sm shadow-violet-950/60"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>معاينة صفحة التسجيل</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 2. Primary KPI Stat Cards (2 Columns on Mobile, 3 Columns on Desktop) */}
      <section aria-label="الإحصائيات الرئيسية">
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-4">
          {statCards.map((card) => {
            const Icon = card.icon;
            const clickable = Boolean(card.onClick);
            return (
              <button
                key={card.id}
                type="button"
                disabled={!clickable}
                onClick={card.onClick}
                className={`text-right rounded-2xl border border-slate-800/80 bg-[#0F172E] p-4 sm:p-5 flex flex-col justify-between gap-3 transition-all duration-150 min-h-[124px] ${
                  clickable
                    ? 'hover:border-violet-500/45 hover:bg-[#121C38]'
                    : 'cursor-default'
                }`}
              >
                <div className="flex items-start justify-between gap-2 w-full">
                  <span className="text-xs sm:text-[13px] font-semibold text-slate-400 leading-snug">
                    {card.label}
                  </span>
                  <div
                    className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${card.iconBg}`}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                </div>

                <div
                  className={`font-mono-num text-xl sm:text-2xl lg:text-[26px] font-bold tracking-tight leading-tight break-words ${card.valueColor}`}
                >
                  {card.value}
                </div>

                <div className="text-[11px] sm:text-xs text-slate-400 truncate w-full">
                  {card.sub}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Quick Actions (العمليات السريعة) */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0F172E] p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2 mb-4">
          <div>
            <h3 className="font-display text-base font-bold text-white">العمليات السريعة</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              وصول مباشر لأكثر المهام اليومية استخداماً في النظام
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {quickActions.map((action) => {
            const Icon = action.icon;
            return (
              <button
                key={action.id}
                type="button"
                onClick={action.onClick}
                className="group text-right rounded-xl border border-slate-800/90 bg-[#0B1124] hover:border-violet-500/50 hover:bg-[#121B36] p-3.5 min-h-[86px] flex flex-col justify-between gap-2.5 transition-all duration-150"
              >
                <div
                  className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 transition-transform duration-150 group-hover:scale-105 ${action.accentClass}`}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs sm:text-[13px] font-bold text-white leading-snug truncate">
                    {action.label}
                  </p>
                  <p className="text-[11px] text-slate-400 truncate mt-0.5">{action.hint}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4. Revenue & Collections Analytics Charts (Real Data Only) */}
      {user.role !== 'attendance_operator' && (
        <section className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Monthly Revenue Bar Chart */}
          <div className="xl:col-span-7 rounded-2xl border border-slate-800/80 bg-[#0F172E] p-5 flex flex-col justify-between gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-sky-400 shrink-0" />
                  <h3 className="font-display text-base font-bold text-white">
                    مؤشر الإيرادات والتحصيلات الشهرية
                  </h3>
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  مقارنة حقيقية بين المبالغ المحصلة والمستحقة خلال آخر 6 أشهر
                </p>
              </div>
              <div className="flex items-center gap-4 text-[11px] text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-gradient-to-t from-violet-600 to-sky-400 inline-block" />
                  <span>المحصّل</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-slate-700 inline-block" />
                  <span>المفوتر</span>
                </span>
              </div>
            </div>

            {monthlyTrend.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center py-10 text-center gap-3 border-t border-slate-800/70">
                <BarChart3 className="w-9 h-9 text-slate-600" />
                <div className="space-y-1 max-w-sm">
                  <p className="text-sm font-semibold text-slate-200">
                    لا توجد بيانات مالية مسجلة للرسم البياني بعد
                  </p>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    بمجرد توليد الاشتراكات الشهرية أو تسجيل أول دفعة، سيظهر هنا الرسم البياني الفعلي للإيرادات تلقائياً.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('payments')}
                  className="min-h-[40px] inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-500 transition-colors"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>تسجيل أول دفعة</span>
                </button>
              </div>
            ) : (
              <>
                {selectedTrend && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-y border-slate-800/70 py-2.5 text-slate-300">
                    <span>
                      الشهر:{' '}
                      <strong className="font-mono-num text-white">
                        {selectedTrend.billing_month}
                      </strong>
                    </span>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span>
                        المحصّل:{' '}
                        <strong className="font-mono-num text-sky-300">
                          {formatEGP(selectedTrend.collected, currencyLabel)}
                        </strong>
                      </span>
                      <span>
                        المفوتر:{' '}
                        <strong className="font-mono-num text-slate-200">
                          {formatEGP(selectedTrend.billed, currencyLabel)}
                        </strong>
                      </span>
                      <span>
                        العمليات:{' '}
                        <strong className="font-mono-num text-violet-300">
                          {selectedTrend.tx_count}
                        </strong>
                      </span>
                    </div>
                  </div>
                )}

                <div className="w-full overflow-x-auto">
                  <div className="min-w-[320px] pt-2">
                    <svg
                      viewBox="0 0 540 205"
                      className="w-full h-48 sm:h-52"
                      role="img"
                      aria-label="رسم بياني للإيرادات والتحصيلات الشهرية"
                    >
                      <defs>
                        <linearGradient id="revBarGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#38BDF8" />
                          <stop offset="100%" stopColor="#7C3AED" />
                        </linearGradient>
                      </defs>

                      {/* Horizontal Guide Lines */}
                      {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                        const y = 165 - ratio * 145;
                        return (
                          <line
                            key={ratio}
                            x1="8"
                            x2="532"
                            y1={y}
                            y2={y}
                            stroke="#1E293B"
                            strokeWidth="1"
                            strokeDasharray={ratio === 0 ? undefined : '3 4'}
                          />
                        );
                      })}

                      {monthlyTrend.map((point, idx) => {
                        const count = monthlyTrend.length;
                        const slotW = 520 / count;
                        const centerX = 10 + idx * slotW + slotW / 2;
                        const barW = Math.min(26, Math.max(14, slotW * 0.26));
                        const billedH = Math.max(
                          point.billed > 0 ? 4 : 0,
                          (point.billed / maxTrendValue) * 142
                        );
                        const collectedH = Math.max(
                          point.collected > 0 ? 4 : 0,
                          (point.collected / maxTrendValue) * 142
                        );
                        const isSelected =
                          selectedTrend?.billing_month === point.billing_month;

                        return (
                          <g
                            key={point.billing_month}
                            className="cursor-pointer"
                            onClick={() => setActiveTrendIdx(idx)}
                            onMouseEnter={() => setActiveTrendIdx(idx)}
                          >
                            {isSelected && (
                              <rect
                                x={centerX - barW - 10}
                                y={12}
                                width={barW * 2 + 20}
                                height={160}
                                rx={10}
                                fill="rgba(124, 58, 237, 0.08)"
                              />
                            )}
                            {/* Billed Bar */}
                            <rect
                              x={centerX - barW - 2}
                              y={165 - billedH}
                              width={barW}
                              height={billedH}
                              rx={5}
                              fill="#334155"
                              opacity={isSelected ? 0.95 : 0.7}
                            />
                            {/* Collected Bar */}
                            <rect
                              x={centerX + 2}
                              y={165 - collectedH}
                              width={barW}
                              height={collectedH}
                              rx={5}
                              fill="url(#revBarGrad)"
                              opacity={isSelected ? 1 : 0.85}
                            />
                            {/* Month Label */}
                            <text
                              x={centerX}
                              y={190}
                              textAnchor="middle"
                              fill={isSelected ? '#E0F2FE' : '#94A3B8'}
                              fontSize="11"
                              fontWeight={isSelected ? '700' : '500'}
                            >
                              {formatMonthShort(point.billing_month)}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Collection Rate Ring + Current Month Breakdown */}
          <div className="xl:col-span-5 rounded-2xl border border-slate-800/80 bg-[#0F172E] p-5 flex flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-bold text-white">
                  مؤشر كفاءة التحصيل
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  حالة اشتراكات شهر{' '}
                  <span className="font-mono-num text-slate-300">{data.currentMonth}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="text-xs font-semibold text-sky-400 hover:text-sky-300 whitespace-nowrap"
              >
                التقرير الكامل
              </button>
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-5 py-1">
              {/* SVG Progress Donut */}
              <div className="relative w-32 h-32 shrink-0 flex items-center justify-center">
                <svg className="w-32 h-32 -rotate-90" viewBox="0 0 112 112" aria-hidden="true">
                  <defs>
                    <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#8B5CF6" />
                      <stop offset="100%" stopColor="#38BDF8" />
                    </linearGradient>
                  </defs>
                  <circle
                    cx="56"
                    cy="56"
                    r={ringRadius}
                    fill="none"
                    stroke="#1E293B"
                    strokeWidth="10"
                  />
                  <circle
                    cx="56"
                    cy="56"
                    r={ringRadius}
                    fill="none"
                    stroke="url(#ringGrad)"
                    strokeWidth="10"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                  <span className="font-mono-num text-2xl font-bold text-white">
                    {collectionRate}%
                  </span>
                  <span className="text-[10px] text-slate-400">نسبة التحصيل</span>
                </div>
              </div>

              {/* Status Breakdown List */}
              <div className="flex-1 w-full space-y-3">
                {totalSubRecords === 0 ? (
                  <div className="text-xs text-slate-400 leading-relaxed space-y-2">
                    <p>لم يتم توليد اشتراكات لشهر {data.currentMonth} حتى الآن.</p>
                    <button
                      type="button"
                      onClick={() => onNavigate('subscriptions')}
                      className="text-sky-400 hover:text-sky-300 font-semibold inline-flex items-center gap-1"
                    >
                      <span>إدارة الاشتراكات الشهرية</span>
                      <ArrowUpLeft className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  statusOrder.map((st) => {
                    const row = subscriptionSummary.find((x) => x.status === st);
                    const count = row?.count || 0;
                    const pct = totalSubRecords > 0 ? Math.round((count / totalSubRecords) * 100) : 0;
                    const meta = SUBSCRIPTION_STATUS_META[st];
                    return (
                      <div key={st} className="space-y-1">
                        <div className="flex items-center justify-between text-xs gap-2">
                          <span className={`font-semibold ${meta.textClass}`}>{meta.label}</span>
                          <span className="font-mono-num text-slate-300">
                            {count} ({pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${statusBarColor[st]}`}
                            style={{width: `${pct}%`}}
                          />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="pt-3 border-t border-slate-800/70 flex items-center justify-between gap-2 text-xs text-slate-400">
              <span>
                مفوتر الشهر:{' '}
                <strong className="font-mono-num text-slate-200">
                  {formatEGP(monthlyBilled, currencyLabel)}
                </strong>
              </span>
              <span>
                محصّل الشهر:{' '}
                <strong className="font-mono-num text-emerald-300">
                  {formatEGP(kpis.monthlyCollected, currencyLabel)}
                </strong>
              </span>
            </div>
          </div>
        </section>
      )}

      {/* 5. Recent Activity (أحدث تسجيلات الطلاب وأحدث المدفوعات) */}
      <section className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* Recent Student Registrations */}
        <div className="rounded-2xl border border-slate-800/80 bg-[#0F172E] overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-white">أحدث تسجيلات الطلاب</h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                آخر الطلاب المسجلين مع التاريخ وحالة الحساب
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                onNavigate(user.role === 'admin' && kpis.pendingRequests > 0 ? 'registrations' : 'students')
              }
              className="min-h-[36px] inline-flex items-center gap-1 text-xs font-semibold text-sky-400 hover:text-sky-300 whitespace-nowrap"
            >
              <span>عرض الكل</span>
              <ArrowUpLeft className="w-3.5 h-3.5" />
            </button>
          </div>

          {recentStudentActivity.length === 0 ? (
            <div className="p-8 text-center space-y-3 flex-1 flex flex-col items-center justify-center">
              <Users className="w-8 h-8 text-slate-600" />
              <p className="text-xs text-slate-400">لا توجد تسجيلات طلاب حتى الآن.</p>
              {user.role === 'admin' && (
                <button
                  type="button"
                  onClick={() => onNavigate('students')}
                  className="min-h-[40px] rounded-xl border border-slate-700 bg-[#0B1124] px-4 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/50 hover:text-white transition-colors"
                >
                  إضافة أول طالب
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse min-w-[460px]">
                <thead>
                  <tr className="border-b border-slate-800/80 bg-[#0B1124]/60 text-[11px] font-semibold text-slate-400">
                    <th className="py-2.5 px-4">الطالب</th>
                    <th className="py-2.5 px-3">الصف / المجموعة</th>
                    <th className="py-2.5 px-3">التاريخ</th>
                    <th className="py-2.5 px-4 text-left">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-xs">
                  {recentStudentActivity.map((r) => {
                    const stMeta = STUDENT_STATUS_META[r.status] || STUDENT_STATUS_META.pending;
                    return (
                      <tr key={r.student_id} className="hover:bg-slate-800/30 transition-colors">
                        <td className="py-3 px-4">
                          <p className="font-semibold text-white truncate max-w-[170px]">
                            {r.full_name}
                          </p>
                          <p className="font-mono-num text-[11px] text-violet-300 mt-0.5">
                            {r.student_code}
                          </p>
                        </td>
                        <td className="py-3 px-3 text-slate-300">
                          <p className="truncate max-w-[150px]">{r.grade}</p>
                          {r.preferred_group_name && (
                            <p className="text-[11px] text-slate-400 truncate max-w-[150px]">
                              {r.preferred_group_name}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono-num text-slate-400 whitespace-nowrap">
                          {formatShortDate(r.created_at)}
                        </td>
                        <td className="py-3 px-4 text-left whitespace-nowrap">
                          <span className={`font-semibold ${stMeta.textClass}`}>{stMeta.label}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Recent Payments */}
        <div className="rounded-2xl border border-slate-800/80 bg-[#0F172E] overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-white">أحدث المدفوعات</h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                آخر المعاملات المالية المسجلة مع المبلغ والتاريخ
              </p>
            </div>
            {user.role !== 'attendance_operator' && (
              <button
                type="button"
                onClick={() => onNavigate('payments')}
                className="min-h-[36px] inline-flex items-center gap-1 text-xs font-semibold text-sky-400 hover:text-sky-300 whitespace-nowrap"
              >
                <span>إدارة المدفوعات</span>
                <ArrowUpLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {data.recentPayments.length === 0 ? (
            <div className="p-8 text-center space-y-3 flex-1 flex flex-col items-center justify-center">
              <CreditCard className="w-8 h-8 text-slate-600" />
              <p className="text-xs text-slate-400">لا توجد مدفوعات مسجلة حتى الآن.</p>
              {user.role !== 'attendance_operator' && (
                <button
                  type="button"
                  onClick={() => onNavigate('payments')}
                  className="min-h-[40px] rounded-xl border border-slate-700 bg-[#0B1124] px-4 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/50 hover:text-white transition-colors"
                >
                  تسجيل أول دفعة
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse min-w-[480px]">
                <thead>
                  <tr className="border-b border-slate-800/80 bg-[#0B1124]/60 text-[11px] font-semibold text-slate-400">
                    <th className="py-2.5 px-4">الطالب</th>
                    <th className="py-2.5 px-3">المجموعة / الطريقة</th>
                    <th className="py-2.5 px-3">التاريخ</th>
                    <th className="py-2.5 px-4 text-left">المبلغ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-xs">
                  {data.recentPayments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-800/30 transition-colors">
                      <td className="py-3 px-4">
                        <p className="font-semibold text-white truncate max-w-[160px]">
                          {p.student_name}
                        </p>
                        <p className="font-mono-num text-[11px] text-slate-400 mt-0.5">
                          {p.student_code} · {p.transaction_number}
                        </p>
                      </td>
                      <td className="py-3 px-3 text-slate-300">
                        <p className="truncate max-w-[150px]">{p.group_name}</p>
                        <p className="text-[11px] text-slate-400">
                          {PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}
                        </p>
                      </td>
                      <td className="py-3 px-3 font-mono-num text-slate-400 whitespace-nowrap">
                        {p.payment_date}
                      </td>
                      <td className="py-3 px-4 text-left whitespace-nowrap">
                        <p
                          className={`font-mono-num font-bold ${
                            p.is_reversed ? 'line-through text-rose-400' : 'text-emerald-400'
                          }`}
                        >
                          {formatEGP(p.amount, currencyLabel)}
                        </p>
                        <p
                          className={`text-[10px] mt-0.5 ${
                            p.is_reversed ? 'text-rose-300' : 'text-slate-400'
                          }`}
                        >
                          {p.is_reversed ? 'معكوسة' : 'مؤكدة'}
                        </p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
