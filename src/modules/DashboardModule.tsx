import {
  AlertCircle,
  BookOpen,
  CalendarCheck,
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  GraduationCap,
  QrCode,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {apiRequest} from '../lib/api';
import type {AuthUser} from '../types';
import {PAYMENT_METHOD_LABELS, STUDENT_STATUS_META, formatEGP} from '../types';

export type NavSection =
  | 'dashboard'
  | 'registrations'
  | 'students'
  | 'scanner'
  | 'attendance'
  | 'teachers'
  | 'groups'
  | 'subscriptions'
  | 'payments'
  | 'reports'
  | 'settings';

interface DashboardPayload {
  kpis: {
    totalStudents: number;
    pendingRequests: number;
    approvedStudents: number;
    totalTeachers: number;
    totalGroups: number;
    todayAttendance: number;
    monthlyCollected: number;
    outstandingBalance: number;
  };
  currentMonth: string;
  today: string;
  recentRegistrations: Array<{
    request_id: number;
    status: string;
    created_at: string;
    student_id: number;
    student_code: string;
    full_name: string;
    phone: string;
    stage: string;
    grade: string;
    preferred_group_name: string | null;
  }>;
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
}

interface Props {
  user: AuthUser;
  currencyLabel: string;
  onNavigate: (section: NavSection) => void;
  onOpenPublicRegister: () => void;
}

export const DashboardModule: React.FC<Props> = ({
  user,
  currencyLabel,
  onNavigate,
  onOpenPublicRegister,
}) => {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  const registrationUrl = `${window.location.origin}/register`;

  const loadData = () => {
    setLoading(true);
    apiRequest<DashboardPayload>('/api/dashboard')
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(registrationUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored gracefully
    }
  };

  if (loading || !data) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {Array.from({length: 8}).map((_, i) => (
          <div key={i} className="h-28 rounded-xl border border-slate-800 bg-[#111831] animate-pulse" />
        ))}
      </div>
    );
  }

  const {kpis} = data;

  const statItems = [
    {
      label: 'إجمالي الطلاب',
      value: kpis.totalStudents.toLocaleString('en-US'),
      sub: `معتمدون: ${kpis.approvedStudents}`,
      icon: Users,
      accent: 'text-violet-400',
      onClick: () => onNavigate('students'),
    },
    {
      label: 'طلبات تسجيل معلقة',
      value: kpis.pendingRequests.toLocaleString('en-US'),
      sub: kpis.pendingRequests > 0 ? 'بانتظار مراجعة الإدارة' : 'لا توجد طلبات معلقة',
      icon: UserPlus,
      accent: kpis.pendingRequests > 0 ? 'text-amber-400' : 'text-slate-400',
      onClick: () => (user.role === 'admin' ? onNavigate('registrations') : undefined),
    },
    {
      label: 'الطلاب المعتمدون',
      value: kpis.approvedStudents.toLocaleString('en-US'),
      sub: 'حسابات مفعلة ورموز QR',
      icon: UserCheck,
      accent: 'text-emerald-400',
      onClick: () => onNavigate('students'),
    },
    {
      label: 'المعلمون النشطون',
      value: kpis.totalTeachers.toLocaleString('en-US'),
      sub: `المجموعات: ${kpis.totalGroups}`,
      icon: GraduationCap,
      accent: 'text-sky-400',
      onClick: () => onNavigate('teachers'),
    },
    {
      label: 'إجمالي المجموعات',
      value: kpis.totalGroups.toLocaleString('en-US'),
      sub: 'مجموعات دراسية نشطة',
      icon: BookOpen,
      accent: 'text-indigo-400',
      onClick: () => onNavigate('groups'),
    },
    {
      label: 'حضور اليوم',
      value: kpis.todayAttendance.toLocaleString('en-US'),
      sub: data.today,
      icon: CalendarCheck,
      accent: 'text-emerald-400',
      onClick: () => onNavigate('attendance'),
    },
    {
      label: `تحصيل شهر ${data.currentMonth}`,
      value: formatEGP(kpis.monthlyCollected, currencyLabel),
      sub: 'مدفوعات مؤكدة غير معكوسة',
      icon: CreditCard,
      accent: 'text-violet-300',
      onClick: () => (user.role !== 'attendance_operator' ? onNavigate('payments') : undefined),
    },
    {
      label: 'الأرصدة المتبقية',
      value: formatEGP(kpis.outstandingBalance, currencyLabel),
      sub: 'اشتراكات غير مدفوعة / جزئية',
      icon: AlertCircle,
      accent: kpis.outstandingBalance > 0 ? 'text-rose-400' : 'text-emerald-400',
      onClick: () => (user.role !== 'attendance_operator' ? onNavigate('subscriptions') : undefined),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Shareable Public Registration Link & Quick Actions */}
      {user.role === 'admin' && (
        <div className="rounded-xl border border-slate-800 bg-[#111831] p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-white">رابط التسجيل الذاتي للطلاب</h2>
            <p className="text-xs text-slate-400 mt-1">
              شارك هذا الرابط مع الطلاب أو أولياء الأمور لتسجيل بياناتهم والحصول على رقم تعريفي دائم بانتظار موافقتك.
            </p>
            <p dir="ltr" className="mt-2 font-mono-num text-xs text-violet-300 truncate text-right">
              {registrationUrl}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/60 hover:text-white transition-colors"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4 text-violet-400" />}
              <span>{copied ? 'تم نسخ الرابط' : 'نسخ رابط التسجيل'}</span>
            </button>
            <button
              type="button"
              onClick={onOpenPublicRegister}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/60 hover:text-white transition-colors"
            >
              <ExternalLink className="w-4 h-4 text-slate-400" />
              <span>معاينة الاستمارة</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('scanner')}
              className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-500 transition-colors"
            >
              <QrCode className="w-4 h-4" />
              <span>فتح ماسح الـ QR</span>
            </button>
          </div>
        </div>
      )}

      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {statItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.label}
              type="button"
              onClick={item.onClick}
              className="text-right rounded-xl border border-slate-800/90 bg-[#111831] p-5 hover:border-violet-500/40 transition-colors flex flex-col justify-between gap-3"
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="text-xs font-medium text-slate-400">{item.label}</span>
                <Icon className={`w-4 h-4 ${item.accent} shrink-0`} />
              </div>
              <div className="font-mono-num text-2xl font-bold text-white tracking-tight">{item.value}</div>
              <div className="text-[11px] text-slate-500">{item.sub}</div>
            </button>
          );
        })}
      </div>

      {/* Recent Registrations & Recent Payments */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {user.role === 'admin' && (
          <section className="rounded-xl border border-slate-800 bg-[#111831] p-5">
            <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-800">
              <h3 className="font-display text-base font-bold text-white">أحدث طلبات التسجيل</h3>
              <button
                type="button"
                onClick={() => onNavigate('registrations')}
                className="text-xs font-semibold text-violet-400 hover:text-violet-300"
              >
                عرض الكل
              </button>
            </div>
            {data.recentRegistrations.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">لا توجد طلبات تسجيل حديثة.</p>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {data.recentRegistrations.map((r) => {
                  const stMeta = STUDENT_STATUS_META[r.status] || STUDENT_STATUS_META.pending;
                  return (
                    <div key={r.request_id} className="py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-white truncate">{r.full_name}</p>
                        <p className="text-xs text-slate-400 mt-0.5 truncate">
                          <span className="font-mono-num text-violet-300">{r.student_code}</span> · {r.grade}
                          {r.preferred_group_name ? ` · ${r.preferred_group_name}` : ''}
                        </p>
                      </div>
                      <span className={`text-xs font-semibold whitespace-nowrap ${stMeta.textClass}`}>
                        {stMeta.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <section
          className={`rounded-xl border border-slate-800 bg-[#111831] p-5 ${
            user.role !== 'admin' ? 'lg:col-span-2' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-800">
            <h3 className="font-display text-base font-bold text-white">أحدث المدفوعات المسجلة</h3>
            {user.role !== 'attendance_operator' && (
              <button
                type="button"
                onClick={() => onNavigate('payments')}
                className="text-xs font-semibold text-violet-400 hover:text-violet-300"
              >
                إدارة المدفوعات
              </button>
            )}
          </div>
          {data.recentPayments.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">لا توجد مدفوعات مسجلة حتى الآن.</p>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {data.recentPayments.map((p) => (
                <div key={p.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white truncate">
                      {p.student_name}{' '}
                      <span className="font-mono-num text-xs text-slate-400">({p.student_code})</span>
                    </p>
                    <p className="text-xs text-slate-400 mt-0.5 truncate">
                      {p.group_name} · {PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method} ·{' '}
                      <span className="font-mono-num">{p.payment_date}</span>
                    </p>
                  </div>
                  <div className="text-left shrink-0">
                    <p
                      className={`font-mono-num text-sm font-bold ${
                        p.is_reversed ? 'line-through text-rose-400' : 'text-emerald-400'
                      }`}
                    >
                      {formatEGP(p.amount, currencyLabel)}
                    </p>
                    <p className="font-mono-num text-[11px] text-slate-500">{p.transaction_number}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
