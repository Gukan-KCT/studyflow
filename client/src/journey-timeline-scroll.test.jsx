import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import JourneyTimeline from './components/dashboard/JourneyTimeline.jsx';

// 30 real-shaped events, newest first, one per hour
const events = Array.from({ length: 30 }, (_, i) => ({
  id: `e${i}`,
  type: i % 2 ? 'QUIZ_COMPLETED' : 'CARDS_REVIEWED',
  title: `Activity ${i + 1}`,
  at: new Date(Date.UTC(2026, 11, 17, 12) - i * 3_600_000).toISOString(),
  detail: { score: 80, reviewed: 5 },
}));

// Minimal IntersectionObserver that lets the test decide when the end of the list is in view
let observers = [];
class FakeIntersectionObserver {
  constructor(cb, options) { this.cb = cb; this.options = options; this.targets = []; observers.push(this); }
  observe(t) { this.targets.push(t); }
  disconnect() { observers = observers.filter((o) => o !== this); }
  reveal() { this.cb(this.targets.map((target) => ({ target, isIntersecting: true }))); }
}

afterEach(() => {
  delete globalThis.IntersectionObserver;
  observers = [];
});

// timeline entries only (activity details have lists of their own)
const entries = (region) => region.querySelectorAll('ol > li');

function renderTimeline() {
  return render(
    <MemoryRouter>
      <JourneyTimeline events={events} windowDays={30} />
    </MemoryRouter>
  );
}

describe('Learning journey scroll area', () => {
  it('scrolls the activity list inside the panel, with the filters kept outside it', () => {
    renderTimeline();
    const region = screen.getByRole('region', { name: 'Learning journey activity' });
    expect(region.className).toMatch(/overflow-y-auto/);
    expect(region.className).toMatch(/max-h-\[clamp\(18rem,60vh,34rem\)\]/); // responsive, with a usable minimum
    // native scroll chaining: at either end of the list, scrolling carries on with the page
    expect(region.className).toMatch(/overscroll-y-auto/);
    expect(region.className).not.toMatch(/overscroll-(contain|none)|overscroll-[xy]-(contain|none)/);
    expect(within(region).queryByRole('group', { name: 'Filter timeline' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Filter timeline' })).toBeTruthy();
    // a single scroll area: no activity card scrolls on its own
    expect(region.querySelectorAll('.overflow-y-auto')).toHaveLength(0);
  });

  it('renders older activity page by page as the reader scrolls to the end of the list', () => {
    globalThis.IntersectionObserver = FakeIntersectionObserver;
    renderTimeline();
    const region = screen.getByRole('region', { name: 'Learning journey activity' });
    expect(entries(region)).toHaveLength(8); // not the whole history at once
    expect(observers[0].options.root).toBe(region); // observed inside the panel, not the page

    act(() => observers[0].reveal());
    expect(entries(region)).toHaveLength(16);
    expect(within(region).getByText('Activity 16')).toBeTruthy();
  });

  it('keeps the button fallback and resets to the newest activity with Show less', async () => {
    const user = userEvent.setup();
    renderTimeline();
    const region = screen.getByRole('region', { name: 'Learning journey activity' });
    await user.click(within(region).getByRole('button', { name: /Show earlier activity \(22 more\)/ }));
    expect(entries(region)).toHaveLength(16);
    await user.click(within(region).getByRole('button', { name: 'Show less' }));
    expect(entries(region)).toHaveLength(8);
  });

  it('fits the scroll area to four activities once layout is known, and only four', () => {
    // jsdom has no layout: model each collapsed card as 60px tall with 10px between cards
    const props = ['offsetHeight', 'offsetTop', 'offsetParent'];
    const saved = Object.fromEntries(props.map((p) => [p, Object.getOwnPropertyDescriptor(HTMLElement.prototype, p)]));
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentElement; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.tagName === 'LI' ? 60 : 0; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get() {
        if (this.tagName !== 'LI') return 0;
        const all = [...this.closest('[role="region"]').querySelectorAll('ol > li')];
        return all.indexOf(this) * 70;
      },
    });
    try {
      renderTimeline();
      const region = screen.getByRole('region', { name: 'Learning journey activity' });
      // 4th card ends at 3 × 70 + 60 = 270px; capped by the viewport on short screens
      expect(region.style.maxHeight).toBe('min(270px, 75vh)');
      expect(entries(region).length).toBeGreaterThan(4); // the rest of the history is still there to scroll to
    } finally {
      for (const p of props) Object.defineProperty(HTMLElement.prototype, p, saved[p]);
    }
  });

  it('falls back to the responsive class height before layout is available', () => {
    renderTimeline();
    expect(screen.getByRole('region', { name: 'Learning journey activity' }).style.maxHeight).toBe('');
  });
});
