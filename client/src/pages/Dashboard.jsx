import { Link } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import PageShell from '../components/PageShell.jsx';
import { Card, CardHeader, Button } from '../components/ui.jsx';
import { LibraryBig, Brain, Sparkles, ArrowRight, GraduationCap, ChartLine } from 'lucide-react';

const quickActions = [
  {
    to: '/library',
    title: 'Upload a document',
    description: 'Add PDFs, Word, PowerPoint or text files, then let AI summarize them.',
    icon: LibraryBig,
  },
  {
    to: '/review',
    title: 'Review flashcards',
    description: 'Spaced repetition keeps your memory sharp — see what’s due today.',
    icon: Brain,
  },
  {
    to: '/progress',
    title: 'Track your progress',
    description: 'Review streaks, quiz scores and study activity at a glance.',
    icon: ChartLine,
  },
];

export default function Dashboard() {
  const { user } = useAuth();
  const firstName = user?.name?.split(' ')[0] || 'there';

  return (
    <PageShell>
      <Card className="overflow-hidden border-0 bg-gradient-to-br from-indigo-600 via-indigo-600 to-violet-700 text-white">
        <div className="flex flex-wrap items-center justify-between gap-4 p-8">
          <div>
            <div className="flex items-center gap-2 text-indigo-200">
              <Sparkles aria-hidden className="size-4" />
              <span className="text-sm font-medium">Welcome back</span>
            </div>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">Hey {firstName} 👋</h1>
            <p className="mt-2 max-w-md text-sm text-indigo-100">
              Upload your study materials and turn them into summaries, flashcards and quizzes — then chat with an AI tutor that cites your sources.
            </p>
          </div>
          <div className="hidden rounded-2xl bg-white/10 p-4 sm:block">
            <GraduationCap aria-hidden className="size-16 text-white/70" />
          </div>
        </div>
      </Card>

      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {quickActions.map(({ to, title, description, icon: Icon }) => (
          <Link key={to} to={to} className="group">
            <Card className="h-full p-5 transition-all hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-md">
              <div className="mb-3 grid size-10 place-items-center rounded-lg bg-indigo-50 text-indigo-600">
                <Icon aria-hidden className="size-5" />
              </div>
              <h3 className="flex items-center gap-1 text-sm font-semibold text-slate-900">
                {title}
                <ArrowRight aria-hidden className="size-4 text-slate-400 transition-transform group-hover:translate-x-0.5" />
              </h3>
              <p className="mt-1 text-sm text-slate-500">{description}</p>
            </Card>
          </Link>
        ))}
      </div>
    </PageShell>
  );
}
