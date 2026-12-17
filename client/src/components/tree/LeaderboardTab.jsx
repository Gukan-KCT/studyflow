import { useId, useState } from 'react';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, Bird, BookOpen, Cat, Flower2, Leaf, Minus, Moon, Mountain, Rocket, Star, Sun, Users } from 'lucide-react';
import { api } from '../../api.js';
import { Badge, Button, EmptyState, Input } from '../ui.jsx';
import { Load, Problem, Section } from './common.jsx';
import { count, formatDay, useGameAction, useLeaderboard } from './useGame.js';

const AVATAR = { leaf: Leaf, flower: Flower2, star: Star, moon: Moon, sun: Sun, book: BookOpen, rocket: Rocket, cat: Cat, bird: Bird, mountain: Mountain };
const PERIODS = [['week', 'This week'], ['month', 'This month']];

function Avatar({ name, className }) {
  const Icon = AVATAR[name] ?? Leaf;
  return <span className={clsx('grid size-9 shrink-0 place-items-center rounded-full bg-indigo-100 text-indigo-700', className)}><Icon aria-hidden className="size-4" /></span>;
}

function ProfileForm({ profile, avatars, joined, onDone }) {
  const id = useId();
  const [nickname, setNickname] = useState(profile.nickname ?? '');
  const [avatar, setAvatar] = useState(profile.avatar);
  const save = useGameAction(
    () => api.patch('/game/profile', { leaderboardOptIn: true, nickname: nickname.trim(), avatar }),
    { onSuccess: () => onDone?.() },
  );
  return (
    <form className="max-w-lg space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      {!joined && (
        <p className="text-sm text-slate-600">
          Joining is optional and you can leave at any time. Others see your nickname, avatar, level, XP, active days and challenges won.
          They never see your name, email, tasks or study material.
        </p>
      )}
      <div>
        <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-700">Nickname</label>
        <Input id={id} value={nickname} minLength={2} maxLength={24} required placeholder="Not your real name" onChange={(e) => setNickname(e.target.value)} />
      </div>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium text-slate-700">Avatar</legend>
        <div className="flex flex-wrap gap-2">
          {avatars.map((a) => (
            <label key={a} className="relative cursor-pointer rounded-full focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-indigo-500" title={a}>
              <input type="radio" name="avatar" className="sr-only" checked={avatar === a} onChange={() => setAvatar(a)} aria-label={a} />
              <Avatar name={a} className={avatar === a ? 'ring-2 ring-indigo-500' : 'opacity-60'} />
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>{joined ? 'Save' : 'Join the leaderboard'}</Button>
        {joined && <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>}
      </div>
      <Problem error={save.error} />
    </form>
  );
}

function Movement({ value }) {
  if (value == null) return <span className="text-xs text-slate-500">New</span>;
  if (value === 0) return <span className="text-slate-400"><Minus aria-hidden className="size-3.5" /><span className="sr-only">Same rank as before</span></span>;
  const Icon = value > 0 ? ArrowUp : ArrowDown;
  return (
    <span className="flex items-center gap-0.5 text-xs tabular-nums text-slate-600">
      <Icon aria-hidden className="size-3.5" />{Math.abs(value)}<span className="sr-only">{value > 0 ? ' up' : ' down'}</span>
    </span>
  );
}

function Row({ entry: e }) {
  return (
    <li className={clsx('flex items-center gap-2.5 rounded-xl px-2 py-2.5 sm:gap-3 sm:px-3', e.isMe && 'bg-indigo-50')}>
      <span className="flex w-8 shrink-0 flex-col items-center">
        <span className="text-sm font-bold tabular-nums text-slate-700"><span className="sr-only">Rank </span>{e.rank}</span>
        <Movement value={e.movement} />
      </span>
      <Avatar name={e.avatar} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-sm font-medium text-slate-900">{e.nickname}</span>
          {e.isMe && <Badge tone="indigo">You</Badge>}
        </span>
        <span className="block text-xs text-slate-500">
          Level {e.level} · {count(e.activeDays, 'active day')}{e.challenges > 0 && ` · ${count(e.challenges, 'challenge')} won`}
        </span>
      </span>
      <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-900">{e.xp} XP</span>
    </li>
  );
}

function PeriodSwitch({ value, onChange }) {
  return (
    <div role="group" aria-label="Period" className="flex gap-1 rounded-lg bg-slate-100 p-0.5">
      {PERIODS.map(([v, label]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={clsx('rounded-md px-2.5 py-1 text-xs font-medium', value === v ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600')}>
          {label}
        </button>
      ))}
    </div>
  );
}

export default function LeaderboardTab() {
  const [period, setPeriod] = useState('week');
  const [editing, setEditing] = useState(false);
  const board = useLeaderboard(period);
  const leave = useGameAction(() => api.patch('/game/profile', { leaderboardOptIn: false }));
  return (
    <Load query={board}>
      {(data) => {
        if (!data.joined) return <Section title="Join the leaderboard?"><ProfileForm profile={data.profile} avatars={data.avatars} /></Section>;
        return (
          <Section title="Leaderboard" description={`Starts fresh on ${formatDay(data.resetsOn)}`} actions={<PeriodSwitch value={period} onChange={setPeriod} />}>
            {data.entries.length === 0
              ? <EmptyState icon={Users} title="Nobody has points yet" description="Finish a quiz, review or task to take the first place." />
              : <ol className="space-y-1">{data.entries.map((e) => <Row key={e.nickname} entry={e} />)}</ol>}
            {data.me && !data.entries.some((e) => e.isMe) && <ol className="mt-2 border-t border-slate-100 pt-2"><Row entry={data.me} /></ol>}
            {!data.me && data.entries.length > 0 && <p className="mt-3 text-sm text-slate-600">You appear here once you earn XP in this period.</p>}
            <p className="mt-4 text-xs text-slate-500">
              Quizzes and due reviews count in full. XP from tasks, focus time and quests counts up to the same amount again (at least 50),
              so this score can be lower than your total XP.
            </p>
            <div className="mt-4 border-t border-slate-100 pt-4">
              {editing ? <ProfileForm joined profile={data.profile} avatars={data.avatars} onDone={() => setEditing(false)} /> : (
                <div className="flex gap-2">
                  <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>Edit nickname</Button>
                  <Button size="sm" variant="ghost" loading={leave.isPending} onClick={() => leave.mutate()}>Leave leaderboard</Button>
                </div>
              )}
              <Problem error={leave.error} />
            </div>
          </Section>
        );
      }}
    </Load>
  );
}
