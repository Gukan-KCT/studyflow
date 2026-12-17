import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './auth.jsx';
import { api } from './api.js';
import AppLayout from './components/AppLayout.jsx';
import { PageLoader } from './components/ui.jsx';
import AuthPage from './pages/AuthPage.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Library from './pages/Library.jsx';
import DocumentPage from './pages/DocumentPage.jsx';
import Review from './pages/Review.jsx';
import Progress from './pages/Progress.jsx';
import Usage from './pages/Usage.jsx';
import Settings from './pages/Settings.jsx';
import SharedQuizPage from './pages/SharedQuizPage.jsx';
import { ThemeProvider, WorkspaceTheme } from './theme/ThemeContext.jsx';

// Loaded on demand: the rest of the app does not need it
const MyTree = lazy(() => import('./pages/MyTree.jsx'));

function RequireAuth({ children }) {
  const { user, status } = useAuth();
  const location = useLocation();
  if (status === 'pending') return <PageLoader />;
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  return children;
}

function Shell() {
  const { data: due } = useQuery({
    queryKey: ['due-count'],
    queryFn: () => api.get('/decks/due/count'),
    refetchInterval: 60_000,
  });
  return <AppLayout dueCount={due?.count ?? 0} />;
}

export default function App() {
  return (
    <ThemeProvider>
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<AuthPage />} />
        <Route path="/shared/quiz/:token" element={<WorkspaceTheme><SharedQuizPage /></WorkspaceTheme>} />
        <Route element={<WorkspaceTheme><RequireAuth><Shell /></RequireAuth></WorkspaceTheme>}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/tree" element={<Suspense fallback={<PageLoader />}><MyTree /></Suspense>} />
          <Route path="/library" element={<Library />} />
          <Route path="/library/:documentId" element={<DocumentPage />} />
          <Route path="/documents/:documentId" element={<DocumentPage />} />
          <Route path="/review" element={<Review />} />
          <Route path="/progress" element={<Progress />} />
          <Route path="/usage" element={<Usage />} />
          <Route path="/settings" element={<Settings />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
    </ThemeProvider>
  );
}
//
