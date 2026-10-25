import PageShell from '../components/PageShell.jsx';
import { Card, EmptyState } from '../components/ui.jsx';
import { Brain } from 'lucide-react';

export default function Review() {
  return (
    <PageShell title="Review" description="Spaced repetition practice">
      <Card>
        <EmptyState icon={Brain} title="No cards due" description="Flashcard review arrives with the flashcards phase." />
      </Card>
    </PageShell>
  );
}
