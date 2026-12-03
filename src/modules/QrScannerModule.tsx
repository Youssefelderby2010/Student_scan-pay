import {Html5Qrcode} from 'html5-qrcode';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  RefreshCw,
  Search,
  UserCheck,
} from 'lucide-react';
import React, {useEffect, useRef, useState} from 'react';
import {ApiError, apiRequest} from '../lib/api';
import type {GroupRecord, StudentRecord} from '../types';
import {SUBSCRIPTION_STATUS_META, formatEGP, formatTimeArabic, getTodayStr} from '../types';

interface ScanResultPayload {
  success?: boolean;
  duplicate?: boolean;
  message?: string;
  error?: string;
  scanned_at?: string;
  student?: {
    id: number;
    student_code: string;
    full_name: string;
    photo_data: string;
    stage: string;
    grade: string;
    group_name: string;
    teacher_name: string;
    subscription_status: string;
    month_remaining: number;
    total_outstanding: number;
  };
}

interface Props {
  currencyLabel: string;
}

export const QrScannerModule: React.FC<Props> = ({currencyLabel}) => {
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [sessionDate, setSessionDate] = useState(getTodayStr());

  // Camera state
  const [cameras, setCameras] = useState<Array<{id: string; label: string}>>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [cameraRunning, setCameraRunning] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScannedRef = useRef<{token: string; ts: number}>({token: '', ts: 0});
  const selectedGroupRef = useRef<string>('');
  const sessionDateRef = useRef<string>(getTodayStr());

  // Scan result & manual fallback
  const [scanResult, setScanResult] = useState<ScanResultPayload | null>(null);
  const [manualQuery, setManualQuery] = useState('');
  const [manualMatches, setManualMatches] = useState<StudentRecord[]>([]);
  const [searchingManual, setSearchingManual] = useState(false);

  useEffect(() => {
    selectedGroupRef.current = selectedGroupId;
  }, [selectedGroupId]);

  useEffect(() => {
    sessionDateRef.current = sessionDate;
  }, [sessionDate]);

  useEffect(() => {
    apiRequest<{groups: GroupRecord[]}>('/api/groups')
      .then((res) => {
        const active = res.groups.filter((g) => g.status === 'active');
        setGroups(active);
        if (active.length > 0) setSelectedGroupId(String(active[0].id));
      })
      .catch(() => {});

    return () => {
      stopCamera();
    };
  }, []);

  const submitScan = async (payload: {
    qr_token?: string;
    student_id?: number;
    student_code?: string;
    method: 'qr' | 'manual';
  }) => {
    const gid = Number(selectedGroupRef.current);
    if (!gid) {
      setScanResult({error: 'يرجى اختيار المجموعة الدراسية أولاً قبل المسح.'});
      return;
    }

    try {
      const res = await apiRequest<ScanResultPayload>('/api/attendance/scan', {
        method: 'POST',
        body: {
          ...payload,
          group_id: gid,
          session_date: sessionDateRef.current,
        },
      });
      setScanResult(res);
    } catch (err) {
      if (err instanceof ApiError && err.data) {
        setScanResult({
          error: err.message,
          duplicate: Boolean(err.data.duplicate),
          scanned_at: typeof err.data.scanned_at === 'string' ? err.data.scanned_at : undefined,
          student: err.data.student as ScanResultPayload['student'],
        });
      } else {
        setScanResult({error: err instanceof Error ? err.message : 'تعذر تسجيل الحضور.'});
      }
    }
  };

  const stopCamera = async () => {
    if (scannerRef.current) {
      try {
        if (scannerRef.current.isScanning) {
          await scannerRef.current.stop();
        }
        scannerRef.current.clear();
      } catch {
        // Ignore teardown errors
      }
      scannerRef.current = null;
    }
    setCameraRunning(false);
  };

  const startCamera = async (overrideCameraId?: string) => {
    setCameraError('');
    await stopCamera();

    try {
      const devices = await Html5Qrcode.getCameras();
      if (!devices || devices.length === 0) {
        setCameraError('لم يتم العثور على كاميرا في هذا الجهاز. يمكنك استخدام البحث اليدوي بالأسفل.');
        return;
      }
      setCameras(devices);

      // Prefer rear/back camera automatically on mobile
      const rearCam =
        devices.find((d) => /back|rear|environment|خلف/i.test(d.label)) ||
        devices[devices.length - 1];
      const chosenId = overrideCameraId || selectedCameraId || rearCam.id;
      setSelectedCameraId(chosenId);

      const html5Qr = new Html5Qrcode('qr-reader-viewport');
      scannerRef.current = html5Qr;

      await html5Qr.start(
        chosenId,
        {fps: 10, qrbox: {width: 240, height: 240}},
        (decodedText) => {
          const now = Date.now();
          if (
            decodedText === lastScannedRef.current.token &&
            now - lastScannedRef.current.ts < 3000
          ) {
            return;
          }
          lastScannedRef.current = {token: decodedText, ts: now};
          submitScan({qr_token: decodedText.trim(), method: 'qr'});
        },
        () => {
          // Ignore per-frame decode misses
        }
      );

      setCameraRunning(true);
    } catch (err) {
      setCameraError(
        'تعذر تشغيل الكاميرا. تأكد من منح المتصفح صلاحية الكاميرا وفتح الموقع عبر HTTPS، أو استخدم البحث اليدوي.'
      );
      setCameraRunning(false);
    }
  };

  const handleManualSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualQuery.trim()) return;
    setSearchingManual(true);
    try {
      const params = new URLSearchParams({
        search: manualQuery.trim(),
        status: 'approved',
      });
      if (selectedGroupId) params.set('group_id', selectedGroupId);
      const res = await apiRequest<{students: StudentRecord[]}>(`/api/students?${params.toString()}`);
      setManualMatches(res.students);
    } catch {
      setManualMatches([]);
    } finally {
      setSearchingManual(false);
    }
  };

  const subMeta = scanResult?.student
    ? SUBSCRIPTION_STATUS_META[scanResult.student.subscription_status] || SUBSCRIPTION_STATUS_META.unbilled
    : null;

  return (
    <div className="space-y-6">
      {/* Session Selector Bar */}
      <div className="rounded-xl border border-slate-800 bg-[#111831] p-5 grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1.5">المجموعة الدراسية *</label>
          <select
            value={selectedGroupId}
            onChange={(e) => setSelectedGroupId(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
          >
            <option value="">— اختر المجموعة —</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} — {g.teacher_name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1.5">تاريخ الحصة</label>
          <input
            type="date"
            value={sessionDate}
            onChange={(e) => setSessionDate(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-[#0B1124] px-3.5 py-2.5 text-sm font-mono-num text-white focus:border-violet-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1.5">الكاميرا (يفضل الخلفية)</label>
          <div className="flex items-center gap-2">
            {cameras.length > 1 && (
              <select
                value={selectedCameraId}
                onChange={(e) => {
                  setSelectedCameraId(e.target.value);
                  if (cameraRunning) startCamera(e.target.value);
                }}
                className="flex-1 rounded-lg border border-slate-700 bg-[#0B1124] px-3 py-2.5 text-xs text-white"
              >
                {cameras.map((c, idx) => (
                  <option key={c.id} value={c.id}>
                    {c.label || `كاميرا ${idx + 1}`}
                  </option>
                ))}
              </select>
            )}
            {cameraRunning ? (
              <button
                type="button"
                onClick={stopCamera}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-2.5 text-xs font-bold text-rose-200 hover:bg-rose-950/70"
              >
                <CameraOff className="w-4 h-4" />
                <span>إيقاف الكاميرا</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => startCamera()}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-violet-500"
              >
                <Camera className="w-4 h-4" />
                <span>تشغيل ماسح الكاميرا</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Scanner Viewport + Result Card */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-6 rounded-xl border border-slate-800 bg-[#111831] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-bold text-white">عدسة مسح رمز الـ QR</h3>
            {cameraRunning && (
              <button
                type="button"
                onClick={() => startCamera()}
                className="inline-flex items-center gap-1 text-xs text-violet-300 hover:text-white"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>تحديث</span>
              </button>
            )}
          </div>

          <div className="relative overflow-hidden rounded-xl border border-slate-700 bg-[#070B19] min-h-[300px] flex items-center justify-center">
            <div id="qr-reader-viewport" className="w-full" />
            {!cameraRunning && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
                <Camera className="w-10 h-10 text-violet-400 mb-3" />
                <p className="text-sm font-semibold text-white">الكاميرا متوقفة حالياً</p>
                <p className="text-xs text-slate-400 mt-1 max-w-xs">
                  اضغط على «تشغيل ماسح الكاميرا» ووجّه الكاميرا الخلفية نحو بطاقة الـ QR الخاصة بالطالب.
                </p>
              </div>
            )}
          </div>

          {cameraError && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-200">
              {cameraError}
            </div>
          )}
        </div>

        {/* Scan Result & Manual Fallback */}
        <div className="lg:col-span-6 space-y-5">
          {/* Result Card */}
          <div className="rounded-xl border border-slate-800 bg-[#111831] p-5">
            <h3 className="font-display text-base font-bold text-white mb-4">نتيجة المسح وحالة الاشتراك</h3>

            {!scanResult ? (
              <div className="py-10 text-center text-xs text-slate-500">
                في انتظار مسح بطاقة طالب أو اختياره من البحث اليدوي...
              </div>
            ) : (
              <div className="space-y-4">
                {scanResult.success ? (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-4 py-3 flex items-center gap-2.5 text-emerald-200 text-sm font-semibold">
                    <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                    <span>{scanResult.message}</span>
                  </div>
                ) : (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-3 flex items-center gap-2.5 text-rose-200 text-sm font-semibold">
                    <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />
                    <span>{scanResult.error}</span>
                  </div>
                )}

                {scanResult.student && (
                  <div className="rounded-xl border border-slate-800 bg-[#0B1124] p-4 space-y-4">
                    <div className="flex items-center gap-4">
                      {scanResult.student.photo_data ? (
                        <img
                          src={scanResult.student.photo_data}
                          alt={scanResult.student.full_name}
                          referrerPolicy="no-referrer"
                          className="w-16 h-16 rounded-xl object-cover border border-violet-500/40"
                        />
                      ) : (
                        <div className="w-16 h-16 rounded-xl bg-violet-950/70 border border-violet-500/40 flex items-center justify-center text-2xl font-bold text-violet-300">
                          {scanResult.student.full_name.slice(0, 1)}
                        </div>
                      )}
                      <div className="min-w-0">
                        <h4 className="text-lg font-bold text-white truncate">{scanResult.student.full_name}</h4>
                        <p className="font-mono-num text-sm font-bold text-violet-300">
                          {scanResult.student.student_code}
                        </p>
                        <p className="text-xs text-slate-400 mt-0.5">
                          {scanResult.student.group_name} · {scanResult.student.teacher_name}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-3 border-t border-slate-800 pt-3 text-xs">
                      <div>
                        <p className="text-slate-500">اشتراك الشهر</p>
                        <p className={`mt-1 font-bold ${subMeta?.textClass || 'text-slate-200'}`}>
                          {subMeta?.label}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-500">متبقي الشهر</p>
                        <p className="mt-1 font-mono-num font-bold text-white">
                          {formatEGP(scanResult.student.month_remaining, currencyLabel)}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-500">إجمالي المتبقي</p>
                        <p
                          className={`mt-1 font-mono-num font-bold ${
                            scanResult.student.total_outstanding > 0 ? 'text-rose-400' : 'text-emerald-400'
                          }`}
                        >
                          {formatEGP(scanResult.student.total_outstanding, currencyLabel)}
                        </p>
                      </div>
                    </div>

                    {scanResult.scanned_at && (
                      <p className="text-[11px] text-slate-400 border-t border-slate-800 pt-2">
                        وقت التسجيل: <span className="font-mono-num">{formatTimeArabic(scanResult.scanned_at)}</span>
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Manual Fallback Search */}
          <div className="rounded-xl border border-slate-800 bg-[#111831] p-5 space-y-4">
            <div>
              <h3 className="font-display text-base font-bold text-white">تسجيل الحضور بالبحث اليدوي (بديل المسح)</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                ابحث باسم الطالب أو الكود الدائم (ST-000001) في حال نسيان البطاقة أو عدم توفر الكاميرا.
              </p>
            </div>
            <form onSubmit={handleManualSearch} className="flex gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="اكتب اسم الطالب أو ST-000001..."
                  value={manualQuery}
                  onChange={(e) => setManualQuery(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B1124] pr-9 pl-3 py-2.5 text-xs text-white focus:border-violet-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={searchingManual}
                className="rounded-lg bg-violet-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-violet-500"
              >
                {searchingManual ? '...' : 'بحث'}
              </button>
            </form>

            {manualMatches.length > 0 && (
              <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-[#0B1124]">
                {manualMatches.map((st) => (
                  <div key={st.id} className="p-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white truncate">{st.full_name}</p>
                      <p className="font-mono-num text-[11px] text-violet-300">{st.student_code}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => submitScan({student_id: st.id, method: 'manual'})}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 shrink-0"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>تسجيل حضور</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
