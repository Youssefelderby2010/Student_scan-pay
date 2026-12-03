import {Check, CheckCircle2, FileText, Printer, Share2, X} from 'lucide-react';
import React, {useState} from 'react';
import {exportReceiptPdf} from '../lib/exportUtils';
import type {PaymentRecord} from '../types';
import {PAYMENT_METHOD_LABELS, formatEGP, formatTimeArabic} from '../types';

interface Props {
  payment: PaymentRecord;
  centerName: string;
  currencyLabel: string;
  receiptFooter: string;
  onClose: () => void;
}

export const PaymentReceiptModal: React.FC<Props> = ({
  payment,
  centerName,
  currencyLabel,
  receiptFooter,
  onClose,
}) => {
  const [exportingPdf, setExportingPdf] = useState(false);
  const [shareFeedback, setShareFeedback] = useState('');

  const buildShareText = () => {
    const lines = [
      `${centerName} — إيصال سداد اشتراك شهري`,
      `رقم الإيصال: ${payment.transaction_number}`,
      `اسم الطالب: ${payment.student_name} (${payment.student_code})`,
      `المجموعة: ${payment.group_name}`,
      `المدرس: ${payment.teacher_name}`,
      `شهر الاشتراك: ${payment.billing_month}`,
      `المبلغ المدفوع: ${formatEGP(payment.amount, currencyLabel)}`,
    ];
    if (payment.fee_final_amount !== undefined) {
      lines.push(`إجمالي الاشتراك: ${formatEGP(payment.fee_final_amount, currencyLabel)}`);
    }
    if (payment.fee_paid_amount !== undefined) {
      lines.push(`إجمالي المدفوع للشهر: ${formatEGP(payment.fee_paid_amount, currencyLabel)}`);
    }
    if (payment.fee_remaining_amount !== undefined) {
      lines.push(`المتبقي: ${formatEGP(payment.fee_remaining_amount, currencyLabel)}`);
    }
    lines.push(
      `طريقة الدفع: ${PAYMENT_METHOD_LABELS[payment.payment_method] || payment.payment_method}`,
      `تاريخ العملية: ${payment.payment_date}`
    );
    if (receiptFooter) lines.push(receiptFooter);
    return lines.join('\n');
  };

  const handleDownloadPdf = async () => {
    setExportingPdf(true);
    try {
      await exportReceiptPdf(payment, centerName, receiptFooter, currencyLabel);
    } finally {
      setExportingPdf(false);
    }
  };

  const handleShare = async () => {
    const text = buildShareText();
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: `إيصال سداد ${payment.transaction_number}`,
          text,
        });
        setShareFeedback('تمت مشاركة الإيصال بنجاح');
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setShareFeedback('تم نسخ نص الإيصال للمشاركة');
      } else {
        setShareFeedback('متصفحك لا يدعم المشاركة المباشرة، يمكنك الطباعة أو تحميل PDF');
      }
      setTimeout(() => setShareFeedback(''), 3000);
    } catch {
      // User dismissed native share sheet or clipboard unavailable
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto print:static print:bg-white print:p-0">
      <div className="w-full max-w-md rounded-2xl border border-slate-700/90 bg-[#0F172E] shadow-2xl overflow-hidden my-auto print:max-w-none print:rounded-none print:border print:border-slate-300 print:bg-white print:text-slate-900">
        {/* Header */}
        <div className="relative bg-gradient-to-l from-violet-950/90 via-[#161B3A] to-[#0E1630] px-5 py-5 text-center border-b border-violet-500/30 print:bg-slate-900 print:text-white">
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق الإيصال"
            className="no-print absolute left-3 top-3 min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800/70 hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
          <div className="no-print mx-auto mb-2 w-10 h-10 rounded-full bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center">
            <CheckCircle2 className="w-5 h-5 text-emerald-400" />
          </div>
          <h3 className="font-display text-lg font-bold text-white">{centerName}</h3>
          <p className="text-xs text-sky-200/90 mt-0.5">إيصال تحصيل اشتراك شهري</p>
        </div>

        {/* Receipt Body */}
        <div className="p-5 sm:p-6 space-y-3 text-xs">
          {/* Receipt Number & Status Banner */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0B1124] px-3.5 py-2.5 print:bg-slate-50 print:border-slate-200">
            <div>
              <span className="text-[11px] text-slate-400 print:text-slate-600 block">رقم الإيصال</span>
              <span className="font-mono-num text-sm font-bold text-violet-300 print:text-slate-900">
                {payment.transaction_number}
              </span>
            </div>
            <div className="text-left">
              <span className="text-[11px] text-slate-400 print:text-slate-600 block">تاريخ العملية</span>
              <span className="font-mono-num font-semibold text-white print:text-slate-900">
                {payment.payment_date}
              </span>
            </div>
          </div>

          {payment.is_reversed === 1 && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/35 px-3 py-2 text-center font-bold text-rose-300 print:bg-rose-50 print:text-rose-700">
              عملية معكوسة {payment.reversal_number ? `(${payment.reversal_number})` : ''}
            </div>
          )}

          {/* Student & Group Metadata */}
          <div className="space-y-2.5 pt-1">
            <div className="flex justify-between gap-3">
              <span className="text-slate-400 print:text-slate-600">اسم الطالب</span>
              <span className="font-bold text-white text-left print:text-slate-900">{payment.student_name}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-400 print:text-slate-600">كود الطالب</span>
              <span className="font-mono-num font-semibold text-sky-300 print:text-slate-900">
                {payment.student_code}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-400 print:text-slate-600">المجموعة</span>
              <span className="font-medium text-white text-left print:text-slate-900">{payment.group_name}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-400 print:text-slate-600">المدرس</span>
              <span className="text-slate-200 text-left print:text-slate-900">{payment.teacher_name}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-400 print:text-slate-600">شهر الاشتراك</span>
              <span className="font-mono-num font-semibold text-white print:text-slate-900">
                {payment.billing_month}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-400 print:text-slate-600">طريقة الدفع</span>
              <span className="text-white print:text-slate-900">
                {PAYMENT_METHOD_LABELS[payment.payment_method] || payment.payment_method}
              </span>
            </div>
            {payment.recorded_by_name && (
              <div className="flex justify-between gap-3">
                <span className="text-slate-400 print:text-slate-600">المحصّل</span>
                <span className="text-slate-200 print:text-slate-900">{payment.recorded_by_name}</span>
              </div>
            )}
            {payment.created_at && (
              <div className="flex justify-between gap-3">
                <span className="text-slate-400 print:text-slate-600">وقت التسجيل</span>
                <span className="font-mono-num text-slate-300 print:text-slate-700">
                  {formatTimeArabic(payment.created_at)}
                </span>
              </div>
            )}
          </div>

          {/* Financial Breakdown Box */}
          <div className="rounded-xl border border-slate-800 bg-[#0B1124] p-3.5 space-y-2 print:bg-slate-50 print:border-slate-200">
            <div className="flex justify-between items-center pb-2 border-b border-slate-800/80 print:border-slate-200">
              <span className="font-bold text-slate-200 text-sm print:text-slate-900">المبلغ المدفوع</span>
              <span className="font-mono-num text-base font-bold text-emerald-400 print:text-slate-900">
                {formatEGP(payment.amount, currencyLabel)}
              </span>
            </div>
            {payment.fee_final_amount !== undefined && (
              <div className="flex justify-between">
                <span className="text-slate-400 print:text-slate-600">إجمالي الاشتراك</span>
                <span className="font-mono-num font-semibold text-white print:text-slate-900">
                  {formatEGP(payment.fee_final_amount, currencyLabel)}
                </span>
              </div>
            )}
            {payment.fee_paid_amount !== undefined && (
              <div className="flex justify-between">
                <span className="text-slate-400 print:text-slate-600">إجمالي المدفوع للشهر</span>
                <span className="font-mono-num font-semibold text-sky-300 print:text-slate-900">
                  {formatEGP(payment.fee_paid_amount, currencyLabel)}
                </span>
              </div>
            )}
            {payment.fee_remaining_amount !== undefined && (
              <div className="flex justify-between">
                <span className="text-slate-400 print:text-slate-600">المتبقي</span>
                <span
                  className={`font-mono-num font-bold print:text-slate-900 ${
                    payment.fee_remaining_amount > 0 ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {formatEGP(payment.fee_remaining_amount, currencyLabel)}
                </span>
              </div>
            )}
          </div>

          {payment.notes && (
            <div className="rounded-lg border border-slate-800/80 bg-[#0B1124]/60 px-3 py-2 text-[11px] text-slate-300 print:border-slate-200 print:text-slate-700">
              <span className="text-slate-500">ملاحظات: </span>
              {payment.notes}
            </div>
          )}

          <p className="pt-2 border-t border-slate-800 text-center text-[11px] text-slate-400 print:border-slate-200 print:text-slate-600">
            {receiptFooter}
          </p>

          {shareFeedback && (
            <div className="no-print rounded-lg border border-emerald-500/35 bg-emerald-950/35 px-3 py-2 text-center text-[11px] font-semibold text-emerald-300 flex items-center justify-center gap-1.5">
              <Check className="w-3.5 h-3.5" />
              <span>{shareFeedback}</span>
            </div>
          )}

          {/* Action Buttons */}
          <div className="no-print pt-2 grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-l from-violet-600 to-indigo-600 px-3 py-2 text-xs font-bold text-white hover:from-violet-500 hover:to-indigo-500 transition-all"
            >
              <Printer className="w-4 h-4 shrink-0" />
              <span>طباعة</span>
            </button>
            <button
              type="button"
              disabled={exportingPdf}
              onClick={handleDownloadPdf}
              className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-violet-500/40 bg-violet-950/35 px-3 py-2 text-xs font-semibold text-violet-200 hover:bg-violet-900/50 disabled:opacity-50 transition-colors"
            >
              <FileText className="w-4 h-4 shrink-0" />
              <span>{exportingPdf ? '...' : 'PDF'}</span>
            </button>
            <button
              type="button"
              onClick={handleShare}
              className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-500/35 bg-sky-950/30 px-3 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-900/45 transition-colors"
            >
              <Share2 className="w-4 h-4 shrink-0" />
              <span>مشاركة</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="no-print w-full min-h-[40px] rounded-xl border border-slate-800 bg-[#0B1124] py-2 text-xs font-semibold text-slate-300 hover:text-white hover:border-slate-700 transition-colors"
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
};
