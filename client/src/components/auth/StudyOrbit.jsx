import {
  BookOpenCheck,
  ChartNoAxesCombined,
  FileStack,
  FileText,
  HelpCircle,
  Layers,
  MessagesSquare,
  NotebookPen,
} from 'lucide-react';

// Decorative hero graphic: one uploaded document in the middle being "read",
// with StudyFlow's study tools orbiting it and particles flowing outwards —
// a document turning into study material.
const INNER = [
  { icon: NotebookPen, label: 'Summaries', angle: 0 },
  { icon: Layers, label: 'Flashcards', angle: 90 },
  { icon: HelpCircle, label: 'Quizzes', angle: 180 },
  { icon: MessagesSquare, label: 'AI Tutor', angle: 270 },
];
const OUTER = [
  { icon: BookOpenCheck, label: 'Study Guide', angle: 30 },
  { icon: FileStack, label: 'Model Papers', angle: 150 },
  { icon: ChartNoAxesCombined, label: 'Progress', angle: 270 },
];
const PARTICLES = Array.from({ length: 14 }, (_, i) => ({
  angle: (i * 360) / 14 + (i % 2 ? 9 : 0),
  delay: (i * 0.37) % 3.2,
  radius: i % 2 ? 230 : 150,
}));
const DOC_LINES = ['82%', '64%', '90%', '48%', '76%', '58%', '86%', '40%'];

function Ring({ radius, duration, reverse, nodes, accent }) {
  const spin = `${reverse ? 'sf-spin-rev' : 'sf-spin'} ${duration}s linear infinite`;
  const counter = `${reverse ? 'sf-spin' : 'sf-spin-rev'} ${duration}s linear infinite`;
  return (
    <div className="absolute inset-0 z-10" style={{ animation: spin }}>
      <div
        className="absolute left-1/2 top-1/2 rounded-full border border-dashed border-white/10"
        style={{ width: radius * 2, height: radius * 2, marginLeft: -radius, marginTop: -radius }}
      />
      {nodes.map(({ icon: Icon, label, angle }) => (
        <div
          key={label}
          className="absolute left-1/2 top-1/2"
          style={{ transform: `rotate(${angle}deg) translateX(${radius}px) rotate(${-angle}deg)` }}
        >
          {/* zero-size so the counter-rotation pivots exactly on the orbit point */}
          <div className="relative size-0" style={{ animation: counter }}>
            <div className="absolute left-0 top-0 -mt-6 flex -translate-x-1/2 flex-col items-center gap-1.5">
              <div
                className={`grid size-12 place-items-center rounded-2xl border backdrop-blur ${
                  accent
                    ? 'border-[#b5d77a]/50 bg-[#1c2116] text-[#b5d77a]'
                    : 'border-white/15 bg-[#171922] text-white'
                }`}
                style={{ animation: 'sf-pulse-ring 2.6s ease-out infinite' }}
              >
                <Icon className="size-5" />
              </div>
              <span className="whitespace-nowrap rounded-full bg-black/40 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                {label}
              </span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function StudyOrbit() {
  return (
    <div aria-hidden className="relative mx-auto aspect-square w-full max-w-[560px] select-none">
      {/* soft core glow */}
      <div className="absolute left-1/2 top-1/2 size-64 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#b5d77a]/10 blur-3xl" />

      {/* particles flowing from the document to the tools */}
      {PARTICLES.map((p, i) => (
        <span
          key={i}
          className="absolute left-1/2 top-1/2 size-1.5 rounded-full bg-[#b5d77a] shadow-[0_0_8px_#b5d77a]"
          style={{
            '--a': `${p.angle}deg`,
            '--r': `${p.radius}px`,
            transformOrigin: '0 0',
            animation: `sf-emit 3.2s ${p.delay}s ease-out infinite`,
            opacity: 0,
          }}
        />
      ))}

      <Ring radius={150} duration={46} nodes={INNER} accent />
      <Ring radius={245} duration={70} reverse nodes={OUTER} />

      {/* the document being read */}
      <div
        className="absolute left-1/2 top-1/2 -ml-[70px] -mt-[90px] h-[180px] w-[140px]"
        style={{ animation: 'sf-float 6s ease-in-out infinite' }}
      >
        <div className="relative h-full w-full overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-b from-[#1c1f2b] to-[#12141c] p-3.5 shadow-2xl shadow-black/60">
          <div className="mb-3 flex items-center gap-1.5">
            <FileText className="size-4 text-[#b5d77a]" />
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">notes.pdf</span>
          </div>
          <div className="mb-2 h-2 w-2/3 rounded bg-white/40" />
          {DOC_LINES.map((w, i) => (
            <div
              key={i}
              className="mb-1.5 h-1.5 rounded bg-white/15"
              style={{ '--w': w, animation: `sf-line 4s ${i * 0.18}s ease-out infinite` }}
            />
          ))}
          <div
            className="absolute inset-x-0 h-8 bg-gradient-to-b from-transparent via-[#b5d77a]/25 to-transparent"
            style={{ animation: 'sf-scan 3.2s ease-in-out infinite' }}
          >
            <div className="absolute inset-x-0 top-1/2 h-px bg-[#b5d77a]/80 shadow-[0_0_10px_#b5d77a]" />
          </div>
        </div>
      </div>
    </div>
  );
}
//
