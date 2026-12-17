/**
 * Test helper for background jobs and SSE streaming workflows.
 * Captures emitted events and supports deterministic verification of queue transitions.
 */
export class MockJobEventSink {
  constructor() {
    this.events = [];
    this.completed = false;
    this.failed = false;
    this.listeners = new Set();
  }

  emit(event, data) {
    const record = { event, data, timestamp: Date.now() };
    this.events.push(record);
    if (event === 'job:complete') this.completed = true;
    if (event === 'job:fail') this.failed = true;
    for (const listener of this.listeners) {
      listener(record);
    }
  }

  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  waitForEvent(eventName, timeoutMs = 2000) {
    return new Promise((resolve, reject) => {
      const existing = this.events.find((e) => e.event === eventName);
      if (existing) return resolve(existing);

      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error(`Timed out waiting for event "${eventName}" after ${timeoutMs}ms`));
      }, timeoutMs);

      const unsubscribe = this.onEvent((record) => {
        if (record.event === eventName) {
          clearTimeout(timer);
          unsubscribe();
          resolve(record);
        }
      });
    });
  }

  getEvents(eventName) {
    return this.events.filter((e) => e.event === eventName);
  }

  clear() {
    this.events = [];
    this.completed = false;
    this.failed = false;
  }
}

//
