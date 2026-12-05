import {ArrowRight, QrCode, ShieldAlert} from 'lucide-react';
import React from 'react';
import {AppFooter} from '../components/AppFooter';

interface Props {
  onBackToLogin: () => void;
}

export const PublicRegisterPage: React.FC<Props> = ({onBackToLogin}) => {
  return (
    <div className="min-h-screen bg-[#070B19] text-[#F1F5F9] flex flex-col">
      <header className="border-b border-slate-800/80 bg-[#0B1124]/90 px-4 sm:px-6 lg:px-8 py-3">
        <div className="mx-auto max-w-4xl flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-violet-600/20 border border-violet-500/40 flex items-center justify-center shrink-0">
              <QrCode className="w-4 h-4 text-violet-400" />
            </div>
            <span className="font-display text-base font-bold text-white">Scan &amp; Pay</span>
          </div>
          <button
            type="button"
            onClick={onBackToLogin}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111831] px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-violet-500/50 hover:text-white transition-colors"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            <span>تسجيل الدخول</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#111831] p-6 sm:p-8 text-center space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-amber-950/50 border border-amber-500/40 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-7 h-7 text-amber-400" />
          </div>
          <div className="space-y-2">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-white">
              التسجيل الذاتي للطلاب غير متاح
            </h1>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
              تم إيقاف خاصية التسجيل الذاتي للطلاب نهائياً. يرجى التواصل مع إدارة المركز لتسجيل حسابك واستلام كود الطالب الدائم وبطاقة الـ QR.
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
      </main>

      <AppFooter />
    </div>
  );
};
