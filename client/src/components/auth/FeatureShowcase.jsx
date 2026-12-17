import { useEffect, useRef, useState } from 'react';
import {
  BookOpenCheck,
  ChartNoAxesCombined,
  Check,
  FileStack,
  HelpCircle,
  KeyRound,
  Layers,
  MessagesSquare,
  NotebookPen,
  ScanText,
} from 'lucide-react';

/* ── Tiny animated previews (decorative) ───────────────────────────────── */
function ImportPreview() {
  return (
    <div className="flex h-full items-center gap-3">
      <div className="flex flex-col gap-1">
        {['PDF', 'DOCX', 'PPTX'].map((t, i) => (
          <span key={t} className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-bold text-slate-300"
            style={{ animation: `sf-float 3s ${i * 0.3}s ease-in-out infinite` }}>{t}</span>
        ))}
      </div>
      <span className="text-[#b5d77a]">→</span>
      <div className="flex-1 space-y-1.5">
        <div className="text-[10px] font-semibold text-[#b5d77a]"># Chapter 1</div>
        {['85%', '70%', '92%'].map((w, i) => (
          <div key={i} className="h-1.5 rounded bg-white/20" style={{ '--w': w, animation: `sf-line 3.5s ${i * 0.25}s ease-out infinite` }} />
        ))}
      </div>
    </div>
  );
}

function SummaryPreview() {
  return (
    <div className="flex h-full items-end gap-1.5 pb-1">
      {[0.6, 0.9, 0.45, 0.8, 0.55, 1, 0.7].map((h, i) => (
        <div key={i} className="flex-1 origin-bottom rounded-t bg-gradient-to-t from-indigo-500/40 to-[#b5d77a]/80"
          style={{ height: `${h * 100}%`, animation: `sf-bar 2.4s ${i * 0.15}s ease-in-out infinite` }} />
      ))}
    </div>
  );
}

function FlashcardPreview() {
  return (
    <div className="grid h-full place-items-center [perspective:600px]">
      <div className="relative h-16 w-28 [transform-style:preserve-3d]" style={{ animation: 'sf-flip 5s ease-in-out infinite' }}>
        <div className="absolute inset-0 grid place-items-center rounded-lg border border-white/15 bg-white/[0.07] px-2 text-center text-[10px] font-medium text-white [backface-visibility:hidden]">
          What is osmosis?
        </div>
        <div className="absolute inset-0 grid place-items-center rounded-lg border border-[#b5d77a]/50 bg-[#b5d77a]/15 px-2 text-center text-[10px] font-medium text-[#dcebc0] [backface-visibility:hidden] [transform:rotateY(180deg)]">
          Water moving across a membrane
        </div>
      </div>
    </div>
  );
}

function QuizPreview() {
  return (
    <div className="flex h-full flex-col justify-center gap-1.5">
      {['Mitochondria', 'Ribosome', 'Nucleus'].map((o, i) => (
        <div key={o} className="flex items-center justify-between rounded-md border border-white/10 px-2 py-1 text-[10px] text-slate-300"
          style={i === 0 ? { animation: 'sf-select 4s ease-in-out infinite' } : undefined}>
          {o}
          {i === 0 && (
            <span className="grid size-3.5 place-items-center rounded-full bg-[#b5d77a] text-black" style={{ animation: 'sf-pop 4s ease-in-out infinite' }}>
              <Check className="size-2.5" strokeWidth={3} />
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function TutorPreview() {
  return (
    <div className="flex h-full flex-col justify-center gap-2">
      <div className="self-end rounded-lg rounded-br-sm bg-indigo-500/30 px-2 py-1 text-[10px] text-indigo-100">Explain photosynthesis</div>
      <div className="flex items-center gap-2">
        <div className="flex gap-1 rounded-lg rounded-bl-sm bg-white/10 px-2 py-1.5">
          {[0, 1, 2].map((i) => (
            <span key={i} className="size-1 rounded-full bg-white" style={{ animation: `sf-dot 1.2s ${i * 0.15}s infinite` }} />
          ))}
        </div>
        <span className="rounded-full border border-[#b5d77a]/50 bg-[#b5d77a]/10 px-1.5 py-0.5 text-[9px] font-semibold text-[#b5d77a]"
          style={{ animation: 'sf-chip 4s ease-in-out infinite' }}>p. 12</span>
      </div>
    </div>
  );
}

function GuidePreview() {
  return (
    <div className="flex h-full flex-col justify-center gap-1.5">
      {['Key concepts', 'Worked examples', 'Revision checklist'].map((t, i) => (
        <div key={t} className="flex items-center gap-2 text-[10px] text-slate-300">
          <span className="grid size-3.5 place-items-center rounded border border-[#b5d77a]/60 text-[#b5d77a]">
            <Check className="size-2.5" strokeWidth={3} style={{ animation: `sf-pop 4.5s ${i * 0.5}s ease-in-out infinite` }} />
          </span>
          {t}
        </div>
      ))}
    </div>
  );
}

function PapersPreview() {
  return (
    <div className="relative grid h-full place-items-center">
      {[0, 1, 2].map((i) => (
        <div key={i} className="absolute h-16 w-12 rounded-md border border-white/15 bg-[#1a1d27] p-1.5"
          style={{ transform: `rotate(${(i - 1) * 9}deg) translateX(${(i - 1) * 14}px)`, zIndex: i }}>
          <div className="mb-1 h-1 w-3/4 rounded bg-[#b5d77a]/70" />
          {[0, 1, 2, 3].map((j) => <div key={j} className="mb-1 h-0.5 rounded bg-white/20" />)}
        </div>
      ))}
    </div>
  );
}

function ProgressPreview() {
  return (
    <svg viewBox="0 0 120 50" className="h-full w-full" fill="none">
      <path d="M2 44 L22 36 L40 39 L58 24 L78 28 L96 12 L118 6" stroke="#b5d77a" strokeWidth="2.5"
        strokeLinecap="round" strokeLinejoin="round" strokeDasharray="120"
        style={{ animation: 'sf-draw 3s ease-out infinite alternate' }} />
      <path d="M2 44 L22 36 L40 39 L58 24 L78 28 L96 12 L118 6 L118 50 L2 50Z" fill="url(#sfg)" opacity=".25" />
      <defs>
        <linearGradient id="sfg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#b5d77a" /><stop offset="1" stopColor="#b5d77a" stopOpacity="0" />
        </linearGradient>
      </defs>
    </svg>
  );
}

const FEATURES = [
  { icon: ScanText, title: 'Smart document import', text: 'Upload PDF, DOCX or PPTX. StudyFlow turns them into clean, structured notes with page references.', Preview: ImportPreview },
  { icon: NotebookPen, title: 'Summaries', text: 'Compact or detailed summaries — even for long textbooks, processed in resumable batches.', Preview: SummaryPreview },
  { icon: Layers, title: 'Flashcards', text: 'Auto-generated decks with spaced repetition, so you review each card right before you forget it.', Preview: FlashcardPreview },
  { icon: HelpCircle, title: 'Auto-graded quizzes', text: 'Multiple-choice and short-answer quizzes, graded on the server. Share them with classmates.', Preview: QuizPreview },
  { icon: MessagesSquare, title: 'AI tutor', text: 'Ask questions about your material and get answers that cite the exact page they came from.', Preview: TutorPreview },
  { icon: BookOpenCheck, title: 'Study guides', text: 'One structured guide per document — key concepts, examples and a checklist for revision.', Preview: GuidePreview },
  { icon: FileStack, title: 'Model question papers', text: 'Upload a past paper as a sample and generate fresh exam-style papers that follow its pattern.', Preview: PapersPreview },
  { icon: ChartNoAxesCombined, title: 'Progress tracking', text: 'Streaks, review history and quiz scores show what you have mastered and what needs work.', Preview: ProgressPreview },
];

/* Reveal each card as it scrolls into view. */
function useReveal() {
  const ref = useRef(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setShown(true); return undefined; }
    const io = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setShown(true); io.disconnect(); }
    }, { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, shown];
}

function FeatureCard({ feature, index }) {
  const [ref, shown] = useReveal();
  const { icon: Icon, title, text, Preview } = feature;
  return (
    <article
      ref={ref}
      className={`sf-reveal ${shown ? 'is-in' : ''} group relative overflow-hidden rounded-2xl border border-white/10 bg-white/[0.03] p-5 transition-colors duration-300 hover:border-[#b5d77a]/40 hover:bg-white/[0.05]`}
      style={{ animationDelay: `${(index % 4) * 90}ms` }}
    >
      <div className="pointer-events-none absolute -right-10 -top-10 size-32 rounded-full bg-[#b5d77a]/0 blur-2xl transition-colors duration-500 group-hover:bg-[#b5d77a]/15" />
      <div aria-hidden className="mb-4 h-20 rounded-xl border border-white/5 bg-black/30 p-3">
        <Preview />
      </div>
      <div className="mb-2 flex items-center gap-2.5">
        <span className="grid size-8 place-items-center rounded-lg bg-[#b5d77a]/10 text-[#b5d77a] transition-transform duration-300 group-hover:scale-110">
          <Icon aria-hidden className="size-4" />
        </span>
        <h3 className="text-sm font-semibold text-white">{title}</h3>
      </div>
      <p className="text-[13px] leading-relaxed text-slate-400">{text}</p>
    </article>
  );
}

export default function FeatureShowcase() {
  const [ref, shown] = useReveal();
  return (
    <section aria-labelledby="sf-features-title" className="mx-auto w-full max-w-6xl px-5 pb-16 pt-8 sm:px-8">
      <div ref={ref} className={`sf-reveal ${shown ? 'is-in' : ''} mb-8 text-center`}>
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.2em] text-[#b5d77a]">Everything in one flow</p>
        <h2 id="sf-features-title" className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
          From one upload to exam-ready
        </h2>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {FEATURES.map((f, i) => <FeatureCard key={f.title} feature={f} index={i} />)}
      </div>

      <div className={`sf-reveal ${shown ? 'is-in' : ''} mt-6 flex flex-col items-center justify-between gap-3 rounded-2xl border border-white/10 bg-gradient-to-r from-indigo-500/10 via-transparent to-[#b5d77a]/10 px-5 py-4 sm:flex-row`}>
        <div className="flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-xl bg-white/10 text-white"><KeyRound aria-hidden className="size-4" /></span>
          <div>
            <p className="text-sm font-semibold text-white">Bring your own AI</p>
            <p className="text-xs text-slate-400">Your keys are encrypted on the server — never shown in the browser.</p>
          </div>
        </div>
        <ul className="flex flex-wrap justify-center gap-2 text-[11px] font-medium text-slate-300">
          {['OpenAI', 'Gemini', 'Groq', 'Anthropic', 'OpenRouter', 'Local models'].map((p) => (
            <li key={p} className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1">{p}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}
//
