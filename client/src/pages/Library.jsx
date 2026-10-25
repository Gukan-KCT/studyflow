import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { FileText, Upload } from 'lucide-react';
import { api } from '../api.js';
import PageShell from '../components/PageShell.jsx';
import { Card, EmptyState, ErrorState, Spinner, Button } from '../components/ui.jsx';

export default function Library() {
  const documents = useQuery({ queryKey: ['documents'], queryFn: () => api.get('/documents') });

  return (
    <PageShell title="Library" description="All your study documents">
      <Card>
        {documents.status === 'pending' && <Spinner label="Loading documents…" />}
        {documents.status === 'error' && <ErrorState error={documents.error} onRetry={documents.refetch} />}
        {documents.status === 'success' && (documents.data?.documents?.length ? (
          <ul className="divide-y divide-slate-100">
            {documents.data.documents.map((doc) => (
              <li key={doc.id}>
                <Link to={`/library/${doc.id}`} className="flex items-center gap-3 px-5 py-4 hover:bg-slate-50">
                  <FileText aria-hidden className="size-5 text-slate-400" />
                  <span className="text-sm font-medium text-slate-800">{doc.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={Upload}
            title="No documents yet"
            description="Upload a PDF, Word, PowerPoint or text file to get started."
            action={<Button disabled>Coming next — upload lands in the next build step</Button>}
          />
        ))}
      </Card>
    </PageShell>
  );
}
