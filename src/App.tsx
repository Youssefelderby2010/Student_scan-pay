import {
  BarChart3,
  Bell,
  BookOpen,
  CalendarCheck,
  CreditCard,
  GraduationCap,
  LayoutDashboard,
  LogOut,
  Menu,
  QrCode,
  Receipt,
  Settings,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import React, {useEffect, useMemo, useState} from 'react';
import {OfflineIndicator, PWAInstallButton} from './components/PWAInstallButton';
import {apiRequest, setAuthToken} from './lib/api';
import {AttendanceModule} from './modules/AttendanceModule';
import {DashboardModule, type NavSection} from './modules/DashboardModule';
import {GroupsModule} from './modules/GroupsModule';
import {PaymentsModule} from './modules/PaymentsModule';
import {QrScannerModule} from './modules/QrScannerModule';
import {RegistrationsModule} from './modules/RegistrationsModule';
import {ReportsModule} from './modules/ReportsModule';
import {SettingsModule} from './modules/SettingsModule';
import {StudentsModule} from './modules/StudentsModule';
import {SubscriptionsModule} from './modules/SubscriptionsModule';
import {TeachersModule} from './modules/TeachersModule';
import {LoginPage} from './pages/LoginPage';
import {PublicRegisterPage} from './pages/PublicRegisterPage';
import {StudentPortalPage} from './pages/StudentPortalPage';
import type {AuthUser, MonthlyFeeRecord, NotificationRecord, UserRole} from './types';
import {ROLE_LABELS} from './types';

interface NavItem {
  id: NavSection;
  label: string;
  icon: React.FC<{className?: string}>;
  roles: UserRole[];
}

const NAV_ITEMS: NavItem[] = [
  {id: 'dashboard', label: 'لوحة التحكم', icon: LayoutDashboard, roles: ['admin', 'teacher', 'accountant', 'attendance_operator']},
  {id: 'registrations', label: 'طلبات التسجيل', icon: UserPlus, roles: ['admin']},
  {id: 'students', label: 'الطلاب', icon: Users, roles: ['admin', 'teacher', 'accountant']},
  {id: 'scanner', label: 'ماسح الـ QR', icon: QrCode, roles: ['admin', 'teacher', 'attendance_operator']},
  {id: 'attendance', label: 'الحضور', icon: CalendarCheck, roles: ['admin', 'teacher', 'attendance_operator']},
  {id: 'teachers', label: 'المعلمون', icon: GraduationCap, roles: ['admin', 'accountant']},
  {id: 'groups', label: 'المجموعات', icon: BookOpen, roles: ['admin', 'teacher', 'accountant']},
  {id: 'subscriptions', label: 'الاشتراكات الشهرية', icon: Receipt, roles: ['admin', 'accountant', 'teacher']},
  {id: 'payments', label: 'المدفوعات', icon: CreditCard, roles: ['admin', 'accountant', 'teacher']},
  {id: 'reports', label: 'التقارير المالية', icon: BarChart3, roles: ['admin', 'accountant', 'teacher']},
  {id: 'settings', label: 'الإعدادات', icon: Settings, roles: ['admin']},
];

export default function App() {
  const [routeMode, setRouteMode] = useState<'app' | 'register'>(() =>
    window.location.pathname.startsWith('/register') ? 'register' : 'app'
  );
  const [bootLoading, setBootLoading] = useState(true);
  const [needsInitialSetup, setNeedsInitialSetup] = useState(false);
  const [centerName, setCenterName] = useState('Student Scan & Pay');
  const [currencyLabel, setCurrencyLabel] = useState('ج.م');
  const [receiptFooter, setReceiptFooter] = useState('شكراً لتعاونكم — يحتفظ بهذا الإيصال للمراجعة.');
  const [registrationOpen, setRegistrationOpen] = useState(true);

  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [prefillFee, setPrefillFee] = useState<MonthlyFeeRecord | null>(null);

  const loadBootStatus = () => {
    apiRequest<{
      needsInitialSetup: boolean;
      centerName: string;
      currencyLabel: string;
      registrationOpen: boolean;
    }>('/api/auth/status', {skipAuth: true})
      .then((res) => {
        setNeedsInitialSetup(res.needsInitialSetup);
        setCenterName(res.centerName || 'Student Scan & Pay');
        setCurrencyLabel(res.currencyLabel || 'ج.م');
        setRegistrationOpen(res.registrationOpen);
      })
      .catch(() => {})
      .finally(() => setBootLoading(false));
  };

  useEffect(() => {
    loadBootStatus();
    const onPopState = () => {
      setRouteMode(window.location.pathname.startsWith('/register') ? 'register' : 'app');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const loadNotifications = () => {
    if (!user || user.role === 'student') return;
    apiRequest<{notifications: NotificationRecord[]}>('/api/notifications')
      .then((res) => setNotifications(res.notifications))
      .catch(() => {});
  };

  const loadSettingsSummary = () => {
    if (!user || (user.role !== 'admin' && user.role !== 'accountant')) return;
    apiRequest<{settings: Record<string, string>}>('/api/settings')
      .then((res) => {
        if (res.settings.center_name) setCenterName(res.settings.center_name);
        if (res.settings.currency_label) setCurrencyLabel(res.settings.currency_label);
        if (res.settings.receipt_footer) setReceiptFooter(res.settings.receipt_footer);
        if (res.settings.registration_open) setRegistrationOpen(res.settings.registration_open === '1');
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (user && user.role !== 'student') {
      loadNotifications();
      loadSettingsSummary();
      const firstAllowed = NAV_ITEMS.find((n) => n.roles.includes(user.role));
      if (firstAllowed) setActiveSection(firstAllowed.id);
    }
  }, [user]);

  const navigateRoute = (mode: 'app' | 'register') => {
    const targetPath = mode === 'register' ? '/register' : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRouteMode(mode);
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', {method: 'POST'});
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setNotifications([]);
    loadBootStatus();
  };

  const allowedNavItems = useMemo(() => {
    if (!user) return [];
    return NAV_ITEMS.filter((item) => item.roles.includes(user.role));
  }, [user]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => n.is_read === 0).length,
    [notifications]
  );

  const handleMarkAllRead = async () => {
    try {
      await apiRequest('/api/notifications/read-all', {method: 'POST'});
      setNotifications((prev) => prev.map((n) => ({...n, is_read: 1})));
    } catch {
      // ignore
    }
  };

  if (bootLoading) {
    return (
      <div className="min-h-screen bg-[#070B19] flex items-center justify-center text-sm text-slate-400">
        جاري تشغيل Student Scan & Pay...
      </div>
    );
  }

  // Public Student Self-Registration Page
  if (routeMode === 'register') {
    return (
      <>
        <PublicRegisterPage onBackToLogin={() => navigateRoute('app')} />
        <OfflineIndicator />
      </>
    );
  }

  // Unauthenticated -> Login or First-Run Admin Setup
  if (!user) {
    return (
      <>
        <LoginPage
          needsInitialSetup={needsInitialSetup}
          centerName={centerName}
          registrationOpen={registrationOpen}
          onAuthSuccess={(loggedInUser) => {
            setNeedsInitialSetup(false);
            setUser(loggedInUser);
          }}
          onGoRegister={() => navigateRoute('register')}
        />
        <OfflineIndicator />
      </>
    );
  }

  // Dedicated Student Portal
  if (user.role === 'student') {
    return (
      <>
        <StudentPortalPage
          centerName={centerName}
          currencyLabel={currencyLabel}
          onLogout={handleLogout}
        />
        <OfflineIndicator />
      </>
    );
  }

  const currentNavMeta = allowedNavItems.find((i) => i.id === activeSection) || allowedNavItems[0];

  return (
    <div className="min-h-screen bg-[#070B19] text-[#F1F5F9] flex">
      {/* Desktop Sidebar (RTL Right Side) */}
      <aside className="no-print hidden lg:flex lg:flex-col w-64 shrink-0 border-l border-slate-800/90 bg-[#0B1124]">
        <div className="h-16 px-5 border-b border-slate-800/80 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-violet-600/20 border border-violet-500/40 flex items-center justify-center shrink-0">
            <QrCode className="w-5 h-5 text-violet-400" />
          </div>
          <div className="min-w-0">
            <div className="font-display text-sm font-bold text-white truncate">{centerName}</div>
            <div className="text-[11px] text-slate-400 truncate">{ROLE_LABELS[user.role]}</div>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-1">
          {allowedNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveSection(item.id)}
                className={`w-full flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-violet-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-slate-400'}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800/80 space-y-3">
          <div className="text-xs">
            <p className="font-bold text-white truncate">{user.full_name}</p>
            <p className="font-mono-num text-[11px] text-slate-400 truncate">{user.username}</p>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-[#111831] py-2 text-xs font-semibold text-slate-200 hover:border-rose-500/50 hover:text-rose-300 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>تسجيل الخروج</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/70" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative z-10 w-72 max-w-[82vw] bg-[#0B1124] border-l border-slate-800 flex flex-col h-full">
            <div className="h-16 px-5 border-b border-slate-800 flex items-center justify-between">
              <span className="font-display text-sm font-bold text-white truncate">{centerName}</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {allowedNavItems.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveSection(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 rounded-lg px-3.5 py-3 text-xs font-semibold ${
                      active ? 'bg-violet-600 text-white' : 'text-slate-300 hover:bg-slate-800/60'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-800">
              <button
                type="button"
                onClick={handleLogout}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 py-2.5 text-xs font-semibold text-rose-300"
              >
                <LogOut className="w-4 h-4" />
                <span>تسجيل الخروج</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Sticky Top Header */}
        <header className="no-print sticky top-0 z-30 h-16 border-b border-slate-800/90 bg-[#0B1124]/95 backdrop-blur-sm px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden rounded-lg border border-slate-700 p-2 text-slate-300 hover:text-white"
              aria-label="فتح القائمة"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="font-display text-base sm:text-lg font-bold text-white truncate">
              {currentNavMeta?.label || 'لوحة التحكم'}
            </h1>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <PWAInstallButton compact />

            {/* Notifications Button (Admin) */}
            {user.role === 'admin' && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen((v) => !v);
                    loadNotifications();
                  }}
                  className="relative rounded-lg border border-slate-700 bg-[#111831] p-2 text-slate-300 hover:border-violet-500/50 hover:text-white"
                  aria-label="الإشعارات"
                >
                  <Bell className="w-4 h-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-1 -left-1 min-w-[18px] h-[18px] rounded-full bg-violet-600 px-1 text-[10px] font-mono-num font-bold text-white flex items-center justify-center">
                      {unreadCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute left-0 mt-2 w-80 max-w-[90vw] rounded-xl border border-slate-700 bg-[#0F172A] shadow-2xl overflow-hidden z-40">
                    <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
                      <span className="text-xs font-bold text-white">الإشعارات ({unreadCount} غير مقروء)</span>
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={handleMarkAllRead}
                          className="text-[11px] text-violet-400 hover:text-violet-300"
                        >
                          تحديد الكل كمقروء
                        </button>
                      )}
                    </div>
                    <div className="max-h-72 overflow-y-auto divide-y divide-slate-800">
                      {notifications.length === 0 ? (
                        <p className="p-6 text-center text-xs text-slate-500">لا توجد إشعارات.</p>
                      ) : (
                        notifications.map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => {
                              setNotifOpen(false);
                              if (n.type === 'registration') setActiveSection('registrations');
                              apiRequest(`/api/notifications/${n.id}/read`, {method: 'PATCH'}).catch(() => {});
                              setNotifications((prev) =>
                                prev.map((x) => (x.id === n.id ? {...x, is_read: 1} : x))
                              );
                            }}
                            className={`w-full text-right p-3.5 hover:bg-slate-800/40 transition-colors ${
                              n.is_read === 0 ? 'bg-violet-950/20' : ''
                            }`}
                          >
                            <p className="text-xs font-bold text-white">{n.title}</p>
                            <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">{n.message}</p>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </header>

        {/* Active Module Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {activeSection === 'dashboard' && (
            <DashboardModule
              user={user}
              currencyLabel={currencyLabel}
              onNavigate={setActiveSection}
              onOpenPublicRegister={() => navigateRoute('register')}
            />
          )}
          {activeSection === 'registrations' && user.role === 'admin' && (
            <RegistrationsModule currencyLabel={currencyLabel} onUpdated={loadNotifications} />
          )}
          {activeSection === 'students' && (
            <StudentsModule user={user} centerName={centerName} currencyLabel={currencyLabel} />
          )}
          {activeSection === 'scanner' && <QrScannerModule currencyLabel={currencyLabel} />}
          {activeSection === 'attendance' && <AttendanceModule />}
          {activeSection === 'teachers' && (
            <TeachersModule user={user} currencyLabel={currencyLabel} />
          )}
          {activeSection === 'groups' && <GroupsModule user={user} currencyLabel={currencyLabel} />}
          {activeSection === 'subscriptions' && (
            <SubscriptionsModule
              user={user}
              currencyLabel={currencyLabel}
              onQuickPay={(fee) => {
                setPrefillFee(fee);
                setActiveSection('payments');
              }}
            />
          )}
          {activeSection === 'payments' && (
            <PaymentsModule
              user={user}
              centerName={centerName}
              currencyLabel={currencyLabel}
              receiptFooter={receiptFooter}
              prefillFee={prefillFee}
              onClearPrefill={() => setPrefillFee(null)}
            />
          )}
          {activeSection === 'reports' && (
            <ReportsModule centerName={centerName} currencyLabel={currencyLabel} />
          )}
          {activeSection === 'settings' && user.role === 'admin' && (
            <SettingsModule onSettingsUpdated={loadSettingsSummary} />
          )}
        </main>
      </div>

      <OfflineIndicator />
    </div>
  );
}
