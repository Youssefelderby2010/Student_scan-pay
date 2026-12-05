import {
  AlertTriangle,
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  CalendarCheck,
  CreditCard,
  GraduationCap,
  LayoutDashboard,
  LogOut,
  Menu,
  QrCode,
  Receipt,
  ScanLine,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import React, {useEffect, useMemo, useState} from 'react';
import {AppFooter} from './components/AppFooter';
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
import {SubscriptionCollectionModule} from './modules/SubscriptionCollectionModule';
import {SubscriptionsModule} from './modules/SubscriptionsModule';
import {SuperAdminModule} from './modules/SuperAdminModule';
import {TeachersModule} from './modules/TeachersModule';
import {TenantSubscriptionModule} from './modules/TenantSubscriptionModule';
import {LoginPage} from './pages/LoginPage';
import {PublicRegisterPage} from './pages/PublicRegisterPage';
import {StudentPortalPage} from './pages/StudentPortalPage';
import type {AuthUser, MonthlyFeeRecord, NotificationRecord, TenantSubscriptionSummary, UserRole} from './types';
import {ROLE_LABELS, formatTimeArabic} from './types';

interface NavItem {
  id: NavSection;
  label: string;
  group: 'platform' | 'main' | 'academic' | 'finance';
  icon: React.FC<{className?: string}>;
  roles: UserRole[];
  superAdminOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  {id: 'super_admin', label: 'إدارة المنصة (Super Admin)', group: 'platform', icon: ShieldCheck, roles: ['admin'], superAdminOnly: true},
  {id: 'dashboard', label: 'لوحة التحكم', group: 'main', icon: LayoutDashboard, roles: ['admin', 'teacher', 'accountant', 'attendance_operator']},
  {id: 'registrations', label: 'طلبات التسجيل', group: 'main', icon: UserPlus, roles: ['admin']},
  {id: 'students', label: 'الطلاب', group: 'main', icon: Users, roles: ['admin', 'teacher', 'accountant']},
  {id: 'scanner', label: 'ماسح الـ QR', group: 'academic', icon: QrCode, roles: ['admin', 'teacher', 'attendance_operator']},
  {id: 'attendance', label: 'الحضور والغياب', group: 'academic', icon: CalendarCheck, roles: ['admin', 'teacher', 'attendance_operator']},
  {id: 'teachers', label: 'المعلمون', group: 'academic', icon: GraduationCap, roles: ['admin', 'accountant']},
  {id: 'groups', label: 'المجموعات', group: 'academic', icon: BookOpen, roles: ['admin', 'teacher', 'accountant']},
  {id: 'collection', label: 'تحصيل الاشتراكات', group: 'finance', icon: ScanLine, roles: ['admin', 'accountant']},
  {id: 'subscriptions', label: 'الاشتراكات الشهرية', group: 'finance', icon: Receipt, roles: ['admin', 'accountant', 'teacher']},
  {id: 'payments', label: 'المدفوعات', group: 'finance', icon: CreditCard, roles: ['admin', 'accountant', 'teacher']},
  {id: 'reports', label: 'التقارير المالية', group: 'finance', icon: BarChart3, roles: ['admin', 'accountant', 'teacher']},
  {id: 'tenant_subscription', label: 'اشتراك المؤسسة', group: 'finance', icon: Building2, roles: ['admin']},
  {id: 'settings', label: 'الإعدادات', group: 'finance', icon: Settings, roles: ['admin']},
];

const NAV_GROUP_LABELS: Record<'platform' | 'main' | 'academic' | 'finance', string> = {
  platform: 'إدارة المنصة (SaaS)',
  main: 'الأساسية والطلاب',
  academic: 'الحضور والأكاديمية',
  finance: 'المالية والإدارة',
};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'م';
  if (parts.length === 1) return parts[0].slice(0, 2);
  return `${parts[0][0]}${parts[1][0]}`;
}

function normalizeBrandName(name?: string | null): string {
  const trimmed = (name || '').trim();
  if (!trimmed || /^(student\s+scan\s*&\s*pay|arqam|arqm|أرقام)$/i.test(trimmed)) {
    return 'Scan & Pay';
  }
  return trimmed;
}

function parseRegisterRoute(pathname: string): {isRegisterRoute: boolean; tenantSlug: string | null} {
  const cleanPath = pathname.replace(/\/+$/, '');
  if (cleanPath === '/register') {
    return {isRegisterRoute: true, tenantSlug: null};
  }
  const match = cleanPath.match(/^\/register\/([^/]+)$/);
  if (match) {
    try {
      const decoded = decodeURIComponent(match[1]).trim();
      return {isRegisterRoute: true, tenantSlug: decoded || null};
    } catch {
      return {isRegisterRoute: true, tenantSlug: null};
    }
  }
  return {isRegisterRoute: false, tenantSlug: null};
}

export default function App() {
  const [registerRoute, setRegisterRoute] = useState<{isRegisterRoute: boolean; tenantSlug: string | null}>(() =>
    parseRegisterRoute(window.location.pathname)
  );
  const [bootLoading, setBootLoading] = useState(true);
  const [needsInitialSetup, setNeedsInitialSetup] = useState(false);
  const [centerName, setCenterName] = useState('Scan & Pay');
  const [currencyLabel, setCurrencyLabel] = useState('ج.م');
  const [receiptFooter, setReceiptFooter] = useState('شكراً لتعاونكم — يحتفظ بهذا الإيصال للمراجعة.');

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
    }>('/api/auth/status', {skipAuth: true})
      .then((res) => {
        setNeedsInitialSetup(res.needsInitialSetup);
        setCenterName(normalizeBrandName(res.centerName));
        setCurrencyLabel(res.currencyLabel || 'ج.م');
      })
      .catch(() => {})
      .finally(() => setBootLoading(false));
  };

  useEffect(() => {
    loadBootStatus();
    const onPopState = () => {
      setRegisterRoute(parseRegisterRoute(window.location.pathname));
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
        if (res.settings.center_name) {
          setCenterName(normalizeBrandName(res.settings.center_name));
        }
        if (res.settings.currency_label) setCurrencyLabel(res.settings.currency_label);
        if (res.settings.receipt_footer) setReceiptFooter(res.settings.receipt_footer);
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (user && user.role !== 'student') {
      if (user.tenant_name) {
        setCenterName(normalizeBrandName(user.tenant_name));
      }
      loadNotifications();
      if (!user.subscription?.is_blocked) {
        loadSettingsSummary();
      }
      if (user.subscription?.is_blocked && user.role === 'admin' && !user.is_super_admin) {
        setActiveSection('tenant_subscription');
      } else {
        const firstAllowed = NAV_ITEMS.find(
          (n) =>
            n.roles.includes(user.role) &&
            (!n.superAdminOnly || user.is_super_admin) &&
            n.id !== 'super_admin'
        );
        if (firstAllowed) setActiveSection(firstAllowed.id);
      }
    }
  }, [user?.id]);

  const handleSubscriptionRefreshed = (sub: TenantSubscriptionSummary) => {
    setUser((prev) => (prev ? {...prev, subscription: sub} : prev));
  };

  const navigateToLogin = () => {
    if (`${window.location.pathname}${window.location.search}` !== '/') {
      window.history.pushState({}, '', '/');
    }
    setRegisterRoute({isRegisterRoute: false, tenantSlug: null});
  };

  const navigateToTenantRegister = (tenantSlug: string) => {
    const cleanSlug = tenantSlug.trim();
    if (!cleanSlug) return;
    const targetPath = `/register/${encodeURIComponent(cleanSlug)}`;
    if (`${window.location.pathname}${window.location.search}` !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRegisterRoute({isRegisterRoute: true, tenantSlug: cleanSlug});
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
    setNotifOpen(false);
    setMobileMenuOpen(false);
    loadBootStatus();
  };

  const allowedNavItems = useMemo(() => {
    if (!user) return [];
    return NAV_ITEMS.filter(
      (item) => item.roles.includes(user.role) && (!item.superAdminOnly || user.is_super_admin)
    );
  }, [user]);

  const groupedNav = useMemo(() => {
    const groups: Array<{key: 'platform' | 'main' | 'academic' | 'finance'; label: string; items: NavItem[]}> = [];
    for (const key of ['platform', 'main', 'academic', 'finance'] as const) {
      const items = allowedNavItems.filter((item) => item.group === key);
      if (items.length > 0) {
        groups.push({key, label: NAV_GROUP_LABELS[key], items});
      }
    }
    return groups;
  }, [allowedNavItems]);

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

  const handleSelectSection = (section: NavSection) => {
    setActiveSection(section);
    setMobileMenuOpen(false);
    setNotifOpen(false);
  };

  if (bootLoading) {
    return (
      <div className="min-h-screen bg-[#060A17] flex flex-col items-center justify-center gap-3 text-sm text-slate-400">
        <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-violet-600/25 to-sky-500/20 border border-violet-500/30 flex items-center justify-center">
          <QrCode className="w-6 h-6 text-violet-400" />
        </div>
        <span>جاري تشغيل Scan & Pay...</span>
      </div>
    );
  }

  // Per-Tenant Student Self-Registration (/register/{tenant_slug}) or blocked /register
  if (registerRoute.isRegisterRoute) {
    return (
      <>
        <PublicRegisterPage
          tenantSlug={registerRoute.tenantSlug}
          onBackToLogin={navigateToLogin}
        />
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
          onAuthSuccess={(loggedInUser) => {
            setNeedsInitialSetup(false);
            setUser(loggedInUser);
          }}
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

  const renderSidebarNav = (isMobile: boolean) => (
    <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5" aria-label="التنقل الرئيسي">
      {groupedNav.map((group) => (
        <div key={group.key} className="space-y-1">
          <p className="px-3 pb-1 text-[11px] font-semibold text-slate-500">{group.label}</p>
          {group.items.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectSection(item.id)}
                className={`w-full flex items-center gap-3 rounded-xl px-3.5 ${
                  isMobile ? 'min-h-[46px] py-3 text-sm' : 'min-h-[42px] py-2.5 text-[13px]'
                } font-semibold transition-all duration-150 whitespace-nowrap ${
                  active
                    ? 'bg-gradient-to-l from-violet-600 to-indigo-600 text-white shadow-sm shadow-violet-950/60'
                    : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    active ? 'text-sky-200' : 'text-slate-400'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen bg-[#060A17] text-[#F1F5F9] flex">
      {/* Desktop Sidebar (RTL Right Side) */}
      <aside className="no-print hidden lg:flex lg:flex-col w-64 shrink-0 border-l border-slate-800/80 bg-[#0B1124]">
        <div className="h-16 px-5 border-b border-slate-800/80 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-violet-600 to-sky-500 flex items-center justify-center shrink-0 shadow-sm shadow-violet-950/60">
            <QrCode className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <div className="font-display text-sm font-bold text-white truncate">{centerName}</div>
            <div className="text-[11px] text-sky-300/80 truncate">{ROLE_LABELS[user.role]}</div>
          </div>
        </div>

        {renderSidebarNav(false)}

        <div className="p-4 border-t border-slate-800/80 space-y-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-full bg-gradient-to-br from-violet-600/30 to-sky-500/30 border border-violet-500/35 flex items-center justify-center text-xs font-bold text-violet-200 shrink-0">
              {getInitials(user.full_name)}
            </div>
            <div className="min-w-0 text-xs">
              <p className="font-bold text-white truncate">{user.full_name}</p>
              <p className="font-mono-num text-[11px] text-slate-400 truncate">{user.username}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full min-h-[40px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-800 bg-[#0F172E] py-2 text-xs font-semibold text-slate-200 hover:border-rose-500/50 hover:text-rose-300 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>تسجيل الخروج</span>
          </button>
        </div>
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileMenuOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#030612]/75 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[84vw] bg-[#0B1124] border-l border-slate-800 flex flex-col h-full shadow-2xl">
            <div className="h-16 px-4 border-b border-slate-800/80 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-violet-600 to-sky-500 flex items-center justify-center shrink-0">
                  <QrCode className="w-4 h-4 text-white" />
                </div>
                <span className="font-display text-sm font-bold text-white truncate">{centerName}</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-white"
                aria-label="إغلاق القائمة"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {renderSidebarNav(true)}

            <div className="p-4 border-t border-slate-800/80 space-y-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-full bg-gradient-to-br from-violet-600/30 to-sky-500/30 border border-violet-500/35 flex items-center justify-center text-xs font-bold text-violet-200 shrink-0">
                  {getInitials(user.full_name)}
                </div>
                <div className="min-w-0 text-xs">
                  <p className="font-bold text-white truncate">{user.full_name}</p>
                  <p className="text-[11px] text-slate-400 truncate">{ROLE_LABELS[user.role]}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[#0F172E] py-2.5 text-xs font-semibold text-rose-300 hover:border-rose-500/50"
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
        <header className="no-print sticky top-0 z-30 h-16 border-b border-slate-800/80 bg-[#0B1124]/92 backdrop-blur-md px-3 sm:px-6 flex items-center justify-between gap-3">
          {/* System Name & Current Page */}
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl border border-slate-800 bg-[#0F172E] text-slate-200 hover:border-violet-500/50 hover:text-white shrink-0"
              aria-label="فتح القائمة"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0 flex items-center gap-2 text-sm sm:text-base">
              <span className="font-display font-bold text-white truncate lg:hidden">
                {centerName}
              </span>
              <span className="hidden lg:inline font-display font-bold text-white whitespace-nowrap">
                {centerName}
              </span>
              <span className="text-slate-600 hidden sm:inline" aria-hidden="true">/</span>
              <h1 className="font-display text-sm sm:text-base font-semibold text-sky-300 truncate hidden sm:block">
                {currentNavMeta?.label || 'لوحة التحكم'}
              </h1>
            </div>
          </div>

          {/* Right Controls: PWA Install, Notifications, User Identity */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <div className="hidden sm:block">
              <PWAInstallButton compact />
            </div>

            {/* Notifications Bell */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((v) => !v);
                  loadNotifications();
                }}
                className="relative min-w-[42px] min-h-[42px] inline-flex items-center justify-center rounded-xl border border-slate-800 bg-[#0F172E] text-slate-300 hover:border-violet-500/50 hover:text-white transition-colors"
                aria-label="الإشعارات"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -left-1 min-w-[18px] h-[18px] rounded-full bg-gradient-to-r from-violet-600 to-sky-500 px-1 text-[10px] font-mono-num font-bold text-white flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setNotifOpen(false)} />
                  <div className="absolute left-0 mt-2 w-80 max-w-[92vw] rounded-2xl border border-slate-800 bg-[#0E162B] shadow-2xl overflow-hidden z-40">
                    <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
                      <span className="text-xs font-bold text-white">
                        الإشعارات ({unreadCount} غير مقروء)
                      </span>
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={handleMarkAllRead}
                          className="text-[11px] font-semibold text-sky-400 hover:text-sky-300"
                        >
                          تحديد الكل كمقروء
                        </button>
                      )}
                    </div>
                    <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/80">
                      {notifications.length === 0 ? (
                        <p className="p-6 text-center text-xs text-slate-400">
                          لا توجد إشعارات جديدة حالياً.
                        </p>
                      ) : (
                        notifications.map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => {
                              setNotifOpen(false);
                              if (n.type === 'registration' && user.role === 'admin') {
                                setActiveSection('registrations');
                              } else if (n.type === 'password_reset' && user.role === 'admin') {
                                setActiveSection(n.related_entity === 'student' ? 'students' : 'settings');
                              } else if (n.type === 'subscription_renewal') {
                                setActiveSection(user.is_super_admin ? 'super_admin' : 'tenant_subscription');
                              }
                              apiRequest(`/api/notifications/${n.id}/read`, {method: 'PATCH'}).catch(() => {});
                              setNotifications((prev) =>
                                prev.map((x) => (x.id === n.id ? {...x, is_read: 1} : x))
                              );
                            }}
                            className={`w-full text-right p-3.5 hover:bg-slate-800/40 transition-colors ${
                              n.is_read === 0 ? 'bg-violet-950/25' : ''
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs font-bold text-white truncate">{n.title}</p>
                              <span className="text-[10px] font-mono-num text-slate-500 shrink-0">
                                {formatTimeArabic(n.created_at)}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">{n.message}</p>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* User Display in Header */}
            <div className="flex items-center gap-2.5 pr-1 border-r border-slate-800/80">
              <div className="w-9 h-9 rounded-full bg-gradient-to-br from-violet-600/35 to-sky-500/35 border border-violet-500/40 flex items-center justify-center text-xs font-bold text-white shrink-0">
                {getInitials(user.full_name)}
              </div>
              <div className="hidden md:block min-w-0 max-w-[160px]">
                <p className="text-xs font-bold text-white truncate leading-tight">{user.full_name}</p>
                <p className="text-[11px] text-slate-400 truncate leading-tight mt-0.5">
                  {ROLE_LABELS[user.role]}
                </p>
              </div>
            </div>
          </div>
        </header>

        {/* Active Module Viewport */}
        <main className="flex-1 p-3.5 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto space-y-5">
          {/* Subscription Expiry Warning Banner */}
          {user.subscription?.is_expiring_soon && !user.subscription?.is_blocked && activeSection !== 'super_admin' && (
            <div className="no-print rounded-2xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
              <div className="flex items-center gap-2.5 text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  تنبيه: يتبقى <strong className="font-mono-num">{user.subscription.days_remaining}</strong> يوم على انتهاء اشتراك مؤسسة <strong>{user.tenant_name}</strong>.
                </span>
              </div>
              {user.role === 'admin' && (
                <button
                  type="button"
                  onClick={() => handleSelectSection('tenant_subscription')}
                  className="rounded-lg bg-amber-500/20 border border-amber-400/40 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/30"
                >
                  تجديد الاشتراك الآن
                </button>
              )}
            </div>
          )}

          {/* Super Admin Panel (always accessible to Super Admin) */}
          {activeSection === 'super_admin' && user.is_super_admin ? (
            <SuperAdminModule />
          ) : activeSection === 'tenant_subscription' && user.role === 'admin' ? (
            <TenantSubscriptionModule onSubscriptionRefreshed={handleSubscriptionRefreshed} />
          ) : user.subscription?.is_blocked && !user.is_super_admin ? (
            /* Subscription Expired / Suspended Operational Lockout Screen */
            <div className="rounded-2xl border border-rose-500/40 bg-[#0F172E] p-8 sm:p-10 text-center max-w-2xl mx-auto my-6 space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-rose-950/50 border border-rose-500/40 flex items-center justify-center mx-auto">
                <ShieldAlert className="w-7 h-7 text-rose-400" />
              </div>
              <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
                {user.subscription.effective_status === 'suspended'
                  ? 'تم إيقاف حساب المؤسسة مؤقتاً'
                  : 'انتهت مدة اشتراك المؤسسة'}
              </h2>
              <p className="text-sm text-slate-300 leading-relaxed">
                تم إيقاف العمليات اليومية لمؤسسة <strong>{user.tenant_name}</strong> لحين تجديد الاشتراك.
                جميع بيانات الطلاب والحضور والمدفوعات محفوظة بالكامل ولن يتم حذف أي سجل.
              </p>
              {user.role === 'admin' ? (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => handleSelectSection('tenant_subscription')}
                    className="rounded-xl bg-gradient-to-l from-violet-600 to-indigo-600 px-6 py-3 text-sm font-bold text-white hover:from-violet-500 hover:to-indigo-500"
                  >
                    الانتقال لصفحة تجديد الاشتراك
                  </button>
                </div>
              ) : (
                <p className="text-xs text-amber-300">
                  يرجى التواصل مع مدير المؤسسة لتجديد الاشتراك وإعادة التفعيل.
                </p>
              )}
            </div>
          ) : (
            <>
              {activeSection === 'dashboard' && (
                <DashboardModule
                  user={user}
                  currencyLabel={currencyLabel}
                  onNavigate={handleSelectSection}
                  onPreviewTenantRegister={() => navigateToTenantRegister(user.tenant_slug)}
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
              {activeSection === 'collection' && (user.role === 'admin' || user.role === 'accountant') && (
                <SubscriptionCollectionModule
                  user={user}
                  centerName={centerName}
                  currencyLabel={currencyLabel}
                  receiptFooter={receiptFooter}
                />
              )}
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
                <ReportsModule
                  centerName={centerName}
                  currencyLabel={currencyLabel}
                  receiptFooter={receiptFooter}
                />
              )}
              {activeSection === 'settings' && user.role === 'admin' && (
                <SettingsModule
                  user={user}
                  onSettingsUpdated={loadSettingsSummary}
                  onForceLogout={handleLogout}
                />
              )}
            </>
          )}
        </main>
        <AppFooter />
      </div>

      <OfflineIndicator />
    </div>
  );
}
