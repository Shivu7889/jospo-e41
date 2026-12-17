'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import AppShell from '@/components/AppShell';
import LoadingSpinner from '@/components/LoadingSpinner';
import StatsCard from '@/components/StatsCard';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/components/Toast';
import { getSupabase } from '@/lib/supabase';
import { usePlant } from '@/contexts/PlantContext';
import {
  PLANTS,
  ALL_PLANTS_ID,
  DEFAULT_PLANT_ID,
  getPlantMeta,
  normalizePlant,
} from '@/lib/plants';

export default function AdminPage() {
  const { employee, user } = useAuth();
  const { showToast } = useToast();
  const { activePlant, isOwner } = usePlant();
  const isEnterpriseOwner = Boolean(
    employee?.role === 'owner' || employee?.is_owner === true
  );
  const supabase = getSupabase();

  // Active section tab: 'users' | 'adjustments'
  const [activeSection, setActiveSection] = useState('users');

  // Loading states (SSR-safe defaults)
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingModels, setLoadingModels] = useState(true);
  const [loadingAdjustments, setLoadingAdjustments] = useState(true);
  const [submittingUser, setSubmittingUser] = useState(false);
  const [submittingAdjustment, setSubmittingAdjustment] = useState(false);
  const [actionInProgress, setActionInProgress] = useState(null); // id of employee being updated

  const isSpecificPlant = Boolean(activePlant && activePlant !== ALL_PLANTS_ID);

  // Plant state for user creation and stock adjustment
  const [newUserPlant, setNewUserPlant] = useState(isSpecificPlant ? activePlant : DEFAULT_PLANT_ID);
  const [adjustmentPlant, setAdjustmentPlant] = useState(isSpecificPlant ? activePlant : DEFAULT_PLANT_ID);

  useEffect(() => {
    if (activePlant && activePlant !== ALL_PLANTS_ID) {
      setNewUserPlant(activePlant);
      setAdjustmentPlant(activePlant);
    }
  }, [activePlant]);

  // Read URL query parameters on initial mount (e.g. /admin?section=users)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const sec = params.get('section');
      if (sec === 'users' || sec === 'adjustments') {
        setActiveSection(sec);
      }
      try {
        const cached = sessionStorage.getItem('jospo_cached_employees');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setEmployees(parsed);
            setLoadingUsers(false);
          }
        }
      } catch (e) {}
    }
  }, []);

  // Data states
  const [employees, setEmployees] = useState([]);
  const [models, setModels] = useState([]);
  const [stockMap, setStockMap] = useState({});
  const [recentAdjustments, setRecentAdjustments] = useState([]);

  // New Employee Form State
  const [showAddUserModal, setShowAddUserModal] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState('production');
  const [employeeToDelete, setEmployeeToDelete] = useState(null);
  const [deletingEmployee, setDeletingEmployee] = useState(false);
  const [showPurgeModal, setShowPurgeModal] = useState(false);
  const [purgingEmployees, setPurgingEmployees] = useState(false);

  const nonOwnerEmployeesCount = useMemo(() => {
    return employees.filter((e) => e.id !== employee?.id && e.role !== 'owner').length;
  }, [employees, employee]);

  // Stock Adjustment Form State
  const [selectedModelId, setSelectedModelId] = useState('');
  const [adjustmentType, setAdjustmentType] = useState('add'); // 'add' | 'deduct'
  const [adjustmentQuantity, setAdjustmentQuantity] = useState(1);
  const [adjustmentReason, setAdjustmentReason] = useState('');

  // Confirmation Modal for Adjustment
  const [showConfirmAdjustmentModal, setShowConfirmAdjustmentModal] = useState(false);

  // 1. Fetch Employees via cached /api/admin/users endpoint (without employees.length dep causing double-fetch)
  const fetchEmployees = useCallback(async (forceRefresh = false) => {
    try {
      const res = await fetch(`/api/admin/users${forceRefresh ? '?refresh=true' : ''}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load employees');

      const list = json.data || [];
      setEmployees(list);
      if (typeof window !== 'undefined') {
        try {
          sessionStorage.setItem('jospo_cached_employees', JSON.stringify(list));
        } catch (e) {}
      }
    } catch (err) {
      console.error('Error fetching employees:', err);
      showToast(err.message || 'Failed to load employees', 'error');
    } finally {
      setLoadingUsers(false);
    }
  }, [showToast]);

  // 2. Fetch Models & Current Stock for adjustmentPlant via single cached /api/stock call
  const fetchModelsAndStock = useCallback(async (targetPlant = adjustmentPlant, forceRefresh = false) => {
    try {
      setLoadingModels(true);
      const stockRes = await fetch(
        `/api/stock?plant=${encodeURIComponent(targetPlant)}${forceRefresh ? '&refresh=true' : ''}`
      );
      if (stockRes.ok) {
        const json = await stockRes.json();
        if (json.success && Array.isArray(json.currentStock)) {
          const derivedModels = json.currentStock
            .map((s) => ({
              id: s.model_id,
              name: s.model_name,
              code: s.model_code,
              is_active: true,
              manufacturing_plant: s.manufacturing_plant,
            }))
            .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
          const sm = {};
          json.currentStock.forEach((s) => {
            sm[s.model_id] = s.current_stock;
          });
          setModels(derivedModels);
          setStockMap(sm);
          return;
        }
      }
    } catch (err) {
      console.error('Error fetching models and stock:', err);
    } finally {
      setLoadingModels(false);
    }
  }, [adjustmentPlant]);

  // 3. Fetch Recent Stock Adjustments via cached /api/stock/ledger endpoint
  const fetchRecentAdjustments = useCallback(async (forceRefresh = false) => {
    try {
      setLoadingAdjustments(true);
      const plantFilterParam = isSpecificPlant ? activePlant : 'ALL';
      const res = await fetch(
        `/api/stock/ledger?plant=${encodeURIComponent(plantFilterParam)}&type=adjustment&page=1&page_size=20${forceRefresh ? '&refresh=true' : ''}`
      );
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to load adjustments');
      const normalized = (json.entries || []).map((row) => ({
        ...row,
        cooler_models: row.cooler_models || { name: row.model_name, code: row.model_code },
        employees: row.employees || { name: row.employee_name },
      }));
      setRecentAdjustments(normalized);
    } catch (err) {
      console.error('Error fetching adjustments:', err);
    } finally {
      setLoadingAdjustments(false);
    }
  }, [activePlant, isSpecificPlant]);

  useEffect(() => {
    if (!employee || !['admin', 'owner'].includes(employee.role)) return;
    fetchEmployees();
    fetchRecentAdjustments();
  }, [employee, fetchEmployees, fetchRecentAdjustments]);

  useEffect(() => {
    if (!employee || !['admin', 'owner'].includes(employee.role)) return;
    fetchModelsAndStock(adjustmentPlant);
  }, [employee, adjustmentPlant, fetchModelsAndStock]);

  // Handle Add Employee Submit
  const handleAddEmployee = async (e) => {
    e.preventDefault();
    if (!newUserName.trim() || !newUserEmail.trim()) {
      showToast('Name and email are required.', 'warning');
      return;
    }

    if (!newUserPassword || newUserPassword.length < 6) {
      showToast('Password must be at least 6 characters long.', 'warning');
      return;
    }

    const payload = {
      name: newUserName.trim(),
      email: newUserEmail.trim(),
      password: newUserPassword,
      role: newUserRole,
      plant: newUserPlant,
      is_active: true,
    };

    try {
      setSubmittingUser(true);

      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Failed to create employee profile');
      }

      showToast(json?.message || `Employee "${newUserName}" created successfully!`, 'success');
      setShowAddUserModal(false);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setNewUserRole('production');
      setNewUserPlant(DEFAULT_PLANT_ID);
      await fetchEmployees(true);
    } catch (err) {
      console.error('Error adding employee:', err);
      showToast(err.message || 'Error adding employee', 'error');
    } finally {
      setSubmittingUser(false);
    }
  };

  // Handle Toggle Active/Inactive
  const handleToggleActive = async (emp) => {
    if (emp.id === employee?.id) {
      showToast('You cannot deactivate your own account.', 'warning');
      return;
    }

    try {
      setActionInProgress(emp.id);
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: emp.id,
          is_active: !emp.is_active,
        }),
      });

      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to update employee status');

      showToast(
        `Employee ${emp.name} marked as ${!emp.is_active ? 'Active' : 'Inactive'}`,
        'success'
      );
      await fetchEmployees(true);
    } catch (err) {
      console.error('Error toggling employee status:', err);
      showToast(err.message || 'Failed to update employee', 'error');
    } finally {
      setActionInProgress(null);
    }
  };

  // Handle Role Change
  const handleChangeRole = async (emp, newRole) => {
    if (emp.id === employee?.id && newRole !== 'admin' && newRole !== 'owner') {
      showToast('You cannot remove admin/owner privileges from your own account.', 'warning');
      return;
    }

    try {
      setActionInProgress(emp.id);
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: emp.id,
          role: newRole,
        }),
      });

      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to update employee role');

      showToast(`Role for ${emp.name} updated to ${newRole}`, 'success');
      await fetchEmployees(true);
    } catch (err) {
      console.error('Error updating role:', err);
      showToast(err.message || 'Failed to update role', 'error');
    } finally {
      setActionInProgress(null);
    }
  };

  // Handle Plant Change
  const handleChangePlant = async (emp, newPlant) => {
    try {
      setActionInProgress(emp.id);
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: emp.id,
          plant: newPlant,
        }),
      });

      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to update employee plant');

      showToast(`Assigned ${emp.name} to ${newPlant}`, 'success');
      await fetchEmployees(true);
    } catch (err) {
      console.error('Error updating plant assignment:', err);
      showToast(err.message || 'Failed to update plant assignment', 'error');
    } finally {
      setActionInProgress(null);
    }
  };

  // Handle Delete Single Employee Profile (Owner only)
  const handleConfirmDeleteEmployee = async () => {
    if (!employeeToDelete) return;
    try {
      setDeletingEmployee(true);
      const res = await fetch(`/api/admin/users?id=${encodeURIComponent(employeeToDelete.id)}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to delete employee profile');

      showToast(json.message || `Deleted employee "${employeeToDelete.name}"`, 'success');
      setEmployeeToDelete(null);
      await fetchEmployees(true);
    } catch (err) {
      console.error('Error deleting employee:', err);
      showToast(err.message || 'Error deleting employee', 'error');
    } finally {
      setDeletingEmployee(false);
    }
  };

  // Handle Purge All Non-Owner Employees (Owner only)
  const handleConfirmPurgeAll = async () => {
    try {
      setPurgingEmployees(true);
      const res = await fetch('/api/admin/users?action=purge_all', {
        method: 'DELETE',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to purge employees');

      showToast(json.message || 'All non-owner employees successfully purged', 'success');
      setShowPurgeModal(false);
      await fetchEmployees(true);
    } catch (err) {
      console.error('Error purging employees:', err);
      showToast(err.message || 'Error purging employees', 'error');
    } finally {
      setPurgingEmployees(false);
    }
  };

  // Handle Stock Adjustment Submit
  const handlePerformStockAdjustment = async () => {
    if (!selectedModelId) {
      showToast('Please select a cooler model to adjust.', 'warning');
      return;
    }
    const qty = parseInt(adjustmentQuantity, 10);
    if (isNaN(qty) || qty <= 0) {
      showToast('Quantity must be a positive number.', 'warning');
      return;
    }
    if (!adjustmentReason.trim()) {
      showToast('Audit reason is required for stock adjustments.', 'warning');
      return;
    }

    try {
      setSubmittingAdjustment(true);

      const res = await fetch('/api/stock/adjust', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model_id: selectedModelId,
          plant: adjustmentPlant,
          adjustment_type: adjustmentType,
          quantity: qty,
          reason: adjustmentReason.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to record stock adjustment');
      }

      // Clear client session caches so /stock and /dashboard reflect updated inventory immediately
      if (typeof window !== 'undefined') {
        try {
          Object.keys(sessionStorage).forEach((k) => {
            if (k.startsWith('jospo_cached_stock_') || k.startsWith('jospo_dashboard_cache')) {
              sessionStorage.removeItem(k);
            }
          });
        } catch (e) {}
      }

      showToast(data.message || 'Stock adjustment recorded successfully', 'success');

      // Reset form
      setShowConfirmAdjustmentModal(false);
      setSelectedModelId('');
      setAdjustmentQuantity(1);
      setAdjustmentReason('');

      // Refresh data in parallel
      await Promise.all([
        fetchModelsAndStock(adjustmentPlant, true),
        fetchRecentAdjustments(true),
      ]);
    } catch (err) {
      console.error('Error performing stock adjustment:', err);
      showToast(err.message || 'Failed to record stock adjustment', 'error');
    } finally {
      setSubmittingAdjustment(false);
    }
  };

  // Filter employees strictly to activePlant when inside a specific plant
  const visibleEmployees = useMemo(() => {
    if (!isSpecificPlant) return employees;
    const targetNorm = normalizePlant(activePlant);
    return employees.filter((emp) => {
      if (!emp.plant || emp.plant === ALL_PLANTS_ID) return false;
      return normalizePlant(emp.plant) === targetNorm;
    });
  }, [employees, isSpecificPlant, activePlant]);

  // Aggregate Stats
  const stats = useMemo(() => {
    const totalEmps = visibleEmployees.length;
    const activeEmps = visibleEmployees.filter((e) => e.is_active).length;
    const totalActiveModels = models.filter((m) => m.is_active).length;
    const totalAdjustmentsCount = recentAdjustments.length;

    return { totalEmps, activeEmps, totalActiveModels, totalAdjustmentsCount };
  }, [visibleEmployees, models, recentAdjustments]);

  return (
    <AppShell allowedRoles={['admin', 'owner']}>
      <div className="space-y-6">
        {/* Top Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-gray-900 tracking-tight">
              System Administration
            </h1>
            <p className="mt-1 text-sm text-gray-600">
              Manage workforce permissions and perform audited emergency stock corrections.
            </p>
          </div>
          <div className="flex items-center space-x-2">
            <span className="badge-info text-xs py-1 px-3">🛡️ Admin Console</span>
          </div>
        </div>

        {/* Top Stats Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
          <StatsCard
            title="Total Employees"
            value={stats.totalEmps}
            icon="👥"
            color="indigo"
            subtitle={`${stats.activeEmps} active accounts`}
          />
          <StatsCard
            title="Cooler Models"
            value={stats.totalActiveModels}
            icon="⚙️"
            color="blue"
            subtitle="Catalog models active"
          />
          <StatsCard
            title="Stock Adjustments"
            value={stats.totalAdjustmentsCount}
            icon="⚖️"
            color="amber"
            subtitle="Audited ledger entries"
          />
        </div>

        {/* Section Tabs */}
        <div className="border-b border-gray-200">
          <nav className="-mb-px flex space-x-2 sm:space-x-4 overflow-x-auto" aria-label="Admin tabs">
            {[
              { id: 'users', label: 'Employee Management', icon: '👥' },
              { id: 'adjustments', label: 'Stock Adjustment (Audited)', icon: '⚖️' },
            ].map((tab) => {
              const active = activeSection === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveSection(tab.id)}
                  className={`whitespace-nowrap pb-3 px-3 sm:px-4 border-b-2 text-xs sm:text-sm font-semibold flex items-center space-x-2 transition-colors ${
                    active
                      ? 'border-primary-600 text-primary-700'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                  }`}
                >
                  <span>{tab.icon}</span>
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* SECTION 1: EMPLOYEE MANAGEMENT */}
        {activeSection === 'users' && (
          <div className="space-y-5 animate-fadeIn">
            {/* Header & Add User / Purge Controls */}
            <div className="card p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div>
                <div className="flex items-center space-x-2">
                  <h3 className="text-sm font-bold text-gray-900">Registered Staff & Role Permissions</h3>
                  {isEnterpriseOwner ? (
                    <span className="bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-extrabold px-2.5 py-0.5 rounded-full inline-flex items-center space-x-1">
                      <span>👑</span>
                      <span>Owner Only Access</span>
                    </span>
                  ) : (
                    <span className="bg-gray-100 text-gray-600 border border-gray-200 text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center space-x-1">
                      <span>🔒</span>
                      <span>Read Only Mode</span>
                    </span>
                  )}
                </div>
                <p className="text-xs text-gray-500 mt-0.5">
                  {isEnterpriseOwner
                    ? 'Only you as the Enterprise Owner can create new staff, change roles, assign plants, or delete profiles.'
                    : 'Employee account creation and modifications are strictly restricted to the Enterprise Owner.'}
                </p>
              </div>

              {isEnterpriseOwner ? (
                <div className="flex flex-wrap items-center gap-2">
                  {nonOwnerEmployeesCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowPurgeModal(true)}
                      className="bg-red-50 hover:bg-red-100 text-red-700 border border-red-300 text-xs py-2 px-3 rounded-lg inline-flex items-center space-x-1.5 shadow-xs font-bold transition-colors"
                      title="Delete all non-owner employee accounts"
                    >
                      <span>🗑️</span>
                      <span>Purge Non-Owners ({nonOwnerEmployeesCount})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowAddUserModal(true)}
                    className="btn-primary text-xs py-2 px-4 inline-flex items-center space-x-2 shadow-sm font-bold"
                  >
                    <span>+</span>
                    <span>Add Employee Profile</span>
                  </button>
                </div>
              ) : (
                <span className="text-xs text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-lg font-semibold inline-flex items-center space-x-1">
                  <span>🔒</span>
                  <span>Modifications restricted to Owner</span>
                </span>
              )}
            </div>

            {/* Instruction / Security Notice */}
            {isEnterpriseOwner ? (
              <div className="bg-purple-50/70 border border-purple-200 rounded-xl p-3.5 text-xs text-purple-900 flex items-start space-x-3">
                <span className="text-lg">👑</span>
                <div className="space-y-1">
                  <p className="font-semibold">Enterprise Owner Staff Authority:</p>
                  <p className="text-purple-800 leading-relaxed">
                    You have sole authority to manage system accounts. When you delete an employee, all their past production entries, dispatches, and ledger transactions are <strong>automatically reassigned to you</strong> so no historical audit logs are ever lost.
                  </p>
                </div>
              </div>
            ) : (
              <div className="bg-amber-50 border-l-4 border-amber-500 rounded-r-xl p-3.5 text-xs text-amber-900 flex items-start space-x-3">
                <span className="text-xl">🔒</span>
                <div className="space-y-1">
                  <p className="font-bold">Staff Management is Locked to Enterprise Owner</p>
                  <p className="text-amber-800 leading-relaxed">
                    You are viewing the staff directory in read-only mode. Only the Enterprise Owner (<code>admin@jospo.com</code>) has administrative rights to create, edit, activate, or delete employee accounts.
                  </p>
                </div>
              </div>
            )}

            {/* Employees Table */}
            <div className="card p-0 overflow-hidden border border-gray-200">
              {loadingUsers ? (
                <div className="py-16 text-center">
                  <LoadingSpinner message="Loading employee directory..." size="md" />
                </div>
              ) : visibleEmployees.length === 0 ? (
                <div className="py-16 text-center text-xs text-gray-500">
                  <div className="text-3xl mb-2">👥</div>
                  <p className="font-semibold text-gray-700">
                    {isSpecificPlant ? `No employee records found for ${activePlant}` : 'No employee records found'}
                  </p>
                  <p className="mt-1">Add your first employee profile above.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-gray-200 text-xs sm:text-sm">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-3 text-left font-semibold text-gray-600 uppercase tracking-wider">
                          Employee
                        </th>
                        <th className="px-4 py-3 text-left font-semibold text-gray-600 uppercase tracking-wider">
                          Assigned Plant
                        </th>
                        <th className="px-4 py-3 text-left font-semibold text-gray-600 uppercase tracking-wider">
                          Role
                        </th>
                        <th className="px-4 py-3 text-center font-semibold text-gray-600 uppercase tracking-wider">
                          Status
                        </th>
                        <th className="px-4 py-3 text-left font-semibold text-gray-600 uppercase tracking-wider">
                          Employee ID
                        </th>
                        <th className="px-4 py-3 text-right font-semibold text-gray-600 uppercase tracking-wider">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 bg-white">
                      {visibleEmployees.map((emp) => {
                        const isSelf = emp.id === employee?.id;
                        const isEmpOwner = emp.role === 'owner' || emp.is_owner === true;
                        return (
                          <tr key={emp.id} className="hover:bg-gray-50">
                            <td className="px-4 py-3">
                              <div className="flex items-center space-x-3">
                                <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs ${
                                  isEmpOwner ? 'bg-amber-100 text-amber-800' : 'bg-primary-100 text-primary-700'
                                }`}>
                                  {isEmpOwner ? '👑' : emp.name.charAt(0).toUpperCase()}
                                </div>
                                <div>
                                  <div className="font-semibold text-gray-900 flex items-center gap-1.5">
                                    <span>{emp.name}</span>
                                    {isSelf && (
                                      <span className="text-[10px] bg-primary-100 text-primary-800 font-bold px-1.5 py-0.5 rounded">
                                        You
                                      </span>
                                    )}
                                    {isEmpOwner && !isSelf && (
                                      <span className="text-[10px] bg-amber-100 text-amber-800 font-bold px-1.5 py-0.5 rounded border border-amber-300">
                                        Owner
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-xs text-gray-500">{emp.email}</div>
                                </div>
                              </div>
                            </td>

                            {/* Assigned Plant selector / badge */}
                            <td className="px-4 py-3">
                              {isEmpOwner ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-900 border border-amber-300">
                                  <span>👑</span> All Plants (Owner)
                                </span>
                              ) : isEnterpriseOwner ? (
                                <select
                                  value={emp.plant || DEFAULT_PLANT_ID}
                                  onChange={(e) => handleChangePlant(emp, e.target.value)}
                                  disabled={actionInProgress === emp.id}
                                  className="text-xs font-semibold rounded-lg px-2 py-1 border border-blue-200 focus:ring-1 focus:ring-primary-500 bg-blue-50 text-blue-900"
                                >
                                  {PLANTS.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      🏭 {p.id} ({p.name})
                                    </option>
                                  ))}
                                  {(emp.role === 'admin' || emp.role === 'owner') && (
                                    <option value="ALL">🌐 ALL (All Plants)</option>
                                  )}
                                </select>
                              ) : (
                                <span className="text-xs font-semibold px-2 py-1 bg-gray-100 text-gray-700 rounded-lg">
                                  🏭 {emp.plant || DEFAULT_PLANT_ID}
                                </span>
                              )}
                            </td>

                            {/* Role selector dropdown / badge */}
                            <td className="px-4 py-3">
                              {isEnterpriseOwner ? (
                                <select
                                  value={emp.role}
                                  onChange={(e) => handleChangeRole(emp, e.target.value)}
                                  disabled={actionInProgress === emp.id || isSelf}
                                  className={`text-xs font-semibold rounded-lg px-2 py-1 border border-gray-300 focus:ring-1 focus:ring-primary-500 ${
                                    emp.role === 'owner'
                                      ? 'bg-amber-100 text-amber-900 border-amber-300 font-bold'
                                      : emp.role === 'admin'
                                      ? 'bg-purple-50 text-purple-800 border-purple-200'
                                      : emp.role === 'production'
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  }`}
                                >
                                  <option value="production">Production</option>
                                  <option value="dispatch">Dispatch</option>
                                  <option value="admin">Admin</option>
                                  <option value="owner">👑 Owner</option>
                                </select>
                              ) : (
                                <span
                                  className={`inline-block text-xs font-semibold px-2.5 py-0.5 rounded-full ${
                                    emp.role === 'owner'
                                      ? 'bg-amber-100 text-amber-900 border border-amber-300 font-bold'
                                      : emp.role === 'admin'
                                      ? 'bg-purple-100 text-purple-800'
                                      : emp.role === 'production'
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                  }`}
                                >
                                  {emp.role === 'owner' ? '👑 Owner' : emp.role?.toUpperCase()}
                                </span>
                              )}
                            </td>

                            {/* Active/Inactive Badge */}
                            <td className="px-4 py-3 text-center">
                              {emp.is_active ? (
                                <span className="badge-success">Active</span>
                              ) : (
                                <span className="badge-danger">Inactive</span>
                              )}
                            </td>

                            {/* UUID */}
                            <td className="px-4 py-3">
                              <span className="font-mono text-xs text-gray-500 truncate max-w-[140px] block" title={emp.id}>
                                {emp.id}
                              </span>
                            </td>

                            {/* Actions Column */}
                            <td className="px-4 py-3 text-right">
                              {isEnterpriseOwner ? (
                                <div className="flex items-center justify-end space-x-2">
                                  {/* Toggle Active Button */}
                                  <button
                                    type="button"
                                    onClick={() => handleToggleActive(emp)}
                                    disabled={actionInProgress === emp.id || isSelf}
                                    className={`text-xs px-2.5 py-1 rounded-md font-semibold transition-colors ${
                                      emp.is_active
                                        ? 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                                        : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                    } ${isSelf ? 'opacity-40 cursor-not-allowed' : ''}`}
                                    title={isSelf ? 'Cannot deactivate self' : 'Toggle active state'}
                                  >
                                    {emp.is_active ? 'Deactivate' : 'Activate'}
                                  </button>

                                  {/* Delete Button (Owner only, cannot delete self or other owner) */}
                                  {!isSelf && !isEmpOwner && (
                                    <button
                                      type="button"
                                      onClick={() => setEmployeeToDelete(emp)}
                                      disabled={actionInProgress === emp.id}
                                      className="text-xs px-2.5 py-1 rounded-md font-bold text-red-600 hover:text-red-800 hover:bg-red-50 border border-transparent hover:border-red-200 transition-colors inline-flex items-center space-x-1"
                                      title={`Delete ${emp.name}`}
                                    >
                                      <span>🗑️</span>
                                      <span>Delete</span>
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <span className="text-xs text-gray-400 font-medium">View Only</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* SECTION 2: STOCK ADJUSTMENT (EMERGENCY USE) */}
        {activeSection === 'adjustments' && (
          <div className="space-y-6 animate-fadeIn">
            {/* Warning Callout Banner */}
            <div className="bg-amber-50 border-l-4 border-amber-500 p-4 rounded-r-xl">
              <div className="flex items-start">
                <span className="text-2xl mr-3">⚠️</span>
                <div>
                  <h4 className="text-sm font-bold text-amber-900">
                    Caution: Stock Adjustments are Audited
                  </h4>
                  <p className="mt-1 text-xs text-amber-800 leading-relaxed">
                    Stock adjustments bypass physical production cycles and dispatch scanner logs. Every single adjustment is permanently written to the <code>stock_transactions</code> ledger with your employee signature, quantity delta, and audit reason. Use only for reconciling physical inventory discrepancies, damaged units, or test corrections.
                  </p>
                </div>
              </div>
            </div>

            {/* Adjustment Form Card */}
            <div className="card space-y-4">
              <div className="border-b border-gray-100 pb-3 flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-gray-900">New Emergency Adjustment</h3>
                  <p className="text-xs text-gray-500">Record a manual correction to active cooler model stock</p>
                </div>
                <span className="text-xl">⚖️</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Target Plant for Adjustment */}
                <div className="sm:col-span-2">
                  <label htmlFor="adjustPlant" className="label text-xs">
                    Target Plant <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="adjustPlant"
                    value={adjustmentPlant}
                    onChange={(e) => setAdjustmentPlant(e.target.value)}
                    className="input-field text-sm py-2 font-semibold"
                  >
                    {PLANTS.map((p) => (
                      <option key={p.id} value={p.id}>
                        🏭 {p.id} — {p.name} ({p.city})
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-gray-500 mt-1">
                    Select which manufacturing plant&apos;s physical inventory balance is being adjusted.
                  </p>
                </div>

                {/* Select Model */}
                <div className="sm:col-span-2">
                  <label htmlFor="adjustModel" className="label text-xs">
                    Cooler Model <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="adjustModel"
                    value={selectedModelId}
                    onChange={(e) => setSelectedModelId(e.target.value)}
                    className="input-field text-sm py-2"
                  >
                    <option value="">-- Choose Cooler Model to Adjust --</option>
                    {models.map((m) => {
                      const stock = stockMap[m.id] ?? 0;
                      return (
                        <option key={m.id} value={m.id}>
                          {m.code} - {m.name} (Current Stock at {adjustmentPlant}: {stock} units)
                        </option>
                      );
                    })}
                  </select>
                </div>

                {/* Adjustment Type: Add or Deduct */}
                <div>
                  <label className="label text-xs">
                    Adjustment Type <span className="text-red-500">*</span>
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setAdjustmentType('add')}
                      className={`py-2 px-3 rounded-lg text-xs font-bold border transition-all flex items-center justify-center space-x-1.5 ${
                        adjustmentType === 'add'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-400 ring-2 ring-emerald-200'
                          : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
                      }`}
                    >
                      <span>➕</span>
                      <span>Add Stock (+)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setAdjustmentType('deduct')}
                      className={`py-2 px-3 rounded-lg text-xs font-bold border transition-all flex items-center justify-center space-x-1.5 ${
                        adjustmentType === 'deduct'
                          ? 'bg-rose-50 text-rose-700 border-rose-400 ring-2 ring-rose-200'
                          : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
                      }`}
                    >
                      <span>➖</span>
                      <span>Deduct Stock (-)</span>
                    </button>
                  </div>
                </div>

                {/* Quantity */}
                <div>
                  <label htmlFor="adjustQty" className="label text-xs">
                    Quantity to Adjust <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="adjustQty"
                    type="number"
                    min="1"
                    value={adjustmentQuantity}
                    onChange={(e) => setAdjustmentQuantity(e.target.value)}
                    className="input-field text-sm py-2"
                  />
                </div>

                {/* Audit Reason */}
                <div className="sm:col-span-2">
                  <label htmlFor="adjustReason" className="label text-xs">
                    Audit Reason & Justification <span className="text-red-500">*</span>
                  </label>
                  <textarea
                    id="adjustReason"
                    rows={2}
                    required
                    placeholder="e.g., Annual warehouse physical count discrepancy (+3 units), Water tank cracked in transit (-1 unit)..."
                    value={adjustmentReason}
                    onChange={(e) => setAdjustmentReason(e.target.value)}
                    className="input-field text-xs sm:text-sm"
                  />
                </div>
              </div>

              {/* Current vs Projected Stock Preview */}
              {selectedModelId && (
                <div className="bg-gray-50 rounded-xl p-3 border border-gray-200 text-xs flex items-center justify-between">
                  <div>
                    <span className="text-gray-500">Current Stock at {adjustmentPlant}: </span>
                    <strong className="text-gray-900">{stockMap[selectedModelId] ?? 0} units</strong>
                  </div>
                  <span className="text-gray-400">→</span>
                  <div>
                    <span className="text-gray-500">Projected Stock at {adjustmentPlant}: </span>
                    <strong className="text-primary-700 font-bold">
                      {(stockMap[selectedModelId] ?? 0) +
                        (adjustmentType === 'add'
                          ? Number(adjustmentQuantity) || 0
                          : -(Number(adjustmentQuantity) || 0))}{' '}
                      units
                    </strong>
                  </div>
                </div>
              )}

              <div className="pt-3 border-t border-gray-100 flex justify-end">
                <button
                  type="button"
                  disabled={
                    !selectedModelId ||
                    !adjustmentReason.trim() ||
                    Number(adjustmentQuantity) <= 0
                  }
                  onClick={() => setShowConfirmAdjustmentModal(true)}
                  className="btn-primary text-xs py-2 px-5 inline-flex items-center space-x-1.5"
                >
                  <span>Review & Apply Adjustment</span>
                  <span>→</span>
                </button>
              </div>
            </div>

            {/* Recent Adjustments Audit Log */}
            <div className="card p-0 overflow-hidden border border-gray-200">
              <div className="p-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-gray-700">
                    Recent Audited Adjustments Log
                  </h4>
                  <p className="text-[11px] text-gray-500">Latest manual inventory overrides</p>
                </div>
                <button
                  type="button"
                  onClick={() => fetchRecentAdjustments(true)}
                  className="text-xs text-primary-600 hover:text-primary-800 font-semibold"
                >
                  Refresh Log
                </button>
              </div>

              {loadingAdjustments ? (
                <div className="py-12 text-center">
                  <LoadingSpinner message="Loading audit history..." size="sm" />
                </div>
              ) : recentAdjustments.length === 0 ? (
                <div className="py-12 text-center text-xs text-gray-500">
                  <p>No emergency adjustments recorded yet. Inventory is fully aligned with production and dispatch logs.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-gray-200 text-xs sm:text-sm">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-2.5 text-left font-semibold text-gray-600">Timestamp</th>
                        <th className="px-4 py-2.5 text-left font-semibold text-gray-600">Plant</th>
                        <th className="px-4 py-2.5 text-left font-semibold text-gray-600">Model</th>
                        <th className="px-4 py-2.5 text-right font-semibold text-gray-600">Adjustment</th>
                        <th className="px-4 py-2.5 text-left font-semibold text-gray-600">Officer</th>
                        <th className="px-4 py-2.5 text-left font-semibold text-gray-600">Audit Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 bg-white">
                      {recentAdjustments.map((tx) => (
                        <tr key={tx.id} className="hover:bg-gray-50">
                          <td className="px-4 py-2.5 whitespace-nowrap text-gray-500 text-xs">
                            {new Date(tx.created_at).toLocaleString()}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                              🏭 {tx.plant || 'E41 G2'}
                            </span>
                          </td>
                          <td className="px-4 py-2.5">
                            <span className="font-mono font-bold text-primary-700">
                              {tx.cooler_models?.code}
                            </span>
                            <span className="block text-gray-500 text-[11px]">
                              {tx.cooler_models?.name}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right font-extrabold whitespace-nowrap">
                            <span className={tx.quantity >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                              {tx.quantity >= 0 ? `+${tx.quantity}` : tx.quantity} units
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-gray-700 whitespace-nowrap">
                            {tx.employees?.name || 'Admin'}
                          </td>
                          <td className="px-4 py-2.5 text-gray-600 text-xs truncate max-w-xs">
                            {tx.notes}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* MODAL: ADD EMPLOYEE PROFILE */}
        {showAddUserModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
            <div className="card max-w-md w-full p-6 shadow-2xl animate-scaleUp">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3 mb-4">
                <div className="flex items-center space-x-2.5">
                  <span className="text-xl">👤</span>
                  <h3 className="text-base font-bold text-gray-900">Add Employee Profile</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAddUserModal(false)}
                  className="text-gray-400 hover:text-gray-600 p-1"
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleAddEmployee} className="space-y-4 text-xs">
                <div>
                  <label htmlFor="newUserName" className="label text-xs">
                    Full Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="newUserName"
                    type="text"
                    required
                    placeholder="e.g. Vikram Sharma"
                    value={newUserName}
                    onChange={(e) => setNewUserName(e.target.value)}
                    className="input-field text-xs bg-white"
                  />
                </div>

                <div>
                  <label htmlFor="newUserEmail" className="label text-xs">
                    Email Address (Login ID) <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="newUserEmail"
                    type="email"
                    required
                    placeholder="e.g. vikram@jospo.com"
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    className="input-field text-xs bg-white"
                  />
                </div>

                <div>
                  <label htmlFor="newUserPassword" className="label text-xs">
                    Login Password (min 6 characters) <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="newUserPassword"
                    type="password"
                    required
                    placeholder="••••••••"
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    className="input-field text-xs bg-white font-mono"
                  />
                  <p className="text-[11px] text-gray-500 mt-1">
                    Employee will immediately use this email and password to log in.
                  </p>
                </div>

                <div>
                  <label htmlFor="newUserPlant" className="label text-xs">
                    Assigned Manufacturing Plant <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="newUserPlant"
                    value={newUserPlant}
                    onChange={(e) => setNewUserPlant(e.target.value)}
                    className="input-field text-xs bg-white"
                  >
                    {PLANTS.map((p) => (
                      <option key={p.id} value={p.id}>
                        🏭 {p.id} — {p.name} ({p.city})
                      </option>
                    ))}
                    <option value="ALL">🌐 ALL — Multi-Plant Oversight</option>
                  </select>
                  <p className="text-[11px] text-gray-500 mt-1">
                    Staff will strictly only see this plant&apos;s inventory, dispatches, and production entries.
                  </p>
                </div>

                <div>
                  <label htmlFor="newUserRole" className="label text-xs">
                    System Role <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="newUserRole"
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value)}
                    className="input-field text-xs"
                  >
                    <option value="production">Production (Manufacturing Entries & View Stock)</option>
                    <option value="dispatch">Dispatch (QR Scanning, Loading & Vehicle Outward)</option>
                    <option value="admin">Admin (Full System Permissions & Reports)</option>
                    <option value="owner">👑 Owner (Multi-Plant Oversight & Consolidated Control)</option>
                  </select>
                </div>

                <div className="pt-3 border-t border-gray-100 flex justify-end space-x-2">
                  <button
                    type="button"
                    onClick={() => setShowAddUserModal(false)}
                    disabled={submittingUser}
                    className="btn-secondary text-xs py-2 px-4"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submittingUser}
                    className="btn-primary text-xs py-2 px-5"
                  >
                    {submittingUser ? 'Saving...' : 'Create Employee Profile'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL: CONFIRM STOCK ADJUSTMENT */}
        {showConfirmAdjustmentModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
            <div className="card max-w-md w-full p-6 shadow-2xl animate-scaleUp">
              <div className="flex items-center space-x-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center text-xl">
                  ⚠️
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">Confirm Stock Adjustment</h3>
                  <p className="text-xs text-amber-700 font-semibold">Audited Ledger Operation</p>
                </div>
              </div>

              <div className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 mb-4 text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-gray-500">Target Plant:</span>
                  <span className="font-bold text-gray-900">🏭 {adjustmentPlant}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Model:</span>
                  <span className="font-bold text-gray-900">
                    {models.find((m) => m.id === selectedModelId)?.name}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Action:</span>
                  <span
                    className={`font-bold ${
                      adjustmentType === 'add' ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {adjustmentType === 'add' ? 'ADD (+)' : 'DEDUCT (-)'} {adjustmentQuantity} units
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Stock Balance ({adjustmentPlant}):</span>
                  <span className="font-mono font-bold text-gray-900">
                    {stockMap[selectedModelId] ?? 0} units →{' '}
                    <span className="text-primary-700">
                      {(stockMap[selectedModelId] ?? 0) +
                        (adjustmentType === 'add'
                          ? Number(adjustmentQuantity) || 0
                          : -(Number(adjustmentQuantity) || 0))}{' '}
                      units
                    </span>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Reason:</span>
                  <span className="font-medium text-gray-900 italic">{adjustmentReason}</span>
                </div>
              </div>

              <p className="text-xs text-gray-600 mb-6 leading-relaxed">
                This transaction will permanently modify stock calculations in the <code>current_stock</code> view and will be logged under your employee profile.
              </p>

              <div className="flex justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => setShowConfirmAdjustmentModal(false)}
                  disabled={submittingAdjustment}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handlePerformStockAdjustment}
                  disabled={submittingAdjustment}
                  className="btn-danger text-xs py-2 px-4 shadow-sm"
                >
                  {submittingAdjustment ? 'Applying...' : 'Confirm Adjustment'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* MODAL: CONFIRM SINGLE EMPLOYEE DELETION */}
        {employeeToDelete && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
            <div className="card max-w-md w-full p-6 shadow-2xl animate-scaleUp">
              <div className="flex items-center space-x-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-red-100 text-red-600 flex items-center justify-center text-xl">
                  🗑️
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">Delete Employee Profile</h3>
                  <p className="text-xs text-red-600 font-semibold">Irreversible Account Removal</p>
                </div>
              </div>

              <div className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 mb-4 text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-gray-500">Employee Name:</span>
                  <span className="font-bold text-gray-900">{employeeToDelete.name}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Email Address:</span>
                  <span className="font-mono text-gray-700">{employeeToDelete.email}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Role & Plant:</span>
                  <span className="font-semibold text-gray-900 uppercase">
                    {employeeToDelete.role} • {employeeToDelete.plant || 'E41 G2'}
                  </span>
                </div>
              </div>

              <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-xs text-emerald-900 mb-5 flex items-start space-x-2">
                <span>🛡️</span>
                <div>
                  <p className="font-semibold">Audit Trail Safe Reassignment:</p>
                  <p className="text-emerald-800 text-[11px] mt-0.5">
                    Any past production entries, dispatch loading logs, and stock transactions created by this employee will be safely reassigned to your Owner account so zero data is lost.
                  </p>
                </div>
              </div>

              <div className="flex justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => setEmployeeToDelete(null)}
                  disabled={deletingEmployee}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteEmployee}
                  disabled={deletingEmployee}
                  className="btn-danger text-xs py-2 px-4 shadow-sm font-bold bg-red-600 hover:bg-red-700 text-white"
                >
                  {deletingEmployee ? 'Deleting...' : 'Yes, Delete Employee'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* MODAL: PURGE ALL NON-OWNER EMPLOYEES */}
        {showPurgeModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
            <div className="card max-w-lg w-full p-6 shadow-2xl animate-scaleUp">
              <div className="flex items-center space-x-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-red-100 text-red-600 flex items-center justify-center text-xl">
                  ⚠️
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">Purge All Non-Owner Staff</h3>
                  <p className="text-xs text-red-600 font-semibold">Bulk Account Removal</p>
                </div>
              </div>

              <p className="text-xs text-gray-700 mb-3 leading-relaxed">
                Are you sure you want to remove all <strong>{nonOwnerEmployeesCount}</strong> employee profile(s) from the system?
              </p>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 mb-4 text-xs space-y-2">
                <p className="font-bold text-amber-900">What happens when you confirm:</p>
                <ul className="list-disc list-inside space-y-1 text-amber-800 text-[11px]">
                  <li>All non-owner employee accounts will be permanently deleted from the database.</li>
                  <li>Their Supabase Auth credentials will be revoked (they will not be able to log in).</li>
                  <li>All historical production entries, dispatches, and ledger transactions will be reassigned to your Owner account.</li>
                  <li>Only your Owner profile (<code>{employee?.email}</code>) will remain active.</li>
                </ul>
              </div>

              <div className="flex justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => setShowPurgeModal(false)}
                  disabled={purgingEmployees}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmPurgeAll}
                  disabled={purgingEmployees}
                  className="btn-danger text-xs py-2 px-4 shadow-sm font-bold bg-red-600 hover:bg-red-700 text-white"
                >
                  {purgingEmployees ? 'Purging All Employees...' : `Yes, Purge ${nonOwnerEmployeesCount} Staff`}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
