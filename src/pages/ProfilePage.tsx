import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtime } from '../context/RealtimeContext.tsx';
import { extractErrorMessage } from '../lib/api.ts';
import { NoticeStrip, PageHeader, Panel, PrimaryButton } from '../components/UiPrimitives.tsx';

export function ProfilePage() {
  const { user, updateDisplayName, logout } = useAuth();
  const { pushToast } = useRealtime();
  const [name, setName] = useState(user?.displayName ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await updateDisplayName(name.trim());
      pushToast({ tone: 'success', title: 'Profile updated' });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const permissions =
    user?.role === 'admin'
      ? ['Manage users & roles', 'Upload & preprocess datasets', 'Train & activate SSL models', 'Run drift adaptation', 'Review & close alerts', 'View audit logs']
      : user?.role === 'analyst'
        ? ['Upload & preprocess datasets', 'Train & activate SSL models', 'Run drift adaptation', 'Review & close alerts', 'Run evaluation benchmarks']
        : ['Read-only dashboard monitoring', 'View transactions & drift history', 'Inspect evaluation reports'];

  return (
    <div className="space-y-6">
      <PageHeader
        title="User Profile"
        description="Review your account identity, authentication provider, and assigned role permissions."
      />

      {error && <NoticeStrip tone="danger">{error}</NoticeStrip>}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Panel title="Account Details" className="lg:col-span-6">
          <form onSubmit={handleSave} className="space-y-4 text-xs">
            <div>
              <label className="block text-[#475569] mb-1">Display name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md"
              />
            </div>

            <div>
              <label className="block text-[#475569] mb-1">Email address</label>
              <div className="px-3 py-2 text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[#334155]">
                {user?.email}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#475569] mb-1">Role</label>
                <div className="px-3 py-2 text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-md capitalize font-medium text-[#0F172A]">
                  {user?.role}
                </div>
              </div>
              <div>
                <label className="block text-[#475569] mb-1">Auth Provider</label>
                <div className="px-3 py-2 text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-md capitalize text-[#334155]">
                  {user?.source === 'firebase' ? 'Google (Firebase Auth)' : 'Email / scrypt'}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <PrimaryButton type="submit" disabled={saving}>
                {saving ? 'Saving...' : 'Save Changes'}
              </PrimaryButton>
              <PrimaryButton variant="secondary" onClick={logout}>
                Sign Out
              </PrimaryButton>
            </div>
          </form>
        </Panel>

        <Panel title="Role-Based Permissions" className="lg:col-span-6">
          <ul className="divide-y divide-[#F1F5F9] text-sm text-[#334155]">
            {permissions.map((perm) => (
              <li key={perm} className="py-2.5">
                {perm}
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}
