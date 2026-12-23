import React, { useCallback, useEffect, useState } from 'react';
import { api, extractErrorMessage } from '../lib/api.ts';
import { listFirebaseUsersForAdmin, updateFirebaseUserAdminFields } from '../lib/firebase.ts';
import type { AuditLogItem, UserRole } from '../lib/types.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtime } from '../context/RealtimeContext.tsx';
import {
  NoticeStrip,
  PageHeader,
  Panel,
  formatDateTime,
} from '../components/UiPrimitives.tsx';

interface ManagedUser {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  source: 'firebase' | 'local';
}

export function AdminUsersPage() {
  const { user } = useAuth();
  const { pushToast } = useRealtime();
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [localRes, auditRes] = await Promise.all([
        api.get('/admin/users'),
        api.get('/audit-logs', { params: { limit: 60 } }),
      ]);
      const localList: ManagedUser[] = (localRes.data.users ?? []).map((u: ManagedUser) => ({
        ...u,
        source: 'local' as const,
      }));

      let fbList: ManagedUser[] = [];
      if (user?.source === 'firebase') {
        try {
          fbList = await listFirebaseUsersForAdmin();
        } catch {
          fbList = [];
        }
      }

      setUsers([...fbList, ...localList]);
      setLogs(auditRes.data.logs ?? []);
      setError(null);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  }, [user?.source]);

  useEffect(() => {
    if (user?.role === 'admin') {
      load();
    }
  }, [load, user?.role]);

  if (user?.role !== 'admin') {
    return (
      <div className="space-y-4">
        <PageHeader title="Admin & User Management" />
        <NoticeStrip tone="danger">
          Administrator privileges are required to view user management and system audit controls.
        </NoticeStrip>
      </div>
    );
  }

  const handleRoleChange = async (target: ManagedUser, role: UserRole) => {
    try {
      if (target.source === 'firebase') {
        await updateFirebaseUserAdminFields(target.uid, role, target.active);
      }
      await api.patch(`/admin/users/${target.uid}`, { role, active: target.active });
      pushToast({ tone: 'success', title: `Updated ${target.email}`, detail: `Role set to ${role}` });
      await load();
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Update failed', detail: extractErrorMessage(err) });
    }
  };

  const handleToggleActive = async (target: ManagedUser) => {
    const nextActive = !target.active;
    try {
      if (target.source === 'firebase') {
        await updateFirebaseUserAdminFields(target.uid, target.role, nextActive);
      }
      await api.patch(`/admin/users/${target.uid}`, { role: target.role, active: nextActive });
      pushToast({ tone: 'info', title: `${target.email} ${nextActive ? 'reactivated' : 'deactivated'}` });
      await load();
    } catch (err) {
      pushToast({ tone: 'danger', title: 'Update failed', detail: extractErrorMessage(err) });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Admin & User Management"
        description="Manage RBAC role assignments, account status, and review operational audit logs."
      />

      {error && <NoticeStrip tone="danger">{error}</NoticeStrip>}

      <Panel title="Registered Accounts">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                <th className="py-2 text-left font-medium">Name</th>
                <th className="py-2 text-left font-medium">Email</th>
                <th className="py-2 text-left font-medium">Provider</th>
                <th className="py-2 text-left font-medium">Role</th>
                <th className="py-2 text-left font-medium">Status</th>
                <th className="py-2 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {users.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-[#64748B]">
                    No managed accounts recorded yet.
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={`${u.source}-${u.uid}`} className="hover:bg-[#F8FAFC]">
                    <td className="py-2.5 font-medium text-[#0F172A]">{u.displayName}</td>
                    <td className="py-2.5 text-[#334155]">{u.email}</td>
                    <td className="py-2.5 capitalize text-[#64748B]">{u.source}</td>
                    <td className="py-2.5">
                      <select
                        value={u.role}
                        onChange={(e) => handleRoleChange(u, e.target.value as UserRole)}
                        className="px-2 py-1 border border-[#CBD5E1] rounded bg-white text-xs"
                      >
                        <option value="admin">admin</option>
                        <option value="analyst">analyst</option>
                        <option value="viewer">viewer</option>
                      </select>
                    </td>
                    <td className={`py-2.5 font-medium ${u.active ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>
                      {u.active ? 'Active' : 'Disabled'}
                    </td>
                    <td className="py-2.5 text-right">
                      {u.uid !== user.uid && (
                        <button
                          type="button"
                          onClick={() => handleToggleActive(u)}
                          className="text-[#2563EB] hover:underline font-medium cursor-pointer"
                        >
                          {u.active ? 'Disable' : 'Enable'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Operational Audit Log" subtitle="Recent security, training, drift, adaptation, and review events">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                <th className="py-2 text-left font-medium">Action</th>
                <th className="py-2 text-left font-medium">Actor</th>
                <th className="py-2 text-left font-medium">Details</th>
                <th className="py-2 text-right font-medium">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 text-center text-[#64748B]">
                    No audit entries yet.
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-2 font-mono text-[#0F172A]">{l.action}</td>
                    <td className="py-2 text-[#475569]">{l.actorEmail}</td>
                    <td className="py-2 text-[#334155] truncate max-w-md">{l.details}</td>
                    <td className="py-2 text-right font-mono text-[#64748B]">{formatDateTime(l.createdAt)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
