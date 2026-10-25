import PageShell from '../components/PageShell.jsx';
import { Card, EmptyState } from '../components/ui.jsx';
import { ChartLine } from 'lucide-react';

export default function Progress() {
  return (
    <PageShell title="Progress" description="Your study activity and performance">
      <Card>
        <EmptyState icon={ChartLine} title="Progress tracking" description="Statistics arrive with the progress phase." />
      </Card>
    </PageShell>
  );
}
