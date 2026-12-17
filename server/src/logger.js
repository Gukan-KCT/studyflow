const levels = { debug: 10, info: 20, warn: 30, error: 40 };
const current = levels[process.env.LOG_LEVEL] ?? (process.env.NODE_ENV === 'test' ? levels.error : levels.info);

function emit(level, message, extra) {
  if (levels[level] < current) return;
  const entry = { t: new Date().toISOString(), level, message, ...(extra ?? {}) };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logger = {
  debug: (message, extra) => emit('debug', message, extra),
  info: (message, extra) => emit('info', message, extra),
  warn: (message, extra) => emit('warn', message, extra),
  error: (message, extra) => emit('error', message, extra),
};
//
