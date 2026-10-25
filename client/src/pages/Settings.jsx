import PageShell from '../components/PageShell.jsx';
import { Card, EmptyState } from '../components/ui.jsx';
import { Settings as SettingsIcon } from 'lucide-react';

export default function Settings() {
  return (
    <PageShell title="Settings" description="AI provider and account configuration">
      <Card>
        <EmptyState icon={SettingsIcon} title="Settings" description="AI provider configuration arrives with the AI settings phase." />
      </Card>
    </PageShell>
  );
}
