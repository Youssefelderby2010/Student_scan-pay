import {Download, Printer, X} from 'lucide-react';
import React, {useEffect, useState} from 'react';
import {downloadStudentQrPng, generateQrDataUrl} from '../lib/qr';
import type {StudentRecord} from '../types';

interface Props {
  students: StudentRecord[];
  centerName: string;
  onClose: () => void;
}

export const QrCardPrintModal: React.FC<Props> = ({students, centerName, onClose}) => {
  const [qrMap, setQrMap] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    Promise.all(
      students.map(async (s) => {
        const url = await generateQrDataUrl(s.qr_token, 220);
        return [s.id, url] as const;
      })
    ).then((entries) => {
      if (!mounted) return;
      const map: Record<number, string> = {};
      entries.forEach(([id, url]) => {
        map[id] = url;
      });
      setQrMap(map);
      setLoading(false);
    });
    return () => {
      mounted = false;
    };
  }, [students]);

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/80 p-4 sm:p-6 print:static print:bg-white print:p-0">
      <div className="mx-auto max-w-5xl rounded-xl border border-slate-700/70 bg-[#0B1124] shadow-2xl print:max-w-none print:border-0 print:bg-white print:shadow-none">
        {/* Modal Header (hidden in print) */}
        <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="text-lg font-bold text-white">
              {students.length === 1 ? 'بطاقة تعريف الطالب (QR Card)' : `طباعة جماعية لبطاقات الطلاب (${students.length} بطاقة)`}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              يحتوي رمز الـ QR على المعرف الأمني المشفر فقط دون أي بيانات شخصية أو مالية.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {students.length === 1 && (
              <button
                type="button"
                onClick={() =>
                  downloadStudentQrPng(
                    students[0].qr_token,
                    students[0].student_code,
                    students[0].full_name,
                    centerName
                  )
                }
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#111831] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-violet-500/60 hover:text-white transition-colors"
              >
                <Download className="w-4 h-4 text-violet-400" />
                <span>تحميل PNG</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 transition-colors"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة البطاقات</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white"
              aria-label="إغلاق"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Printable Grid */}
        <div className="p-6 print:p-0">
          {loading ? (
            <div className="py-16 text-center text-sm text-slate-400">جاري توليد رموز الـ QR محلياً...</div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 print:grid-cols-2 print:gap-4">
              {students.map((s) => (
                <div
                  key={s.id}
                  className="print-break-inside-avoid rounded-xl border border-slate-700/80 bg-[#111831] overflow-hidden print:border-slate-300 print:bg-white print:text-slate-900"
                >
                  <div className="bg-[#1B1740] px-4 py-3 border-b border-violet-500/30 flex items-center justify-between print:bg-slate-900 print:text-white">
                    <span className="text-xs font-bold text-violet-200 truncate">{centerName}</span>
                    <span className="font-mono-num text-xs font-semibold text-white">{s.student_code}</span>
                  </div>
                  <div className="p-4 flex flex-col items-center text-center">
                    <div className="flex items-center gap-3 w-full mb-3 text-right">
                      {s.photo_data ? (
                        <img
                          src={s.photo_data}
                          alt={s.full_name}
                          referrerPolicy="no-referrer"
                          className="w-12 h-12 rounded-lg object-cover border border-slate-700 shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-lg bg-violet-950/70 border border-violet-500/30 flex items-center justify-center text-base font-bold text-violet-300 shrink-0 print:bg-slate-100 print:text-slate-800">
                          {s.full_name.slice(0, 1)}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-white truncate print:text-slate-900">{s.full_name}</p>
                        <p className="text-xs text-slate-400 truncate print:text-slate-600">
                          {s.stage} · {s.grade}
                        </p>
                      </div>
                    </div>

                    <div className="rounded-lg bg-white p-2.5 border border-slate-200">
                      {qrMap[s.id] ? (
                        <img
                          src={qrMap[s.id]}
                          alt={`QR ${s.student_code}`}
                          className="w-40 h-40 block"
                        />
                      ) : null}
                    </div>

                    <p className="mt-3 font-mono-num text-base font-bold tracking-wider text-violet-300 print:text-slate-900">
                      {s.student_code}
                    </p>
                    {s.groups && s.groups.length > 0 && (
                      <p className="mt-1 text-[11px] text-slate-400 truncate max-w-full print:text-slate-600">
                        {s.groups.map((g) => g.group_name).join(' · ')}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
