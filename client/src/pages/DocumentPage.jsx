import { useParams } from 'react-router-dom';
import PageShell from '../components/PageShell.jsx';
import { Card, EmptyState } from '../components/ui.jsx';

export default function DocumentPage() {
  const { documentId } = useParams();
  return (
    <PageShell title="Document">
      <Card>
        <EmptyState title="Document workspace" description={`Document ${documentId} — viewer arrives with the documents phase.`} />
      </Card>
    </PageShell>
  );
}
