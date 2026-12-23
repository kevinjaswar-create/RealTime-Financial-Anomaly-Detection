import React, { useState } from 'react';
import { GitBranch } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { extractErrorMessage } from '../lib/api.ts';
import { NoticeStrip, PrimaryButton } from '../components/UiPrimitives.tsx';

export function LoginPage({ onSwitchToRegister }: { onSwitchToRegister: () => void }) {
  const { signInWithGoogle, loginWithEmail } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogle = async () => {
    setError(null);
    setLoading(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(extractErrorMessage(err, 'Google sign-in failed.'));
    } finally {
      setLoading(false);
    }
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await loginWithEmail(email, password);
    } catch (err) {
      setError(extractErrorMessage(err, 'Invalid email or password.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-12 bg-[#F8FAFC]">
      <div className="hidden lg:flex lg:col-span-6 bg-[#0B1526] text-white flex-col justify-between p-12">
        <div className="flex items-center gap-2.5">
          <GitBranch className="w-6 h-6 text-[#60A5FA]" />
          <span className="text-lg font-semibold tracking-tight">SentinelSSL</span>
        </div>

        <div className="max-w-lg space-y-6">
          <h1 className="text-3xl font-semibold leading-tight tracking-tight text-white">
            Self-Supervised Financial Transaction Anomaly Detection
          </h1>
          <p className="text-sm text-[#CBD5E1] leading-relaxed">
            Learn normal transaction representations from unlabelled data using masked-feature
            reconstruction, monitor concept drift statistically with ADWIN and PSI, and perform
            drift-gated model adaptation backed by replay memory.
          </p>
          <div className="grid grid-cols-2 gap-6 pt-4 border-t border-[#1E293B] text-xs">
            <div>
              <div className="text-white font-semibold">Unlabelled SSL Training</div>
              <div className="mt-1 text-[#94A3B8]">
                Fraud labels are excluded from encoder-decoder training and reserved strictly for offline evaluation.
              </div>
            </div>
            <div>
              <div className="text-white font-semibold">Drift-Gated Adaptation</div>
              <div className="mt-1 text-[#94A3B8]">
                ADWIN and PSI isolate sustained distribution shifts before validating candidate updates.
              </div>
            </div>
          </div>
        </div>

        <div className="text-xs text-[#64748B]">
          Role-based financial risk monitoring and reproducible baseline research workbench
        </div>
      </div>

      <div className="lg:col-span-6 flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-lg p-8">
          <div className="flex items-center gap-2 lg:hidden mb-6">
            <GitBranch className="w-5 h-5 text-[#2563EB]" />
            <span className="text-base font-semibold text-[#0F172A]">SentinelSSL</span>
          </div>

          <h2 className="text-xl font-semibold text-[#0F172A]">Sign in to your workspace</h2>
          <p className="mt-1 text-sm text-[#64748B]">
            Access transaction monitoring, drift analytics, and evaluation workflows.
          </p>

          {error && (
            <div className="mt-4">
              <NoticeStrip tone="danger">{error}</NoticeStrip>
            </div>
          )}

          <div className="mt-6">
            <button
              type="button"
              onClick={handleGoogle}
              disabled={loading}
              className="w-full py-2.5 px-4 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] cursor-pointer disabled:opacity-50"
            >
              Continue with Google
            </button>
          </div>

          <div className="my-5 flex items-center gap-3 text-xs text-[#94A3B8]">
            <div className="flex-1 h-px bg-[#E2E8F0]" />
            <span>or sign in with email</span>
            <div className="flex-1 h-px bg-[#E2E8F0]" />
          </div>

          <form onSubmit={handleEmailLogin} className="space-y-4">
            <div>
              <label htmlFor="login-email" className="block text-xs font-medium text-[#334155] mb-1">
                Email address
              </label>
              <input
                id="login-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
                placeholder="analyst@institution.org"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-medium text-[#334155] mb-1">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
                placeholder="Enter your password"
              />
            </div>

            <div className="pt-1">
              <PrimaryButton type="submit" disabled={loading}>
                {loading ? 'Signing in...' : 'Sign In'}
              </PrimaryButton>
            </div>
          </form>

          <div className="mt-6 pt-5 border-t border-[#E2E8F0] text-xs text-[#64748B]">
            Need an account?{' '}
            <button
              type="button"
              onClick={onSwitchToRegister}
              className="text-[#2563EB] font-medium hover:underline cursor-pointer"
            >
              Create an account
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
