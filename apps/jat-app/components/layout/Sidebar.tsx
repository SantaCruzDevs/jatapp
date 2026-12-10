'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { resolveAvatarUrl } from '@/lib/services/storage';
import { usePathname, useRouter } from 'next/navigation';
import { 
  LayoutDashboard, 
  Users,
  User,
  FileText,
  Key,
  Headset, 
  Wallet, 
  LogOut,
  Bike,
  BarChart3,
  Settings,
  HardDrive,
  Building2,
  PlusCircle,
  X
} from 'lucide-react';
import { logoutUser } from '@/lib/services/auth';
import { useMobileSidebar } from '@/components/layout/MobileSidebarContext';

function getInitials(name?: string | null): string {
  if (!name || typeof name !== 'string') return '';
  const clean = name.trim();
  if (!clean) return '';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

interface SidebarProps {
  role?: string;
  userName?: string;
  avatarUrl?: string;
  companyReportsEnabled?: boolean;
  corporateRole?: 'PRIMARY_ADMIN' | 'REQUESTER' | null;
  allowAdminBackup?: boolean;
}

export default function Sidebar({
  role = 'ADMIN',
  userName = 'Usuario JAT',
  avatarUrl,
  companyReportsEnabled = false,
  corporateRole = null,
  allowAdminBackup = false,
}: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { isOpen, closeSidebar } = useMobileSidebar();

  // Original: const cleanAvatarUrl = typeof avatarUrl === 'string' ? avatarUrl.trim() : ''; (pasaba URLs absolutas de Producción directo a next/image sin resolver al entorno activo)
  const cleanAvatarUrl = resolveAvatarUrl(avatarUrl);
  const initials = getInitials(userName);

  // Auto-close mobile drawer when pathname changes
  useEffect(() => {
    if (isOpen) {
      closeSidebar();
    }
  }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  // Close drawer on ESC key press
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        closeSidebar();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, closeSidebar]);

  const handleLogout = async () => {
    try {
      closeSidebar();
      await logoutUser();
      router.push('/login');
      router.refresh();
    } catch (e) {
      console.error('Error in logout:', e);
    }
  };

  const roleLabels: Record<string, string> = {
    SUPERADMIN: 'Soporte',
    ADMIN: 'Administrador',
    SUPERVISOR: 'Supervisor',
    OPERATOR: 'Operador',
    DRIVER: 'Motoquero',
    CLIENT_USER: 'Empresa / Cliente',
  };

  const navItems = [
    {
      label: 'Dashboard Ejecutivo',
      href: '/admin',
      icon: LayoutDashboard,
      roles: ['SUPERADMIN', 'ADMIN'],
      exact: true,
    },
    {
      label: 'Centro de Operaciones',
      href: '/operations',
      icon: Headset,
      roles: ['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'],
    },
    {
      label: 'Mis Carreras',
      href: '/driver',
      icon: Bike,
      roles: ['DRIVER'],
      exact: true,
    },
    {
      label: 'Mi Balance',
      href: '/driver/balance',
      icon: Wallet,
      roles: ['DRIVER'],
      exact: true,
    },
    {
      label: role === 'DRIVER' ? 'Historial de Carreras' : 'Tickets Digitales',
      href: '/tickets',
      icon: FileText,
      roles: ['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER'],
    },
    {
      label: 'Clientes',
      href: '/clients',
      icon: Users,
      roles: ['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR'],
    },
    {
      label: 'Motoqueros & Liquidaciones',
      href: '/drivers',
      icon: Bike,
      roles: ['SUPERADMIN', 'ADMIN', 'SUPERVISOR'],
    },
    {
      label: 'Reportes & Cierre Global',
      href: '/reports',
      icon: BarChart3,
      roles: ['SUPERADMIN', 'ADMIN', 'SUPERVISOR'],
    },
    {
      label: 'Usuarios & Roles',
      href: '/admin/users',
      icon: Users,
      roles: ['SUPERADMIN', 'ADMIN', 'SUPERVISOR'],
    },
    {
      label: 'Permisos Granulares',
      href: '/admin/permissions',
      icon: Key,
      roles: ['SUPERADMIN', 'ADMIN'],
    },
    {
      label: 'Backups & Exportaciones',
      href: '/admin/backups',
      icon: HardDrive,
      roles: role === 'SUPERADMIN' || (role === 'ADMIN' && allowAdminBackup) ? [role] : ['SUPERADMIN'],
    },
    {
      label: 'Configuraciones',
      href: '/admin/settings',
      icon: Settings,
      roles: ['SUPERADMIN'],
    },
    // Corporate Portal items (visible for CLIENT_USER)
    {
      label: 'Mi Cuenta',
      href: '/company/account',
      icon: Building2,
      roles: ['CLIENT_USER'],
      exact: true,
    },
    {
      label: 'Solicitar Carrera',
      href: '/company/rides/new',
      icon: PlusCircle,
      roles: ['CLIENT_USER'],
      exact: true,
    },
    {
      label: 'Historial de Carreras',
      href: '/company/rides',
      icon: Bike,
      roles: ['CLIENT_USER'],
      exact: true,
    },
    {
      label: 'Tickets Corporativos',
      href: '/company/tickets',
      icon: FileText,
      roles: corporateRole === 'PRIMARY_ADMIN' ? ['CLIENT_USER'] : [],
      exact: true,
    },
    {
      label: 'Usuarios & Solicitantes',
      href: '/company/users',
      icon: Users,
      roles: corporateRole === 'PRIMARY_ADMIN' ? ['CLIENT_USER'] : [],
      exact: true,
    },
    {
      label: 'Reportes de Consumo',
      href: '/company/reports',
      icon: BarChart3,
      roles: corporateRole === 'PRIMARY_ADMIN' && companyReportsEnabled ? ['CLIENT_USER'] : [],
      exact: true,
    },
  ];

  const getRoleColor = (r: string) => {
    if (r === 'SUPERADMIN') return 'text-rose-400';
    if (r === 'ADMIN') return 'text-amber-400';
    if (r === 'SUPERVISOR') return 'text-indigo-400';
    return 'text-[#FDDE12]';
  };

  const filteredNavItems = navItems.filter((item) => item.roles.includes(role));

  const renderContent = (isMobile = false) => (
    <div className="flex flex-col justify-between h-full min-h-full">
      <div className="space-y-6">
        {/* Logo JATapp & Optional Close Button */}
        <div className="flex items-center justify-between px-2 py-2">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-[#FDDE12] to-amber-300 p-0.5 shadow-lg shadow-[#FDDE12]/10 flex items-center justify-center">
              <div className="w-full h-full bg-[#0F172A] rounded-[10px] flex items-center justify-center">
                <Bike className="w-6 h-6 text-[#FDDE12]" />
              </div>
            </div>
            <div>
              <span className="font-heading font-black text-xl text-white tracking-wider block leading-none">
                MOTO<span className="text-[#FDDE12]">JAT</span>
              </span>
              <span className="text-[10px] text-slate-400 font-medium tracking-widest uppercase block mt-1">
                Plataforma v1.0
              </span>
            </div>
          </div>

          {isMobile && (
            <button
              onClick={closeSidebar}
              className="lg:hidden p-2 rounded-xl text-slate-400 hover:text-white bg-[#1E293B] border border-[#334155] transition-colors"
              aria-label="Cerrar menú"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* User Badge */}
        <div className="p-3 bg-[#1E293B]/60 border border-[#334155]/50 rounded-2xl flex items-center gap-3">
          <div className="relative w-9 h-9 rounded-xl overflow-hidden border border-[#334155] flex-shrink-0 bg-slate-800 flex items-center justify-center">
            {cleanAvatarUrl ? (
              <Image
                src={cleanAvatarUrl}
                alt={userName}
                fill
                className="object-cover"
              />
            ) : initials ? (
              <span className="font-bold text-xs text-[#FDDE12] uppercase select-none">
                {initials}
              </span>
            ) : (
              <User className="w-4 h-4 text-slate-400" />
            )}
          </div>
          <div className="overflow-hidden">
            <h4 className="text-xs font-bold text-white truncate">{userName}</h4>
            <p className={`text-[10px] font-semibold uppercase tracking-wider ${getRoleColor(role)}`}>
              {roleLabels[role] || role}
            </p>
          </div>
        </div>

        {/* Navigation Items */}
        <nav className="space-y-1">
          {filteredNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = item.exact
              ? pathname === item.href
              : pathname === item.href || pathname.startsWith(item.href + '/');

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={closeSidebar}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-xl font-medium text-xs transition-all duration-200 ${
                  isActive
                    ? 'bg-[#FDDE12] text-[#0F172A] font-bold shadow-md shadow-[#FDDE12]/20'
                    : 'text-slate-400 hover:text-white hover:bg-[#1E293B]'
                }`}
              >
                <Icon className={`w-4 h-4 ${isActive ? 'text-[#0F172A]' : 'text-slate-400'}`} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Logout Button */}
      <div className="pt-4 border-t border-[#1E293B]">
        <button
          onClick={handleLogout}
          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl font-medium text-xs text-rose-400 hover:bg-rose-950/40 hover:text-rose-300 transition-all duration-200"
        >
          <LogOut className="w-4 h-4" />
          <span>Cerrar Sesión</span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar (visible on lg: >= 1024px) */}
      <aside className="hidden lg:flex print:hidden lg:w-64 bg-[#0F172A] border-r border-[#1E293B] min-h-screen flex-col justify-between p-4 flex-shrink-0 z-30">
        {renderContent(false)}
      </aside>

      {/* Mobile Backdrop Overlay (visible when open on < lg) */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 lg:hidden transition-opacity"
          onClick={closeSidebar}
          aria-hidden="true"
        />
      )}

      {/* Mobile Slide-Over Drawer (visible when open on < lg) */}
      <aside
        className={`
          fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] bg-[#0F172A] border-r border-[#1E293B]
          flex flex-col justify-between p-4 shadow-2xl transition-transform duration-300 ease-in-out lg:hidden print:hidden overflow-y-auto
          ${isOpen ? 'translate-x-0' : '-translate-x-full'}
        `}
      >
        {renderContent(true)}
      </aside>
    </>
  );
}
