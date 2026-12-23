import React, { useState } from 'react';
import { GitBranch } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { extractErrorMessage } from '../lib/api.ts';
import { NoticeStrip, PrimaryButton } from '../components/UiPrimitives.tsx';

export function RegisterPage({ onSwitchToLogin }: { onSwitchToLogin: () => void }) {
  const { registerWithEmail, signInWithGoogle } = useAuth();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    setLoading(true);
    try {
      await registerWithEmail(displayName, email, password);
    } catch (err) {
      setError(extractErrorMessage(err, 'Registration failed.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] p-6">
      <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-lg p-8">
        <div className="flex items-center gap-2 mb-6">
          <GitBranch className="w-5 h-5 text-[#2563EB]" />
          <span className="text-base font-semibold text-[#0F172A]">SentinelSSL</span>
        </div>

        <h1 className="text-xl font-semibold text-[#0F172A]">Create an account</h1>
        <p className="mt-1 text-sm text-[#64748B]">
          Passwords are salted and hashed server-side using scrypt before storage.
        </p>

        {error && (
          <div className="mt-4">
            <NoticeStrip tone="danger">{error}</NoticeStrip>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="reg-name" className="block text-xs font-medium text-[#334155] mb-1">
              Full name
            </label>
            <input
              id="reg-name"
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
              placeholder="Alex Mercer"
            />
          </div>

          <div>
            <label htmlFor="reg-email" className="block text-xs font-medium text-[#334155] mb-1">
              Email address
            </label>
            <input
              id="reg-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
              placeholder="alex@institution.org"
            />
          </div>

          <div>
            <label htmlFor="reg-pw" className="block text-xs font-medium text-[#334155] mb-1">
              Password (minimum 8 characters)
            </label>
            <input
              id="reg-pw"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
            />
          </div>

          <div>
            <label htmlFor="reg-cpw" className="block text-xs font-medium text-[#334155] mb-1">
              Confirm password
            </label>
            <input
              id="reg-cpw"
              type="password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
            />
          </div>

          <div className="pt-1 flex items-center gap-3">
            <PrimaryButton type="submit" disabled={loading}>
              {loading ? 'Creating...' : 'Create Account'}
            </PrimaryButton>
            <button
              type="button"
              onClick={async () => {
                setError(null);
                try {
                  await signInWithGoogle();
                } catch (err) {
                  setError(extractErrorMessage(err, 'Google sign-in failed.'));
                }
              }}
              className="px-3 py-2 text-xs font-medium text-[#334155] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] cursor-pointer"
            >
              Use Google instead
            </button>
          </div>
        </form>

        <div className="mt-6 pt-5 border-t border-[#E2E8F0] text-xs text-[#64748B]">
          Already have an account?{' '}
          <button
            type="button"
            onClick={onSwitchToLogin}
            className="text-[#2563EB] font-medium hover:underline cursor-pointer"
          >
            Sign in
          </button>
        </div>
      </div>
    </div>
  );
}
