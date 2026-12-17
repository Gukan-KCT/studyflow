import clsx from 'clsx';
import { Link } from 'react-router-dom';
import { Shield, Swords, Trophy } from 'lucide-react';
import { api } from '../../api.js';
import { Badge, Button, EmptyState, ProgressBar } from '../ui.jsx';
import { CoinAmount, Load, Problem, QuestRow, Section } from './common.jsx';
import { formatDay, useBosses, useGameAction } from './useGame.js';

function BossFace({ beaten }) {
  return (
    <svg viewBox="0 0 64 64" className={clsx('size-16 shrink-0', beaten && 'opacity-50')} aria-hidden>
      <path d="M12 22L8 6L22 14M52 22L56 6L42 14" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" className="text-violet-400" />
      <path d="M32 10C52 10 56 26 55 38C54 52 45 58 32 58S10 52 9 38C8 26 12 10 32 10Z" className="fill-violet-500" />
      {beaten
        ? <path d="M19 28L27 34M27 28L19 34M37 28L45 34M45 28L37 34M24 47Q32 41 40 47" stroke="#fff" strokeWidth="3" strokeLinecap="round" fill="none" />
        : <><path d="M17 27L28 31M47 27L36 31" stroke="#fff" strokeWidth="3" strokeLinecap="round" /><circle cx="24" cy="35" r="3" fill="#fff" /><circle cx="40" cy="35" r="3" fill="#fff" /><path d="M22 46H42L38 51L34 46L30 51L26 46" fill="#fff" /></>}
    </svg>
  );
}

function BossPicker({ overview }) {
  const bosses = useBosses(true);
  const start = useGameAction((key) => api.post('/game/bosses', { key }), { onSuccess: (data, _v, qc) => qc.setQueryData(['game', 'overview'], data) });
  return (
    <Load query={bosses}>
      {(data) => (
        <>
          <p className="mb-3 text-sm text-slate-600">Choose one challenge for the next 7 days. Only work you do after starting counts, and nothing is lost if time runs out.</p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {data.bosses.map((b) => (
              <li key={b.key} className="flex flex-col gap-2 rounded-xl border border-slate-200 p-4">
                <span className="text-sm font-semibold text-slate-900">{b.name}</span>
                <span className="flex-1 text-xs text-slate-500">{b.available ? b.title : 'Needs quizzes or flashcards in your library first.'}</span>
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="flex gap-2">+{b.reward.xp} XP <CoinAmount value={`+${b.reward.coins}`} /></span>
                  <Button size="sm" variant="secondary" aria-label={`Start ${b.name}`} disabled={!b.available || start.isPending || !overview.missions.canStartBoss} onClick={() => start.mutate(b.key)}>Start</Button>
                </div>
              </li>
            ))}
          </ul>
          <Problem error={start.error} />
        </>
      )}
    </Load>
  );
}

function Boss({ boss, nextBossDay, onOpenTab }) {
  const beaten = boss.status === 'COMPLETED';
  const left = boss.target - boss.progress;
  return (
    <div>
      <div className="flex items-center gap-4">
        <BossFace beaten={beaten} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-semibold text-slate-900">{boss.name}</span>
            {beaten ? <Badge tone="green"><Trophy aria-hidden className="size-3" /> Defeated</Badge>
              : boss.status === 'EXPIRED' ? <Badge>Time is up</Badge> : <Badge tone="violet">Until {formatDay(boss.endDay)}</Badge>}
          </div>
          <p className="mt-0.5 text-sm text-slate-600">{boss.title}</p>
        </div>
      </div>
      <div className="mt-4">
        <div className="mb-1 flex justify-between text-xs text-slate-500">
          <span className="flex items-center gap-1"><Shield aria-hidden className="size-3.5" />{beaten ? 'No health left' : `${left} of ${boss.target} health left`}</span>
          <span>Halfway bonus: <CoinAmount value="+15" />{boss.progress >= boss.target / 2 && ' earned'}</span>
        </div>
        <ProgressBar value={boss.progress} max={boss.target} tone={beaten ? 'green' : 'indigo'} />
      </div>
      <p className="mt-3 text-xs text-slate-500">
        {beaten ? `You earned ${boss.reward.xp} XP and ${boss.reward.coins} coins.` : boss.status === 'EXPIRED' ? 'You keep everything you earned along the way.' : `Reward: ${boss.reward.xp} XP and ${boss.reward.coins} coins.`}
        {nextBossDay && ` The next challenge opens on ${formatDay(nextBossDay)}.`}
      </p>
      {boss.status === 'ACTIVE' && boss.tab && <Button size="sm" variant="secondary" className="mt-3" onClick={() => onOpenTab(boss.tab)}>Continue</Button>}
      {boss.status === 'ACTIVE' && boss.href && <Link to={boss.href} className="mt-3 inline-block text-sm font-semibold text-indigo-600 hover:text-indigo-700">Continue</Link>}
    </div>
  );
}

export default function QuestsTab({ overview, onOpenTab }) {
  const { missions } = overview;
  const bonus = missions.allDailyReward;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title="Daily quests" description={missions.daily.length === 3 ? `Finish all three for an extra ${bonus.xp} XP and ${bonus.coins} coins` : 'Chosen from your own tasks and study material'}>
        <ul className="space-y-2.5">{missions.daily.map((m) => <QuestRow key={m.id} quest={m} onOpenTab={onOpenTab} />)}</ul>
      </Section>
      <Section title="Weekly challenges" description={missions.weekly[0] ? `Until ${formatDay(missions.weekly[0].endDay)}` : undefined}>
        {missions.weekly.length ? <ul className="space-y-2.5">{missions.weekly.map((m) => <QuestRow key={m.id} quest={m} onOpenTab={onOpenTab} />)}</ul> : <EmptyState title="No challenges this week" />}
      </Section>
      <Section className="lg:col-span-2" title={<span className="flex items-center gap-2"><Swords aria-hidden className="size-4 text-violet-500" />Boss challenge</span>} description="One bigger goal a week">
        {missions.boss && !missions.canStartBoss
          ? <Boss boss={missions.boss} nextBossDay={missions.nextBossDay} onOpenTab={onOpenTab} />
          : <BossPicker overview={overview} />}
      </Section>
    </div>
  );
}
