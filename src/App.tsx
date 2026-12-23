import { useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { Layout } from './components/Layout.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { RealtimeProvider } from './context/RealtimeContext.tsx';
import type { PageRoute } from './lib/types.ts';
import { AdaptiveLearningPage } from './pages/AdaptiveLearningPage.tsx';
import { AdminUsersPage } from './pages/AdminUsersPage.tsx';
import { AlertsPage } from './pages/AlertsPage.tsx';
import { AnalysisPage } from './pages/AnalysisPage.tsx';
import { AnomalyDetectionPage } from './pages/AnomalyDetectionPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { DriftMonitoringPage } from './pages/DriftMonitoringPage.tsx';
import { EvaluationPage } from './pages/EvaluationPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { ProfilePage } from './pages/ProfilePage.tsx';
import { RecordsPage } from './pages/RecordsPage.tsx';
import { RegisterPage } from './pages/RegisterPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { UploadPage } from './pages/UploadPage.tsx';

function AppShell() {
  const { user, authReady } = useAuth();
  const [authView, setAuthView] = useState<'login' | 'register'>('login');
  const [route, setRoute] = useState<PageRoute>('dashboard');

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center text-sm text-[#64748B]">
        Loading SentinelSSL workspace...
      </div>
    );
  }

  if (!user) {
    return authView === 'register' ? (
      <RegisterPage onSwitchToLogin={() => setAuthView('login')} />
    ) : (
      <LoginPage onSwitchToRegister={() => setAuthView('register')} />
    );
  }

  const renderPage = () => {
    switch (route) {
      case 'upload':
        return <UploadPage onNavigate={setRoute} />;
      case 'records':
        return <RecordsPage onNavigate={setRoute} />;
      case 'analysis':
        return <AnalysisPage onNavigate={setRoute} />;
      case 'anomaly-detection':
        return <AnomalyDetectionPage onNavigate={setRoute} />;
      case 'drift':
        return <DriftMonitoringPage onNavigate={setRoute} />;
      case 'adaptive':
        return <AdaptiveLearningPage />;
      case 'alerts':
        return <AlertsPage />;
      case 'evaluation':
        return <EvaluationPage />;
      case 'reports':
        return <ReportsPage />;
      case 'profile':
        return <ProfilePage />;
      case 'admin-users':
        return <AdminUsersPage />;
      case 'dashboard':
      default:
        return <DashboardPage onNavigate={setRoute} />;
    }
  };

  return (
    <Layout route={route} onNavigate={setRoute}>
      {renderPage()}
    </Layout>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <RealtimeProvider>
          <AppShell />
        </RealtimeProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
