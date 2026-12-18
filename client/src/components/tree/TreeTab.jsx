import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Award, Check, Flame, Heart, Lock } from 'lucide-react';
import { Button, ProgressBar } from '../ui.jsx';
import { DIFFICULTY_LABEL } from '../dashboard/TaskPanel.jsx';

import { unlockedAt } from './Island.jsx';
import { Problem, QuestRow, Section } from './common.jsx';
import TreeScene, { growthOf } from './TreeScene.jsx';
import { SceneBubble, useSceneBuddy } from './SceneBuddy.jsx';
import { count, formatDate, useGrowthHistory } from './useGame.js';

const CAP_LABEL = { TASK: 'Tasks', REVIEW: 'Flashcard reviews', QUIZ: 'Quizzes', FOCUS: 'Focus sessions' };
const NEED = { hard: (n) => `${n} hard tasks`, days: (n) => `${n} days with a finished task` };

function companionLine({ streak, growth, missions }) {
  const done = missions.daily.filter((m) => m.status === 'COMPLETED').length;
  if (missions.daily.length && done === missions.daily.length) return 'All quests done today. Enjoy your break!';
  if (growth.today > 0) return `We grew ${growth.today} XP today. Nice work!`;
  if (streak.current > 1) return `${streak.current} days in a row. I'm proud of you!`;
  return growth.xp > 0 ? 'Good to see you. Our tree waited for you.' : 'Our island is empty. Finish a few tasks and our seed will open!';
}

function nextStep({ tree, growth }) {
  const m = tree.milestone;
  if (!m) return 'Fully developed. Every part of this island was earned.';
  if (tree.waiting) return `You have enough growth XP. Meet the conditions below to grow into a ${tree.next.name.toLowerCase()}.`;
  const about = growth.tasksToNext ? `, about ${count(growth.tasksToNext, 'task')} like your recent ones` : '';
  return `${m.remaining} more growth XP to the next milestone${about}.`;
}

function Growth({ overview }) {
  const { tree, growth } = overview;
  const m = tree.milestone;
  const hint = m && (unlockedAt(m.number) ?? (tree.next && m.end === tree.next.xp ? tree.next.name : null));
  const facts = [['Growth XP', growth.xp], ['Tasks completed', growth.tasksCompleted], ['Hard tasks', growth.hard], ['Days with a finished task', growth.days]];
  return (
    <Section title={tree.name} description={`Milestone ${tree.reached} of ${tree.milestones}`}>
      {m && (
        <>
          <div className="mb-1.5 flex justify-between text-xs">
            <span className="font-medium text-slate-700">Next milestone</span>
            <span className="tabular-nums text-slate-500">{m.into} / {m.needed} XP</span>
          </div>
          <ProgressBar value={m.into} max={m.needed} tone="green" className="h-2.5" />
        </>
      )}
      <p className="mt-2 text-sm text-slate-700">{nextStep(overview)}</p>
      {hint && !tree.waiting && <p className="mt-0.5 text-xs text-slate-500">Then: {hint.charAt(0).toLowerCase() + hint.slice(1)}</p>}

      <ol className="mt-5 grid grid-cols-7 gap-1.5" aria-label="Growth stages">
        {tree.stages.map((s, i) => (
          <li key={s.key} aria-current={i === tree.index ? 'step' : undefined} className="min-w-0 text-center">
            <ProgressBar value={i < tree.index || !tree.next ? 100 : i === tree.index ? Math.round(((tree.xp - s.xp) / (tree.next.xp - s.xp)) * 100) : 0} max={100} tone="green" />
            <span className={clsx('sr-only text-[11px] leading-tight sm:not-sr-only sm:mt-1.5 sm:block', i <= tree.index ? 'font-medium text-slate-800' : 'text-slate-500')}>{s.name}</span>
            <span className="hidden text-[10px] tabular-nums sm:block text-slate-500">{s.xp} XP</span>
          </li>
        ))}
      </ol>

      {tree.next?.needs.length > 0 && (
        <div className="mt-5 rounded-xl border border-slate-200 px-3.5 py-3">
          <p className="text-xs font-semibold text-slate-700">To become a {tree.next.name.toLowerCase()}</p>
          <ul className="mt-1.5 space-y-1 text-xs text-slate-600">
            {[{ key: 'xp', need: tree.next.xp, have: Math.min(tree.xp, tree.next.xp) }, ...tree.next.needs].map(({ key, need, have }) => (
              <li key={key} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-1.5">
                  {have >= need ? <Check aria-hidden className="size-3.5 text-emerald-600" /> : <Lock aria-hidden className="size-3.5 text-slate-400" />}
                  {key === 'xp' ? `${need} growth XP` : NEED[key](need)}
                </span>
                <span className="tabular-nums">{have} / {need}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {facts.map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse justify-end"><dt className="text-xs text-slate-500">{label}</dt><dd className="text-lg font-semibold tabular-nums text-slate-900">{value}</dd></div>
        ))}
      </dl>
      <p className="mt-4 text-xs text-slate-500">Only finished tasks grow your tree. It never shrinks: days off, reopened tasks and deleted tasks don’t take anything away.</p>
    </Section>
  );
}

const PARTS = { onTime: 'before deadline', streak: 'streak', goal: 'daily goal' };

function HistoryRow({ entry }) {
  const bonus = Object.entries(PARTS).filter(([k]) => entry.parts?.[k] > 0).map(([k, label]) => `+${entry.parts[k]} ${label}`);
  const kind = entry.automatic ? 'Tracked target' : DIFFICULTY_LABEL[entry.difficulty];
  return (
    <li className="py-2 text-sm first:pt-0 last:pb-0">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-slate-800">{entry.title ?? 'Task'}</span>
        <span className="shrink-0 text-xs text-slate-500"><span className="font-semibold text-emerald-700">+{entry.growth} XP</span> · {formatDate(entry.at)}</span>
      </div>
      <p className="text-xs text-slate-500">{[kind, ...bonus].filter(Boolean).join(' · ')}</p>
      {entry.milestone && (
        <p className="mt-0.5 text-xs font-medium text-amber-700">
          {entry.stage ? `Grew into a ${entry.stage.toLowerCase()}` : `Milestone ${entry.milestone}${unlockedAt(entry.milestone) ? `: ${unlockedAt(entry.milestone)}` : ''}`}
        </p>
      )}
    </li>
  );
}

function History({ first }) {
  const [all, setAll] = useState(false);
  const pages = useGrowthHistory(all);
  const entries = pages.data ? pages.data.pages.flatMap((p) => p.entries) : first.entries;
  const more = pages.data ? pages.hasNextPage : first.nextOffset != null;
  return (
    <Section title="Growth history" description={first.total ? `${count(first.total, 'task')} made this tree` : undefined}>
      {entries.length === 0
        ? <p className="text-sm text-slate-500">Nothing yet. The first task you finish will appear here.</p>
        : <ul className="divide-y divide-slate-100">{entries.map((e) => <HistoryRow key={e.id} entry={e} />)}</ul>}
      {more && (
        <Button size="sm" variant="ghost" className="mt-3" loading={pages.isFetching} onClick={() => (all ? pages.fetchNextPage() : setAll(true))}>Show more</Button>
      )}
      <Problem error={pages.error} />
    </Section>
  );
}

function DailyGoal({ goal }) {
  const done = Math.min(goal.done, goal.target);
  return (
    <div className="mb-5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-slate-900">Daily goal: {goal.target} medium or harder tasks</span>
        <span className="shrink-0 text-xs tabular-nums text-slate-500">{done} / {goal.target}</span>
      </div>
      <ProgressBar className="mt-1.5" value={done} max={goal.target} tone={done >= goal.target ? 'green' : 'indigo'} />
      <p className="mt-1 text-xs text-slate-500">{done >= goal.target ? 'Reached. Well done!' : `The task that reaches it earns ${goal.bonus} extra growth XP.`}</p>
    </div>
  );
}

export default function TreeTab({ overview, celebrate, onOpenTab }) {
  const { tree, growth, equipped, companion, profile, missions, today, history, streak, achievements } = overview;
  const qc = useQueryClient();
  // The state last shown on this page: growth earned elsewhere is played from there
  const [start] = useState(() => qc.getQueryData(['tree-shown']));
  useEffect(() => { qc.setQueryData(['tree-shown'], { growth: growthOf(tree), reached: tree.reached }); }, [qc, tree]);
  const latest = achievements.filter((a) => a.earnedAt).sort((a, b) => new Date(b.earnedAt) - new Date(a.earnedAt)).slice(0, 3);
  const buddy = useSceneBuddy(overview, { enabled: profile.companionEnabled });

  return (
    <div className="grid gap-5 lg:grid-cols-12">
      <div className="min-w-0 space-y-5 lg:col-span-7">
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {/* The scene's own box: the character's moves and words stay inside it */}
          <div className="tr-stage relative overflow-hidden" data-testid="tree-stage">
            <TreeScene
              tree={tree} equipped={equipped} celebrate={celebrate} start={start} className="aspect-[4/3]"
              companion={profile.companionEnabled ? {
                form: companion.form, accessory: equipped.accessory, outfit: equipped.outfit, hair: equipped.hair,
                action: buddy.action, actionId: buddy.actionId, mood: buddy.mood,
              } : null}
            />
            {profile.companionEnabled && <SceneBubble bubble={buddy.bubble} />}
          </div>
          {profile.companionEnabled && (
            <p className="flex flex-wrap items-center gap-x-2 px-4 py-2.5 text-xs text-slate-700">
              <span className="flex items-center gap-1 font-semibold text-slate-900"><Heart aria-hidden className="size-3 text-rose-500" />{profile.companionName}</span>
              <span className="min-w-0 flex-1">{companionLine(overview)}</span>
            </p>
          )}
        </div>
        <Growth overview={overview} />
        <History first={history} />
      </div>

      <div className="min-w-0 space-y-5 lg:col-span-5">
        <Section title="Today" description={`${growth.today} growth XP from tasks`}>
          <DailyGoal goal={growth.dailyGoal} />
          <p className="mb-4 flex items-center gap-2 text-sm text-slate-700">
            <Flame aria-hidden className={streak.current ? 'size-4 text-orange-500' : 'size-4 text-slate-400'} />
            {streak.current ? `${streak.current}-day streak${streak.activeToday ? '' : '. Study today to continue it'}` : 'Finish something today to start a streak'}
          </p>
          <dl className="space-y-2.5">
            {today.limits.map((l) => (
              <div key={l.type}>
                <div className="mb-1 flex justify-between text-xs"><dt className="text-slate-600">{CAP_LABEL[l.type]}</dt><dd className="tabular-nums text-slate-500">{l.earned} / {l.cap} XP</dd></div>
                <ProgressBar value={l.earned} max={l.cap} className="h-1.5" />
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-slate-500">These are daily limits. Reviews, quizzes and focus sessions raise your level, but only tasks grow the tree.</p>
        </Section>

        <Section title="Today’s quests" actions={<Button size="sm" variant="ghost" onClick={() => onOpenTab('quests')}>All quests</Button>}>
          <ul className="space-y-2.5">{missions.daily.map((m) => <QuestRow key={m.id} quest={m} onOpenTab={onOpenTab} />)}</ul>
        </Section>

        <Section title="Recent achievements" actions={<Button size="sm" variant="ghost" onClick={() => onOpenTab('achievements')}>View all</Button>}>
          {latest.length === 0 ? <p className="text-sm text-slate-500">Grow your seed into a sprout to earn the first one.</p> : (
            <ul className="space-y-2.5">
              {latest.map((a) => (
                <li key={a.key} className="flex items-start gap-2.5 text-sm">
                  <Award aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-500" />
                  <span className="min-w-0 flex-1"><span className="font-medium text-slate-900">{a.name}</span><span className="block text-xs text-slate-500">{a.description}</span></span>
                  <span className="shrink-0 text-xs text-slate-500">{formatDate(a.earnedAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}
