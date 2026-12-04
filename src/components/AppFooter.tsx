import {Code2, Mail, Phone} from 'lucide-react';
import React from 'react';

export const AppFooter: React.FC = () => {
  return (
    <footer
      dir="rtl"
      className="no-print w-full border-t border-slate-800/80 bg-[#0B1124]/95 px-4 sm:px-6 lg:px-8 py-3.5 sm:py-4 text-xs text-slate-400"
    >
      <div className="mx-auto max-w-[1440px] flex flex-col md:flex-row items-center justify-between gap-2.5 md:gap-4">
        {/* Developer Attribution */}
        <div className="flex flex-wrap items-center justify-center md:justify-start gap-x-2 gap-y-1 text-center md:text-right">
          <span className="inline-flex items-center gap-1.5 text-slate-400">
            <Code2 className="w-3.5 h-3.5 text-violet-400 shrink-0" aria-hidden="true" />
            <span dir="ltr" className="text-slate-400">
              Software Engineering:
            </span>
          </span>
          <span dir="ltr" className="font-semibold text-white">
            Youssef Eldeby
          </span>
        </div>

        {/* Clickable Contact Links */}
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5">
          <a
            href="mailto:yelderby@gmail.com"
            dir="ltr"
            className="inline-flex items-center gap-1.5 py-1 text-slate-300 hover:text-violet-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 rounded transition-colors whitespace-nowrap"
          >
            <Mail className="w-3.5 h-3.5 text-violet-400 shrink-0" aria-hidden="true" />
            <span className="font-mono-num text-[12px]">yelderby@gmail.com</span>
          </a>

          <span className="hidden sm:inline text-slate-700" aria-hidden="true">
            ·
          </span>

          <a
            href="tel:01029988927"
            dir="ltr"
            className="inline-flex items-center gap-1.5 py-1 text-slate-300 hover:text-violet-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 rounded transition-colors whitespace-nowrap"
          >
            <Phone className="w-3.5 h-3.5 text-violet-400 shrink-0" aria-hidden="true" />
            <span className="font-mono-num text-[12px]">01029988927</span>
          </a>
        </div>

        {/* Copyright */}
        <p dir="ltr" className="text-[11px] text-slate-500 whitespace-nowrap">
          © 2026 Scan &amp; Pay. All Rights Reserved.
        </p>
      </div>
    </footer>
  );
};
