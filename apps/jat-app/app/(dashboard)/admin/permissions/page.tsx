'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import Topbar from '@/components/layout/Topbar';
import { getProfiles, ProfileWithDriver } from '@/lib/services/users';
import { getUserPermissions, grantPermission, revokePermission } from '@/lib/services/permissions';
import { UserPermission, UserRole } from '@/types/database.types';
import {
  GRANULAR_PERMISSIONS_CATALOG,
  getApplicablePermissionsForRole,
  isPermissionApplicableToRole,
  isSystemConfigKey,
  GranularPermissionKey,
} from '@/lib/permissions/catalog';
import {
  Key,
  Users,
  ShieldCheck,
  Trash2,
  Loader2,
  AlertCircle,
  CheckCircle2,
  X,
  Search,
  Lock,
  Building2,
  Bike,
  UserCheck,
  Filter,
  Info,
} from 'lucide-react';

export default function PermissionsAdminPage() {
  const [profiles, setProfiles] = useState<ProfileWithDriver[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [userPermissions, setUserPermissions] = useState<UserPermission[]>([]);

  const [loadingUsers, setLoadingUsers] = useState<boolean>(true);
  const [loadingPerms, setLoadingPerms] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);

  // Grouping & Filtering
  const [userGroupTab, setUserGroupTab] = useState<'STAFF' | 'CORPORATE'>('STAFF');
  const [roleFilter, setRoleFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Toggle in-flight key (prevents double clicks and concurrent conflicting mutations)
  const [togglingKey, setTogglingKey] = useState<string | null>(null);

  // Feedback banners
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Revoke confirmation modal
  const [permissionToRevoke, setPermissionToRevoke] = useState<string | null>(null);

  const fetchUsers = async () => {
    setLoadingUsers(true);
    try {
      const data = await getProfiles();
      // Excluir estrictamente el rol SUPERADMIN del listado
      const visibleProfiles = data.filter((p) => p.role !== 'SUPERADMIN');
      setProfiles(visibleProfiles);
      if (visibleProfiles.length > 0) {
        // Seleccionar primer miembro del personal disponible (no cliente corporativo)
        const firstStaff = visibleProfiles.find((p) => p.role !== 'CLIENT_USER') || visibleProfiles[0];
        setSelectedProfileId(firstStaff.id);
      } else {
        setSelectedProfileId('');
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al cargar los usuarios');
    } finally {
      setLoadingUsers(false);
    }
  };

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void fetchUsers();
    });
    return () => {
      active = false;
    };
  }, []);

  const fetchPermissions = useCallback(async (profileId: string) => {
    if (!profileId) {
      setUserPermissions([]);
      return;
    }
    const target = profiles.find((p) => p.id === profileId);
    if (!target || target.role === 'SUPERADMIN') {
      setUserPermissions([]);
      return;
    }
    setLoadingPerms(true);
    setErrorMsg(null);
    try {
      const perms = await getUserPermissions(profileId);
      // Extra defensive filter for UI
      setUserPermissions(perms.filter((p) => !isSystemConfigKey(p.permission_key)));
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al obtener los permisos del usuario');
    } finally {
      setLoadingPerms(false);
    }
  }, [profiles]);

  useEffect(() => {
    let active = true;
    if (selectedProfileId) {
      queueMicrotask(() => {
        if (active) void fetchPermissions(selectedProfileId);
      });
    }
    return () => {
      active = false;
    };
  }, [selectedProfileId, fetchPermissions]);

  const selectedProfile = useMemo(() => {
    const found = profiles.find((p) => p.id === selectedProfileId);
    if (!found || found.role === 'SUPERADMIN') return null;
    return found;
  }, [profiles, selectedProfileId]);

  // Determine applicable permissions for the selected user's role
  const applicablePermissions = useMemo(() => {
    if (!selectedProfile?.role) return [];
    return getApplicablePermissionsForRole(selectedProfile.role as UserRole);
  }, [selectedProfile]);

  const grantedKeysSet = useMemo(
    () => new Set(userPermissions.map((p) => p.permission_key)),
    [userPermissions]
  );

  // Filtered profiles by Tab and Search (excluding SUPERADMIN)
  const filteredProfiles = useMemo(() => {
    return profiles.filter((p) => {
      // 0. Exclusión absoluta de SUPERADMIN
      if (p.role === 'SUPERADMIN') return false;

      // 1. Group Tab
      const isCorporate = p.role === 'CLIENT_USER';
      if (userGroupTab === 'STAFF' && isCorporate) return false;
      if (userGroupTab === 'CORPORATE' && !isCorporate) return false;

      // 2. Staff Role Filter (only in STAFF tab)
      if (userGroupTab === 'STAFF' && roleFilter !== 'ALL' && p.role !== roleFilter) {
        return false;
      }

      // 3. Search Query
      if (searchQuery.trim() !== '') {
        const query = searchQuery.toLowerCase().trim();
        const fullName = (p.full_name || '').toLowerCase();
        const email = (p.email || '').toLowerCase();
        const phone = (p.phone || '').toLowerCase();
        const movil = p.driver?.movil_number ? String(p.driver.movil_number) : '';
        const companyName = (p.company?.business_name || p.company?.trade_name || '').toLowerCase();

        const matches =
          fullName.includes(query) ||
          email.includes(query) ||
          phone.includes(query) ||
          movil.includes(query) ||
          companyName.includes(query);

        if (!matches) return false;
      }

      return true;
    });
  }, [profiles, userGroupTab, roleFilter, searchQuery]);

  // Auto-seleccionar primer usuario disponible cuando cambian filtros/tabs y el actual no es visible
  useEffect(() => {
    queueMicrotask(() => {
      if (filteredProfiles.length > 0) {
        const isCurrentStillVisible = filteredProfiles.some((p) => p.id === selectedProfileId);
        if (!isCurrentStillVisible) {
          const candidate =
            userGroupTab === 'STAFF'
              ? filteredProfiles.find((p) => p.role !== 'CLIENT_USER') || filteredProfiles[0]
              : filteredProfiles[0];
          setSelectedProfileId(candidate.id);
        }
      } else {
        setSelectedProfileId('');
      }
    });
  }, [filteredProfiles, selectedProfileId, userGroupTab]);

  const handleTogglePermission = async (permissionKey: GranularPermissionKey) => {
    if (!selectedProfile || !selectedProfileId || saving || togglingKey !== null || loadingPerms) {
      return;
    }

    if (!isPermissionApplicableToRole(selectedProfile.role, permissionKey)) {
      const def = GRANULAR_PERMISSIONS_CATALOG[permissionKey];
      setErrorMsg(`El permiso '${def?.label || 'seleccionado'}' no está disponible para el rol ${selectedProfile.role}.`);
      return;
    }

    const isCurrentlyGranted = grantedKeysSet.has(permissionKey);
    const def = GRANULAR_PERMISSIONS_CATALOG[permissionKey];

    setTogglingKey(permissionKey);
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      if (isCurrentlyGranted) {
        await revokePermission(selectedProfileId, permissionKey);
        setSuccessMsg(`Permiso '${def?.label || permissionKey}' revocado exitosamente.`);
      } else {
        await grantPermission(selectedProfileId, permissionKey);
        setSuccessMsg(`Permiso '${def?.label || permissionKey}' concedido exitosamente.`);
      }
      await fetchPermissions(selectedProfileId);
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al actualizar el permiso');
    } finally {
      setTogglingKey(null);
      setSaving(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!selectedProfileId || !permissionToRevoke) return;
    const key = permissionToRevoke;
    setPermissionToRevoke(null);

    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      await revokePermission(selectedProfileId, key);
      const def = GRANULAR_PERMISSIONS_CATALOG[key as GranularPermissionKey];
      setSuccessMsg(`Permiso '${def?.label || key}' revocado exitosamente.`);
      fetchPermissions(selectedProfileId);
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al revocar el permiso');
    } finally {
      setSaving(false);
    }
  };

  const renderPermissionSwitchRow = ({
    permissionKey,
    title,
    description,
    highlightMaster = false,
    disabledOverrideReason,
  }: {
    permissionKey: GranularPermissionKey;
    title: string;
    description: string;
    highlightMaster?: boolean;
    disabledOverrideReason?: string;
  }) => {
    const isEnabled = grantedKeysSet.has(permissionKey);
    const isRoleAllowed = selectedProfile
      ? isPermissionApplicableToRole(selectedProfile.role, permissionKey)
      : false;
    const isRoleRestricted = Boolean(selectedProfile && !isRoleAllowed);
    const isBusy = togglingKey === permissionKey;
    const isDisabled =
      isRoleRestricted ||
      Boolean(disabledOverrideReason) ||
      loadingPerms ||
      saving ||
      togglingKey !== null;

    return (
      <div
        key={permissionKey}
        className={`p-3.5 rounded-xl border flex items-center justify-between gap-4 transition-colors ${
          highlightMaster
            ? isEnabled
              ? 'bg-[#FDDE12]/10 border-[#FDDE12]/40'
              : 'bg-[#0F172A] border-amber-500/30'
            : isRoleRestricted
              ? 'bg-[#0F172A]/50 border-[#334155]/60 opacity-65'
              : 'bg-[#0F172A] border-[#334155]'
        }`}
      >
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`font-bold text-xs ${highlightMaster ? 'text-[#FDDE12]' : 'text-white'}`}>
              {title}
            </span>
            {isRoleRestricted && (
              <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-rose-500/10 text-rose-300 border border-rose-500/20">
                No disponible para el rol {selectedProfile?.role}
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">{description}</p>
        </div>

        <div className="flex items-center gap-2.5 flex-shrink-0">
          <span
            className={`text-[10px] font-bold uppercase tracking-wider w-7 text-right ${
              isRoleRestricted
                ? 'text-slate-500'
                : isEnabled
                  ? 'text-[#FDDE12]'
                  : 'text-slate-500'
            }`}
          >
            {isEnabled ? 'ON' : 'OFF'}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={isEnabled}
            aria-label={title}
            disabled={isDisabled}
            onClick={() => handleTogglePermission(permissionKey)}
            title={
              isRoleRestricted
                ? `No disponible para el rol ${selectedProfile?.role}`
                : isEnabled
                  ? `Desactivar ${title}`
                  : `Activar ${title}`
            }
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors border focus:outline-none focus:ring-2 focus:ring-[#FDDE12]/50 ${
              isRoleRestricted
                ? 'bg-slate-800 border-slate-700 cursor-not-allowed'
                : isEnabled
                  ? 'bg-[#FDDE12] border-[#FDDE12] cursor-pointer'
                  : 'bg-slate-800 border-slate-600 hover:border-slate-500 cursor-pointer'
            } ${saving && !isBusy ? 'opacity-60' : ''}`}
          >
            <span
              className={`inline-flex h-4 w-4 transform items-center justify-center rounded-full transition-transform ${
                isEnabled
                  ? 'translate-x-6 bg-[#0F172A]'
                  : 'translate-x-1 bg-slate-300'
              }`}
            >
              {isBusy && <Loader2 className="w-2.5 h-2.5 animate-spin text-indigo-500" />}
            </span>
          </button>
        </div>
      </div>
    );
  };

  const getRoleBadge = (role: string) => {
    switch (role) {
      case 'ADMIN':
        return <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/10 text-amber-400 border border-amber-500/20">ADMIN</span>;
      case 'SUPERVISOR':
        return <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">SUPERVISOR</span>;
      case 'OPERATOR':
        return <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">OPERADOR</span>;
      case 'DRIVER':
        return <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">MOTOQUERO</span>;
      case 'CLIENT_USER':
        return <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-500/10 text-purple-400 border border-purple-500/20">CLIENTE</span>;
      default:
        return <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-700 text-slate-300">{role}</span>;
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#0F172A]">
      <Topbar
        title="Gestión de Permisos Granulares"
        subtitle="Administración autoritativa de excepciones y privilegios por rol en public.user_permissions"
      />

      <main className="p-3 sm:p-6 lg:p-8 space-y-4 sm:space-y-6">
        {/* Banner Alert Messages */}
        {errorMsg && (
          <div className="p-4 bg-rose-950/80 border border-rose-800 text-rose-200 rounded-xl text-xs flex items-center justify-between shadow-lg">
            <div className="flex items-center gap-3">
              <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button onClick={() => setErrorMsg(null)} className="text-rose-400 hover:text-rose-200">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {successMsg && (
          <div className="p-4 bg-emerald-950/80 border border-emerald-800 text-emerald-200 rounded-xl text-xs flex items-center justify-between shadow-lg">
            <div className="flex items-center gap-3">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
              <span>{successMsg}</span>
            </div>
            <button onClick={() => setSuccessMsg(null)} className="text-emerald-400 hover:text-emerald-200">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* User Selector Panel */}
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg space-y-4 flex flex-col max-h-[750px]">
            <div className="flex items-center justify-between border-b border-[#334155] pb-3">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-[#FDDE12]" />
                <h2 className="text-sm font-bold font-heading text-white">1. Seleccionar Usuario</h2>
              </div>
              <span className="text-xs text-slate-400 font-mono">Total: {filteredProfiles.length}</span>
            </div>

            {/* Segmented Group Tabs (Staff vs Corporativo) */}
            <div className="grid grid-cols-2 p-1 bg-[#0F172A] rounded-xl border border-[#334155]">
              <button
                type="button"
                onClick={() => {
                  setUserGroupTab('STAFF');
                  setRoleFilter('ALL');
                }}
                className={`py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-2 ${
                  userGroupTab === 'STAFF'
                    ? 'bg-[#FDDE12] text-slate-950 shadow-md font-heading'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>Personal JAT</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setUserGroupTab('CORPORATE');
                  setRoleFilter('ALL');
                }}
                className={`py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-2 ${
                  userGroupTab === 'CORPORATE'
                    ? 'bg-[#FDDE12] text-slate-950 shadow-md font-heading'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Building2 className="w-3.5 h-3.5" />
                <span>Empresas</span>
              </button>
            </div>

            {/* Role Filter Pills (Staff only) */}
            {userGroupTab === 'STAFF' && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {[
                  { id: 'ALL', label: 'Todos' },
                  { id: 'ADMIN', label: 'Admin' },
                  { id: 'SUPERVISOR', label: 'Superv.' },
                  { id: 'OPERATOR', label: 'Operad.' },
                  { id: 'DRIVER', label: 'Móviles' },
                ].map((rf) => (
                  <button
                    key={rf.id}
                    type="button"
                    onClick={() => setRoleFilter(rf.id)}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition ${
                      roleFilter === rf.id
                        ? 'bg-slate-700 border-slate-500 text-white'
                        : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {rf.label}
                  </button>
                ))}
              </div>
            )}

            {/* Search Input */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-3 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  userGroupTab === 'STAFF'
                    ? 'Buscar por nombre, email, móvil...'
                    : 'Buscar por nombre, empresa o email...'
                }
                className="w-full pl-9 pr-3 py-2 bg-[#0F172A] border border-[#334155] rounded-xl text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-[#FDDE12]"
              />
            </div>

            {/* User List */}
            {loadingUsers ? (
              <div className="p-8 flex-1 flex items-center justify-center gap-2 text-slate-400 text-xs">
                <Loader2 className="w-4 h-4 animate-spin text-[#FDDE12]" />
                <span>Cargando lista de usuarios...</span>
              </div>
            ) : filteredProfiles.length === 0 ? (
              <div className="p-8 text-center text-slate-500 text-xs flex-1 flex flex-col items-center justify-center gap-2">
                <Users className="w-8 h-8 text-slate-600" />
                <p>No se encontraron usuarios en esta sección.</p>
              </div>
            ) : (
              <div className="space-y-2 flex-1 overflow-y-auto pr-1">
                {filteredProfiles.map((p) => {
                  const isSelected = p.id === selectedProfileId;
                  const companyName = p.company?.business_name || p.company?.trade_name;

                  return (
                    <button
                      key={p.id}
                      onClick={() => setSelectedProfileId(p.id)}
                      className={`w-full text-left p-3 rounded-xl border transition-colors flex items-start justify-between gap-2 ${
                        isSelected
                          ? 'bg-[#FDDE12]/10 border-[#FDDE12] text-white shadow-md'
                          : 'bg-[#0F172A] border-[#334155] text-slate-300 hover:bg-[#334155]/60'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold truncate text-white">{p.full_name}</span>
                          {getRoleBadge(p.role)}
                        </div>

                        {p.email && (
                          <div className="text-[11px] text-slate-400 truncate font-mono">{p.email}</div>
                        )}

                        {/* Driver movil badge */}
                        {p.role === 'DRIVER' && p.driver?.movil_number && (
                          <div className="inline-flex items-center gap-1 text-[10px] text-emerald-400 font-bold bg-emerald-950/40 px-2 py-0.5 rounded border border-emerald-800">
                            <Bike className="w-3 h-3" />
                            <span>Móvil #{p.driver.movil_number}</span>
                          </div>
                        )}

                        {/* Company badge */}
                        {p.role === 'CLIENT_USER' && (
                          <div className="inline-flex items-center gap-1 text-[10px] text-purple-300 font-semibold bg-purple-950/40 px-2 py-0.5 rounded border border-purple-800 max-w-full truncate">
                            <Building2 className="w-3 h-3 flex-shrink-0" />
                            <span className="truncate">{companyName || 'Sin empresa asociada'}</span>
                          </div>
                        )}
                      </div>

                      {isSelected && <ShieldCheck className="w-4 h-4 text-[#FDDE12] flex-shrink-0 mt-0.5" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Permissions Active Panel */}
          <div className="lg:col-span-2 space-y-6">
            {/* Header Card for Selected User */}
            {selectedProfile ? (
              <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-5 shadow-lg flex items-center justify-between">
                <div className="space-y-1">
                  <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Usuario Seleccionado
                  </span>
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-base font-bold text-white font-heading">{selectedProfile.full_name}</h3>
                    {getRoleBadge(selectedProfile.role)}
                  </div>
                  <div className="text-xs text-slate-400 font-mono">
                    {selectedProfile.email || 'Sin correo electrónico'}
                    {selectedProfile.company && (
                      <span className="text-purple-400 ml-2 font-sans font-semibold">
                        • {selectedProfile.company.business_name}
                      </span>
                    )}
                  </div>
                </div>

                <div className="text-right">
                  <span className="text-xs text-slate-400 block">Permisos Activos</span>
                  <span className="text-xl font-bold font-mono text-[#FDDE12]">{userPermissions.length}</span>
                </div>
              </div>
            ) : null}

            {/* Grant Permission Form or Role Restriction Notice */}
            <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 shadow-lg space-y-4">
              <div className="flex items-center justify-between border-b border-[#334155] pb-3">
                <div className="flex items-center gap-3">
                  <Key className="w-5 h-5 text-[#FDDE12]" />
                  <h2 className="text-sm font-bold font-heading text-white">2. Permisos Granulares por Módulo</h2>
                </div>
              </div>

              {/* Formulario de Concesión o Restricción por Rol */}
              {!selectedProfile ? (
                <div className="p-5 bg-slate-900 border border-slate-700 rounded-xl text-center text-xs text-slate-400">
                  Seleccione un usuario para configurar sus permisos granulares.
                </div>
              ) : selectedProfile.role === 'ADMIN' ? (
                /* Case B: ADMIN Selected */
                <div className="p-5 bg-amber-950/40 border border-amber-800/80 rounded-xl flex items-start gap-3 text-xs text-amber-200">
                  <ShieldCheck className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <h4 className="font-bold text-white">Rol Administrador</h4>
                    <p className="leading-relaxed text-slate-300">
                      Los administradores poseen acceso total implícito para operaciones diarias, reportes ejecutivos,
                      tarifarios y emisión de comprobantes. Su acceso a Backups Técnicos se rige por la configuración global
                      en <em>Configuraciones del Sistema</em>.
                    </p>
                  </div>
                </div>
              ) : selectedProfile.role === 'DRIVER' ? (
                /* Case C: DRIVER Selected */
                <div className="p-5 bg-slate-900 border border-slate-700 rounded-xl flex items-start gap-3 text-xs text-slate-300">
                  <Bike className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <h4 className="font-bold text-white">Rol Motoquero</h4>
                    <p className="leading-relaxed text-slate-400">
                      Por diseño de seguridad de flota, el acceso de los conductores está rígidamente acotado por políticas RLS
                      a sus propias carreras y balances. Las funciones de anulación de tickets y reasignación de móviles cuentan
                      con un bloqueo absoluto en base de datos.
                    </p>
                  </div>
                </div>
              ) : selectedProfile?.role === 'CLIENT_USER' ? (
                /* Case D: CLIENT_USER Selected */
                <div className="p-5 bg-purple-950/40 border border-purple-800/80 rounded-xl flex items-start gap-3 text-xs text-purple-200">
                  <Building2 className="w-5 h-5 text-purple-400 flex-shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <h4 className="font-bold text-white">Usuario de Cliente Corporativo</h4>
                    <p className="leading-relaxed text-slate-300">
                      Los usuarios de empresa consultan únicamente los movimientos y reportes correspondientes a su organización.
                      Las autorizaciones (reportes analíticos, asignación de motoqueros favoritos y contratos) se gestionan a nivel
                      de empresa en el módulo <strong>Clientes Corporativos</strong>.
                    </p>
                  </div>
                </div>
              ) : applicablePermissions.length === 0 ? (
                /* Case E: No applicable permissions */
                <div className="p-5 bg-slate-900 border border-slate-700 rounded-xl text-center text-xs text-slate-400">
                  No existen permisos configurables para este perfil.
                </div>
              ) : (
                /* Case F: Hierarchical Grouped Permissions (SUPERVISOR, OPERATOR) */
                <div className="space-y-5">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>
                      Configuración jerárquica para rol <strong className="text-white">{selectedProfile?.role}</strong>
                    </span>
                    {loadingPerms && (
                      <span className="inline-flex items-center gap-1.5 text-[#FDDE12]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Sincronizando estado...
                      </span>
                    )}
                  </div>

                  {/* Grupo A — Operaciones */}
                  <div className="bg-[#0F172A]/60 border border-[#334155] rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between border-b border-[#334155]/80 pb-2">
                      <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 font-heading">
                          Operaciones
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          Acciones operativas sobre comprobantes y reasignación de carreras.
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      {renderPermissionSwitchRow({
                        permissionKey: 'tickets.cancel',
                        title: 'Anulación de Comprobantes de Servicio',
                        description:
                          'Autoriza anular comprobantes digitales no liquidados desde el módulo de comprobantes.',
                      })}
                      {renderPermissionSwitchRow({
                        permissionKey: 'rides.reassign',
                        title: 'Reasignación de Carreras / Motoqueros',
                        description:
                          'Autoriza reasignar carreras activas a otro motoquero en el Centro de Operaciones.',
                      })}
                    </div>
                  </div>

                  {/* Supervisión (solo SUPERVISOR) */}
                  {selectedProfile?.role === 'SUPERVISOR' && (
                    <div className="bg-[#0F172A]/60 border border-[#334155] rounded-2xl p-4 space-y-3">
                      <div className="border-b border-[#334155]/80 pb-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 font-heading">
                          Supervisión
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          Consultas financieras de supervisión (no disponible para operadores).
                        </p>
                      </div>
                      {renderPermissionSwitchRow({
                        permissionKey: 'financial_balances.view',
                        title: 'Vista de Balances Financieros',
                        description:
                          'Permite consultar extractos de liquidaciones de motoqueros y balances corporativos.',
                      })}
                    </div>
                  )}

                  {/* Grupo B — Clientes */}
                  <div className="bg-[#0F172A]/60 border border-[#334155] rounded-2xl p-4 space-y-4">
                    <div className="border-b border-[#334155]/80 pb-2">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[#FDDE12] font-heading">
                        Clientes
                      </h3>
                      <p className="text-[11px] text-slate-400">
                        Control maestro de edición y autorizaciones por sección del directorio de clientes.
                      </p>
                    </div>

                    {/* Permiso Maestro */}
                    {renderPermissionSwitchRow({
                      permissionKey: 'clients.edit',
                      title: 'Edición habilitada',
                      description:
                        'Interruptor maestro del módulo Clientes. Si está en OFF, ninguna sección puede modificarse, conservando los subpermisos asignados.',
                      highlightMaster: true,
                    })}

                    {/* Subpermisos indentados */}
                    <div className="ml-3 pl-4 border-l-2 border-[#334155] space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                          Permisos de edición
                        </span>
                        {!grantedKeysSet.has('clients.edit') && (
                          <span className="text-[10px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded">
                            Maestro en OFF: los cambios se guardan pero no aplican hasta activarlo
                          </span>
                        )}
                      </div>

                      {renderPermissionSwitchRow({
                        permissionKey: 'clients.company.edit',
                        title: 'Editar Empresa',
                        description:
                          'Permite editar datos generales, tributarios y estado de empresas corporativas.',
                      })}
                      {renderPermissionSwitchRow({
                        permissionKey: 'clients.applicants.edit',
                        title: 'Editar Solicitantes',
                        description:
                          'Permite registrar, modificar y designar contacto principal de solicitantes y particulares.',
                      })}
                      {renderPermissionSwitchRow({
                        permissionKey: 'clients.contracts.edit',
                        title: 'Editar Contratos',
                        description:
                          'Permite crear, actualizar y subir documentos PDF de contratos corporativos.',
                      })}
                      {renderPermissionSwitchRow({
                        permissionKey: 'clients.tariffs.edit',
                        title: 'Editar Tarifario',
                        description:
                          'Permite crear, modificar y activar o desactivar rutas y tarifas corporativas.',
                      })}
                      {renderPermissionSwitchRow({
                        permissionKey: 'clients.favorite_drivers.edit',
                        title: 'Editar Motoqueros Favoritos',
                        description:
                          'Permite activar el modo favoritos y gestionar motoqueros favoritos de la empresa.',
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Active Permissions List */}
            <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 shadow-lg space-y-4">
              <div className="flex items-center justify-between border-b border-[#334155] pb-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-emerald-400" />
                  <h3 className="text-sm font-bold font-heading text-white">Permisos Granulares Activos</h3>
                </div>
                <span className="text-xs text-slate-400 font-mono">Total: {userPermissions.length}</span>
              </div>

              {loadingPerms ? (
                <div className="p-8 flex items-center justify-center gap-2 text-slate-400 text-xs">
                  <Loader2 className="w-4 h-4 animate-spin text-[#FDDE12]" />
                  <span>Cargando permisos del usuario...</span>
                </div>
              ) : userPermissions.length === 0 ? (
                <div className="p-8 text-center text-slate-400 space-y-2">
                  <Lock className="w-8 h-8 mx-auto text-slate-600 mb-1" />
                  <p className="text-xs font-medium">El usuario no posee permisos explícitos otorgados en `user_permissions`.</p>
                  <p className="text-[11px] text-slate-500">
                    {selectedProfile?.role === 'ADMIN'
                      ? 'Nota: El rol Administrador opera con privilegios implícitos por RLS.'
                      : 'Este usuario opera con las capacidades base predeterminadas para su rol.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {(() => {
                    const hasClientsMaster = userPermissions.some((p) => p.permission_key === 'clients.edit');
                    const hasClientSubperms = userPermissions.some(
                      (p) => p.permission_key.startsWith('clients.') && p.permission_key !== 'clients.edit'
                    );
                    if (hasClientSubperms && !hasClientsMaster) {
                      return (
                        <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-300 text-xs flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                          <span>
                            Este usuario tiene subpermisos de Clientes asignados, pero el interruptor maestro{' '}
                            <strong>Edición habilitada</strong> está desactivado. Toda edición en Clientes permanecerá bloqueada hasta activarlo.
                          </span>
                        </div>
                      );
                    }
                    if (hasClientsMaster && !hasClientSubperms) {
                      return (
                        <div className="p-3 bg-sky-500/10 border border-sky-500/30 rounded-xl text-sky-300 text-xs flex items-start gap-2">
                          <Info className="w-4 h-4 flex-shrink-0 mt-0.5" />
                          <span>
                            El interruptor maestro <strong>Edición habilitada</strong> está activo, pero no hay subpermisos de sección asignados. El usuario permanecerá en modo solo lectura hasta asignar al menos una sección.
                          </span>
                        </div>
                      );
                    }
                    return null;
                  })()}
                  {userPermissions.map((perm) => {
                    const catalogDef = GRANULAR_PERMISSIONS_CATALOG[perm.permission_key as GranularPermissionKey];
                    const label = catalogDef?.label || perm.permission_key;
                    const domain = catalogDef?.domain || 'General';
                    const isClientPerm = perm.permission_key.startsWith('clients.');
                    const isClientMaster = perm.permission_key === 'clients.edit';

                    return (
                      <div
                        key={perm.id}
                        className="p-4 bg-[#0F172A] border border-[#334155] rounded-xl flex items-center justify-between text-xs text-slate-200"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-white text-xs">{label}</span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                                isClientPerm
                                  ? 'bg-[#FDDE12]/10 text-[#FDDE12] border-[#FDDE12]/30'
                                  : 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20'
                              }`}
                            >
                              {isClientPerm
                                ? isClientMaster
                                  ? 'Clientes • Maestro'
                                  : 'Clientes • Subpermiso'
                                : domain}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400">
                            Concedido el {new Date(perm.created_at).toLocaleDateString('es-ES')}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => setPermissionToRevoke(perm.permission_key)}
                          disabled={saving}
                          className="px-3 py-1.5 bg-rose-950/60 hover:bg-rose-900 border border-rose-800 text-rose-300 rounded-lg transition-colors font-semibold text-[11px] flex items-center gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Revocar</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* Revoke Confirmation Modal */}
      {permissionToRevoke && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-rose-400">
              <AlertCircle className="w-6 h-6 flex-shrink-0" />
              <h3 className="text-base font-bold font-heading text-white">Confirmar Revocación de Permiso</h3>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              ¿Está seguro de revocar el permiso{' '}
              <strong className="text-[#FDDE12]">
                {GRANULAR_PERMISSIONS_CATALOG[permissionToRevoke as GranularPermissionKey]?.label || 'seleccionado'}
              </strong>{' '}
              a <strong>{selectedProfile?.full_name}</strong>? El usuario perderá de inmediato la facultad operativa correspondiente.
            </p>

            <div className="pt-3 border-t border-[#334155] flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setPermissionToRevoke(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmRevoke}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl text-xs font-heading uppercase shadow-md"
              >
                Sí, Revocar Permiso
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
