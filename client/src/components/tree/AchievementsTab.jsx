import clsx from 'clsx';
import { Brain, CircleCheck, Clock, Flame, Flower2, Lock, Mountain, Sprout, Star, Target, Timer, TreeDeciduous, Trophy, Zap } from 'lucide-react';
import { ProgressBar } from '../ui.jsx';
import { CoinAmount, Section } from './common.jsx';
import { formatDate } from './useGame.js';

const ICONS = { sprout: Sprout, tree: TreeDeciduous, flower: Flower2, check: CircleCheck, clock: Clock, flame: Flame, trophy: Trophy, timer: Timer, brain: Brain, star: Star, zap: Zap, mountain: Mountain, target: Target };

export default function AchievementsTab({ overview }) {
  const { achievements } = overview;
  const earned = achievements.filter((a) => a.earnedAt).length;
  return (
    <Section title="Achievements" description={`${earned} of ${achievements.length} unlocked`}>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {achievements.map((a) => {
          const Icon = ICONS[a.icon] ?? Star;
          return (
            <li key={a.key} className={clsx('flex gap-3 rounded-xl border p-4', a.earnedAt ? 'border-amber-200 bg-amber-50' : 'border-slate-200')}>
              <span className={clsx('grid size-11 shrink-0 place-items-center rounded-full', a.earnedAt ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-400')}>
                {a.earnedAt ? <Icon aria-hidden className="size-5" /> : <Lock aria-hidden className="size-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-slate-900">{a.name}</h3>
                <p className="mt-0.5 text-xs text-slate-600">{a.description}</p>
                {a.earnedAt ? (
                  <p className="mt-2 text-xs font-medium text-amber-700">Earned {formatDate(a.earnedAt)}</p>
                ) : (
                  <>
                    <ProgressBar className="mt-2 h-1.5" value={a.progress} max={a.goal} />
                    <p className="mt-1 flex justify-between text-xs text-slate-500"><span>{a.progress} / {a.goal}</span><CoinAmount value={`+${a.coins}`} /></p>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
