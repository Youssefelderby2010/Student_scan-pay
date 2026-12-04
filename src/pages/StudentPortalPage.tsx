import {CalendarCheck, CreditCard, Download, LogOut, Printer, QrCode, Users} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {AppFooter} from '../components/AppFooter';
import {PWAInstallButton} from '../components/PWAInstallButton';
import {QrCardPrintModal} from '../components/QrCardPrintModal';
import {apiRequest} from '../lib/api';
import {downloadStudentQrPng, generateQrDataUrl} from '../lib/qr';
import type {
  AttendanceRecord,
  MonthlyFeeRecord,
  PaymentRecord,
  StudentGroupLink,
  StudentRecord,
} from '../types';
import {
  PAYMENT_METHOD_LABELS,
  SUBSCRIPTION_STATUS_META,
  formatEGP,
  formatTimeArabic,
} from '../types';

interface Props {
  centerName: string;
  currencyLabel: string;
  onLogout: () => void;
}

interface StudentPortalPayload {
  student: StudentRecord;
  groups: StudentGroupLink[];
  attendance: AttendanceRecord[];
  subscriptions: MonthlyFeeRecord[];
  payments: PaymentRecord[];
  totals: {
    total_paid: number;
    outstanding_balance: number;
  };
}

export const StudentPortalPage: React.FC<Props> = ({centerName, currencyLabel, onLogout}) => {
  const [data, setData] = useState<StudentPortalPayload | null>(null);
  const [qrUrl, setQrUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCardModal, setShowCardModal] = useState(false);

  useEffect(() => {
    apiRequest<StudentPortalPayload>('/api/student/me')
      .then(async (res) => {
        setData(res);
        const url = await generateQrDataUrl(res.student.qr_token, 260);
        setQrUrl(url);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات الطالب.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#070B19] flex items-center justify-center text-sm text-slate-400">
        جاري تحميل حساب الطالب...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-[#070B19] flex flex-col items-center justify-center p-6 text-center gap-4">
        <p className="text-rose-400 text-sm">{error || 'تعذر العثور على ملف الطالب.'}</p>
        <button
          type="button"
          onClick={onLogout}
          className="rounded-lg bg-violet-600 px-5 py-2 text-sm font-semibold text-white"
        >
          العودة لتسجيل الدخول
        </button>
      </div>
    );
  }

  const {student, groups, attendance, subscriptions, payments, totals} = data;
  const latestSub = subscriptions[0];
  const latestSubMeta = latestSub
    ? SUBSCRIPTION_STATUS_META[latestSub.status] || SUBSCRIPTION_STATUS_META.unbilled
    : SUBSCRIPTION_STATUS_META.unbilled;

  return (
    <div className="min-h-screen bg-[#070B19] text-[#F1F5F9] flex flex-col">
      {/* Header */}
      <header className="no-print sticky top-0 z-30 border-b border-slate-800 bg-[#0B1124]/95 backdrop-blur-sm px-3.5 sm:px-8 py-3">
        <div className="mx-auto max-w-6xl flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-violet-600/20 border border-violet-500/40 flex items-center justify-center shrink-0">
              <QrCode className="w-4 h-4 sm:w-5 sm:h-5 text-violet-400" />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-sm sm:text-base font-bold text-white truncate">
                {centerName}
              </h1>
              <p className="text-[11px] sm:text-xs text-slate-400 truncate">حساب الطالب الشخصي</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111831] px-3 py-2 text-xs font-semibold text-slate-200 hover:border-rose-500/50 hover:text-rose-300 transition-colors"
            >
              <LogOut className="w-4 h-4" />
              <span>خروج</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full mx-auto max-w-6xl px-3.5 sm:px-8 py-5 sm:py-7 space-y-5 sm:space-y-7">
        {/* Identity & QR Top Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Student Profile & KPIs */}
          <div className="lg:col-span-8 rounded-2xl border border-slate-800 bg-[#111831] p-6 flex flex-col justify-between gap-6">
            <div className="flex flex-wrap items-center gap-4">
              {student.photo_data ? (
                <img
                  src={student.photo_data}
                  alt={student.full_name}
                  referrerPolicy="no-referrer"
                  className="w-16 h-16 rounded-xl object-cover border border-violet-500/40"
                />
              ) : (
                <div className="w-16 h-16 rounded-xl bg-violet-950/70 border border-violet-500/40 flex items-center justify-center text-2xl font-bold text-violet-300">
                  {student.full_name.slice(0, 1)}
                </div>
              )}
              <div>
                <h2 className="font-display text-xl sm:text-2xl font-bold text-white">{student.full_name}</h2>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span className="font-mono-num font-bold text-violet-300">{student.student_code}</span>
                  <span>·</span>
                  <span>{student.stage}</span>
                  <span>·</span>
                  <span>{student.grade}</span>
                  {student.school_name && (
                    <>
                      <span>·</span>
                      <span>{student.school_name}</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-t border-slate-800 pt-5">
              <div>
                <p className="text-xs text-slate-400">حالة الاشتراك الحالي</p>
                <p className={`mt-1 text-sm font-bold ${latestSubMeta.textClass}`}>{latestSubMeta.label}</p>
              </div>
              <div>
                <p className="text-xs text-slate-400">إجمالي المدفوعات</p>
                <p className="mt-1 font-mono-num text-base font-bold text-emerald-400">
                  {formatEGP(totals.total_paid, currencyLabel)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-400">الرصيد المتبقي</p>
                <p className={`mt-1 font-mono-num text-base font-bold ${totals.outstanding_balance > 0 ? 'text-rose-400' : 'text-slate-200'}`}>
                  {formatEGP(totals.outstanding_balance, currencyLabel)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-400">مرات الحضور</p>
                <p className="mt-1 font-mono-num text-base font-bold text-white">{attendance.length}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-300 border-t border-slate-800 pt-4">
              <div>
                <span className="text-slate-500">هاتف الطالب: </span>
                <span className="font-mono-num">{student.phone}</span>
              </div>
              <div>
                <span className="text-slate-500">هاتف ولي الأمر: </span>
                <span className="font-mono-num">{student.parent_phone}</span>
              </div>
            </div>
          </div>

          {/* QR Code Card */}
          <div className="lg:col-span-4 rounded-2xl border border-slate-800 bg-[#111831] p-6 flex flex-col items-center justify-between text-center">
            <div>
              <h3 className="font-display text-base font-bold text-white">رمز الحضور الشخصي (QR)</h3>
              <p className="text-xs text-slate-400 mt-0.5">أظهره عند الدخول لتسجيل حضورك</p>
            </div>

            <div className="my-4 rounded-xl bg-white p-3">
              {qrUrl && <img src={qrUrl} alt={`QR ${student.student_code}`} className="w-44 h-44 block" />}
            </div>

            <div className="w-full grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => downloadStudentQrPng(student.qr_token, student.student_code, student.full_name, centerName)}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/60 hover:text-white"
              >
                <Download className="w-3.5 h-3.5 text-violet-400" />
                <span>تحميل QR</span>
              </button>
              <button
                type="button"
                onClick={() => setShowCardModal(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-500"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>بطاقة الطالب</span>
              </button>
            </div>
          </div>
        </div>

        {/* Assigned Teachers & Groups */}
        <section className="rounded-2xl border border-slate-800 bg-[#111831] p-6">
          <div className="flex items-center gap-2 mb-4">
            <Users className="w-5 h-5 text-violet-400" />
            <h3 className="font-display text-lg font-bold text-white">المجموعات والمعلمون المسجل بها</h3>
          </div>
          {groups.length === 0 ? (
            <p className="text-sm text-slate-400">لم يتم تسكينك في مجموعات بعد.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {groups.map((g) => (
                <div key={g.group_id} className="rounded-xl border border-slate-800 bg-[#0B1124] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="font-bold text-white text-sm">{g.group_name}</h4>
                    <span className="font-mono-num text-xs font-semibold text-violet-300">
                      {formatEGP(g.custom_monthly_fee ?? g.monthly_fee, currencyLabel)} / شهر
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1.5">
                    المعلم: <span className="text-slate-200">{g.teacher_name}</span>
                    {g.subject ? ` · ${g.subject}` : ''}
                  </p>
                  {g.days_of_week && (
                    <p className="text-xs text-slate-400 mt-1">
                      المواعيد: {g.days_of_week} · {g.start_time} – {g.end_time}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Subscriptions & Payments */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-2xl border border-slate-800 bg-[#111831] p-6">
            <div className="flex items-center gap-2 mb-4">
              <CreditCard className="w-5 h-5 text-violet-400" />
              <h3 className="font-display text-lg font-bold text-white">الاشتراكات الشهرية</h3>
            </div>
            {subscriptions.length === 0 ? (
              <p className="text-sm text-slate-400">لا توجد اشتراكات شهرية مسجلة حتى الآن.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="py-2.5 px-2">الشهر</th>
                      <th className="py-2.5 px-2">المجموعة</th>
                      <th className="py-2.5 px-2">المطلوب</th>
                      <th className="py-2.5 px-2">المدفوع</th>
                      <th className="py-2.5 px-2">المتبقي</th>
                      <th className="py-2.5 px-2">الحالة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {subscriptions.map((sub) => {
                      const meta = SUBSCRIPTION_STATUS_META[sub.status] || SUBSCRIPTION_STATUS_META.unbilled;
                      return (
                        <tr key={sub.id}>
                          <td className="py-3 px-2 font-mono-num text-white">{sub.billing_month}</td>
                          <td className="py-3 px-2 text-slate-300">{sub.group_name}</td>
                          <td className="py-3 px-2 font-mono-num text-slate-200">{formatEGP(sub.final_amount, currencyLabel)}</td>
                          <td className="py-3 px-2 font-mono-num text-emerald-400">{formatEGP(sub.paid_amount, currencyLabel)}</td>
                          <td className="py-3 px-2 font-mono-num text-rose-400">{formatEGP(sub.remaining_amount, currencyLabel)}</td>
                          <td className={`py-3 px-2 font-semibold ${meta.textClass}`}>{meta.label}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-slate-800 bg-[#111831] p-6">
            <div className="flex items-center gap-2 mb-4">
              <CalendarCheck className="w-5 h-5 text-violet-400" />
              <h3 className="font-display text-lg font-bold text-white">سجل الحضور</h3>
            </div>
            {attendance.length === 0 ? (
              <p className="text-sm text-slate-400">لا يوجد سجل حضور حتى الآن.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="py-2.5 px-2">التاريخ</th>
                      <th className="py-2.5 px-2">المجموعة</th>
                      <th className="py-2.5 px-2">المعلم</th>
                      <th className="py-2.5 px-2">وقت التسجيل</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {attendance.map((att) => (
                      <tr key={att.id}>
                        <td className="py-3 px-2 font-mono-num text-white">{att.session_date}</td>
                        <td className="py-3 px-2 text-slate-200">{att.group_name}</td>
                        <td className="py-3 px-2 text-slate-400">{att.teacher_name}</td>
                        <td className="py-3 px-2 font-mono-num text-slate-400">{formatTimeArabic(att.scanned_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        {/* Payment History */}
        <section className="rounded-2xl border border-slate-800 bg-[#111831] p-6">
          <h3 className="font-display text-lg font-bold text-white mb-4">سجل المدفوعات والإيصالات</h3>
          {payments.length === 0 ? (
            <p className="text-sm text-slate-400">لا توجد مدفوعات مسجلة حتى الآن.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="py-2.5 px-2">رقم العملية</th>
                    <th className="py-2.5 px-2">التاريخ</th>
                    <th className="py-2.5 px-2">المجموعة</th>
                    <th className="py-2.5 px-2">الشهر</th>
                    <th className="py-2.5 px-2">المبلغ</th>
                    <th className="py-2.5 px-2">الطريقة</th>
                    <th className="py-2.5 px-2">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td className="py-3 px-2 font-mono-num text-violet-300">{p.transaction_number}</td>
                      <td className="py-3 px-2 font-mono-num text-slate-300">{p.payment_date}</td>
                      <td className="py-3 px-2 text-slate-200">{p.group_name}</td>
                      <td className="py-3 px-2 font-mono-num text-slate-300">{p.billing_month}</td>
                      <td className="py-3 px-2 font-mono-num font-bold text-emerald-400">{formatEGP(p.amount, currencyLabel)}</td>
                      <td className="py-3 px-2 text-slate-400">{PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}</td>
                      <td className="py-3 px-2">
                        {p.is_reversed ? (
                          <span className="text-rose-400 font-semibold">معكوسة ({p.reversal_number})</span>
                        ) : (
                          <span className="text-emerald-400 font-semibold">مؤكدة</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      <AppFooter />

      {showCardModal && (
        <QrCardPrintModal
          students={[{...student, groups}]}
          centerName={centerName}
          onClose={() => setShowCardModal(false)}
        />
      )}
    </div>
  );
};
