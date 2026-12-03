import {Download, Share, WifiOff, X} from 'lucide-react';
import React, {useState} from 'react';
import {useOnlineStatus, usePWAInstall} from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC<{compact?: boolean}> = ({compact = false}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex items-center gap-2 rounded-lg border border-violet-500/40 bg-violet-600/20 px-3 py-2 text-xs font-semibold text-violet-200 hover:bg-violet-600/35 transition-colors whitespace-nowrap shrink-0"
      >
        <Download className="w-4 h-4" />
        <span>{compact ? 'تثبيت' : 'تثبيت التطبيق'}</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className="inline-flex items-center gap-2 rounded-lg border border-slate-700/80 bg-[#111831] px-3 py-2 text-xs font-medium text-slate-200 hover:border-violet-500/50 hover:text-white transition-colors whitespace-nowrap shrink-0"
      >
        <Download className="w-4 h-4 text-violet-400" />
        <span>{compact ? 'تثبيت PWA' : 'تثبيت على الهاتف'}</span>
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-xl border border-slate-700/70 bg-[#0F172A] p-6 text-right shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-base font-bold text-white">تثبيت تطبيق Student Scan & Pay</h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-sm text-slate-300 leading-relaxed">
              {isIOS ? (
                <>
                  <p>لتثبيت التطبيق على آيفون أو آيباد (متصفح Safari):</p>
                  <ol className="list-decimal pr-5 space-y-2 text-slate-200">
                    <li>
                      اضغط على زر المشاركة <Share className="inline w-4 h-4 text-violet-400 mx-1" /> في أسفل المتصفح.
                    </li>
                    <li>مرّر للأسفل واختر «إضافة إلى الشاشة الرئيسية» (Add to Home Screen).</li>
                    <li>اضغط «إضافة» ليظهر التطبيق كأيقونة مستقلة.</li>
                  </ol>
                </>
              ) : (
                <>
                  <p>لتثبيت التطبيق على أندرويد أو سطح المكتب (Chrome / Edge):</p>
                  <ol className="list-decimal pr-5 space-y-2 text-slate-200">
                    <li>افتح قائمة المتصفح (النقاط الثلاث أعلى الشاشة).</li>
                    <li>اختر «تثبيت التطبيق» (Install App) أو «إضافة إلى الشاشة الرئيسية».</li>
                    <li>يتطلب مسح الكاميرا وتشغيل التثبيت فتح الرابط عبر HTTPS.</li>
                  </ol>
                </>
              )}
              <p className="text-xs text-amber-300/90 pt-2 border-t border-slate-800">
                ملاحظة مهمة: تسجيل الحضور والمعاملات المالية يتطلب اتصالاً بالإنترنت لضمان حفظها مباشرة في قاعدة البيانات وعدم حدوث تعارض.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full rounded-lg bg-violet-600 py-2.5 text-sm font-semibold text-white hover:bg-violet-500 transition-colors"
            >
              حسناً
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 right-4 sm:right-auto z-50 flex items-center gap-2.5 rounded-lg border border-amber-500/40 bg-amber-950/95 px-4 py-2.5 text-xs font-medium text-amber-100 shadow-lg">
      <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />
      <span>لا يوجد اتصال بالإنترنت — لا يمكن حفظ المعاملات المالية أو الحضور حتى عودة الاتصال.</span>
    </div>
  );
};
