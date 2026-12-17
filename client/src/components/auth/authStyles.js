// Scoped keyframes and helpers for the login screen. Kept here (not in
// index.css) so the auth redesign stays self-contained. Every animation is
// disabled for users who ask the OS for reduced motion.
export const AUTH_CSS = `
.sf-auth { --sf-lime: #b5d77a; --sf-ink: #0a0b10; }

@keyframes sf-spin { to { transform: rotate(360deg); } }
@keyframes sf-spin-rev { to { transform: rotate(-360deg); } }
@keyframes sf-float { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-8px); } }
@keyframes sf-aurora {
  0%   { transform: translate(-10%, -10%) scale(1); }
  50%  { transform: translate(10%, 6%) scale(1.15); }
  100% { transform: translate(-10%, -10%) scale(1); }
}
@keyframes sf-scan { 0% { top: 8%; opacity: 0; } 10% { opacity: 1; } 90% { opacity: 1; } 100% { top: 88%; opacity: 0; } }
@keyframes sf-line { 0% { width: 0; } 60%,100% { width: var(--w, 80%); } }
@keyframes sf-emit {
  0%   { transform: rotate(var(--a)) translateX(40px) scale(.6); opacity: 0; }
  15%  { opacity: 1; }
  100% { transform: rotate(var(--a)) translateX(var(--r, 200px)) scale(1); opacity: 0; }
}
@keyframes sf-pulse-ring { 0% { box-shadow: 0 0 0 0 rgba(181,215,122,.45); } 100% { box-shadow: 0 0 0 14px rgba(181,215,122,0); } }
@keyframes sf-fade-up { from { opacity: 0; transform: translateY(18px); } to { opacity: 1; transform: translateY(0); } }
@keyframes sf-gradient { 0% { background-position: 0% 50%; } 100% { background-position: 200% 50%; } }
@keyframes sf-flip { 0%,35% { transform: rotateY(0); } 50%,85% { transform: rotateY(180deg); } 100% { transform: rotateY(360deg); } }
@keyframes sf-bar { 0% { transform: scaleY(.15); } 50% { transform: scaleY(1); } 100% { transform: scaleY(.15); } }
@keyframes sf-dot { 0%,80%,100% { opacity: .25; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }
@keyframes sf-pop { 0%,30% { transform: scale(0); opacity: 0; } 45% { transform: scale(1.2); opacity: 1; } 55%,90% { transform: scale(1); opacity: 1; } 100% { transform: scale(0); opacity: 0; } }
@keyframes sf-select { 0%,30% { background: rgba(255,255,255,.06); border-color: rgba(255,255,255,.08); } 45%,90% { background: rgba(181,215,122,.16); border-color: rgba(181,215,122,.6); } 100% { background: rgba(255,255,255,.06); } }
@keyframes sf-draw { from { stroke-dashoffset: 120; } to { stroke-dashoffset: 0; } }
@keyframes sf-chip { 0%,55% { opacity: 0; transform: translateY(4px); } 65%,92% { opacity: 1; transform: translateY(0); } 100% { opacity: 0; } }
@keyframes sf-blink { 50% { opacity: 0; } }

.sf-reveal { opacity: 0; }
.sf-reveal.is-in { animation: sf-fade-up .7s cubic-bezier(.2,.7,.2,1) both; }
.sf-enter { animation: sf-fade-up .8s cubic-bezier(.2,.7,.2,1) both; }
.sf-gradient-text {
  background: linear-gradient(90deg, #b5d77a, #7dd3fc, #a78bfa, #b5d77a);
  background-size: 200% auto;
  -webkit-background-clip: text; background-clip: text; color: transparent;
  animation: sf-gradient 6s linear infinite;
}
.sf-grid-bg {
  background-image: radial-gradient(rgba(255,255,255,.07) 1px, transparent 1px);
  background-size: 22px 22px;
  mask-image: radial-gradient(ellipse at 50% 30%, #000 30%, transparent 75%);
}
.sf-auth input:-webkit-autofill {
  -webkit-text-fill-color: #fff;
  -webkit-box-shadow: 0 0 0 1000px #15171f inset;
  caret-color: #fff;
}

@media (prefers-reduced-motion: reduce) {
  .sf-auth *, .sf-auth *::before, .sf-auth *::after {
    animation: none !important;
    transition: none !important;
  }
  .sf-reveal { opacity: 1; }
}
`;
//
